// Bloc 2, étape 9 : aucun secret dans le code.
// Les secrets sont lus dans les variables d'environnement, ou dans le fichier .env (ignoré par Git).
// Un nouveau membre du groupe lance `npm run init-env` : le script crée son propre .env avec des valeurs aléatoires.

export const MIN_SECRET_LENGTH = 32;
export const MAX_ACCESS_TTL_SEC = 15 * 60;

export function loadEnvFile(path = '.env') {
  try {
    process.loadEnvFile(path); // ne remplace pas une variable déjà définie dans l'environnement
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
}

export function loadConfig(env = process.env) {
  const jwtSecret = env.JWT_SECRET ?? '';
  if (jwtSecret.length < MIN_SECRET_LENGTH) {
    throw new Error(`JWT_SECRET absent ou trop court (${MIN_SECRET_LENGTH} caractères minimum). Lancez "npm run init-env".`);
  }

  const accessTtlSec = Number(env.TOKEN_TTL_SECONDS ?? MAX_ACCESS_TTL_SEC);
  if (!Number.isInteger(accessTtlSec) || accessTtlSec < 1 || accessTtlSec > MAX_ACCESS_TTL_SEC) {
    throw new Error(`TOKEN_TTL_SECONDS doit être un entier entre 1 et ${MAX_ACCESS_TTL_SEC} (15 minutes au plus).`);
  }

  return { jwtSecret, accessTtlSec, dbPath: env.DB_PATH ?? 'data/miamzy.db' };
}
