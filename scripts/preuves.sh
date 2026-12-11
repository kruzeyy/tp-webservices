#!/usr/bin/env bash
# Génère les preuves de chaque étape dans preuves/*.txt
# Prérequis : npm run seed && npm start (dans un autre terminal)
# Usage     : bash scripts/preuves.sh
set -u

# Bloc 2 : toutes les routes du TP 1 demandent maintenant un jeton. Ce script, écrit pour l'API ouverte du TP 1,
# n'obtiendrait que des 401 et écraserait les preuves du TP 1, gardées telles quelles dans preuves/.
# Les résultats du TP 1 sont vérifiés avec jeton par les tests (test/api.test.js, npm test).
# Preuves du bloc 2 : bash scripts/preuves-bloc2.sh
echo "Script du TP 1 désactivé depuis le bloc 2 (authentification). Utilisez : bash scripts/preuves-bloc2.sh"
exit 1
B="${BASE_URL:-http://localhost:3001/v1}"
OUT=preuves
mkdir -p "$OUT"

# Chaque étape utilise sa propre clé d'API, pour ne pas être freinée par la boucle de l'étape 6.
call() { # call <fichier> <clé-api> <titre> <args curl...>
  local file=$1 key=$2 title=$3; shift 3
  { echo "\$ curl $*"; echo "# $title"; curl -s -i -H "X-Api-Key: $key" "$@"; echo; echo; } >> "$OUT/$file"
}
db() { node --disable-warning=ExperimentalWarning -e "
  const { DatabaseSync } = require('node:sqlite');
  const d = new DatabaseSync(process.env.DB_PATH ?? 'data/miamzy.db');
  console.table(d.prepare(process.argv[1]).all());" "$1"; }

curl -s -o /dev/null "$B/orders" || { echo "L'API ne répond pas sur $B. Lancez npm start."; exit 1; }
rm -f "$OUT"/*.txt

# --- Étape 1 : les cinq routes
F=etape1-routes.txt
call $F e1 "Besoin 1 : lister les commandes" "$B/orders?limit=3"
call $F e1 "Besoin 2 : consulter une commande" "$B/orders/1"
call $F e1 "Besoin 3 : créer une commande -> 201 + Location" -X POST "$B/restaurants/1/orders" -H 'Content-Type: application/json' -d '{"userId":1,"items":[{"dishId":1,"quantity":2},{"dishId":3,"quantity":1}]}'
ORDER=$(curl -s -H 'X-Api-Key: e1' -X POST "$B/restaurants/2/orders" -H 'Content-Type: application/json' -d '{"userId":2,"items":[{"dishId":9,"quantity":1}]}' | sed -E 's/^\{"id":([0-9]+).*/\1/')
call $F e1 "Besoin 4 : payer une commande" -X POST "$B/orders/$ORDER/payments" -H "Idempotency-Key: preuve-e1-$ORDER"
call $F e1 "Besoin 5 : profil d'un utilisateur" "$B/users/1"
{ echo "# Contenu de la base"; db "SELECT (SELECT COUNT(*) FROM restaurants) AS restaurants, (SELECT COUNT(*) FROM orders) AS commandes, (SELECT COUNT(*) FROM users) AS utilisateurs"; } >> "$OUT/$F"

# --- Étape 2 : erreurs
F=etape2-erreurs.txt
call $F e2 "Commande inexistante -> 404" "$B/orders/999999"
call $F e2 "Panier vide -> 422" -X POST "$B/restaurants/1/orders" -H 'Content-Type: application/json' -d '{"userId":1,"items":[]}'
call $F e2 "JSON illisible -> 400 (pas 500)" -X POST "$B/restaurants/1/orders" -H 'Content-Type: application/json' -d '{"userId":1,'
call $F e2 "Champs invalides -> 400 avec le détail par champ" -X POST "$B/restaurants/1/orders" -H 'Content-Type: application/json' -d '{"userId":"x","items":[{"dishId":1}]}'
call $F e2 "Identifiant invalide -> 400" "$B/orders/abc"

# --- Étape 3 : pagination
F=etape3-pagination.txt
call $F e3 "Sans paramètre : 20 commandes et un nextCursor" "$B/orders"
call $F e3 "Page suivante" "$B/orders?cursor=20&limit=5"
call $F e3 "Demande de 100 000 éléments -> refusée" "$B/orders?limit=100000"
{ echo "# Plan d'exécution SQLite de la requête de liste"; db "EXPLAIN QUERY PLAN SELECT id, restaurant_id, user_id, status, total_cents, created_at FROM orders WHERE id > 0 ORDER BY id LIMIT 21"; } >> "$OUT/$F"

# --- Étape 4 : paiement idempotent
F=etape4-paiement.txt
ORDER=$(curl -s -H 'X-Api-Key: e4' -X POST "$B/restaurants/1/orders" -H 'Content-Type: application/json' -d '{"userId":3,"items":[{"dishId":2,"quantity":2}]}' | sed -E 's/^\{"id":([0-9]+).*/\1/')
KEY="preuve-paiement-$ORDER"
for i in 1 2 3; do call $F e4 "Envoi n°$i, même clé" -X POST "$B/orders/$ORDER/payments" -H "Idempotency-Key: $KEY"; done
call $F e4 "Sans clé -> 400" -X POST "$B/orders/$ORDER/payments"
ORDER2=$(curl -s -H 'X-Api-Key: e4' -X POST "$B/restaurants/1/orders" -H 'Content-Type: application/json' -d '{"userId":4,"items":[{"dishId":3,"quantity":1}]}' | sed -E 's/^\{"id":([0-9]+).*/\1/')
call $F e4 "Autre clé, autre commande -> nouveau paiement" -X POST "$B/orders/$ORDER2/payments" -H "Idempotency-Key: preuve-paiement-$ORDER2"
{ echo "# Table payments pour les commandes $ORDER et $ORDER2"; db "SELECT * FROM payments WHERE order_id IN ($ORDER, $ORDER2)"; } >> "$OUT/$F"

# --- Étape 5 : profil sans fuite
F=etape5-profil.txt
call $F e5 "Profil de l'utilisateur 1" "$B/users/1"
{ echo "# Colonnes de la table users"; db "SELECT name, type FROM pragma_table_info('users')"; echo "# Ligne en base de l'utilisateur 1"; db "SELECT id, email, phone, substr(password_hash, 1, 30) || '...' AS password_hash FROM users WHERE id = 1"; } >> "$OUT/$F"
call $F e5 "Une commande ne contient que id et firstName de l'utilisateur" "$B/orders/1"

# --- Étape 6 : rate limit
F=etape6-rate-limit.txt
{ echo "# 200 requêtes du client A (clé boucle-A) : nombre de réponses par code"
  for i in $(seq 1 200); do curl -s -o /dev/null -w "%{http_code}\n" -H 'X-Api-Key: boucle-A' "$B/orders"; done | sort | uniq -c; echo; } >> "$OUT/$F"
call $F boucle-A "Réponse 429 complète (avec Retry-After)" "$B/orders"
call $F boucle-B "Pendant ce temps, le client B passe" "$B/orders?limit=1"

# --- Étape 7 : code promo
F=etape7-promo.txt
call $F e7 "Commande SANS code promo" -X POST "$B/restaurants/1/orders" -H 'Content-Type: application/json' -d '{"userId":1,"items":[{"dishId":1,"quantity":2},{"dishId":3,"quantity":1}]}'
call $F e7 "Même commande AVEC BIENVENUE10" -X POST "$B/restaurants/1/orders" -H 'Content-Type: application/json' -d '{"userId":1,"items":[{"dishId":1,"quantity":2},{"dishId":3,"quantity":1}],"promoCode":"BIENVENUE10"}'
call $F e7 "Code expiré -> 422" -X POST "$B/restaurants/1/orders" -H 'Content-Type: application/json' -d '{"userId":1,"items":[{"dishId":1,"quantity":1}],"promoCode":"ETE2026"}'

# --- Étape 9 (bonus) : deux livreurs
F=etape9-livreurs.txt
{ echo "# Livreur 1 bugue : 50 positions envoyées en même temps"
  for i in $(seq 1 50); do curl -s -o /dev/null -w "%{http_code}\n" -X PUT "$B/couriers/1/position" -H 'Content-Type: application/json' -d '{"lat":47.218,"lng":-1.553}' & done | sort | uniq -c
  wait; echo; } >> "$OUT/$F"
call $F e9 "Livreur 2, en même temps, envoie normalement" -X PUT "$B/couriers/2/position" -H 'Content-Type: application/json' -d '{"lat":45.764,"lng":4.835}'
call $F e9 "Un client lit la position du livreur 2" "$B/couriers/2/position"

echo "Preuves écrites dans $OUT/ :"; ls -1 "$OUT"
