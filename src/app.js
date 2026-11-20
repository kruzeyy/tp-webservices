import Fastify from 'fastify';
import { errorHandler, notFoundHandler, tooManyRequests } from './errors.js';
import { createRateLimiter } from './rateLimit.js';
import couriersRoutes from './routes/couriers.js';
import ordersRoutes from './routes/orders.js';
import paymentsRoutes from './routes/payments.js';
import usersRoutes from './routes/users.js';

export function buildApp({
  db,
  rateLimit = { max: 100, windowMs: 60_000 },
  courierRateLimit = { max: 5, windowMs: 10_000 },
  logger = false,
}) {
  const app = Fastify({ logger, bodyLimit: 100 * 1024 });
  app.decorate('db', db);

  // Compteur à l'entrée : hook onRequest = avant la lecture du corps et avant toute requête en base.
  // Client compté par sa clé d'API (en-tête X-Api-Key) s'il en envoie une, sinon par son adresse IP.
  const limiter = createRateLimiter(rateLimit);
  const courierLimiter = createRateLimiter(courierRateLimit);
  app.addHook('onClose', async () => { limiter.stop(); courierLimiter.stop(); });
  app.addHook('onRequest', async (req, reply) => {
    // L'envoi de position a son propre compteur, par livreur (voir routes/couriers.js).
    if (req.method === 'PUT' && req.url.startsWith('/v1/couriers/')) return;
    const apiKey = req.headers['x-api-key'];
    const client = apiKey ? `key:${apiKey}` : `ip:${req.ip}`;
    const r = limiter.hit(client);
    reply.header('RateLimit-Limit', r.limit);
    reply.header('RateLimit-Remaining', r.remaining);
    if (!r.allowed) {
      reply.header('Retry-After', r.retryAfterSec);
      throw tooManyRequests(`Limite de ${r.limit} requêtes par minute atteinte. Réessayez dans ${r.retryAfterSec} secondes.`);
    }
  });

  app.setErrorHandler(errorHandler);
  app.setNotFoundHandler(notFoundHandler);

  app.register(ordersRoutes);
  app.register(paymentsRoutes);
  app.register(usersRoutes);
  app.register(couriersRoutes, { limiter: courierLimiter });

  return app;
}
