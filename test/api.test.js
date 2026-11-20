// Tests automatiques : `npm test`
// Chaque test vérifie le résultat métier, pas seulement le code HTTP.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { buildApp } from '../src/app.js';
import { bank } from '../src/bank.js';
import { openDb } from '../src/db.js';
import { seedDatabase } from '../src/seed.js';

// Base en mémoire, recréée pour chaque groupe de tests : les tests ne touchent pas data/miamzy.db.
function setup(options = {}) {
  const db = openDb(':memory:');
  seedDatabase(db, { restaurants: 3, users: 20, orders: 300 });
  const app = buildApp({ db, rateLimit: { max: 10_000, windowMs: 60_000 }, ...options });
  return { db, app };
}

// Espionne les requêtes SQL : nombre de requêtes et nombre de lignes lues.
function spyOnDb(db) {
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

const ERROR_KEYS = ['detail', 'status', 'title', 'type'];
function assertProblem(res, status) {
  assert.equal(res.statusCode, status);
  assert.match(res.headers['content-type'], /application\/problem\+json/);
  const body = res.json();
  for (const k of ERROR_KEYS) assert.ok(k in body, `champ "${k}" absent de l'erreur`);
  assert.equal(body.status, status);
  assert.ok(body.detail.length > 10, 'le message doit expliquer quoi corriger');
  return body;
}

async function createOrder(app, body = { userId: 1, items: [{ dishId: 1, quantity: 2 }] }) {
  const res = await app.inject({ method: 'POST', url: '/v1/restaurants/1/orders', payload: body });
  assert.equal(res.statusCode, 201, res.body);
  return res.json();
}

describe('Paiement idempotent', () => {
  let app, db;
  before(() => ({ app, db } = setup()));
  after(() => app.close());

  test('le même paiement envoyé 3 fois avec la même clé ne débite qu\'une fois et renvoie 3 réponses identiques', async () => {
    const order = await createOrder(app);
    const debitsBefore = bank.debitCount;

    const responses = [];
    for (let i = 0; i < 3; i++) {
      responses.push(await app.inject({
        method: 'POST',
        url: `/v1/orders/${order.id}/payments`,
        headers: { 'idempotency-key': 'test-cle-identique-1' },
      }));
    }

    for (const res of responses) assert.equal(res.statusCode, 201);
    assert.equal(responses[1].body, responses[0].body);
    assert.equal(responses[2].body, responses[0].body);
    assert.equal(responses[0].json().amountCents, order.totalCents);

    const { n } = db.prepare('SELECT COUNT(*) AS n FROM payments WHERE order_id = ?').get(order.id);
    assert.equal(n, 1, 'un seul paiement en base');
    assert.equal(bank.debitCount - debitsBefore, 1, 'la banque n\'est débitée qu\'une fois');
  });

  test('une clé différente crée bien un nouveau paiement', async () => {
    const a = await createOrder(app);
    const b = await createOrder(app);
    const pa = await app.inject({ method: 'POST', url: `/v1/orders/${a.id}/payments`, headers: { 'idempotency-key': 'test-cle-a-0001' } });
    const pb = await app.inject({ method: 'POST', url: `/v1/orders/${b.id}/payments`, headers: { 'idempotency-key': 'test-cle-b-0001' } });
    assert.equal(pa.statusCode, 201);
    assert.equal(pb.statusCode, 201);
    assert.notEqual(pa.json().id, pb.json().id);
  });

  test('un paiement sans clé est refusé avec un message clair, et rien n\'est payé', async () => {
    const order = await createOrder(app);
    const res = await app.inject({ method: 'POST', url: `/v1/orders/${order.id}/payments` });
    const body = assertProblem(res, 400);
    assert.match(body.detail, /Idempotency-Key/);
    const { n } = db.prepare('SELECT COUNT(*) AS n FROM payments WHERE order_id = ?').get(order.id);
    assert.equal(n, 0);
  });
});

describe('Liste plafonnée', () => {
  let app, db;
  before(() => ({ app, db } = setup()));
  after(() => app.close());

  test('sans paramètre : une page de 20, et la page suivante continue après', async () => {
    const res = await app.inject({ url: '/v1/orders' });
    assert.equal(res.statusCode, 200);
    const page1 = res.json();
    assert.equal(page1.data.length, 20);
    assert.equal(page1.pagination.nextCursor, page1.data[19].id);

    const page2 = (await app.inject({ url: `/v1/orders?cursor=${page1.pagination.nextCursor}` })).json();
    assert.equal(page2.data.length, 20);
    assert.ok(page2.data[0].id > page1.data[19].id, 'pas de doublon entre deux pages');
  });

  test('demander 100 000 éléments est refusé, et la base ne lit rien', async () => {
    const spy = spyOnDb(db);
    const res = await app.inject({ url: '/v1/orders?limit=100000' });
    spy.restore();
    const body = assertProblem(res, 400);
    assert.match(body.detail, /entre 1 et 100/);
    assert.equal(spy.rowsRead, 0);
  });

  test('avec le maximum (100), la base ne lit que la page demandée', async () => {
    const spy = spyOnDb(db);
    const res = await app.inject({ url: '/v1/orders?limit=100' });
    spy.restore();
    assert.equal(res.json().data.length, 100);
    assert.ok(spy.rowsRead <= 101, `la base a lu ${spy.rowsRead} lignes pour une page de 100`);
  });
});

describe('Profil sans fuite', () => {
  let app, db;
  before(() => ({ app, db } = setup()));
  after(() => app.close());

  test('la table contient e-mail, téléphone et mot de passe haché, mais le profil n\'en renvoie aucun', async () => {
    const row = db.prepare('SELECT email, phone, password_hash FROM users WHERE id = 1').get();
    assert.ok(row.email && row.phone && row.password_hash.startsWith('scrypt$'));

    const res = await app.inject({ url: '/v1/users/1' });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(Object.keys(res.json()).sort(), ['city', 'createdAt', 'firstName', 'id', 'lastName']);
    assert.ok(!res.body.includes(row.email));
    assert.ok(!res.body.includes(row.phone));
    assert.ok(!res.body.includes(row.password_hash));
  });

  test('une commande ne renvoie pas non plus l\'utilisateur complet', async () => {
    const res = await app.inject({ url: '/v1/orders/1' });
    assert.deepEqual(Object.keys(res.json().user).sort(), ['firstName', 'id']);
    assert.ok(!/email|phone|password/i.test(res.body));
  });
});

describe('Erreurs', () => {
  let app;
  before(() => ({ app } = setup()));
  after(() => app.close());

  test('une commande qui n\'existe pas : 404 au format commun', async () => {
    const body = assertProblem(await app.inject({ url: '/v1/orders/999999' }), 404);
    assert.match(body.detail, /999999/);
  });

  test('panier vide : 422 qui dit quoi corriger', async () => {
    const res = await app.inject({ method: 'POST', url: '/v1/restaurants/1/orders', payload: { userId: 1, items: [] } });
    const body = assertProblem(res, 422);
    assert.equal(body.errors[0].field, 'items');
  });

  test('JSON illisible : 400, jamais 500', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/restaurants/1/orders',
      headers: { 'content-type': 'application/json' },
      payload: '{"userId": 1, "items": [',
    });
    const body = assertProblem(res, 400);
    assert.equal(body.type, 'invalid-json');
  });

  test('toutes les erreurs ont exactement la même forme', async () => {
    const shapes = await Promise.all([
      app.inject({ url: '/v1/orders/999999' }),
      app.inject({ url: '/v1/orders/abc' }),
      app.inject({ url: '/v1/route-inconnue' }),
      app.inject({ method: 'POST', url: '/v1/restaurants/1/orders', payload: { userId: 1, items: [] } }),
    ]).then((list) => list.map((r) => Object.keys(r.json()).filter((k) => k !== 'errors').sort()));
    for (const s of shapes) assert.deepEqual(s, ERROR_KEYS);
  });
});

