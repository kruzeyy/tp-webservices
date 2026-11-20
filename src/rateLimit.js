// Compteur à fenêtre fixe, en mémoire.
// Pour chaque clé (client) : nombre de requêtes dans la fenêtre en cours, et date de fin de la fenêtre.
// Limite : en mémoire = un compteur par serveur. Avec 3 serveurs, il faut un compteur partagé (Redis), voir DECISIONS.md.

export function createRateLimiter({ max, windowMs, now = Date.now }) {
  const counters = new Map();

  // Nettoyage des fenêtres expirées, pour que la Map ne grossisse pas indéfiniment.
  const timer = setInterval(() => {
    const t = now();
    for (const [key, c] of counters) if (c.resetAt <= t) counters.delete(key);
  }, windowMs);
  timer.unref();

  return {
    max,
    hit(key) {
      const t = now();
      let c = counters.get(key);
      if (!c || c.resetAt <= t) {
        c = { count: 0, resetAt: t + windowMs };
        counters.set(key, c);
      }
      c.count += 1;
      return {
        allowed: c.count <= max,
        limit: max,
        remaining: Math.max(0, max - c.count),
        retryAfterSec: Math.max(1, Math.ceil((c.resetAt - t) / 1000)),
      };
    },
    stop() {
      clearInterval(timer);
    },
  };
}
