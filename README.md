# API Miamzy — TP Web services M2

API de livraison de repas : lister et consulter ses commandes, créer une commande dans un restaurant, payer une commande, consulter son profil. Le bloc 2 ajoute la sécurité : comptes, rôles, jetons JWT, protection contre la force brute, jetons partenaires.

- Node.js 22.13 ou plus + Fastify 5
- SQLite via `node:sqlite` (intégré à Node, rien à installer)
- `jsonwebtoken` pour les jetons, `scrypt` (intégré à Node) pour les mots de passe
- Contrat : [openapi.yaml](openapi.yaml) (version 2.0.0). Choix et justifications : [DECISIONS.md](DECISIONS.md)

## Lancer l'API

```bash
npm install
npm run init-env # crée .env : clé de signature, mots de passe de démo et admin, secret OAuth (aléatoires)
npm run seed     # crée data/miamzy.db : 20 restaurants, 305 utilisateurs, 5 000 commandes, comptes de démo
npm start        # http://localhost:3001
```

- Le fichier `.env` contient les secrets. Il est ignoré par Git et n'est jamais commité. Le modèle sans valeurs est [.env.example](.env.example).
- L'API refuse de démarrer sans `JWT_SECRET` de 32 caractères au moins.
- Le port par défaut est 3001. Pour en changer : `PORT=4000 npm start`.
- `npm run seed` recrée la base de zéro à chaque fois. Une base créée avant le bloc 2 doit être recréée.
- Les compteurs anti-force brute sont en mémoire : relancer `npm start` les remet à zéro.

## Comptes de démo

Créés par `npm run seed`. Ce sont des comptes de démonstration, à ne jamais créer en production. Aucun mot de passe n'est écrit dans le code ni dans ce README : ils sont dans votre `.env`, générés au hasard par `npm run init-env`.

| Rôle | E-mail | Mot de passe | id |
|---|---|---|---|
| Client | `lea@miamzy.test` | `DEMO_PASSWORD` dans `.env` | 1 |
| Client | `hugo@miamzy.test` | `DEMO_PASSWORD` dans `.env` | 2 |
| Livreur (livreur n° 1) | `samir@miamzy.test` | `DEMO_PASSWORD` dans `.env` | 3 |
| Livreur (livreur n° 2) | `yanis@miamzy.test` | `DEMO_PASSWORD` dans `.env` | 4 |
| Admin | `admin@miamzy.test` | `ADMIN_PASSWORD` dans `.env` | 5 |

Pour voir les mots de passe : `grep PASSWORD .env`.

Les 300 autres utilisateurs ont un mot de passe aléatoire : personne ne peut se connecter avec.

## Se connecter et appeler l'API

```bash
# 0. Charger les mots de passe de démo depuis .env dans le terminal
source .env

# 1. Se connecter : la réponse contient accessToken, valable 15 minutes
curl -s -X POST localhost:3001/v1/auth/login -H "Content-Type: application/json" \
  -d "{\"email\": \"lea@miamzy.test\", \"password\": \"$DEMO_PASSWORD\"}"

# 2. Garder le jeton dans une variable
TOKEN=$(curl -s -X POST localhost:3001/v1/auth/login -H "Content-Type: application/json" \
  -d "{\"email\": \"lea@miamzy.test\", \"password\": \"$DEMO_PASSWORD\"}" | node -e 'process.stdin.on("data", d => console.log(JSON.parse(d).accessToken))')

# 3. L'envoyer à chaque requête
curl -i "localhost:3001/v1/orders?limit=3" -H "Authorization: Bearer $TOKEN"
```

Sous zsh, mettez entre guillemets les URL qui contiennent un `?`.

## Les routes

| Besoin | Méthode et route | Qui | Succès |
|---|---|---|---|
| S'inscrire (toujours client) | `POST /v1/auth/register` | tout le monde | 201 |
| Se connecter | `POST /v1/auth/login` | tout le monde | 200 + jeton |
| Chercher un restaurant | `GET /v1/restaurants?q=piz` | tout le monde | 200 |
| Lister ses commandes | `GET /v1/orders?limit=20&cursor=0` | client, livreur, admin | 200 |
| Consulter une commande | `GET /v1/orders/{orderId}` | le client, le livreur affecté, l'admin | 200 |
| Créer une commande | `POST /v1/restaurants/{restaurantId}/orders` | client | 201 + `Location` |
| Payer une commande | `POST /v1/orders/{orderId}/payments` + en-tête `Idempotency-Key` | le client de la commande | 201 |
| Marquer livrée | `PATCH /v1/orders/{orderId}` `{"status": "delivered"}` | le livreur affecté | 200 |
| Consulter son profil | `GET /v1/users/{userId}` | soi-même, l'admin | 200 |
| Modifier son profil | `PATCH /v1/users/{userId}` | soi-même | 200 |
| Toutes les commandes | `GET /v1/admin/orders` | admin | 200 |
| Émettre un jeton partenaire | `POST /v1/admin/partner-tokens` | admin | 201 |
| Révoquer un jeton partenaire | `DELETE /v1/admin/partner-tokens/{id}` | admin | 204 |
| Commandes d'un restaurant | `GET /v1/restaurants/{id}/orders` | admin, partenaire de ce restaurant | 200 |
| (Bonus) Page d'accord OAuth | `GET` / `POST /v1/oauth/authorize` | tout le monde (page HTML) | 200 / 302 |
| (Bonus) Code contre jeton | `POST /v1/oauth/token` | l'application, avec son secret | 200 |
| (Bonus) Mes applications autorisées | `GET /v1/authorizations` | client | 200 |
| (Bonus) Retirer un accord | `DELETE /v1/authorizations/{id}` | client | 204 |
| (Bonus TP 1) Position du livreur | `PUT` / `GET /v1/couriers/{courierId}/position` | le livreur / tout compte connecté | 200 |

