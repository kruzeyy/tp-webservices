// Bonus, étape 12 : le client donne lui-même son accord à une application partenaire.
// OAuth 2 simplifié, parcours « Authorization Code » :
//   1. L'application renvoie le client vers GET /v1/oauth/authorize (page de Miamzy).
//   2. Le client se connecte CHEZ MIAMZY (l'application ne voit jamais son mot de passe) et clique Refuser ou Autoriser.
//   3. Miamzy renvoie vers l'adresse de retour enregistrée, avec un code à usage unique (60 s).
//   4. L'application échange ce code, de serveur à serveur et avec son secret, contre un jeton limité :
//      un seul client, un seul droit (orders:read), 1 heure.
//   5. Le client peut révoquer cet accord : le jeton est refusé dès la requête suivante.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { ApiError, badRequest, notFound } from '../errors.js';
import { parseId } from '../validation.js';
import { checkCredentials } from './auth.js';

const CODE_TTL_MS = 60_000;
const SCOPE_LABELS = { 'orders:read': 'Lire vos commandes (restaurant, montant, date, statut)' };

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const oauthError = (status, type, detail) => new ApiError(status, type, 'Erreur OAuth', detail);

// Tout texte affiché dans la page est échappé : rien de ce qui vient de l'URL ne devient du HTML (pas de XSS).
const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

function withParams(uri, params) {
  const url = new URL(uri);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') url.searchParams.set(k, v);
  return url.toString();
}

// Vérifie l'application et sa demande. Tant que l'adresse de retour n'est pas validée, on NE redirige PAS :
// sinon n'importe qui pourrait se servir de Miamzy pour envoyer les clients (et leurs codes) chez lui.
function checkAuthorizeRequest(db, params) {
  const client = db.prepare('SELECT id, name, redirect_uri, scopes FROM oauth_clients WHERE id = ?').get(String(params.client_id ?? ''));
  if (!client) throw badRequest('Application inconnue (client_id).');
  if (params.redirect_uri !== client.redirect_uri) throw badRequest('Adresse de retour (redirect_uri) non enregistrée pour cette application.');
  if (params.response_type !== 'code') throw badRequest('response_type doit valoir "code".');
  const scopes = String(params.scope ?? '').split(' ').filter(Boolean);
  const allowed = client.scopes.split(' ');
  if (scopes.length === 0 || !scopes.every((s) => allowed.includes(s) && SCOPE_LABELS[s])) {
    throw badRequest(`Droits (scope) demandés invalides. Droits possibles pour cette application : ${allowed.join(', ')}.`);
  }
  return { client, scope: scopes.join(' '), state: String(params.state ?? '') };
}

function page({ client, scope, state, error }) {
  const items = scope.split(' ').map((s) => `<li>${escapeHtml(SCOPE_LABELS[s])}</li>`).join('');
  const hidden = { client_id: client.id, redirect_uri: client.redirect_uri, response_type: 'code', scope, state };
  return `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Miamzy — Autoriser ${escapeHtml(client.name)}</title>
<style>
  body { font-family: -apple-system, system-ui, sans-serif; background: #f6f4ef; color: #1d1d1b; margin: 0; }
  main { max-width: 420px; margin: 48px auto; background: #fff; border-radius: 12px; padding: 28px 32px; box-shadow: 0 2px 12px rgba(0,0,0,.08); }
  .brand { font-weight: 700; color: #d9480f; letter-spacing: .02em; }
  h1 { font-size: 1.25rem; line-height: 1.35; margin: 12px 0 8px; }
  ul { padding-left: 1.2rem; margin: 8px 0 20px; } li { margin: 4px 0; }
  .note { font-size: .85rem; color: #5f5f5a; }
  label { display: block; font-size: .9rem; margin: 12px 0 4px; }
  input { width: 100%; box-sizing: border-box; padding: 9px 10px; border: 1px solid #c9c6bd; border-radius: 6px; font-size: 1rem; }
  .actions { display: flex; gap: 12px; margin-top: 22px; }
  button { flex: 1; padding: 10px; border-radius: 6px; font-size: 1rem; cursor: pointer; border: 1px solid #c9c6bd; background: #fff; }
  button[value=allow] { background: #d9480f; border-color: #d9480f; color: #fff; font-weight: 600; }
  .error { background: #fdecea; color: #8a1c12; padding: 8px 10px; border-radius: 6px; font-size: .9rem; }
</style></head>
<body><main>
  <div class="brand">Miamzy</div>
  <h1>L'application <strong>${escapeHtml(client.name)}</strong> souhaite :</h1>
  <ul>${items}</ul>
  <p class="note">Elle ne pourra ni commander, ni payer, ni voir votre mot de passe. Vous pourrez retirer cet accès à tout moment.</p>
  ${error ? `<p class="error">${escapeHtml(error)}</p>` : ''}
  <form method="post" action="/v1/oauth/authorize">
    ${Object.entries(hidden).map(([k, v]) => `<input type="hidden" name="${k}" value="${escapeHtml(v)}">`).join('\n    ')}
    <label for="email">E-mail Miamzy</label><input id="email" name="email" type="email" autocomplete="username">
    <label for="password">Mot de passe Miamzy</label><input id="password" name="password" type="password" autocomplete="current-password">
    <div class="actions">
      <button type="submit" name="decision" value="deny">Refuser</button>
      <button type="submit" name="decision" value="allow">Autoriser</button>
    </div>
  </form>
</main></body></html>`;
}

function sendPage(reply, status, html) {
  // La page ne peut pas être affichée dans un cadre d'un autre site (contre le détournement de clic).
  return reply.code(status)
    .header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'")
    .header('X-Frame-Options', 'DENY')
    .header('Cache-Control', 'no-store')
    .type('text/html; charset=utf-8')
    .send(html);
}

