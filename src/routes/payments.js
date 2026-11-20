import { bank } from '../bank.js';
import { transaction } from '../db.js';
import { badRequest, conflict, notFound, unprocessable } from '../errors.js';
import { toPayment } from '../serializers.js';
import { parseId } from '../validation.js';

export const KEY_TTL_MS = 24 * 60 * 60 * 1000; // les clés sont gardées 24 h

function sendJson(reply, status, json) {
  // On renvoie exactement la même chaîne JSON au premier envoi et aux suivants.
  return reply.code(status).type('application/json; charset=utf-8').send(json);
}

export default async function paymentsRoutes(app) {
  const { db } = app;

  // Besoin 4 : payer une commande
  app.post('/v1/orders/:orderId/payments', async (req, reply) => {
    const orderId = parseId(req.params.orderId, 'orderId');

    // 1. La clé est obligatoire : sans elle, impossible de reconnaître un réessai.
    const key = req.headers['idempotency-key'];
    if (!key) {
      throw badRequest(
        "L'en-tête Idempotency-Key est obligatoire. Générez une clé unique (UUID) pour ce paiement et renvoyez la même clé en cas de réessai.",
        [{ field: 'Idempotency-Key', message: 'en-tête manquant' }],
      );
    }
    if (key.length < 8 || key.length > 100) {
      throw badRequest('Idempotency-Key doit faire entre 8 et 100 caractères (un UUID convient).', [
        { field: 'Idempotency-Key', message: 'entre 8 et 100 caractères' },
      ]);
    }

    const method = req.body?.method ?? 'card';
    if (method !== 'card') {
      throw badRequest('Seul le paiement par carte est accepté pour l\'instant.', [{ field: 'method', message: 'valeur possible : "card"' }]);
    }

    // 2. Les clés de plus de 24 h sont oubliées.
    db.prepare('DELETE FROM idempotency_keys WHERE created_at < ?')
      .run(new Date(Date.now() - KEY_TTL_MS).toISOString());

    // 3. Clé déjà vue : on ne refait rien, on renvoie la réponse enregistrée.
    const saved = db.prepare('SELECT order_id, status_code, response_body FROM idempotency_keys WHERE key = ?').get(key);
    if (saved) {
      if (saved.order_id !== orderId) {
        throw unprocessable(
          `Cette Idempotency-Key a déjà servi pour la commande ${saved.order_id}. Utilisez une nouvelle clé pour un nouveau paiement.`,
        );
      }
      return sendJson(reply, saved.status_code, saved.response_body);
    }

    // 4. Première fois avec cette clé.
    const order = db.prepare('SELECT id, status, total_cents FROM orders WHERE id = ?').get(orderId);
    if (!order) throw notFound(`La commande ${orderId} n'existe pas.`);
    if (order.status === 'paid') throw conflict(`La commande ${orderId} est déjà payée.`);

    // Débit, paiement, statut de la commande et clé : tout est enregistré ensemble, ou rien.
    const json = transaction(db, () => {
      bank.debit(order.total_cents);
      const createdAt = new Date().toISOString();
      const { lastInsertRowid } = db.prepare(
        "INSERT INTO payments (order_id, amount_cents, currency, status, idempotency_key, created_at) VALUES (?, ?, 'EUR', 'succeeded', ?, ?)",
      ).run(orderId, order.total_cents, key, createdAt);
      db.prepare("UPDATE orders SET status = 'paid' WHERE id = ?").run(orderId);

      const body = JSON.stringify(toPayment({
        id: Number(lastInsertRowid),
        order_id: orderId,
        amount_cents: order.total_cents,
        currency: 'EUR',
        status: 'succeeded',
        created_at: createdAt,
      }));
      db.prepare('INSERT INTO idempotency_keys (key, order_id, status_code, response_body, created_at) VALUES (?, ?, 201, ?, ?)')
        .run(key, orderId, body, createdAt);
      return body;
    });

    return sendJson(reply, 201, json);
  });
}
