// Bonus (étape 12) : une application partenaire de démonstration, « StatResto », qui n'est PAS Miamzy.
// Elle tourne sur son propre port (4000) et ne connaît ni le mot de passe ni la clé de signature de Miamzy :
// seulement son identifiant d'application et son secret (OAUTH_CLIENT_SECRET, lu dans .env).
// Usage : npm start (terminal 1), puis node scripts/partenaire-demo.js (terminal 2), puis http://localhost:4000
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';

try { process.loadEnvFile('.env'); } catch { /* variables déjà dans l'environnement */ }
const MIAMZY = process.env.MIAMZY_URL ?? 'http://localhost:3001';
const CLIENT_ID = 'statresto';
const CLIENT_SECRET = process.env.OAUTH_CLIENT_SECRET;
const REDIRECT_URI = 'http://localhost:4000/callback';
if (!CLIENT_SECRET) {
  console.error('OAUTH_CLIENT_SECRET absent : lancez npm run init-env puis npm run seed.');
  process.exit(1);
}

const pendingStates = new Set(); // contre le CSRF : on n'accepte que les retours qu'on a nous-mêmes lancés
let lastToken = null;

const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const html = (res, status, body) => {
  // En plus de l'échappement : la page n'exécute aucun script (CSP), et ne s'affiche pas dans un cadre.
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>StatResto</title>
<style>body{font-family:-apple-system,system-ui,sans-serif;background:#eef3f8;color:#13202e;margin:0}
main{max-width:620px;margin:48px auto;background:#fff;border-radius:12px;padding:28px 32px;box-shadow:0 2px 12px rgba(0,0,0,.08)}
.brand{font-weight:700;color:#1864ab} a.btn{display:inline-block;background:#1864ab;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none}
table{border-collapse:collapse;width:100%;margin-top:12px} td,th{border-bottom:1px solid #dde3ea;padding:6px 8px;text-align:left;font-size:.92rem}
.ok{background:#e6f4ea;padding:8px 10px;border-radius:6px} .ko{background:#fdecea;color:#8a1c12;padding:8px 10px;border-radius:6px}
code{background:#f1f3f5;padding:1px 4px;border-radius:4px}</style></head>
<body><main><div class="brand">StatResto — application partenaire (démo)</div>${body}</main></body></html>`);
};

async function showOrders(res, intro) {
  const r = await fetch(`${MIAMZY}/v1/orders?limit=5`, { headers: { Authorization: `Bearer ${lastToken}` } });
  const data = await r.json();
  if (!r.ok) {
    return html(res, 200, `${intro}<h1>Lecture des commandes impossible</h1>
      <p class="ko">Miamzy répond <strong>${esc(r.status)}</strong> : ${esc(data.detail)}</p>
      <p><a class="btn" href="/connect">Redemander l'accès</a></p>`);
  }
  // Tout ce qui vient de l'extérieur (réponse de l'API, URL) est échappé avant d'entrer dans la page.
  const rows = data.data.map((o) => `<tr><td>${esc(o.id)}</td><td>${esc(o.restaurantId)}</td><td>${esc((Number(o.totalCents) / 100).toFixed(2))} €</td><td>${esc(o.status)}</td><td>${esc(String(o.createdAt).slice(0, 10))}</td></tr>`).join('');
  return html(res, 200, `${intro}<h1>Vos 5 premières commandes Miamzy</h1>
    <p>Lues avec un jeton limité au droit <code>orders:read</code>, pour vous seulement.</p>
    <table><tr><th>Commande</th><th>Restaurant</th><th>Total</th><th>Statut</th><th>Date</th></tr>${rows}</table>
    <p><a href="/orders">Relire les commandes</a></p>`);
}

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost:4000');
  try {
    if (url.pathname === '/') {
      return html(res, 200, `<h1>Analysez vos dépenses de livraison</h1>
        <p>StatResto lit vos commandes Miamzy pour vous montrer vos statistiques. Vous gardez votre mot de passe : vous le tapez chez Miamzy, pas ici.</p>
        <p><a class="btn" href="/connect">Connecter mon compte Miamzy</a></p>`);
    }
    if (url.pathname === '/connect') {
      const state = randomBytes(16).toString('hex');
      pendingStates.add(state);
      const target = new URL(`${MIAMZY}/v1/oauth/authorize`);
      for (const [k, v] of Object.entries({ response_type: 'code', client_id: CLIENT_ID, redirect_uri: REDIRECT_URI, scope: 'orders:read', state })) {
        target.searchParams.set(k, v);
      }
      res.writeHead(302, { Location: target.toString() });
      return res.end();
    }
    if (url.pathname === '/callback') {
      const state = url.searchParams.get('state');
      if (!pendingStates.delete(state)) return html(res, 400, '<p class="ko">Retour inattendu (state inconnu) : ignoré.</p>');
      if (url.searchParams.get('error') === 'access_denied') {
        return html(res, 200, '<h1>Accès refusé</h1><p class="ko">Vous avez refusé : StatResto ne lira pas vos commandes.</p>');
      }
      // Échange du code contre un jeton, de serveur à serveur, avec notre secret.
      const r = await fetch(`${MIAMZY}/v1/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ grant_type: 'authorization_code', code: url.searchParams.get('code'), redirect_uri: REDIRECT_URI, client_id: CLIENT_ID, client_secret: CLIENT_SECRET }),
      });
      const token = await r.json();
      if (!r.ok) return html(res, 400, `<p class="ko">Échange du code refusé : ${esc(token.detail)}</p>`);
      lastToken = token.access_token;
      return showOrders(res, '<p class="ok">Accès accordé par vous sur Miamzy.</p>');
    }
    if (url.pathname === '/orders' && lastToken) return showOrders(res, '');
    res.writeHead(302, { Location: '/' });
    return res.end();
  } catch (err) {
    return html(res, 500, `<p class="ko">Miamzy ne répond pas (${esc(err.message)}). Lancez npm start.</p>`);
  }
}).listen(4000, '127.0.0.1', () => console.log('StatResto (démo) sur http://localhost:4000'));
