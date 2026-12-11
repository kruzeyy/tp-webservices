// Tests du TP 1 : `npm test`
// Chaque test vérifie le résultat métier, pas seulement le code HTTP.
// Bloc 2 : les mêmes résultats, mais avec un jeton (toutes les routes du TP 1 demandent maintenant une connexion).
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { bank } from '../src/bank.js';
import {
  ACCOUNTS, ERROR_KEYS, assertProblem, bearer, createOrder, loginAll, setup, spyOnDb,
} from './helpers.js';

describe('Paiement idempotent', () => {
  let app, db, t;
  before(async () => { ({ app, db } = setup()); t = await loginAll(app); });
  after(() => app.close());

  test('le même paiement envoyé 3 fois avec la même clé ne débite qu\'une fois et renvoie 3 réponses identiques', async () => {
    const order = await createOrder(app, t.lea);
    const debitsBefore = bank.debitCount;

    const responses = [];
    for (let i = 0; i < 3; i++) {
      responses.push(await app.inject({
        method: 'POST',
        url: `/v1/orders/${order.id}/payments`,
        headers: { ...bearer(t.lea), 'idempotency-key': 'test-cle-identique-1' },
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
    const a = await createOrder(app, t.lea);
    const b = await createOrder(app, t.lea);
    const pay = (id, key) => app.inject({ method: 'POST', url: `/v1/orders/${id}/payments`, headers: { ...bearer(t.lea), 'idempotency-key': key } });
    const pa = await pay(a.id, 'test-cle-a-0001');
    const pb = await pay(b.id, 'test-cle-b-0001');
    assert.equal(pa.statusCode, 201);
    assert.equal(pb.statusCode, 201);
    assert.notEqual(pa.json().id, pb.json().id);
  });

  test('un paiement sans clé est refusé avec un message clair, et rien n\'est payé', async () => {
    const order = await createOrder(app, t.lea);
    const res = await app.inject({ method: 'POST', url: `/v1/orders/${order.id}/payments`, headers: bearer(t.lea) });
    const body = assertProblem(res, 400);
    assert.match(body.detail, /Idempotency-Key/);
    const { n } = db.prepare('SELECT COUNT(*) AS n FROM payments WHERE order_id = ?').get(order.id);
    assert.equal(n, 0);
  });
});

describe('Liste plafonnée', () => {
  let app, db, t;
  before(async () => { ({ app, db } = setup()); t = await loginAll(app); });
  after(() => app.close());

  test('sans paramètre : une page de 20, et la page suivante continue après', async () => {
    const res = await app.inject({ url: '/v1/orders', headers: bearer(t.admin) });
    assert.equal(res.statusCode, 200);
    const page1 = res.json();
    assert.equal(page1.data.length, 20);
    assert.equal(page1.pagination.nextCursor, page1.data[19].id);

    const page2 = (await app.inject({ url: `/v1/orders?cursor=${page1.pagination.nextCursor}`, headers: bearer(t.admin) })).json();
    assert.equal(page2.data.length, 20);
    assert.ok(page2.data[0].id > page1.data[19].id, 'pas de doublon entre deux pages');
  });

  test('demander 100 000 éléments est refusé, et la base ne lit rien', async () => {
    const spy = spyOnDb(db);
    const res = await app.inject({ url: '/v1/orders?limit=100000', headers: bearer(t.admin) });
    spy.restore();
    const body = assertProblem(res, 400);
    assert.match(body.detail, /entre 1 et 100/);
    assert.equal(spy.rowsRead, 0);
  });

  test('avec le maximum (100), la base ne lit que la page demandée', async () => {
    const spy = spyOnDb(db);
    const res = await app.inject({ url: '/v1/orders?limit=100', headers: bearer(t.admin) });
    spy.restore();
    assert.equal(res.json().data.length, 100);
    assert.ok(spy.rowsRead <= 101, `la base a lu ${spy.rowsRead} lignes pour une page de 100`);
  });
});

describe('Profil sans fuite', () => {
  let app, db, t;
  before(async () => { ({ app, db } = setup()); t = await loginAll(app); });
  after(() => app.close());

  test('la table contient e-mail, téléphone et mot de passe haché, mais le profil n\'en renvoie aucun', async () => {
    const row = db.prepare('SELECT email, phone, password_hash FROM users WHERE id = ?').get(ACCOUNTS.lea.id);
    assert.ok(row.email && row.phone && row.password_hash.startsWith('scrypt$'));

    const res = await app.inject({ url: `/v1/users/${ACCOUNTS.lea.id}`, headers: bearer(t.lea) });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(Object.keys(res.json()).sort(), ['city', 'createdAt', 'firstName', 'id', 'lastName', 'role']);
    assert.ok(!res.body.includes(row.email));
    assert.ok(!res.body.includes(row.phone));
    assert.ok(!res.body.includes(row.password_hash));
  });

  test('une commande ne renvoie pas non plus l\'utilisateur complet', async () => {
    const res = await app.inject({ url: '/v1/orders/1', headers: bearer(t.admin) });
    assert.deepEqual(Object.keys(res.json().user).sort(), ['firstName', 'id']);
    assert.ok(!/email|phone|password/i.test(res.body));
  });
});

describe('Erreurs', () => {
  let app, t;
  before(async () => { ({ app } = setup()); t = await loginAll(app); });
  after(() => app.close());

  test('une commande qui n\'existe pas : 404 au format commun', async () => {
    const body = assertProblem(await app.inject({ url: '/v1/orders/999999', headers: bearer(t.lea) }), 404);
    assert.match(body.detail, /999999/);
  });

  test('panier vide : 422 qui dit quoi corriger', async () => {
    const res = await app.inject({ method: 'POST', url: '/v1/restaurants/1/orders', headers: bearer(t.lea), payload: { items: [] } });
    const body = assertProblem(res, 422);
    assert.equal(body.errors[0].field, 'items');
  });

  test('JSON illisible : 400, jamais 500', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/restaurants/1/orders',
      headers: { ...bearer(t.lea), 'content-type': 'application/json' },
      payload: '{"items": [',
    });
    const body = assertProblem(res, 400);
    assert.equal(body.type, 'invalid-json');
  });

  test('toutes les erreurs ont exactement la même forme (401 et 403 du bloc 2 compris)', async () => {
    const shapes = await Promise.all([
      app.inject({ url: '/v1/orders/999999', headers: bearer(t.lea) }),
      app.inject({ url: '/v1/orders/abc', headers: bearer(t.lea) }),
      app.inject({ url: '/v1/route-inconnue', headers: bearer(t.lea) }),
      app.inject({ method: 'POST', url: '/v1/restaurants/1/orders', headers: bearer(t.lea), payload: { items: [] } }),
      app.inject({ url: '/v1/orders' }),
      app.inject({ url: '/v1/admin/orders', headers: bearer(t.lea) }),
    ]).then((list) => list.map((r) => Object.keys(r.json()).filter((k) => k !== 'errors').sort()));
    for (const s of shapes) assert.deepEqual(s, ERROR_KEYS);
  });
});

describe('Rate limit', () => {
  let app, db, t;
  before(async () => {
    ({ app, db } = setup({ rateLimit: { max: 5, windowMs: 60_000 } }));
    // Connexions faites avec un compteur large, puis on remplace par une app limitée à 5 requêtes par compte.
    const big = setup();
    t = await loginAll(big.app);
    await big.app.close();
  });
  after(() => app.close());

  test('au-delà de la limite : 429 avec Retry-After, sans toucher la base, et un autre client passe', async () => {
    const asLea = bearer(t.lea);
    for (let i = 0; i < 5; i++) assert.equal((await app.inject({ url: '/v1/orders?limit=1', headers: asLea })).statusCode, 200);

    const spy = spyOnDb(db);
    const refused = await app.inject({ url: '/v1/orders?limit=1', headers: asLea });
    spy.restore();
    assertProblem(refused, 429);
    assert.ok(Number(refused.headers['retry-after']) > 0);
    assert.equal(spy.queries, 0, 'une requête refusée ne doit pas toucher la base');

    const other = await app.inject({ url: '/v1/orders?limit=1', headers: bearer(t.hugo) });
    assert.equal(other.statusCode, 200);
  });

  test('changer d\'en-tête X-Api-Key ne contourne plus la limite', async () => {
    const res = await app.inject({ url: '/v1/orders?limit=1', headers: { ...bearer(t.lea), 'x-api-key': 'cle-inventee-123' } });
    assert.equal(res.statusCode, 429);
  });
});

describe('Code promo (étape 7)', () => {
  let app, t;
  before(async () => { ({ app } = setup()); t = await loginAll(app); });
  after(() => app.close());

  const items = [{ dishId: 1, quantity: 2 }, { dishId: 2, quantity: 1 }];

  test('avec BIENVENUE10, le total baisse de 10 % une seule fois', async () => {
    const without = await createOrder(app, t.lea, { items });
    const withCode = await createOrder(app, t.lea, { items, promoCode: 'BIENVENUE10' });
    assert.equal(withCode.subtotalCents, without.totalCents);
    assert.equal(withCode.discountCents, Math.round(without.totalCents * 0.1));
    assert.equal(withCode.totalCents, without.totalCents - withCode.discountCents);
  });

  test('sans code, la commande est identique à avant (mêmes champs, même total)', async () => {
    const order = await createOrder(app, t.lea, { items });
    for (const k of ['id', 'status', 'restaurant', 'user', 'items', 'totalCents', 'currency', 'createdAt']) assert.ok(k in order);
    assert.equal(order.discountCents, 0);
    assert.equal(order.totalCents, order.subtotalCents);
  });

  test('un code expiré est refusé (422), pas ignoré en silence', async () => {
    const res = await app.inject({ method: 'POST', url: '/v1/restaurants/1/orders', headers: bearer(t.lea), payload: { items, promoCode: 'ETE2026' } });
    assertProblem(res, 422);
  });
});

describe('Position du livreur (bonus)', () => {
  let app, t;
  before(async () => { ({ app } = setup({ courierRateLimit: { max: 5, windowMs: 10_000 } })); t = await loginAll(app); });
  after(() => app.close());

  test('un livreur qui envoie trop reçoit des 429, un autre livreur n\'est pas gêné', async () => {
    // Livreur 1 = compte de Samir, livreur 2 = compte de Yanis.
    const send = (courierId, token) => app.inject({
      method: 'PUT', url: `/v1/couriers/${courierId}/position`, headers: bearer(token), payload: { lat: 47.21, lng: -1.55 },
    });
    const codes = [];
    for (let i = 0; i < 50; i++) codes.push((await send(1, t.samir)).statusCode);
    assert.equal(codes.filter((c) => c === 200).length, 5);
    assert.equal(codes.filter((c) => c === 429).length, 45);

    assert.equal((await send(2, t.yanis)).statusCode, 200);
    const read = await app.inject({ url: '/v1/couriers/2/position', headers: bearer(t.lea) });
    assert.equal(read.json().lat, 47.21);
  });
});
