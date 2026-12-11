import { PARTNER_TTL_SEC } from '../auth.js';
import { notFound, unprocessable } from '../errors.js';
import { toOrderSummary } from '../serializers.js';
import { checkText, parseCursor, parseId, parseLimit, requireObject } from '../validation.js';
import { LIST_ORDERS_SQL, paginate } from './orders.js';

const PARTNER_SCOPES = ['orders:read'];

// Bloc 2, étapes 5 et 10 : routes réservées à l'admin. La règle est dans la route, pas dans le front.
export default async function adminRoutes(app) {
  const { db, auth } = app;
  const adminOnly = { access: { roles: ['admin'] } };

  // Toutes les commandes de tous les clients.
  app.get('/v1/admin/orders', { config: adminOnly }, async (req) => {
    const limit = parseLimit(req.query.limit);
    const cursor = parseCursor(req.query.cursor);
    return paginate(db.prepare(LIST_ORDERS_SQL).all(cursor, limit + 1), limit, toOrderSummary);
  });

  // Émettre un jeton partenaire limité : un droit (orders:read), un restaurant, 30 jours.
  app.post('/v1/admin/partner-tokens', { config: adminOnly }, async (req, reply) => {
    requireObject(req.body, '{ "partnerName": "StatResto", "restaurantId": 3 }');
    const { partnerName, restaurantId, scope = 'orders:read' } = req.body;
    const errors = [];
    const nameError = checkText(partnerName, 'partnerName', { max: 80 });
    if (nameError) errors.push(nameError);
    if (!Number.isInteger(restaurantId) || restaurantId < 1) errors.push({ field: 'restaurantId', message: 'entier positif' });
    if (!PARTNER_SCOPES.includes(scope)) errors.push({ field: 'scope', message: `valeurs possibles : ${PARTNER_SCOPES.join(', ')}` });
    if (errors.length) throw unprocessable('Demande de jeton partenaire invalide.', errors);
    if (!db.prepare('SELECT 1 FROM restaurants WHERE id = ?').get(restaurantId)) {
      throw unprocessable(`Le restaurant ${restaurantId} n'existe pas.`, [{ field: 'restaurantId', message: 'restaurant inconnu' }]);
    }

    const createdAt = new Date();
    const expiresAt = new Date(createdAt.getTime() + PARTNER_TTL_SEC * 1000);
    const { lastInsertRowid } = db.prepare(
      'INSERT INTO partner_tokens (partner_name, restaurant_id, scope, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
    ).run(partnerName.trim(), restaurantId, scope, createdAt.toISOString(), expiresAt.toISOString());
    const id = Number(lastInsertRowid);

    reply.code(201).header('Location', `/v1/admin/partner-tokens/${id}`);
    // Le jeton n'est montré qu'une fois : on ne le garde pas en base, seulement son numéro.
    return {
      id, partnerName: partnerName.trim(), restaurantId, scope, expiresAt: expiresAt.toISOString(),
      token: auth.signPartnerToken({ id, restaurantId, scope }),
    };
  });

  // Retirer l'accès à UN partenaire, sans toucher aux autres ni changer la clé de signature.
  app.delete('/v1/admin/partner-tokens/:tokenId', { config: adminOnly }, async (req, reply) => {
    const tokenId = parseId(req.params.tokenId, 'tokenId');
    const { changes } = db.prepare('UPDATE partner_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
      .run(new Date().toISOString(), tokenId);
    if (changes === 0 && !db.prepare('SELECT 1 FROM partner_tokens WHERE id = ?').get(tokenId)) {
      throw notFound(`Le jeton partenaire ${tokenId} n'existe pas.`);
    }
    return reply.code(204).send();
  });
}
