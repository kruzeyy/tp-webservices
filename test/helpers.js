// Outils communs aux tests. Aucun secret écrit ici : la clé de signature et le mot de passe admin
// sont tirés au hasard à chaque lancement des tests.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { buildApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { DEMO_ACCOUNTS, seedDatabase } from '../src/seed.js';

export const TEST_SECRET = randomBytes(32).toString('hex');
export const ADMIN_PASSWORD = randomBytes(12).toString('hex');
export const DEMO_PASSWORD = randomBytes(12).toString('hex');
export const OAUTH_CLIENT_SECRET = randomBytes(32).toString('hex');

// Comptes de démo : id 1 Léa (client), 2 Hugo (client), 3 Samir (livreur), 4 Yanis (livreur), 5 admin.
export const ACCOUNTS = Object.fromEntries(DEMO_ACCOUNTS.map((a, i) => [
  a.email.split('@')[0],
  { id: i + 1, email: a.email, password: a.role === 'admin' ? ADMIN_PASSWORD : DEMO_PASSWORD, role: a.role },
]));

// Base en mémoire, recréée pour chaque groupe de tests : les tests ne touchent pas data/miamzy.db.
export function setup(options = {}) {
  const db = openDb(':memory:');
  seedDatabase(db, { restaurants: 3, users: 20, orders: 300, adminPassword: ADMIN_PASSWORD, demoPassword: DEMO_PASSWORD, oauthClientSecret: OAUTH_CLIENT_SECRET });
  const app = buildApp({ db, jwtSecret: TEST_SECRET, rateLimit: { max: 10_000, windowMs: 60_000 }, ...options });
  return { db, app };
}

export const bearer = (token) => ({ authorization: `Bearer ${token}` });

export async function login(app, name) {
  const { email, password } = ACCOUNTS[name];
  const res = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email, password } });
  assert.equal(res.statusCode, 200, res.body);
  return res.json().accessToken;
}

export async function loginAll(app) {
  const tokens = {};
  for (const name of Object.keys(ACCOUNTS)) tokens[name] = await login(app, name);
  return tokens;
}

// Espionne les requêtes SQL : nombre de requêtes et nombre de lignes lues.
export function spyOnDb(db) {
  const spy = { queries: 0, rowsRead: 0 };
  const original = db.prepare.bind(db);
  db.prepare = (sql) => {
    spy.queries += 1;
    const stmt = original(sql);
    const all = stmt.all.bind(stmt);
    stmt.all = (...args) => {
      const rows = all(...args);
      spy.rowsRead += rows.length;
      return rows;
    };
    return stmt;
  };
  spy.restore = () => { db.prepare = original; };
  return spy;
}

export const ERROR_KEYS = ['detail', 'status', 'title', 'type'];
export function assertProblem(res, status) {
  assert.equal(res.statusCode, status, res.body);
  assert.match(res.headers['content-type'], /application\/problem\+json/);
  const body = res.json();
  for (const k of ERROR_KEYS) assert.ok(k in body, `champ "${k}" absent de l'erreur`);
  assert.equal(body.status, status);
  assert.ok(body.detail.length > 10, 'le message doit expliquer quoi corriger');
  return body;
}

export async function createOrder(app, token, body = { items: [{ dishId: 1, quantity: 2 }] }, restaurantId = 1) {
  const res = await app.inject({ method: 'POST', url: `/v1/restaurants/${restaurantId}/orders`, headers: bearer(token), payload: body });
  assert.equal(res.statusCode, 201, res.body);
  return res.json();
}
