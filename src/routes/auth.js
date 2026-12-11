// Bloc 2, étapes 1, 2 et 6 : inscription et connexion.
import { badRequest, conflict, tooManyRequests, unauthorized, unprocessable } from '../errors.js';
import { DUMMY_HASH, hashPassword, verifyPassword } from '../passwords.js';
import { toPublicUser } from '../serializers.js';
import { checkText, requireObject } from '../validation.js';

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const PHONE = /^\+?[0-9 .-]{8,20}$/;
const normalizeEmail = (email) => email.trim().toLowerCase();

// Vérifie e-mail + mot de passe, avec la protection contre la force brute (étape 6).
// Utilisée par POST /v1/auth/login et par l'écran d'autorisation OAuth (bonus) : une seule implémentation.
export function checkCredentials({ db, loginGuard }, req, rawEmail, password, reply) {
  const email = normalizeEmail(rawEmail);

  // 1. Compte ou adresse IP bloqués : on refuse AVANT de regarder le mot de passe.
  const lock = loginGuard.check(email, req.ip);
  if (lock.locked) {
    req.log.warn({ event: 'login_locked', email, ip: req.ip }, 'Connexion refusée : trop d\'échecs');
    reply.header('Retry-After', lock.retryAfterSec);
    throw tooManyRequests(`Trop de tentatives de connexion. Réessayez dans ${lock.retryAfterSec} secondes.`);
  }

  // 2. Même calcul que le compte existe ou non (DUMMY_HASH), même réponse : on ne révèle pas quels comptes existent.
  const user = db.prepare('SELECT id, first_name, last_name, city, role, created_at, password_hash FROM users WHERE email = ?').get(email);
  const passwordOk = verifyPassword(password, user?.password_hash ?? DUMMY_HASH);
  if (!user || !passwordOk) {
    loginGuard.fail(email, req.ip);
    // L'échec est noté dans les journaux, sans le mot de passe tenté.
    req.log.warn({ event: 'login_failed', email, ip: req.ip }, 'Échec de connexion');
    throw unauthorized('Identifiants incorrects.');
  }

  loginGuard.succeed(email);
  return user;
}

export default async function authRoutes(app) {
  const { db, auth } = app;

  // Inscription : le compte créé est TOUJOURS un client. Un champ "role" envoyé est ignoré.
  // Livreurs et admins ne se créent pas par l'API : seulement par un script lancé sur le serveur (seed).
  app.post('/v1/auth/register', { config: { access: 'public' } }, async (req, reply) => {
    const body = req.body;
    requireObject(body, '{ "email": "...", "password": "...", "firstName": "...", "lastName": "...", "city": "...", "phone": "..." }');

    // Liste blanche des champs acceptés, et valeurs permises pour chacun.
    const errors = [];
    if (typeof body.email !== 'string' || !EMAIL.test(body.email.trim())) errors.push({ field: 'email', message: 'adresse e-mail valide' });
    if (typeof body.password !== 'string' || body.password.length < 10 || body.password.length > 128) {
      errors.push({ field: 'password', message: 'de 10 à 128 caractères' });
    }
    for (const field of ['firstName', 'lastName', 'city']) {
      const e = checkText(body[field], field);
      if (e) errors.push(e);
    }
    if (typeof body.phone !== 'string' || !PHONE.test(body.phone)) errors.push({ field: 'phone', message: 'numéro de téléphone, ex. 06 12 34 56 78' });
    if (errors.length) throw unprocessable('Certains champs de l\'inscription sont invalides.', errors);

    const email = normalizeEmail(body.email);
    if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) {
      throw conflict('Un compte existe déjà avec cet e-mail. Connectez-vous avec POST /v1/auth/login.');
    }

    const { lastInsertRowid } = db.prepare(`
      INSERT INTO users (first_name, last_name, city, email, phone, password_hash, role, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'client', ?)`,
    ).run(body.firstName.trim(), body.lastName.trim(), body.city.trim(), email, body.phone.trim(), hashPassword(body.password), new Date().toISOString());

    const row = db.prepare('SELECT id, first_name, last_name, city, role, created_at FROM users WHERE id = ?').get(lastInsertRowid);
    reply.code(201).header('Location', `/v1/users/${row.id}`);
    return toPublicUser(row);
  });

  // Connexion : bons identifiants -> 200 et un jeton signé valable 15 minutes au plus.
  app.post('/v1/auth/login', { config: { access: 'public' } }, async (req, reply) => {
    const body = req.body;
    requireObject(body, '{ "email": "...", "password": "..." }');
    if (typeof body.email !== 'string' || typeof body.password !== 'string' || body.password.length > 128) {
      throw badRequest('Envoyez { "email": "...", "password": "..." }.');
    }
    const user = checkCredentials(app, req, body.email, body.password, reply);

    return {
      accessToken: auth.signAccessToken(user),
      tokenType: 'Bearer',
      expiresIn: auth.accessTtlSec,
      user: toPublicUser(user),
    };
  });
}
