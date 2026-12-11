import { transaction } from '../db.js';
import { conflict, notFound, unprocessable } from '../errors.js';
import { toOrder, toOrderSummary } from '../serializers.js';
import { checkCreateOrder, parseCursor, parseId, parseLimit, requireObject } from '../validation.js';

export const ORDER_STATUSES = ['pending', 'paid', 'delivered'];

// La base ne lit que la page demandée : WHERE id > curseur + LIMIT.
// On demande limit + 1 lignes pour savoir s'il existe une page suivante.
// Bloc 2 : une requête par rôle, toutes écrites à l'avance. L'identité (?) vient du jeton, jamais de l'URL.
const COLUMNS = 'id, restaurant_id, user_id, status, total_cents, created_at';
export const LIST_ORDERS_SQL = `SELECT ${COLUMNS} FROM orders WHERE id > ? ORDER BY id LIMIT ?`;
export const LIST_OWN_ORDERS_SQL = {
  client: `SELECT ${COLUMNS} FROM orders WHERE user_id = ? AND id > ? ORDER BY id LIMIT ?`,
  courier: `SELECT ${COLUMNS} FROM orders WHERE courier_id = ? AND id > ? ORDER BY id LIMIT ?`,
};

export function paginate(rows, limit, map) {
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  return { data: page.map(map), pagination: { limit, nextCursor: hasMore ? page[page.length - 1].id : null } };
}

