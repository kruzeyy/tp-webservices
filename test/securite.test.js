// Bloc 2, étape 11 : chaque attaque du cours devient un test.
// Un test de sécurité vérifie un REFUS : le bon code d'erreur, et rien de modifié en base.
import assert from 'node:assert/strict';
import { Writable } from 'node:stream';
import { after, before, describe, test } from 'node:test';
import jwt from 'jsonwebtoken';
import { randomBytes } from 'node:crypto';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import {
  ACCOUNTS, OAUTH_CLIENT_SECRET, TEST_SECRET, assertProblem, bearer, createOrder, login, loginAll, setup,
} from './helpers.js';

const wrongPassword = () => randomBytes(8).toString('hex'); // un mauvais mot de passe, tiré au hasard
const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
const signOpts = { algorithm: 'HS256', issuer: 'miamzy-api', audience: 'miamzy-api' };

describe('Règle 1 : connecté ne veut pas dire autorisé (BOLA)', () => {
  let app, db, t;
  before(async () => { ({ app, db } = setup()); t = await loginAll(app); });
  after(() => app.close());

  test('Hugo ne voit que ses commandes dans la liste', async () => {
    const res = await app.inject({ url: '/v1/orders?limit=100', headers: bearer(t.hugo) });
    assert.equal(res.statusCode, 200);
    const { data } = res.json();
    assert.ok(data.length > 0);
    assert.ok(data.every((o) => o.userId === ACCOUNTS.hugo.id), 'une commande d\'un autre client est sortie');
  });

  test('Hugo demande la commande de Léa : 404, la même réponse qu\'une commande inexistante', async () => {
    const leaOrder = db.prepare('SELECT id FROM orders WHERE user_id = ? LIMIT 1').get(ACCOUNTS.lea.id);
    const res = await app.inject({ url: `/v1/orders/${leaOrder.id}`, headers: bearer(t.hugo) });
    const body = assertProblem(res, 404);
    assert.equal(body.detail, `La commande ${leaOrder.id} n'existe pas.`);
    assert.ok(!res.body.includes('items'), 'aucun détail de la commande ne doit sortir');
    // Léa, elle, la voit.
    assert.equal((await app.inject({ url: `/v1/orders/${leaOrder.id}`, headers: bearer(t.lea) })).statusCode, 200);
  });

  test('Hugo demande le profil de Léa : 404', async () => {
    assertProblem(await app.inject({ url: `/v1/users/${ACCOUNTS.lea.id}`, headers: bearer(t.hugo) }), 404);
  });

  test('Hugo paie la commande de Léa : refusé, et rien n\'est payé', async () => {
    const order = await createOrder(app, t.lea);
    const res = await app.inject({
      method: 'POST', url: `/v1/orders/${order.id}/payments`, headers: { ...bearer(t.hugo), 'idempotency-key': 'attaque-hugo-0001' },
    });
    assertProblem(res, 404);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM payments WHERE order_id = ?').get(order.id).n, 0);
    assert.equal(db.prepare('SELECT status FROM orders WHERE id = ?').get(order.id).status, 'pending');
  });
});

