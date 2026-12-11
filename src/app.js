import Fastify from 'fastify';
import { createAuth } from './auth.js';
import { errorHandler, forbidden, notFoundHandler, tooManyRequests, unauthorized } from './errors.js';
import { createLoginGuard } from './loginGuard.js';
import { createRateLimiter } from './rateLimit.js';
import adminRoutes from './routes/admin.js';
import authRoutes from './routes/auth.js';
import couriersRoutes from './routes/couriers.js';
import ordersRoutes from './routes/orders.js';
import paymentsRoutes from './routes/payments.js';
import oauthRoutes from './routes/oauth.js';
import restaurantsRoutes from './routes/restaurants.js';
import usersRoutes from './routes/users.js';

export function buildApp({
  db,
  jwtSecret,
  accessTtlSec = 900,
  rateLimit = { max: 100, windowMs: 60_000 },
  courierRateLimit = { max: 5, windowMs: 10_000 },
  loginGuard: loginGuardOptions = {},
  logger = false,
}) {
  if (typeof jwtSecret !== 'string' || jwtSecret.length < 32) {
    throw new Error('buildApp : jwtSecret de 32 caractères minimum obligatoire.');
  }

  const app = Fastify({ logger, bodyLimit: 100 * 1024 });
  const auth = createAuth({ secret: jwtSecret, accessTtlSec });
  const limiter = createRateLimiter(rateLimit);
  const courierLimiter = createRateLimiter(courierRateLimit);
  const loginGuard = createLoginGuard(loginGuardOptions);
  app.decorate('db', db);
  app.decorate('auth', auth);
  app.decorate('loginGuard', loginGuard);
  app.decorateRequest('identity', null);
  app.addHook('onClose', async () => { limiter.stop(); courierLimiter.stop(); loginGuard.stop(); });

  // Bloc 2, étape 5 : refus par défaut. Chaque route DOIT déclarer sa règle d'accès dans config.access :
  //   'public'                                -> ouverte à tous (inscription, connexion, recherche)
  //   { roles: ['client', ...], scope? }       -> jeton obligatoire, et rôle dans la liste
  // Une route sans règle fait planter le démarrage : un oubli se voit tout de suite, au lieu d'ouvrir une faille.
  app.addHook('onRoute', (route) => {
    const access = route.config?.access;
    const valid = access === 'public' || (Array.isArray(access?.roles) && access.roles.length > 0);
    if (!valid) throw new Error(`Route ${route.method} ${route.url} sans règle d'accès (config.access). Refus par défaut.`);
  });

  // Tout se passe dans onRequest : avant la lecture du corps et avant toute requête en base.
  app.addHook('onRequest', async (req, reply) => {
    // 1. Qui es-tu ? On vérifie la signature du jeton s'il y en a un (aucun accès à la base).
    let tokenError = null;
    if (req.headers.authorization !== undefined) {
      try {
        req.identity = auth.verifyAuthorizationHeader(req.headers.authorization);
      } catch (err) {
        tokenError = err;
      }
    }

    // 2. Compteur d'entrée (TP 1, étape 6). On compte par compte vérifié, sinon par adresse IP.
    // L'ancien en-tête X-Api-Key n'est plus utilisé : il n'était pas vérifié, un attaquant pouvait en changer
    // à chaque requête pour ne jamais être limité.
    const config = req.routeOptions.config ?? {};
    if (config.rateLimit !== 'courier') {
      const client = req.identity ? `${req.identity.kind}:${req.identity.id}` : `ip:${req.ip}`;
      const r = limiter.hit(client);
      reply.header('RateLimit-Limit', r.limit);
      reply.header('RateLimit-Remaining', r.remaining);
      if (!r.allowed) {
        reply.header('Retry-After', r.retryAfterSec);
        throw tooManyRequests(`Limite de ${r.limit} requêtes par minute atteinte. Réessayez dans ${r.retryAfterSec} secondes.`);
      }
    }

    // Route inconnue : le gestionnaire 404 répond.
    if (req.is404) return;
    const { access } = config;
    if (access === 'public') return;

    if (tokenError) throw unauthorized(tokenError.message);
    if (!req.identity) {
      throw unauthorized('Authentification requise : envoyez l\'en-tête Authorization: Bearer <jeton>, obtenu avec POST /v1/auth/login.');
    }

    // Un jeton partenaire ou délégué peut être révoqué : on vérifie qu'il est toujours actif.
    if (req.identity.kind === 'partner') {
      const row = db.prepare('SELECT revoked_at FROM partner_tokens WHERE id = ?').get(req.identity.id);
      if (!row || row.revoked_at) throw unauthorized('Ce jeton partenaire a été révoqué.');
    }
    if (req.identity.kind === 'delegated') {
      const row = db.prepare('SELECT revoked_at FROM oauth_grants WHERE id = ?').get(req.identity.id);
      if (!row || row.revoked_at) throw unauthorized('L\'accès de cette application a été révoqué par l\'utilisateur.');
    }

    // 3. As-tu le droit ? Le rôle doit être dans la liste de la route.
    if (!access?.roles?.includes(req.identity.role)) {
      throw forbidden(`Cette action n'est pas permise pour le rôle "${req.identity.role}".`);
    }
    // Pour un jeton à droits limités (partenaire, application) : il doit aussi porter le droit (scope) de la route.
    if (req.identity.scopes && !(access.scope && req.identity.scopes.includes(access.scope))) {
      throw forbidden(`Ce jeton n'a pas le droit "${access.scope ?? 'requis'}".`);
    }
  });

  // Bonus OAuth : le formulaire de l'écran d'autorisation est envoyé en application/x-www-form-urlencoded.
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (req, body, done) => {
    done(null, Object.fromEntries(new URLSearchParams(body)));
  });

  app.setErrorHandler(errorHandler);
  app.setNotFoundHandler(notFoundHandler);

  app.register(authRoutes);
  app.register(ordersRoutes);
  app.register(paymentsRoutes);
  app.register(usersRoutes);
  app.register(restaurantsRoutes);
  app.register(adminRoutes);
  app.register(oauthRoutes);
  app.register(couriersRoutes, { limiter: courierLimiter });

  return app;
}