export function loadOrder(db, orderId) {
  const row = db.prepare(`
    SELECT o.id, o.status, o.total_cents, o.subtotal_cents, o.discount_cents, o.promo_code, o.created_at, o.courier_id,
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

// Bloc 2, étape 4 : qui peut voir cette commande ? Le client qui l'a passée, le livreur affecté, l'admin.
export function canSeeOrder(identity, order) {
  if (identity.role === 'admin') return true;
  if (identity.role === 'app') return order.user.id === identity.userId; // bonus : application autorisée par ce client
  if (identity.role === 'client') return order.user.id === identity.id;
  if (identity.role === 'courier') return order.courierId === identity.id;
  return false;
}

// 404 et pas 403 quand la commande est à quelqu'un d'autre : on ne confirme même pas qu'elle existe.
// Le message est exactement le même que pour une commande inexistante.
const orderNotFound = (orderId) => notFound(`La commande ${orderId} n'existe pas.`);

export default async function ordersRoutes(app) {
  const { db } = app;
  // Lecture : aussi pour une application que le client a autorisée (bonus), avec le droit orders:read.
  const readers = { access: { roles: ['client', 'courier', 'admin', 'app'], scope: 'orders:read' } };

  // Besoin 1 : lister SES commandes (client : les siennes, livreur : celles qu'il livre, admin : toutes)
  app.get('/v1/orders', { config: readers }, async (req) => {
    const limit = parseLimit(req.query.limit);
    const cursor = parseCursor(req.query.cursor);
    const { role, id } = req.identity;

    let rows;
    if (role === 'admin') rows = db.prepare(LIST_ORDERS_SQL).all(cursor, limit + 1);
    else if (role === 'app') rows = db.prepare(LIST_OWN_ORDERS_SQL.client).all(req.identity.userId, cursor, limit + 1);
    else rows = db.prepare(LIST_OWN_ORDERS_SQL[role]).all(id, cursor, limit + 1);
    return paginate(rows, limit, toOrderSummary);
  });

  // Besoin 2 : consulter une commande
  app.get('/v1/orders/:orderId', { config: readers }, async (req) => {
    const orderId = parseId(req.params.orderId, 'orderId');
    const order = loadOrder(db, orderId);
    if (!order || !canSeeOrder(req.identity, order)) throw orderNotFound(orderId);
    return order;
  });

  // Bloc 2, étapes 5 et 7 : un livreur passe une commande qu'il livre à "delivered". Un client : 403 (règle de la route).
  app.patch('/v1/orders/:orderId', { config: { access: { roles: ['courier'] } } }, async (req) => {
    const orderId = parseId(req.params.orderId, 'orderId');
    requireObject(req.body, '{ "status": "delivered" }');
    const { status } = req.body; // seul champ lu : tout le reste est ignoré

    if (!ORDER_STATUSES.includes(status)) {
      throw unprocessable(`Statut inconnu : "${status}". Valeurs possibles : ${ORDER_STATUSES.join(', ')}.`, [
        { field: 'status', message: `une des valeurs : ${ORDER_STATUSES.join(', ')}` },
      ]);
    }
    if (status !== 'delivered') {
      throw unprocessable('Un livreur peut seulement passer une commande à "delivered".', [
        { field: 'status', message: 'seule valeur permise ici : delivered' },
      ]);
    }

    const order = db.prepare('SELECT id, status FROM orders WHERE id = ? AND courier_id = ?').get(orderId, req.identity.id);
    if (!order) throw orderNotFound(orderId);
    if (order.status !== 'paid') {
      throw conflict(`La commande ${orderId} est "${order.status}" : seule une commande payée peut être livrée.`);
    }
    db.prepare("UPDATE orders SET status = 'delivered' WHERE id = ?").run(orderId);
    return loadOrder(db, orderId);
  });

  // Besoin 3 : créer une commande dans un restaurant. Réservé aux clients, pour eux-mêmes.
  app.post('/v1/restaurants/:restaurantId/orders', { config: { access: { roles: ['client'] } } }, async (req, reply) => {
    const restaurantId = parseId(req.params.restaurantId, 'restaurantId');
    const { items, promoCode: rawPromoCode } = checkCreateOrder(req.body);
    const userId = req.identity.id; // l'identité vient du jeton, un "userId" envoyé dans le corps est ignoré

    if (items.length === 0) {
      throw unprocessable('Le panier est vide : ajoutez au moins un plat dans "items".', [
        { field: 'items', message: 'au moins un plat, ex. [{ "dishId": 1, "quantity": 2 }]' },
      ]);
    }
    if (items.length > 50) {
      throw unprocessable('Une commande contient au maximum 50 lignes.', [{ field: 'items', message: '50 lignes maximum' }]);
    }

    const restaurant = db.prepare('SELECT id FROM restaurants WHERE id = ?').get(restaurantId);
    if (!restaurant) throw notFound(`Le restaurant ${restaurantId} n'existe pas.`);

    // Les prix viennent de la base, jamais du client.
    const dishIds = [...new Set(items.map((it) => it.dishId))];
    const placeholders = dishIds.map(() => '?').join(', '); // uniquement des "?", les valeurs passent à part
    const dishes = db.prepare(
      `SELECT id, price_cents FROM dishes WHERE restaurant_id = ? AND id IN (${placeholders})`,
    ).all(restaurantId, ...dishIds);
    const priceById = new Map(dishes.map((d) => [d.id, d.price_cents]));

    const unknown = dishIds.filter((id) => !priceById.has(id));
    if (unknown.length) {
      throw unprocessable(`Ces plats n'existent pas dans le restaurant ${restaurantId} : ${unknown.join(', ')}.`,
        unknown.map((id) => ({ field: 'items', message: `plat ${id} inconnu dans ce restaurant` })));
    }

    const subtotalCents = items.reduce((sum, it) => sum + priceById.get(it.dishId) * it.quantity, 0);
    const createdAt = new Date().toISOString();

    // Étape 7 : code promo facultatif. Absent = exactement le comportement d'avant.
    // Un code inconnu ou expiré est refusé (et pas ignoré en silence) : le client doit savoir qu'il n'a pas de remise.
    let discountCents = 0;
    let promoCode = null;
    if (rawPromoCode !== null) {
      promoCode = rawPromoCode.trim().toUpperCase();
      const promo = db.prepare('SELECT code, percent_off, expires_at FROM promo_codes WHERE code = ?').get(promoCode);
      if (!promo || (promo.expires_at && promo.expires_at < createdAt)) {
        throw unprocessable(`Le code promo "${rawPromoCode}" n'existe pas ou a expiré. Retirez-le ou utilisez un autre code.`, [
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
      ).run(userId, restaurantId, totalCents, subtotalCents, discountCents, promoCode, createdAt);
      const insertItem = db.prepare(
        'INSERT INTO order_items (order_id, dish_id, quantity, unit_price_cents) VALUES (?, ?, ?, ?)',
      );
      for (const it of items) insertItem.run(lastInsertRowid, it.dishId, it.quantity, priceById.get(it.dishId));
      return Number(lastInsertRowid);
    });

    reply.code(201).header('Location', `/v1/orders/${orderId}`);
    return loadOrder(db, orderId);
  });
}