describe('Règle 2 : on ne laisse jamais essayer à l\'infini (authentification)', () => {
  let app, db, logs;
  before(() => {
    logs = [];
    const stream = new Writable({ write(chunk, _enc, cb) { logs.push(chunk.toString()); cb(); } });
    ({ app, db } = setup({ logger: { level: 'warn', stream } }));
  });
  after(() => app.close());

  test('5 échecs puis 429 avec Retry-After : même le bon mot de passe est refusé pendant le blocage', async () => {
    const tryLogin = (password) => app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: ACCOUNTS.lea.email, password } });
    for (let i = 1; i <= 5; i++) assertProblem(await tryLogin(`mauvais-mdp-${i}`), 401);

    const blocked = await tryLogin(ACCOUNTS.lea.password); // le BON mot de passe
    assertProblem(blocked, 429);
    assert.ok(Number(blocked.headers['retry-after']) > 0);
    assert.ok(!blocked.body.includes('accessToken'));

    // Un autre compte n'est pas bloqué.
    assert.equal((await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: ACCOUNTS.hugo.email, password: ACCOUNTS.hugo.password } })).statusCode, 200);
  });

  test('les échecs sont dans les journaux, sans le mot de passe tenté', () => {
    const failures = logs.filter((l) => l.includes('login_failed'));
    assert.equal(failures.length, 5);
    assert.ok(failures[0].includes(ACCOUNTS.lea.email));
    assert.ok(!logs.some((l) => l.includes('mauvais-mdp')), 'un mot de passe tenté est dans les journaux');
  });

  test('mauvais mot de passe ou compte inexistant : exactement la même réponse', async () => {
    const wrong = wrongPassword();
    const badPassword = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: ACCOUNTS.hugo.email, password: wrong } });
    const unknownEmail = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: 'personne@miamzy.test', password: wrong } });
    assert.equal(badPassword.statusCode, 401);
    assert.equal(unknownEmail.statusCode, 401);
    assert.equal(badPassword.body, unknownEmail.body);
  });

  test('inscription avec "role": "admin" : le compte est client, et aucun mot de passe lisible', async () => {
    const password = randomBytes(12).toString('hex');
    const res = await app.inject({
      method: 'POST', url: '/v1/auth/register',
      payload: { email: 'pirate@mail.fr', password, firstName: 'Pi', lastName: 'Rate', city: 'Nantes', phone: '06 11 22 33 44', role: 'admin' },
    });
    assert.equal(res.statusCode, 201, res.body);
    assert.equal(res.json().role, 'client');
    assert.ok(!/password|hash/i.test(res.body));
    const row = db.prepare('SELECT role, password_hash FROM users WHERE email = ?').get('pirate@mail.fr');
    assert.equal(row.role, 'client');
    assert.ok(row.password_hash.startsWith('scrypt$') && !row.password_hash.includes(password));
  });
});

describe('Règle 3 : un jeton se vérifie à chaque requête (JWT)', () => {
  let app, t;
  before(async () => { ({ app } = setup()); t = await loginAll(app); });
  after(() => app.close());

  test('le jeton émis dure 15 minutes au plus et ne contient rien de sensible', () => {
    const payload = jwt.decode(t.lea);
    assert.ok(payload.exp - payload.iat <= 900);
    assert.deepEqual(Object.keys(payload).sort(), ['aud', 'exp', 'iat', 'iss', 'role', 'sub', 'typ']);
  });

  test('sans jeton, les 5 routes du TP 1 répondent 401', async () => {
    const routes = [
      { url: '/v1/orders' },
      { url: '/v1/orders/1' },
      { method: 'POST', url: '/v1/restaurants/1/orders', payload: { items: [{ dishId: 1, quantity: 1 }] } },
      { method: 'POST', url: '/v1/orders/1/payments', headers: { 'idempotency-key': 'sans-jeton-001' } },
      { url: '/v1/users/1' },
    ];
    for (const r of routes) {
      const res = await app.inject(r);
      assertProblem(res, 401);
      assert.equal(res.headers['www-authenticate'], 'Bearer');
    }
  });

  test('jeton expiré : 401', async () => {
    const now = Math.floor(Date.now() / 1000);
    const expired = jwt.sign({ typ: 'access', role: 'client', iat: now - 1200, exp: now - 300 }, TEST_SECRET, { ...signOpts, subject: '1' });
    const body = assertProblem(await app.inject({ url: '/v1/orders', headers: bearer(expired) }), 401);
    assert.match(body.detail, /expiré/);
  });

  test('rôle changé à la main dans le jeton ("client" -> "admin") : 401', async () => {
    const [header, , signature] = t.lea.split('.');
    const payload = { ...jwt.decode(t.lea), role: 'admin' };
    const forged = `${header}.${b64url(payload)}.${signature}`;
    assertProblem(await app.inject({ url: '/v1/admin/orders', headers: bearer(forged) }), 401);
  });

  test('jeton sans signature (alg: none) : 401', async () => {
    const payload = { ...jwt.decode(t.lea), role: 'admin' };
    const unsigned = `${b64url({ alg: 'none', typ: 'JWT' })}.${b64url(payload)}.`;
    assertProblem(await app.inject({ url: '/v1/admin/orders', headers: bearer(unsigned) }), 401);
  });

  test('jeton signé avec une autre clé : 401', async () => {
    const forged = jwt.sign({ typ: 'access', role: 'admin' }, 'une-autre-cle-que-celle-du-serveur-0123456789', { ...signOpts, subject: '5', expiresIn: 600 });
    assertProblem(await app.inject({ url: '/v1/admin/orders', headers: bearer(forged) }), 401);
  });
});

