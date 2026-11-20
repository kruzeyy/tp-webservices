import { badRequest, notFound, tooManyRequests } from '../errors.js';
import { parseId } from '../validation.js';

const toPosition = (row) => ({
  courierId: row.courier_id,
  lat: row.lat,
  lng: row.lng,
  updatedAt: row.updated_at,
});

// Bonus (étape 9) : position du livreur.
// PUT = on remplace la dernière position connue. On ne garde pas l'historique :
// le client n'a besoin que de la position actuelle, et 1 position / 5 s = 17 000 lignes par livreur et par jour.
export default async function couriersRoutes(app, { limiter }) {
  const { db } = app;

  app.put('/v1/couriers/:courierId/position', {
    // Limite par livreur, contrôlée avant de lire le corps et avant la base.
    // Un téléphone qui bugue ne consomme que son propre quota.
    onRequest: async (req, reply) => {
      const courierId = parseId(req.params.courierId, 'courierId');
      const r = limiter.hit(`courier:${courierId}`);
      reply.header('RateLimit-Limit', r.limit);
      reply.header('RateLimit-Remaining', r.remaining);
      if (!r.allowed) {
        reply.header('Retry-After', r.retryAfterSec);
        throw tooManyRequests(`Le livreur ${courierId} envoie trop de positions (${r.limit} maximum toutes les 10 secondes). Réessayez dans ${r.retryAfterSec} s.`);
      }
    },
  }, async (req) => {
    const courierId = parseId(req.params.courierId, 'courierId');
    const { lat, lng } = req.body ?? {};
    const errors = [];
    if (typeof lat !== 'number' || lat < -90 || lat > 90) errors.push({ field: 'lat', message: 'nombre entre -90 et 90' });
    if (typeof lng !== 'number' || lng < -180 || lng > 180) errors.push({ field: 'lng', message: 'nombre entre -180 et 180' });
    if (errors.length) throw badRequest('Position invalide : envoyez { "lat": 47.21, "lng": -1.55 }.', errors);

    const courier = db.prepare('SELECT id FROM couriers WHERE id = ?').get(courierId);
    if (!courier) throw notFound(`Le livreur ${courierId} n'existe pas.`);

    const updatedAt = new Date().toISOString();
    db.prepare(`
      INSERT INTO courier_positions (courier_id, lat, lng, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT (courier_id) DO UPDATE SET lat = excluded.lat, lng = excluded.lng, updated_at = excluded.updated_at
    `).run(courierId, lat, lng, updatedAt);

    return { courierId, lat, lng, updatedAt };
  });

  app.get('/v1/couriers/:courierId/position', async (req) => {
    const courierId = parseId(req.params.courierId, 'courierId');
    const row = db.prepare('SELECT courier_id, lat, lng, updated_at FROM courier_positions WHERE courier_id = ?').get(courierId);
    if (!row) throw notFound(`Aucune position connue pour le livreur ${courierId}.`);
    return toPosition(row);
  });
}