Codes de refus : **401** sans jeton ou avec un jeton invalide, expiré ou révoqué. **403** quand le rôle ou le droit ne suffit pas. **404** quand la ressource n'existe pas ou qu'elle appartient à quelqu'un d'autre. **429** pour trop de requêtes, ou après 5 échecs de connexion sur un compte.

Codes promo disponibles après le seed : `BIENVENUE10` (-10 %), `MIAM20` (-20 %), `ETE2026` (expiré).

## Lancer les tests

```bash
npm test
```

57 tests, en une seule commande :
- `test/api.test.js` (18 tests) : les résultats du TP 1, rejoués avec un jeton ;
- `test/securite.test.js` (39 tests) : au moins une attaque par règle du cours, avec vérification du refus et de la base, plus 8 tests du bonus OAuth.

Les tests utilisent une base en mémoire et une clé de signature tirée au hasard. Ils n'ont pas besoin du serveur ni du fichier `.env`, et ne touchent pas à `data/miamzy.db`.

## Bonus : l'écran d'autorisation (OAuth 2)

Une application partenaire de démonstration, StatResto, tourne sur son propre port et lit les commandes d'un client **après son accord**.

```bash
npm run seed && npm start                  # terminal 1 : Miamzy sur le port 3001
node scripts/partenaire-demo.js            # terminal 2 : StatResto sur le port 4000
```

1. Ouvrir http://localhost:4000 et cliquer sur « Connecter mon compte Miamzy ».
2. Sur la page de Miamzy : `lea@miamzy.test` et la valeur de `DEMO_PASSWORD` (dans `.env`), puis **Autoriser** (ou **Refuser**).
3. StatResto affiche les 5 premières commandes de Léa, lues avec un jeton limité à `orders:read`.
4. Révoquer l'accès :
   ```bash
   curl -s "localhost:3001/v1/authorizations" -H "Authorization: Bearer $TOKEN"                     # l'id de l'accord
   curl -i -X DELETE "localhost:3001/v1/authorizations/1" -H "Authorization: Bearer $TOKEN"
   ```
5. Dans StatResto, « Relire les commandes » : Miamzy répond 401, l'accès a été révoqué.

Captures du parcours : `preuves/bloc2/etape12-1-ecran-autorisation.png`, `etape12-2-acces-accorde.png`, `etape12-3-acces-revoque.png`.

## Générer les preuves du bloc 2

Avec l'API fraîchement lancée dans un autre terminal :

```bash
npm run seed && npm start 2>&1 | tee data/server.log      # terminal 1
LOG_FILE=data/server.log bash scripts/preuves-bloc2.sh    # terminal 2
```

Le script écrit les requêtes et les réponses de chaque étape dans `preuves/bloc2/`. `LOG_FILE` permet de joindre les journaux du serveur à la preuve de l'étape 6. Les preuves du TP 1 sont gardées telles quelles dans `preuves/` : le script `scripts/preuves.sh` du TP 1 est désactivé, car toutes ses requêtes recevraient maintenant un 401.

## Organisation du code

```
src/
  server.js          démarrage : lit .env, vérifie la configuration, lance l'API
  app.js             hooks communs : jeton, compteur de requêtes, règle d'accès de chaque route
  config.js          lecture et contrôle des secrets (JWT_SECRET, durée des jetons)
  auth.js            émission et vérification des jetons (verify, algorithme imposé)
  passwords.js       hachage scrypt des mots de passe
  loginGuard.js      compteurs d'échecs de connexion (par compte et par IP)
  db.js              schéma SQLite et transactions
  seed.js            données de test et comptes de démo
  errors.js          format unique des erreurs
  validation.js      contrôle des paramètres et des corps (listes blanches)
  serializers.js     ce qui sort de l'API, champ par champ
  rateLimit.js       compteur de requêtes
  bank.js            banque simulée
  routes/            un fichier par ressource (auth, orders, payments, users, restaurants, admin, oauth, couriers)
test/
  helpers.js         base en mémoire, comptes et jetons de test
  api.test.js        tests du TP 1
  securite.test.js   tests de sécurité du bloc 2
scripts/
  init-env.js        création (ou complément) du .env avec des secrets aléatoires
  partenaire-demo.js application partenaire de démo pour le bonus OAuth (port 4000)
  preuves-bloc2.sh   génération des preuves du bloc 2
```
