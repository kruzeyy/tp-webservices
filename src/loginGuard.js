// Bloc 2, étape 6 : on ne laisse jamais essayer à l'infini.
// Deux compteurs d'échecs :
// - par compte (e-mail) : contre la force brute sur un compte. 5 échecs -> compte bloqué 15 minutes.
// - par adresse IP : contre le password spraying (un mot de passe courant essayé sur des milliers de comptes).
// Blocage temporaire et non définitif : sinon n'importe qui pourrait verrouiller le compte de quelqu'un d'autre pour toujours.
// Comme le compteur général, il est en mémoire : avec plusieurs serveurs, il faudrait le ranger dans Redis.

export function createLoginGuard({
  maxFailuresPerAccount = 5,
  maxFailuresPerIp = 20,
  lockMs = 15 * 60_000,
  now = Date.now,
} = {}) {
  const accounts = new Map();
  const ips = new Map();

  const timer = setInterval(() => {
    const t = now();
    for (const map of [accounts, ips]) {
      for (const [key, e] of map) if (e.windowEnd <= t && e.lockedUntil <= t) map.delete(key);
    }
  }, lockMs);
  timer.unref();

  function entry(map, key) {
    const t = now();
    let e = map.get(key);
    if (!e || (e.windowEnd <= t && e.lockedUntil <= t)) {
      e = { failures: 0, windowEnd: t + lockMs, lockedUntil: 0 };
      map.set(key, e);
    }
    return e;
  }

  function lockOf(map, key) {
    const e = map.get(key);
    const t = now();
    return e && e.lockedUntil > t ? Math.ceil((e.lockedUntil - t) / 1000) : 0;
  }

  return {
    // Appelé AVANT de vérifier le mot de passe : pendant le blocage, même le bon mot de passe est refusé.
    check(email, ip) {
      const retryAfterSec = Math.max(lockOf(accounts, email), lockOf(ips, ip));
      return { locked: retryAfterSec > 0, retryAfterSec };
    },
    fail(email, ip) {
      for (const [map, key, max] of [[accounts, email, maxFailuresPerAccount], [ips, ip, maxFailuresPerIp]]) {
        const e = entry(map, key);
        e.failures += 1;
        if (e.failures >= max) e.lockedUntil = now() + lockMs;
      }
    },
    succeed(email) {
      accounts.delete(email);
    },
    stop() {
      clearInterval(timer);
    },
  };
}
