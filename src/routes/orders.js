import { transaction } from '../db.js';
import { notFound, unprocessable } from '../errors.js';
import { toOrder, toOrderSummary } from '../serializers.js';
import { checkCreateOrderShape, parseCursor, parseId, parseLimit } from '../validation.js';

// La base ne lit que la page demandée : WHERE id > curseur + LIMIT.
// On demande limit + 1 lignes pour savoir s'il existe une page suivante.
export const LIST_ORDERS_SQL =
  'SELECT id, restaurant_id, user_id, status, total_cents, created_at FROM orders WHERE id > ? ORDER BY id LIMIT ?';

export function loadOrder(db, orderId) {
  const row = db.prepare(`
    SELECT o.id, o.status, o.total_cents, o.subtotal_cents, o.discount_cents, o.promo_code, o.created_at,
           r.id AS restaurant_id, r.name AS restaurant_name,
           u.id AS user_id, u.first_name AS user_first_name
      FROM orders o
      JOIN restaurants r ON r.id = o.restaurant_id
      JOIN users u ON u.id = o.user_id
     WHERE o.id = ?`).get(orderId);
  if (!row) return null;

  const items = db.prepare(`
    SELECT oi.dish_id, d.name, oi.quantity, oi.unit_price_cents
      FROM order_items oi
      JOIN dishes d ON d.id = oi.dish_id
     WHERE oi.order_id = ?
     ORDER BY oi.id`).all(orderId);

  return toOrder(row, items);
}

export default async function ordersRoutes(app) {
  const { db } = app;

  // Besoin 1 : lister les commandes
  app.get('/v1/orders', async (req) => {
    const limit = parseLimit(req.query.limit);
    const cursor = parseCursor(req.query.cursor);

    const rows = db.prepare(LIST_ORDERS_SQL).all(cursor, limit + 1);
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;

    return {
      data: page.map(toOrderSummary),
      pagination: { limit, nextCursor: hasMore ? page[page.length - 1].id : null },
    };
  });

  // Besoin 2 : consulter une commande
  app.get('/v1/orders/:orderId', async (req) => {
    const orderId = parseId(req.params.orderId, 'orderId');
    const order = loadOrder(db, orderId);
    if (!order) throw notFound(`La commande ${orderId} n'existe pas.`);
    return order;
  });

  // Besoin 3 : créer une commande dans un restaurant
  app.post('/v1/restaurants/:restaurantId/orders', async (req, reply) => {
    const restaurantId = parseId(req.params.restaurantId, 'restaurantId');
    const body = req.body;
    checkCreateOrderShape(body);

    if (body.items.length === 0) {
      throw unprocessable('Le panier est vide : ajoutez au moins un plat dans "items".', [
        { field: 'items', message: 'au moins un plat, ex. [{ "dishId": 1, "quantity": 2 }]' },
      ]);
    }
    if (body.items.length > 50) {
      throw unprocessable('Une commande contient au maximum 50 lignes.', [{ field: 'items', message: '50 lignes maximum' }]);
    }

    const restaurant = db.prepare('SELECT id FROM restaurants WHERE id = ?').get(restaurantId);
    if (!restaurant) throw notFound(`Le restaurant ${restaurantId} n'existe pas.`);

    const user = db.prepare('SELECT id FROM users WHERE id = ?').get(body.userId);
    if (!user) {
      throw unprocessable(`L'utilisateur ${body.userId} n'existe pas.`, [{ field: 'userId', message: 'utilisateur inconnu' }]);
    }

    // Les prix viennent de la base, jamais du client.
    const dishIds = [...new Set(body.items.map((it) => it.dishId))];
    const placeholders = dishIds.map(() => '?').join(', ');
    const dishes = db.prepare(
      `SELECT id, price_cents FROM dishes WHERE restaurant_id = ? AND id IN (${placeholders})`,
    ).all(restaurantId, ...dishIds);
    const priceById = new Map(dishes.map((d) => [d.id, d.price_cents]));

    const unknown = dishIds.filter((id) => !priceById.has(id));
    if (unknown.length) {
      throw unprocessable(`Ces plats n'existent pas dans le restaurant ${restaurantId} : ${unknown.join(', ')}.`,
        unknown.map((id) => ({ field: 'items', message: `plat ${id} inconnu dans ce restaurant` })));
    }

    const subtotalCents = body.items.reduce((sum, it) => sum + priceById.get(it.dishId) * it.quantity, 0);
    const createdAt = new Date().toISOString();

    // Étape 7 : code promo facultatif. Absent = exactement le comportement d'avant.
    // Un code inconnu ou expiré est refusé (et pas ignoré en silence) : le client doit savoir qu'il n'a pas de remise.
    let discountCents = 0;
    let promoCode = null;
    if (body.promoCode !== undefined && body.promoCode !== null) {
      promoCode = String(body.promoCode).trim().toUpperCase();
      const promo = db.prepare('SELECT code, percent_off, expires_at FROM promo_codes WHERE code = ?').get(promoCode);
      if (!promo || (promo.expires_at && promo.expires_at < createdAt)) {
        throw unprocessable(`Le code promo "${body.promoCode}" n'existe pas ou a expiré. Retirez-le ou utilisez un autre code.`, [
          { field: 'promoCode', message: 'code inconnu ou expiré' },
        ]);
      }
      // La remise est calculée une seule fois, ici, sur le sous-total.
      discountCents = Math.round((subtotalCents * promo.percent_off) / 100);
    }
    const totalCents = subtotalCents - discountCents;

    const orderId = transaction(db, () => {
      const { lastInsertRowid } = db.prepare(
        "INSERT INTO orders (user_id, restaurant_id, status, total_cents, subtotal_cents, discount_cents, promo_code, created_at) VALUES (?, ?, 'pending', ?, ?, ?, ?, ?)",
      ).run(body.userId, restaurantId, totalCents, subtotalCents, discountCents, promoCode, createdAt);
      const insertItem = db.prepare(
        'INSERT INTO order_items (order_id, dish_id, quantity, unit_price_cents) VALUES (?, ?, ?, ?)',
      );
      for (const it of body.items) insertItem.run(lastInsertRowid, it.dishId, it.quantity, priceById.get(it.dishId));
      return Number(lastInsertRowid);
    });

    reply.code(201).header('Location', `/v1/orders/${orderId}`);
    return loadOrder(db, orderId);
  });
}