describe('Règle 5 : une route sans règle est fermée (rôles)', () => {
  let app, db, t;
  before(async () => { ({ app, db } = setup()); t = await loginAll(app); });
  after(() => app.close());

  test('la route admin : 200 pour l\'admin, 403 pour un client, 401 sans jeton', async () => {
    const asAdmin = await app.inject({ url: '/v1/admin/orders?limit=100', headers: bearer(t.admin) });
    assert.equal(asAdmin.statusCode, 200);
    assert.ok(new Set(asAdmin.json().data.map((o) => o.userId)).size > 2, 'l\'admin voit les commandes de plusieurs clients');
    assertProblem(await app.inject({ url: '/v1/admin/orders', headers: bearer(t.lea) }), 403);
    assertProblem(await app.inject({ url: '/v1/admin/orders' }), 401);
  });

  test('un livreur passe SA commande à "delivered", un client ne peut pas', async () => {
    const order = db.prepare("SELECT id, user_id FROM orders WHERE courier_id = ? AND status = 'paid' LIMIT 1").get(ACCOUNTS.samir.id);
    const owner = Object.keys(ACCOUNTS).find((k) => ACCOUNTS[k].id === order.user_id);
    const clientToken = owner ? t[owner] : t.lea;

    const asClient = await app.inject({ method: 'PATCH', url: `/v1/orders/${order.id}`, headers: bearer(clientToken), payload: { status: 'delivered' } });
    assertProblem(asClient, 403);
    assert.equal(db.prepare('SELECT status FROM orders WHERE id = ?').get(order.id).status, 'paid');

    const otherCourier = await app.inject({ method: 'PATCH', url: `/v1/orders/${order.id}`, headers: bearer(t.yanis), payload: { status: 'delivered' } });
    assertProblem(otherCourier, 404);

    const asCourier = await app.inject({ method: 'PATCH', url: `/v1/orders/${order.id}`, headers: bearer(t.samir), payload: { status: 'delivered' } });
    assert.equal(asCourier.statusCode, 200, asCourier.body);
    assert.equal(db.prepare('SELECT status FROM orders WHERE id = ?').get(order.id).status, 'delivered');
  });

  test('refus par défaut : une route déclarée sans règle d\'accès empêche l\'API de démarrer', async () => {
    const { app: other } = setup();
    await assert.rejects(async () => {
      other.get('/v1/route-oubliee', async () => ({ secret: true }));
      await other.ready();
    }, /sans règle d'accès/);
    await other.close().catch(() => {});
  });
});

describe('Règle 6 : le formulaire aide, l\'API vérifie (validation)', () => {
  let app, db, t;
  before(async () => { ({ app, db } = setup()); t = await loginAll(app); });
  after(() => app.close());

  test('modifier son profil avec "role": "admin" : le rôle ne change pas', async () => {
    const res = await app.inject({
      method: 'PATCH', url: `/v1/users/${ACCOUNTS.lea.id}`, headers: bearer(t.lea),
      payload: { city: 'Brest', role: 'admin', email: 'vol@mail.fr', password_hash: 'x' },
    });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().city, 'Brest');
    const row = db.prepare('SELECT role, email FROM users WHERE id = ?').get(ACCOUNTS.lea.id);
    assert.equal(row.role, 'client');
    assert.equal(row.email, ACCOUNTS.lea.email);
  });

  test('quantité négative : 422, et aucune commande créée', async () => {
    const before = db.prepare('SELECT COUNT(*) AS n FROM orders').get().n;
    const res = await app.inject({ method: 'POST', url: '/v1/restaurants/1/orders', headers: bearer(t.lea), payload: { items: [{ dishId: 1, quantity: -2 }] } });
    assertProblem(res, 422);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, before);
  });

  test('le prix envoyé par le client est ignoré : le serveur le calcule depuis la base', async () => {
    const price = db.prepare('SELECT price_cents FROM dishes WHERE id = 1').get().price_cents;
    const order = await createOrder(app, t.lea, {
      items: [{ dishId: 1, quantity: 2, unitPriceCents: 1 }], totalCents: 1, priceCents: 1, status: 'paid', userId: ACCOUNTS.hugo.id,
    });
    assert.equal(order.totalCents, price * 2);
    assert.equal(order.status, 'pending');
    assert.equal(order.user.id, ACCOUNTS.lea.id, 'l\'identité vient du jeton, pas du corps');
  });

  test('un statut de commande qui n\'existe pas : 422', async () => {
    const order = db.prepare("SELECT id FROM orders WHERE courier_id = ? AND status = 'paid' LIMIT 1").get(ACCOUNTS.samir.id);
    const res = await app.inject({ method: 'PATCH', url: `/v1/orders/${order.id}`, headers: bearer(t.samir), payload: { status: 'volee' } });
    assertProblem(res, 422);
    assert.equal(db.prepare('SELECT status FROM orders WHERE id = ?').get(order.id).status, 'paid');
  });
});

