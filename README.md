# API Miamzy — TP Web services M2

API de livraison de repas : lister et consulter les commandes, créer une commande dans un restaurant, payer une commande, consulter un profil.

- Node.js 22.13 ou plus + Fastify 5
- SQLite via `node:sqlite` (intégré à Node, rien à installer)
- Contrat : [openapi.yaml](openapi.yaml). Choix et justifications : [DECISIONS.md](DECISIONS.md)

## Lancer l'API

```bash
npm install
npm run seed     # crée data/miamzy.db : 20 restaurants, 300 utilisateurs, 5 000 commandes
npm start        # http://localhost:3001
```

Le port par défaut est 3001. Pour en changer : `PORT=4000 npm start`.
`npm run seed` recrée la base de zéro à chaque fois.

## Lancer les tests

```bash
npm test
```

Les tests utilisent une base en mémoire : ils n'ont pas besoin du serveur et ne touchent pas à `data/miamzy.db`.

## Générer les preuves

Avec l'API lancée dans un autre terminal :

```bash
npm run seed && npm start        # terminal 1
bash scripts/preuves.sh          # terminal 2
```

Le script écrit les requêtes et les réponses de chaque étape dans `preuves/`.

## Les routes

| Besoin | Méthode et route | Succès |
|---|---|---|
| Lister les commandes | `GET /v1/orders?limit=20&cursor=0` | 200 |
| Consulter une commande | `GET /v1/orders/{orderId}` | 200 |
| Créer une commande | `POST /v1/restaurants/{restaurantId}/orders` | 201 + `Location` |
| Payer une commande | `POST /v1/orders/{orderId}/payments` + en-tête `Idempotency-Key` | 201 |
| Profil d'un utilisateur | `GET /v1/users/{userId}` | 200 |
| (Bonus) Position du livreur | `PUT` / `GET /v1/couriers/{courierId}/position` | 200 |

Exemples :

```bash
curl -i http://localhost:3001/v1/orders?limit=3

curl -i -X POST http://localhost:3001/v1/restaurants/1/orders \
  -H "Content-Type: application/json" \
  -d '{"userId": 1, "items": [{"dishId": 1, "quantity": 2}], "promoCode": "BIENVENUE10"}'

curl -i -X POST http://localhost:3001/v1/orders/5001/payments \
  -H "Idempotency-Key: 3f1c2a9e-8d4b-4f7a-9c1e-2b5d6e7f8a90"
```

Codes promo disponibles après le seed : `BIENVENUE10` (-10 %), `MIAM20` (-20 %), `ETE2026` (expiré).

## Organisation du code

```
src/
  server.js          démarrage du serveur
  app.js             création de l'app : rate limit, gestion des erreurs, routes
  db.js              schéma SQLite et transactions
  seed.js            données de test
  errors.js          format unique des erreurs
  validation.js      contrôle des paramètres et du corps
  serializers.js     ce qui sort de l'API, champ par champ
  rateLimit.js       compteur de requêtes
  bank.js            banque simulée
  routes/            un fichier par ressource
test/api.test.js     tests automatiques
scripts/preuves.sh   génération des preuves
```