describe('Rate limit', () => {
  let app, db;
  before(() => ({ app, db } = setup({ rateLimit: { max: 5, windowMs: 60_000 } })));
  after(() => app.close());

  test('au-delà de la limite : 429 avec Retry-After, sans toucher la base, et un autre client passe', async () => {
    const asA = { 'x-api-key': 'client-a' };
    for (let i = 0; i < 5; i++) assert.equal((await app.inject({ url: '/v1/orders/1', headers: asA })).statusCode, 200);

    const spy = spyOnDb(db);
    const refused = await app.inject({ url: '/v1/orders/1', headers: asA });
    spy.restore();
    assertProblem(refused, 429);
    assert.ok(Number(refused.headers['retry-after']) > 0);
    assert.equal(spy.queries, 0, 'une requête refusée ne doit pas toucher la base');

    const other = await app.inject({ url: '/v1/orders/1', headers: { 'x-api-key': 'client-b' } });
    assert.equal(other.statusCode, 200);
  });
});

describe('Code promo (étape 7)', () => {
  let app;
  before(() => ({ app } = setup()));
  after(() => app.close());

  const items = [{ dishId: 1, quantity: 2 }, { dishId: 2, quantity: 1 }];

  test('avec BIENVENUE10, le total baisse de 10 % une seule fois', async () => {
    const without = await createOrder(app, { userId: 1, items });
    const withCode = await createOrder(app, { userId: 1, items, promoCode: 'BIENVENUE10' });
    assert.equal(withCode.subtotalCents, without.totalCents);
    assert.equal(withCode.discountCents, Math.round(without.totalCents * 0.1));
    assert.equal(withCode.totalCents, without.totalCents - withCode.discountCents);
  });

  test('sans code, la commande est identique à avant (mêmes champs, même total)', async () => {
    const order = await createOrder(app, { userId: 1, items });
    for (const k of ['id', 'status', 'restaurant', 'user', 'items', 'totalCents', 'currency', 'createdAt']) assert.ok(k in order);
    assert.equal(order.discountCents, 0);
    assert.equal(order.totalCents, order.subtotalCents);
  });

  test('un code expiré est refusé (422), pas ignoré en silence', async () => {
    const res = await app.inject({ method: 'POST', url: '/v1/restaurants/1/orders', payload: { userId: 1, items, promoCode: 'ETE2026' } });
    assertProblem(res, 422);
  });
});

describe('Position du livreur (bonus)', () => {
  let app;
  before(() => ({ app } = setup({ courierRateLimit: { max: 5, windowMs: 10_000 } })));
  after(() => app.close());

  test('un livreur qui envoie trop reçoit des 429, un autre livreur n\'est pas gêné', async () => {
    const send = (id) => app.inject({ method: 'PUT', url: `/v1/couriers/${id}/position`, payload: { lat: 47.21, lng: -1.55 } });
    const codes = [];
    for (let i = 0; i < 50; i++) codes.push((await send(1)).statusCode);
    assert.equal(codes.filter((c) => c === 200).length, 5);
    assert.equal(codes.filter((c) => c === 429).length, 45);

    assert.equal((await send(2)).statusCode, 200);
    const read = await app.inject({ url: '/v1/couriers/2/position' });
    assert.equal(read.json().lat, 47.21);
  });
});