describe('Règle 7 : une donnée n\'est jamais du code (injection)', () => {
  let app, db;
  before(() => ({ app, db } = setup()));
  after(() => app.close());

  const search = (q) => app.inject({ url: `/v1/restaurants?q=${encodeURIComponent(q)}` });

  test('?q=piz renvoie les pizzerias', async () => {
    const { data } = (await search('piz')).json();
    assert.ok(data.length > 0);
    assert.ok(data.every((r) => /piz/i.test(r.name)));
  });

  test('?q=\' OR \'1\'=\'1 renvoie 0 résultat, pas toute la table', async () => {
    const res = await search("' OR '1'='1");
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json().data, []);
  });

  test('les jokers et une tentative de DROP TABLE sont cherchés comme du texte', async () => {
    assert.deepEqual((await search('%')).json().data, []);
    assert.deepEqual((await search("'; DROP TABLE restaurants; --")).json().data, []);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM restaurants').get().n, 3);
  });
});

describe('Règle 4 : on délègue un accès limité (jeton partenaire)', () => {
  let app, db, t, partner;
  before(async () => {
    ({ app, db } = setup());
    t = await loginAll(app);
    const res = await app.inject({ method: 'POST', url: '/v1/admin/partner-tokens', headers: bearer(t.admin), payload: { partnerName: 'StatResto', restaurantId: 1 } });
    assert.equal(res.statusCode, 201, res.body);
    partner = res.json();
  });
  after(() => app.close());

  test('un client ne peut pas émettre de jeton partenaire', async () => {
    assertProblem(await app.inject({ method: 'POST', url: '/v1/admin/partner-tokens', headers: bearer(t.lea), payload: { partnerName: 'X', restaurantId: 1 } }), 403);
  });

  test('lire les commandes de SON restaurant : 200, sans identifiant client', async () => {
    const res = await app.inject({ url: '/v1/restaurants/1/orders', headers: bearer(partner.token) });
    assert.equal(res.statusCode, 200);
    const { data } = res.json();
    assert.ok(data.length > 0 && data.every((o) => o.restaurantId === 1));
    assert.ok(!res.body.includes('userId'));
  });

  test('créer, payer, ou lire ailleurs : 403, et rien n\'est créé', async () => {
    const before = db.prepare('SELECT COUNT(*) AS n FROM orders').get().n;
    assertProblem(await app.inject({ method: 'POST', url: '/v1/restaurants/1/orders', headers: bearer(partner.token), payload: { items: [{ dishId: 1, quantity: 1 }] } }), 403);
    assertProblem(await app.inject({ method: 'POST', url: '/v1/orders/1/payments', headers: { ...bearer(partner.token), 'idempotency-key': 'partenaire-0001' } }), 403);
    assertProblem(await app.inject({ url: '/v1/restaurants/2/orders', headers: bearer(partner.token) }), 403);
    assertProblem(await app.inject({ url: '/v1/orders', headers: bearer(partner.token) }), 403);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, before);
  });

  test('révoquer un partenaire coupe son jeton, sans toucher aux autres', async () => {
    const other = (await app.inject({ method: 'POST', url: '/v1/admin/partner-tokens', headers: bearer(t.admin), payload: { partnerName: 'Autre', restaurantId: 2 } })).json();
    const revoke = await app.inject({ method: 'DELETE', url: `/v1/admin/partner-tokens/${partner.id}`, headers: bearer(t.admin) });
    assert.equal(revoke.statusCode, 204);
    assertProblem(await app.inject({ url: '/v1/restaurants/1/orders', headers: bearer(partner.token) }), 401);
    assert.equal((await app.inject({ url: '/v1/restaurants/2/orders', headers: bearer(other.token) })).statusCode, 200);
  });
});

