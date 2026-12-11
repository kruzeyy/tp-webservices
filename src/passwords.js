// Bloc 2, étape 1 : stockage des mots de passe.
// scrypt : fonction lente exprès (environ 20 ms par essai) et gourmande en mémoire, avec un sel aléatoire par compte.
// Elle fait partie des fonctions recommandées par l'OWASP avec Argon2 et bcrypt, et elle est intégrée à Node.
// Pas SHA-256 : il est fait pour être rapide, un attaquant en teste des milliards par seconde.
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const N = 16384; // coût : 2^14
const R = 8;
const P = 1;
const KEY_LENGTH = 32;

// Format stocké : scrypt$N$r$p$sel$empreinte. Les paramètres sont rangés avec l'empreinte,
// pour pouvoir augmenter le coût plus tard sans casser les anciens comptes.
export function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, KEY_LENGTH, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export function verifyPassword(password, stored) {
  const [algo, n, r, p, salt, hash] = String(stored).split('$');
  if (algo !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const actual = scryptSync(password, Buffer.from(salt, 'base64'), expected.length, {
    N: Number(n), r: Number(r), p: Number(p),
  });
  // Comparaison en temps constant : le temps de réponse ne révèle pas combien d'octets sont justes.
  return timingSafeEqual(actual, expected);
}

// Empreinte factice : quand l'e-mail n'existe pas, on fait quand même le calcul.
// Sinon la réponse serait plus rapide pour un compte inexistant, et l'attaquant saurait lesquels existent.
export const DUMMY_HASH = hashPassword(randomBytes(16).toString('hex'));
