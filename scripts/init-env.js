// Crée le fichier .env avec des secrets aléatoires, propres à chaque poste.
// Usage : npm run init-env
// Le fichier .env est ignoré par Git : les secrets ne quittent jamais la machine.
// Si .env existe déjà, seules les variables manquantes sont ajoutées (les valeurs existantes ne changent pas).
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';

const path = '.env';
const VARIABLES = [
  ['JWT_SECRET', 'Clé de signature des jetons : 64 caractères aléatoires.', () => randomBytes(48).toString('base64url')],
  ['ADMIN_PASSWORD', 'Mot de passe du compte admin@miamzy.test créé par npm run seed.', () => randomBytes(15).toString('base64url')],
  ['DEMO_PASSWORD', 'Mot de passe des comptes de démo lea, hugo, samir et yanis (@miamzy.test).', () => randomBytes(12).toString('base64url')],
  ['OAUTH_CLIENT_SECRET', 'Secret de l\'application partenaire de démo StatResto (bonus OAuth).', () => randomBytes(32).toString('base64url')],
  ['TOKEN_TTL_SECONDS', 'Durée de vie d\'un jeton d\'accès, en secondes (900 = 15 minutes, le maximum).', () => '900'],
  ['DB_PATH', 'Fichier de la base SQLite.', () => 'data/miamzy.db'],
];

const existing = existsSync(path) ? readFileSync(path, 'utf8') : null;
const missing = VARIABLES.filter(([name]) => !existing || !new RegExp(`^${name}=.+`, 'm').test(existing));
if (missing.length === 0) {
  console.log('.env est complet : rien n\'est modifié.');
  process.exit(0);
}

const lines = missing.map(([name, comment, value]) => `# ${comment}\n${name}=${value()}\n`).join('');
if (existing === null) {
  writeFileSync(path, `# Généré par npm run init-env. NE PAS COMMITER (ignoré par .gitignore).\n${lines}`, { mode: 0o600 });
  console.log('.env créé avec des secrets aléatoires.');
} else {
  appendFileSync(path, `${existing.endsWith('\n') ? '' : '\n'}${lines}`);
  console.log(`.env complété : ${missing.map(([n]) => n).join(', ')}.`);
}