export default async function oauthRoutes(app) {
  const { db, auth } = app;

  // 1. La page d'accord. Publique : c'est elle qui demande au client de se connecter.
  app.get('/v1/oauth/authorize', { config: { access: 'public' } }, async (req, reply) => {
    return sendPage(reply, 200, page(checkAuthorizeRequest(db, req.query)));
  });

  // 2. Refuser ou Autoriser.
  app.post('/v1/oauth/authorize', { config: { access: 'public' } }, async (req, reply) => {
    const body = req.body ?? {};
    const request = checkAuthorizeRequest(db, body);
    const { client, scope, state } = request;

    if (body.decision === 'deny') {
      return reply.redirect(withParams(client.redirect_uri, { error: 'access_denied', state }), 302);
    }
    if (body.decision !== 'allow') throw badRequest('decision doit valoir "allow" ou "deny".');

    let user;
    try {
      // Même vérification et même protection contre la force brute que POST /v1/auth/login.
      user = checkCredentials(app, req, String(body.email ?? ''), String(body.password ?? ''), reply);
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      return sendPage(reply, err.status, page({ ...request, error: err.message }));
    }
    if (user.role !== 'client') {
      return sendPage(reply, 403, page({ ...request, error: 'Seul un compte client peut autoriser une application à lire ses commandes.' }));
    }

    const now = new Date();
    const { lastInsertRowid: grantId } = db.prepare(
      'INSERT INTO oauth_grants (user_id, client_id, scope, created_at) VALUES (?, ?, ?, ?)',
    ).run(user.id, client.id, scope, now.toISOString());

    // Le code est aléatoire (256 bits) et rangé haché : une fuite de la base ne donne pas de codes utilisables.
    const code = randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO oauth_codes (code_hash, grant_id, client_id, redirect_uri, expires_at) VALUES (?, ?, ?, ?, ?)')
      .run(sha256(code), grantId, client.id, client.redirect_uri, new Date(now.getTime() + CODE_TTL_MS).toISOString());
    req.log.info({ event: 'oauth_grant', userId: user.id, clientId: client.id, scope }, 'Accès accordé à une application');

    return reply.redirect(withParams(client.redirect_uri, { code, state }), 302);
  });

  // 3. Échange du code contre un jeton : de serveur à serveur, avec le secret de l'application.
  app.post('/v1/oauth/token', { config: { access: 'public' } }, async (req) => {
    const body = req.body ?? {};
    if (body.grant_type !== 'authorization_code') throw oauthError(400, 'unsupported_grant_type', 'grant_type doit valoir "authorization_code".');

    const client = db.prepare('SELECT id, redirect_uri, secret_hash FROM oauth_clients WHERE id = ?').get(String(body.client_id ?? ''));
    const given = Buffer.from(sha256(String(body.client_secret ?? '')), 'hex');
    if (!client || !timingSafeEqual(given, Buffer.from(client.secret_hash, 'hex'))) {
      throw oauthError(401, 'invalid_client', 'Application inconnue ou secret incorrect.');
    }

    const row = db.prepare(`
      SELECT c.code_hash, c.grant_id, c.client_id, c.redirect_uri, c.expires_at, c.used_at, g.user_id, g.scope, g.revoked_at
        FROM oauth_codes c JOIN oauth_grants g ON g.id = c.grant_id
       WHERE c.code_hash = ?`).get(sha256(String(body.code ?? '')));
    if (!row || row.client_id !== client.id || row.redirect_uri !== body.redirect_uri) {
      throw oauthError(400, 'invalid_grant', 'Code inconnu, ou délivré à une autre application.');
    }
    if (row.used_at) {
      // Un code rejoué : quelqu'un l'a sans doute intercepté. On coupe l'accord par prudence.
      db.prepare('UPDATE oauth_grants SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(new Date().toISOString(), row.grant_id);
      throw oauthError(400, 'invalid_grant', 'Ce code a déjà été utilisé. L\'accès correspondant a été révoqué par sécurité.');
    }
    if (row.expires_at < new Date().toISOString() || row.revoked_at) throw oauthError(400, 'invalid_grant', 'Code expiré.');

    db.prepare('UPDATE oauth_codes SET used_at = ? WHERE code_hash = ?').run(new Date().toISOString(), row.code_hash);
    const accessToken = auth.signDelegatedToken({ grantId: row.grant_id, userId: row.user_id, clientId: client.id, scope: row.scope });
    return { access_token: accessToken, token_type: 'Bearer', expires_in: 3600, scope: row.scope };
  });

  // 4. Le client voit les applications qu'il a autorisées…
  app.get('/v1/authorizations', { config: { access: { roles: ['client'] } } }, async (req) => {
    const rows = db.prepare(`
      SELECT g.id, g.client_id, c.name, g.scope, g.created_at
        FROM oauth_grants g JOIN oauth_clients c ON c.id = g.client_id
       WHERE g.user_id = ? AND g.revoked_at IS NULL ORDER BY g.id`).all(req.identity.id);
    return { data: rows.map((r) => ({ id: r.id, clientId: r.client_id, clientName: r.name, scope: r.scope, createdAt: r.created_at })) };
  });

  // 5. …et retire son accord. Seulement les siens : celui d'un autre client répond 404.
  app.delete('/v1/authorizations/:grantId', { config: { access: { roles: ['client'] } } }, async (req, reply) => {
    const grantId = parseId(req.params.grantId, 'grantId');
    const { changes } = db.prepare('UPDATE oauth_grants SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL')
      .run(new Date().toISOString(), grantId, req.identity.id);
    if (changes === 0) throw notFound(`L'autorisation ${grantId} n'existe pas.`);
    return reply.code(204).send();
  });
}
