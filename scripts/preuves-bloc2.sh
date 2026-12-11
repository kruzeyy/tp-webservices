#!/usr/bin/env bash
# Génère les preuves du bloc 2 dans preuves/bloc2/*.txt
# Prérequis : npm run init-env && npm run seed && npm start (dans un autre terminal)
# Usage     : bash scripts/preuves-bloc2.sh
#             LOG_FILE=chemin/du/journal.log bash scripts/preuves-bloc2.sh   (pour joindre les journaux à l'étape 6)
# Les compteurs anti-force brute sont en mémoire : relancez "npm start" avant de relancer ce script.
set -u
B="${BASE_URL:-http://localhost:3001/v1}"
OUT="${OUT:-preuves/bloc2}"
mkdir -p "$OUT"

node_eval() { node --disable-warning=ExperimentalWarning -e "$@"; }
json() { node_eval 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const v=process.argv[1].split(".").reduce((o,k)=>o?.[k],JSON.parse(s));console.log(v??"")})' "$1"; }
db() { node_eval "
  process.loadEnvFile?.('.env');
  const { DatabaseSync } = require('node:sqlite');
  const d = new DatabaseSync(process.env.DB_PATH ?? 'data/miamzy.db');
  console.table(d.prepare(process.argv[1]).all());" "$1"; }
dbv() { node_eval "
  process.loadEnvFile?.('.env');
  const { DatabaseSync } = require('node:sqlite');
  const d = new DatabaseSync(process.env.DB_PATH ?? 'data/miamzy.db');
  const row = d.prepare(process.argv[1]).get();
  console.log(row ? Object.values(row)[0] : '');" "$1"; }
# Fabrique un jeton à la main (pour les attaques). La clé est lue dans .env, jamais écrite ici.
forge() { node_eval "
  process.loadEnvFile('.env');
  const jwt = require('jsonwebtoken');
  const opts = { algorithm: 'HS256', issuer: 'miamzy-api', audience: 'miamzy-api' };
  const now = Math.floor(Date.now() / 1000);
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const [kind, token] = process.argv.slice(1);
  if (kind === 'expired') console.log(jwt.sign({ typ: 'access', role: 'client', iat: now - 1200, exp: now - 300 }, process.env.JWT_SECRET, { ...opts, subject: '1' }));
  if (kind === 'role') { const [h, , s] = token.split('.'); console.log(h + '.' + b64({ ...jwt.decode(token), role: 'admin' }) + '.' + s); }
  if (kind === 'none') console.log(b64({ alg: 'none', typ: 'JWT' }) + '.' + b64({ ...jwt.decode(token), role: 'admin' }) + '.');
  if (kind === 'otherkey') console.log(jwt.sign({ typ: 'access', role: 'admin' }, 'cle-de-l-attaquant-qui-n-est-pas-celle-du-serveur', { ...opts, subject: '5', expiresIn: 600 }));
" "$@"; }

# call <fichier> <titre> <args curl...> : écrit la commande et la réponse complète (en-têtes + corps).
call() {
  local file=$1 title=$2; shift 2
  { echo "\$ curl $*" | sed -E 's/(Bearer )[A-Za-z0-9_-]{20}[A-Za-z0-9._-]*/\1<jeton>/g; s/"password":"[^"]*"/"password":"<mot de passe>"/g'
    echo "# $title"; curl -s -i "$@"; echo; echo; } >> "$OUT/$file"
}
login() { curl -s -X POST "$B/auth/login" -H 'Content-Type: application/json' -d "{\"email\":\"$1\",\"password\":\"$2\"}" | json accessToken; }

curl -s -o /dev/null "$B/restaurants" || { echo "L'API ne répond pas sur $B. Lancez npm start."; exit 1; }
[ -f .env ] || { echo "Fichier .env absent : lancez npm run init-env."; exit 1; }
ADMIN_PASSWORD=$(node_eval "process.loadEnvFile('.env'); console.log(process.env.ADMIN_PASSWORD)")
DEMO=$(node_eval "process.loadEnvFile('.env'); console.log(process.env.DEMO_PASSWORD)")
# Mots de passe des comptes créés pour la preuve, et mauvais mot de passe : tirés au hasard, jamais écrits ici.
rnd() { node_eval "console.log(require('node:crypto').randomBytes(12).toString('hex'))"; }
NEWPW=$(rnd); WRONG=$(rnd)
# On ne supprime que les fichiers écrits par ce script (pas les captures du bonus ni la preuve des sabotages).
for f in etape1-comptes etape2-connexion etape3-jetons-modifies etape4-chacun-ses-commandes etape5-routes-reservees \
         etape6-force-brute etape7-validation etape8-recherche etape9-secrets etape10-partenaire etape11-tests; do
  rm -f "$OUT/$f.txt"
done

LEA=$(login lea@miamzy.test "$DEMO")
HUGO=$(login hugo@miamzy.test "$DEMO")
SAMIR=$(login samir@miamzy.test "$DEMO")
ADMIN=$(login admin@miamzy.test "$ADMIN_PASSWORD")
[ -n "$LEA" ] && [ -n "$ADMIN" ] || { echo "Connexion impossible : relancez npm run seed puis npm start."; exit 1; }
STAMP=$(date +%s)

# --- Étape 1 : comptes et rôles
F=etape1-comptes.txt
call $F "Inscription en envoyant \"role\": \"admin\" -> 201, le compte est client" -X POST "$B/auth/register" -H 'Content-Type: application/json' \
  -d "{\"email\":\"pirate-$STAMP@mail.fr\",\"password\":\"$NEWPW\",\"firstName\":\"Pi\",\"lastName\":\"Rate\",\"city\":\"Nantes\",\"phone\":\"06 11 22 33 44\",\"role\":\"admin\"}"
{ echo "# Table users : comptes de démo et compte créé ci-dessus. Aucun mot de passe lisible (empreinte scrypt tronquée)"
  db "SELECT id, email, role, substr(password_hash, 1, 40) || '...' AS password_hash FROM users WHERE id <= 5 OR email LIKE 'pirate-%' ORDER BY id"
  echo "# Nombre de comptes par rôle"; db "SELECT role, COUNT(*) AS comptes FROM users GROUP BY role"; } >> "$OUT/$F"
call $F "Connexion : la réponse ne contient aucun mot de passe" -X POST "$B/auth/login" -H 'Content-Type: application/json' -d "{\"email\":\"lea@miamzy.test\",\"password\":\"$DEMO\"}"

# --- Étape 2 : connexion et jeton
F=etape2-connexion.txt
call $F "Bons identifiants -> 200 et un jeton" -X POST "$B/auth/login" -H 'Content-Type: application/json' -d "{\"email\":\"hugo@miamzy.test\",\"password\":\"$DEMO\"}"
{ echo "# Contenu du jeton de Léa, décodé (lisible par tous, mais signé) : exp - iat = 900 s = 15 minutes"
  node_eval "console.log(JSON.parse(Buffer.from(process.argv[1].split('.')[1], 'base64url')))" "$LEA"; echo; } >> "$OUT/$F"
call $F "Mauvais mot de passe sur un compte qui existe -> 401" -X POST "$B/auth/login" -H 'Content-Type: application/json' -d "{\"email\":\"admin@miamzy.test\",\"password\":\"$WRONG\"}"
call $F "Compte qui n'existe pas -> 401, exactement le même message" -X POST "$B/auth/login" -H 'Content-Type: application/json' -d "{\"email\":\"personne@miamzy.test\",\"password\":\"$WRONG\"}"
call $F "Sans jeton : lister les commandes -> 401" "$B/orders"
call $F "Sans jeton : consulter une commande -> 401" "$B/orders/1"
call $F "Sans jeton : créer une commande -> 401" -X POST "$B/restaurants/1/orders" -H 'Content-Type: application/json' -d '{"items":[{"dishId":1,"quantity":1}]}'
call $F "Sans jeton : payer -> 401" -X POST "$B/orders/1/payments" -H 'Idempotency-Key: sans-jeton-0001'
call $F "Sans jeton : profil -> 401" "$B/users/1"
call $F "Jeton expiré (émis il y a 20 minutes, expiré depuis 5) -> 401" "$B/orders" -H "Authorization: Bearer $(forge expired)"

# --- Étape 3 : jetons modifiés
F=etape3-jetons-modifies.txt
{ echo "# Avec le vrai jeton de Léa (client), la route admin répond 403 :"; } >> "$OUT/$F"
call $F "Jeton de Léa, intact -> 403" "$B/admin/orders?limit=1" -H "Authorization: Bearer $LEA"
call $F "1. Rôle changé à la main (client -> admin), signature d'origine -> 401" "$B/admin/orders?limit=1" -H "Authorization: Bearer $(forge role "$LEA")"
call $F "2. Jeton sans signature (alg: none) -> 401" "$B/admin/orders?limit=1" -H "Authorization: Bearer $(forge none "$LEA")"
call $F "3. Jeton signé avec une autre clé -> 401" "$B/admin/orders?limit=1" -H "Authorization: Bearer $(forge otherkey)"
{ echo "# La ligne qui vérifie le jeton (src/auth.js) : verify, jamais decode, algorithme imposé"; grep -n "jwt.verify" src/auth.js; } >> "$OUT/$F"

# --- Étape 4 : chacun ses commandes
F=etape4-chacun-ses-commandes.txt
call $F "Léa liste ses commandes (userId = 1 partout)" "$B/orders?limit=3" -H "Authorization: Bearer $LEA"
call $F "Hugo liste ses commandes (userId = 2 partout)" "$B/orders?limit=3" -H "Authorization: Bearer $HUGO"
LEA_ORDER=$(curl -s "$B/orders?limit=1" -H "Authorization: Bearer $LEA" | json data.0.id)
call $F "Léa consulte SA commande $LEA_ORDER -> 200" "$B/orders/$LEA_ORDER" -H "Authorization: Bearer $LEA"
call $F "Hugo consulte la commande $LEA_ORDER de Léa -> 404" "$B/orders/$LEA_ORDER" -H "Authorization: Bearer $HUGO"
call $F "Hugo consulte une commande qui n'existe pas -> 404, même réponse" "$B/orders/999999" -H "Authorization: Bearer $HUGO"
call $F "Léa consulte SON profil -> 200" "$B/users/1" -H "Authorization: Bearer $LEA"
call $F "Hugo consulte le profil de Léa -> 404" "$B/users/1" -H "Authorization: Bearer $HUGO"
NEW=$(curl -s -X POST "$B/restaurants/1/orders" -H "Authorization: Bearer $LEA" -H 'Content-Type: application/json' -d '{"items":[{"dishId":1,"quantity":1}]}' | json id)
call $F "Hugo essaie de payer la commande $NEW de Léa -> 404" -X POST "$B/orders/$NEW/payments" -H "Authorization: Bearer $HUGO" -H "Idempotency-Key: attaque-hugo-$STAMP"
{ echo "# Commande $NEW en base après la tentative : toujours en attente, aucun paiement"
  db "SELECT o.id, o.user_id, o.status, (SELECT COUNT(*) FROM payments p WHERE p.order_id = o.id) AS paiements FROM orders o WHERE o.id = $NEW"; } >> "$OUT/$F"

# --- Étape 5 : routes réservées
F=etape5-routes-reservees.txt
call $F "Route admin, appelée par l'admin -> 200 (commandes de tous les clients)" "$B/admin/orders?limit=5" -H "Authorization: Bearer $ADMIN"
call $F "Route admin, appelée par un client -> 403" "$B/admin/orders?limit=5" -H "Authorization: Bearer $LEA"
call $F "Route admin, sans jeton -> 401" "$B/admin/orders?limit=5"
SO=$(dbv "SELECT id FROM orders WHERE courier_id = 3 AND status = 'paid' ORDER BY id DESC LIMIT 1")
call $F "Un client (Léa) essaie de passer la commande $SO à \"delivered\" -> 403" -X PATCH "$B/orders/$SO" -H "Authorization: Bearer $LEA" -H 'Content-Type: application/json' -d '{"status":"delivered"}'
call $F "Samir, le livreur affecté, passe la commande $SO à \"delivered\" -> 200" -X PATCH "$B/orders/$SO" -H "Authorization: Bearer $SAMIR" -H 'Content-Type: application/json' -d '{"status":"delivered"}'
{ echo "# Le refus par défaut (src/app.js) : une route sans règle d'accès empêche l'API de démarrer"; grep -n "sans règle d'accès" src/app.js; } >> "$OUT/$F"

# --- Étape 6 : force brute
F=etape6-force-brute.txt
TARGET="cible-$STAMP@miamzy.test"
curl -s -o /dev/null -X POST "$B/auth/register" -H 'Content-Type: application/json' \
  -d "{\"email\":\"$TARGET\",\"password\":\"$NEWPW\",\"firstName\":\"Ci\",\"lastName\":\"Ble\",\"city\":\"Lyon\",\"phone\":\"06 22 33 44 55\"}"
echo "# Compte visé : $TARGET (créé juste avant, avec un mot de passe aléatoire)" >> "$OUT/$F"
for i in 1 2 3 4 5; do
  call $F "Essai $i, mauvais mot de passe -> 401" -X POST "$B/auth/login" -H 'Content-Type: application/json' -d "{\"email\":\"$TARGET\",\"password\":\"essai-$i-$WRONG\"}"
done
call $F "Essai 6, avec le BON mot de passe -> 429 + Retry-After (compte bloqué)" -X POST "$B/auth/login" -H 'Content-Type: application/json' -d "{\"email\":\"$TARGET\",\"password\":\"$NEWPW\"}"
call $F "Pendant ce temps, un autre compte se connecte normalement -> 200" -X POST "$B/auth/login" -H 'Content-Type: application/json' -d "{\"email\":\"hugo@miamzy.test\",\"password\":\"$DEMO\"}"
if [ -n "${LOG_FILE:-}" ] && [ -f "$LOG_FILE" ]; then
  { echo "# Journaux du serveur pour ce compte : l'e-mail et l'IP, jamais le mot de passe tenté"
    grep "$TARGET" "$LOG_FILE" | grep -E 'login_(failed|locked)'
    echo; echo "# Recherche des mots de passe tentés dans les journaux : $(grep -c -F "$WRONG" "$LOG_FILE") ligne(s)"; } >> "$OUT/$F"
fi

# --- Étape 7 : champs et valeurs vérifiés
F=etape7-validation.txt
call $F "1. Modifier son profil en envoyant \"role\": \"admin\" -> le rôle reste client" -X PATCH "$B/users/1" -H "Authorization: Bearer $LEA" -H 'Content-Type: application/json' -d '{"city":"Nantes","role":"admin"}'
{ echo "# En base"; db "SELECT id, city, role FROM users WHERE id = 1"; } >> "$OUT/$F"
call $F "2. Quantité négative -> 422" -X POST "$B/restaurants/1/orders" -H "Authorization: Bearer $LEA" -H 'Content-Type: application/json' -d '{"items":[{"dishId":1,"quantity":-2}]}'
{ echo "# Prix du plat 1 en base (le seul qui compte)"; db "SELECT id, name, price_cents FROM dishes WHERE id = 1"; } >> "$OUT/$F"
call $F "3. Commande en envoyant son propre prix (1 centime) -> prix ignoré, calculé par le serveur" -X POST "$B/restaurants/1/orders" -H "Authorization: Bearer $LEA" -H 'Content-Type: application/json' -d '{"items":[{"dishId":1,"quantity":2,"unitPriceCents":1}],"totalCents":1}'
call $F "4. Statut de commande qui n'existe pas -> 422" -X PATCH "$B/orders/$SO" -H "Authorization: Bearer $SAMIR" -H 'Content-Type: application/json' -d '{"status":"volee"}'

# --- Étape 8 : recherche sans injection
F=etape8-recherche.txt
call $F "?q=piz -> les pizzerias" "$B/restaurants?q=piz"
call $F "?q=' OR '1'='1 -> 0 résultat" -G "$B/restaurants" --data-urlencode "q=' OR '1'='1"
{ echo "# La ligne qui construit la requête (src/routes/restaurants.js) : des ?, les valeurs passent à part"
  grep -n "SEARCH_RESTAURANTS_SQL" src/routes/restaurants.js
  grep -n "LIKE ?" src/routes/restaurants.js; echo
  echo "# Toutes les requêtes construites avec \${...} dans src/ : seuls des noms de colonnes écrits dans le code ou des \"?\" y entrent"
  grep -rn 'prepare(`' src | grep '\${'; } >> "$OUT/$F"

# --- Étape 9 : aucun secret dans le code
F=etape9-secrets.txt
SECRET=$(node_eval "process.loadEnvFile('.env'); console.log(process.env.JWT_SECRET)")
OAUTH=$(node_eval "process.loadEnvFile('.env'); console.log(process.env.OAUTH_CLIENT_SECRET)")
{ echo "# Nos secrets : JWT_SECRET (clé de signature), ADMIN_PASSWORD et OAUTH_CLIENT_SECRET (bonus). SQLite n'a pas de mot de passe (fichier local)."
  echo "# Longueur de la clé de signature : ${#SECRET} caractères aléatoires (minimum exigé : 32)"; echo
  echo "\$ git check-ignore -v .env"; git check-ignore -v .env; echo
  echo "\$ git ls-files | grep -i env"; git ls-files | grep -i env; echo
  echo "\$ cat .env.example   (modèle commité, sans valeurs)"; cat .env.example; echo
  echo "# Recherche de la vraie clé de signature et du vrai mot de passe admin dans TOUT l'historique Git (tous les commits, toutes les branches)"
  echo "\$ git log --all -p | grep -c \"<JWT_SECRET>\"";   git log --all -p | grep -c -F "$SECRET"
  echo "\$ git log --all -p | grep -c \"<ADMIN_PASSWORD>\""; git log --all -p | grep -c -F "$ADMIN_PASSWORD"
  echo "\$ git log --all -p | grep -c \"<OAUTH_CLIENT_SECRET>\""; git log --all -p | grep -c -F "$OAUTH"
  echo "# Et dans les fichiers suivis actuels"
  echo "\$ git grep -c \"<JWT_SECRET>\"";   git grep -c -F "$SECRET" || echo 0
  echo; echo "# Recherche de motifs de secrets dans tout l'historique (clé assignée en dur, sk_live, mot de passe en dur)"
  echo "\$ git log --all -p | grep -E -i \"(JWT_SECRET|ADMIN_PASSWORD|API_KEY|PASSWORD)\\s*[=:]\\s*['\\\"]?[A-Za-z0-9_-]{8,}\" | wc -l"
  git log --all -p | grep -E -i "(JWT_SECRET|ADMIN_PASSWORD|API_KEY|PASSWORD)\s*[=:]\s*['\"]?[A-Za-z0-9_-]{8,}" | wc -l
  echo; echo "# La clé est lue dans l'environnement, jamais écrite dans le code (src/config.js)"; grep -n "env.JWT_SECRET" src/config.js; } >> "$OUT/$F"

# --- Étape 10 : jeton partenaire en lecture seule
F=etape10-partenaire.txt
RESP=$(curl -s -X POST "$B/admin/partner-tokens" -H "Authorization: Bearer $ADMIN" -H 'Content-Type: application/json' -d '{"partnerName":"StatResto","restaurantId":3}')
PARTNER=$(echo "$RESP" | json token); PID=$(echo "$RESP" | json id)
{ echo "# L'admin émet un jeton partenaire pour le restaurant 3, droit orders:read seulement"
  echo "$RESP" | sed -E 's/"token":"[^"]+"/"token":"<jeton>"/'; echo
  echo "# Contenu du jeton partenaire, décodé"
  node_eval "console.log(JSON.parse(Buffer.from(process.argv[1].split('.')[1], 'base64url')))" "$PARTNER"; echo; } >> "$OUT/$F"
call $F "Lire les commandes du restaurant 3 -> 200 (sans identifiant client)" "$B/restaurants/3/orders?limit=3" -H "Authorization: Bearer $PARTNER"
call $F "Créer une commande -> 403" -X POST "$B/restaurants/3/orders" -H "Authorization: Bearer $PARTNER" -H 'Content-Type: application/json' -d '{"items":[{"dishId":17,"quantity":1}]}'
call $F "Payer une commande -> 403" -X POST "$B/orders/1/payments" -H "Authorization: Bearer $PARTNER" -H 'Idempotency-Key: partenaire-0001'
call $F "Lire les commandes d'un autre restaurant (4) -> 403" "$B/restaurants/4/orders?limit=3" -H "Authorization: Bearer $PARTNER"
call $F "L'admin révoque ce partenaire, et lui seul -> 204" -X DELETE "$B/admin/partner-tokens/$PID" -H "Authorization: Bearer $ADMIN"
call $F "Le même jeton, après révocation -> 401" "$B/restaurants/3/orders?limit=3" -H "Authorization: Bearer $PARTNER"

# --- Étape 11 : tests de sécurité
F=etape11-tests.txt
{ echo "\$ npm test"; npm test 2>&1; } > "$OUT/$F"

echo "Preuves écrites dans $OUT/ :"; ls -1 "$OUT"
