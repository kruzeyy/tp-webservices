import { forbidden, notFound, unprocessable } from '../errors.js';
import { toPartnerOrder } from '../serializers.js';
import { parseCursor, parseId, parseLimit } from '../validation.js';
import { paginate } from './orders.js';

// Bloc 2, étape 8 : recherche par nom, sans injection.
// La requête est écrite à l'avance avec des "?". Le texte cherché voyage à part, comme une valeur :
// il ne peut jamais changer la structure de la requête.
export const SEARCH_RESTAURANTS_SQL =
  "SELECT id, name, city FROM restaurants WHERE name LIKE ? ESCAPE '\\' ORDER BY name, id LIMIT ?";

// % et _ sont des jokers pour LIKE : on les échappe pour qu'ils soient cherchés tels quels.
const escapeLike = (text) => text.replace(/[\\%_]/g, (c) => `\\${c}`);

const RESTAURANT_ORDERS_SQL =
  'SELECT id, restaurant_id, status, total_cents, created_at FROM orders WHERE restaurant_id = ? AND id > ? ORDER BY id LIMIT ?';

export default async function restaurantsRoutes(app) {
  const { db } = app;

  // Ouverte à tous : on cherche un restaurant avant même d'avoir un compte.
  app.get('/v1/restaurants', { config: { access: 'public' } }, async (req) => {
    const limit = parseLimit(req.query.limit);
    const q = req.query.q ?? '';
    if (typeof q !== 'string' || q.length > 50) {
      throw unprocessable('q doit être un texte de 50 caractères au plus.', [{ field: 'q', message: '50 caractères au plus' }]);
    }
    const rows = db.prepare(SEARCH_RESTAURANTS_SQL).all(`%${escapeLike(q)}%`, limit);
    return { data: rows.map((r) => ({ id: r.id, name: r.name, city: r.city })) };
  });

  // Bloc 2, étape 10 : commandes d'un restaurant, en lecture seule.
  // Admin, ou partenaire dont le jeton porte le droit orders:read POUR CE restaurant.
  app.get('/v1/restaurants/:restaurantId/orders', {
    config: { access: { roles: ['admin', 'partner'], scope: 'orders:read' } },
  }, async (req) => {
    const restaurantId = parseId(req.params.restaurantId, 'restaurantId');
    if (req.identity.kind === 'partner' && req.identity.restaurantId !== restaurantId) {
      throw forbidden(`Ce jeton ne donne accès qu'aux commandes du restaurant ${req.identity.restaurantId}.`);
    }
    if (!db.prepare('SELECT 1 FROM restaurants WHERE id = ?').get(restaurantId)) {
      throw notFound(`Le restaurant ${restaurantId} n'existe pas.`);
    }
    const limit = parseLimit(req.query.limit);
    const cursor = parseCursor(req.query.cursor);
    const rows = db.prepare(RESTAURANT_ORDERS_SQL).all(restaurantId, cursor, limit + 1);
    return paginate(rows, limit, toPartnerOrder);
  });
}