describe('Règle 8 : un secret dans le code n\'en est plus un', () => {
  test('l\'API refuse de démarrer sans clé de signature, ou avec une clé trop courte', () => {
    assert.throws(() => loadConfig({}), /JWT_SECRET/);
    assert.throws(() => loadConfig({ JWT_SECRET: 'secret' }), /JWT_SECRET/);
    assert.throws(() => buildApp({ db: null, jwtSecret: '123456' }), /32 caractères/);
  });

  test('un jeton ne peut pas durer plus de 15 minutes', () => {
    assert.throws(() => loadConfig({ JWT_SECRET: 'x'.repeat(40), TOKEN_TTL_SECONDS: '86400' }), /TOKEN_TTL_SECONDS/);
  });

  test('un vrai login fonctionne avec la clé fournie par l\'environnement des tests', async () => {
    const { app } = setup();
    assert.ok((await login(app, 'lea')).split('.').length === 3);
    await app.close();
  });
});

describe('Bonus (étape 12) : le client donne lui-même son accord à une application', () => {
  let app, db, t;
  before(async () => { ({ app, db } = setup()); t = await loginAll(app); });
  after(() => app.close());

  const REDIRECT = 'http://localhost:4000/callback';
  const query = (extra = {}) => new URLSearchParams({
    response_type: 'code', client_id: 'statresto', redirect_uri: REDIRECT, scope: 'orders:read', state: 'etat-123', ...extra,
  }).toString();
  const submit = (fields) => app.inject({
    method: 'POST', url: '/v1/oauth/authorize',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: query(fields),
  });
  const exchange = (code, secret = OAUTH_CLIENT_SECRET) => app.inject({
    method: 'POST', url: '/v1/oauth/token',
    payload: { grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: 'statresto', client_secret: secret },
  });
  async function authorizeAs(name) {
    const res = await submit({ email: ACCOUNTS[name].email, password: ACCOUNTS[name].password, decision: 'allow' });
    assert.equal(res.statusCode, 302, res.body);
    return new URL(res.headers.location).searchParams.get('code');
  }

  test('la page « StatResto souhaite lire vos commandes : Refuser / Autoriser »', async () => {
    const res = await app.inject({ url: `/v1/oauth/authorize?${query()}` });
    assert.equal(res.statusCode, 200);
    assert.match(res.headers['content-type'], /text\/html/);
    assert.match(res.body, /StatResto/);
    assert.match(res.body, /Lire vos commandes/);
    assert.match(res.body, />Refuser</);
    assert.match(res.body, />Autoriser</);
    assert.match(res.headers['content-security-policy'], /frame-ancestors 'none'/);
  });

  test('une adresse de retour non enregistrée est refusée, sans redirection', async () => {
    const res = await app.inject({ url: `/v1/oauth/authorize?${query({ redirect_uri: 'https://pirate.example/vol' })}` });
    assertProblem(res, 400);
    assert.equal(res.headers.location, undefined);
  });

  test('le texte de l\'URL est échappé dans la page (pas de XSS)', async () => {
    const res = await app.inject({ url: `/v1/oauth/authorize?${query({ state: '"><script>alert(1)</script>' })}` });
    assert.ok(!res.body.includes('<script>alert(1)</script>'));
    assert.ok(res.body.includes('&lt;script&gt;'));
  });

  test('Refuser renvoie vers l\'application avec error=access_denied, et aucun accord n\'est créé', async () => {
    const before = db.prepare('SELECT COUNT(*) AS n FROM oauth_grants').get().n;
    const res = await submit({ decision: 'deny' });
    assert.equal(res.statusCode, 302);
    const back = new URL(res.headers.location);
    assert.equal(back.origin + back.pathname, REDIRECT);
    assert.equal(back.searchParams.get('error'), 'access_denied');
    assert.equal(back.searchParams.get('state'), 'etat-123');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM oauth_grants').get().n, before);
  });

  test('Autoriser avec un mauvais mot de passe : 401, pas de code', async () => {
    const res = await submit({ email: ACCOUNTS.lea.email, password: wrongPassword(), decision: 'allow' });
    assert.equal(res.statusCode, 401);
    assert.equal(res.headers.location, undefined);
    assert.match(res.body, /Identifiants incorrects/);
  });

  test('Autoriser produit un jeton limité : les commandes de ce client, en lecture seule', async () => {
    const code = await authorizeAs('lea');
    assert.equal((await exchange(code, 'mauvais-secret')).statusCode, 401, 'le secret de l\'application est vérifié');

    const res = await exchange(code);
    assert.equal(res.statusCode, 200, res.body);
    const token = res.json().access_token;
    assert.equal(res.json().scope, 'orders:read');

    const list = await app.inject({ url: '/v1/orders?limit=100', headers: bearer(token) });
    assert.equal(list.statusCode, 200);
    assert.ok(list.json().data.length > 0 && list.json().data.every((o) => o.userId === ACCOUNTS.lea.id));

    const hugoOrder = db.prepare('SELECT id FROM orders WHERE user_id = ? LIMIT 1').get(ACCOUNTS.hugo.id);
    assertProblem(await app.inject({ url: `/v1/orders/${hugoOrder.id}`, headers: bearer(token) }), 404);
    assertProblem(await app.inject({ method: 'POST', url: '/v1/restaurants/1/orders', headers: bearer(token), payload: { items: [{ dishId: 1, quantity: 1 }] } }), 403);
    assertProblem(await app.inject({ url: `/v1/users/${ACCOUNTS.lea.id}`, headers: bearer(token) }), 403);
  });

  test('un code rejoué est refusé, et l\'accord est coupé par prudence', async () => {
    const code = await authorizeAs('hugo');
    const first = await exchange(code);
    assert.equal(first.statusCode, 200);
    assertProblem(await exchange(code), 400);
    assertProblem(await app.inject({ url: '/v1/orders', headers: bearer(first.json().access_token) }), 401);
  });

  test('le client révoque l\'accès : le jeton est ensuite refusé, et un autre client ne peut pas révoquer', async () => {
    const token = (await exchange(await authorizeAs('lea'))).json().access_token;
    const grants = (await app.inject({ url: '/v1/authorizations', headers: bearer(t.lea) })).json().data;
    const grant = grants[grants.length - 1];
    assert.equal(grant.clientName, 'StatResto');

    assertProblem(await app.inject({ method: 'DELETE', url: `/v1/authorizations/${grant.id}`, headers: bearer(t.hugo) }), 404);
    assert.equal((await app.inject({ url: '/v1/orders', headers: bearer(token) })).statusCode, 200);

    assert.equal((await app.inject({ method: 'DELETE', url: `/v1/authorizations/${grant.id}`, headers: bearer(t.lea) })).statusCode, 204);
    const after = await app.inject({ url: '/v1/orders', headers: bearer(token) });
    const body = assertProblem(after, 401);
    assert.match(body.detail, /révoqué/);
  });
});
