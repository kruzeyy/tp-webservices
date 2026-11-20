# Études de cas — Maxime Pontus (solo)

## Cas 1 — Les routes de l'intranet
| Où est le problème ? | Quel dégât ? (prix, sécurité, scalabilité) | Quel principe du cours ? |
|----------------------|---------------------------------------------|--------------------------|
| Les URL contiennent des verbes, chaque route a un style de nommage différent, et les méthodes HTTP ne correspondent pas à l'action (une suppression en POST, une autre en GET). | Sécurité : la dernière route supprime des notes avec un GET. Un robot d'indexation ou l'aperçu d'un lien dans Teams suffit à les effacer. Maintenance : on ne peut pas deviner les routes sans lire le code. | REST : l'URL désigne une ressource (un nom au pluriel), la méthode HTTP porte l'action, un GET ne modifie jamais rien. Une version dans l'URL. |

**Notre correction :**
```
GET     /v1/students
DELETE  /v1/students/4
GET     /v1/grades
PATCH   /v1/grades/{id}
GET     /v1/students/4/grades
```
Si on veut vraiment supprimer les notes d'un élève : `DELETE /v1/students/4/grades`, une route à part.

**Questions du cas :**

Le danger de la dernière ligne : c'est un GET qui supprime. Les navigateurs, les caches et les robots considèrent qu'un GET est sans effet et le déclenchent librement (préchargement, aperçu de lien, historique). C'est aussi facile à piéger : une simple balise `<img src="/getStudentNotes?student=4&delete=true">` dans une page suffit à faire supprimer les notes par un prof connecté.

---

## Cas 2 — La place F7
| Où est le problème ? | Quel dégât ? (prix, sécurité, scalabilité) | Quel principe du cours ? |
|----------------------|---------------------------------------------|--------------------------|
| L'API répond 200 alors que la réservation a échoué. L'erreur est cachée dans le corps sous un code que personne ne comprend. | Prix : le client croit avoir sa place, arrive au cinéma et n'a rien. Il faut le rembourser et gérer le mécontentement. Le monitoring ne voit que des 200, donc personne ne détecte le problème. | Le code HTTP doit dire la vérité. Les erreurs ont un format clair et documenté. |

**Notre correction :**
```
HTTP/1.1 409 Conflict
Content-Type: application/problem+json

{
  "type": "seat-already-booked",
  "title": "Place déjà réservée",
  "status": 409,
  "detail": "La place F7 de la séance 12 vient d'être réservée. Choisissez une autre place."
}
```
409 parce que la requête est correcte mais entre en conflit avec l'état actuel : la place est déjà prise. En base, une contrainte `UNIQUE(seance_id, seat)` empêche deux réservations simultanées de passer.

**Questions du cas :**

E42 voulait sans doute dire « place déjà prise ». Seul le développeur back le sait, ce n'est écrit nulle part. Le front a vu un 200 et a affiché « confirmée ». Un code d'erreur doit être lisible tel quel et documenté dans le contrat.

---

## Cas 3 — La page d'accueil met 9 secondes
| Où est le problème ? | Quel dégât ? (prix, sécurité, scalabilité) | Quel principe du cours ? |
|----------------------|---------------------------------------------|--------------------------|
| La route lit et renvoie les 80 000 produits pour en afficher 12. | Scalabilité : à chaque visite, la base lit toute la table et l'API envoie des dizaines de Mo de JSON. Avec quelques dizaines de visiteurs en même temps, la base sature et la page met 9 s pour tout le monde. | Pagination : une taille par défaut, un maximum fixé par le serveur, et la limite appliquée dans la requête SQL. |

**Notre correction :**

Requête du front :
```
GET /v1/products?limit=12
GET /v1/products?limit=12&cursor=12      (page suivante)
```
Réponse :
```json
{
  "data": [ { "id": 1, "name": "Mug", "priceCents": 1290 }, "... 12 produits" ],
  "nextCursor": 12
}
```
Requête SQL :
```sql
SELECT id, name, price_cents FROM products WHERE id > ? ORDER BY id LIMIT 12;
```

**Questions du cas :**

Si le front demande 500 000 produits, l'API répond 400 « limit doit être entre 1 et 100 ». On refuse plutôt que de plafonner en silence, parce qu'un client qui demande 500 000 éléments a un bug, et lui renvoyer 100 éléments sans rien dire lui ferait croire qu'il a tout. Dans tous les cas, la base ne lit jamais plus de 100 lignes.

---

## Cas 4 — Trois dons de 20 €
| Où est le problème ? | Quel dégât ? (prix, sécurité, scalabilité) | Quel principe du cours ? |
|----------------------|---------------------------------------------|--------------------------|
| Chaque réessai crée un nouveau don et un nouveau débit. Le serveur ne peut pas savoir que c'est la même demande. | Prix : Léa paie 60 € au lieu de 20 €. Il faut la rembourser à la main, et si elle conteste auprès de sa banque, chaque litige coûte des frais. En mobilité, les coupures réseau arrivent tous les jours. | Idempotence : une clé d'idempotence envoyée par le client permet de rejouer la requête sans effet en plus. |

**Notre correction :**
1. L'appli génère une clé unique (UUID) au moment où Léa valide, et renvoie la même clé à chaque réessai, dans l'en-tête `Idempotency-Key`.
2. Au premier envoi, le serveur enregistre la clé (colonne `UNIQUE`), crée le don, débite, puis stocke la réponse avec la clé et répond 201.
3. Au deuxième envoi, la clé existe déjà : le serveur ne refait rien et renvoie la réponse stockée, identique à la première.
4. Sans clé, le serveur répond 400.
5. Les clés sont gardées 24 h, c'est largement assez pour couvrir les réessais.

**Questions du cas :**

Le don est enregistré avant le débit. Si le débit échoue, le don reste en base : la cagnotte affiche 20 € qui n'ont jamais été payés. Inverser l'ordre ne suffit pas : si l'insertion plante après le débit, on a pris l'argent sans trace. Il faut créer le don en statut `pending`, débiter, puis passer le don à `paid` ou `failed`. Seuls les dons `paid` comptent dans la cagnotte.

---

## Cas 5 — La fiche du conducteur
| Où est le problème ? | Quel dégât ? (prix, sécurité, scalabilité) | Quel principe du cours ? |
|----------------------|---------------------------------------------|--------------------------|
| L'API renvoie toute la ligne de la base alors que l'écran n'affiche que le prénom et la note. | Sécurité : en appelant `/v1/drivers/1`, `/2`, `/3`… on récupère l'adresse, le téléphone et l'IBAN de tous les conducteurs. Le hash du mot de passe peut être cassé hors ligne. C'est une fuite de données au sens du RGPD. | Exposition minimale : l'API renvoie ce que l'écran a le droit d'afficher, avec une liste de champs autorisés. |

**Notre correction :**
```
GET /v1/drivers/12

HTTP/1.1 200 OK
{ "id": 12, "firstName": "Samir", "rating": 4.8 }
```

**Questions du cas :**

| Visible par tous | Réservé au conducteur | Ne sort jamais |
|---|---|---|
| id, firstName, rating | phone, homeAddress, iban, licenseNumber | passwordHash |

À « le front ne les affiche pas » : la réponse arrive quand même en entier sur le téléphone. N'importe qui peut la lire dans l'onglet Réseau du navigateur ou en appelant l'API avec curl. Ce que l'API envoie est public. La seule protection est de ne pas l'envoyer.

---

## Cas 6 — La facture de mars
| Où est le problème ? | Quel dégât ? (prix, sécurité, scalabilité) | Quel principe du cours ? |
|----------------------|---------------------------------------------|--------------------------|
| L'API est ouverte sans limite, et chaque appel reçu déclenche un appel payant au fournisseur. | Prix : 200 visiteurs sur le site partenaire, cela fait 200 appels/s, donc 17 millions d'appels par jour, soit environ 34 000 € par jour à 0,002 €. N'importe qui peut vider le budget. | Limitation de débit par client, avec une réponse 429. Plus un cache. |

**Notre correction :**
- On compte par clé d'API (inscription gratuite). Sans clé, une petite limite par IP pour tester.
- Limite : 60 requêtes par minute par clé. Une appli météo normale fait quelques appels par heure et par utilisateur.
- Le contrôle est fait avant l'appel au fournisseur.
- Au dépassement :
```
HTTP/1.1 429 Too Many Requests
Retry-After: 30

{ "type": "rate-limited", "title": "Trop de requêtes", "status": 429,
  "detail": "Limite de 60 requêtes par minute atteinte. Réessayez dans 30 secondes." }
```

**Questions du cas :**

Limite par IP : les 800 étudiants partagent la même IP, donc le même quota. L'école entière est bloquée alors que chacun a un usage normal. C'est pour ça qu'on compte par clé d'API.

La météo de Lyon ne change pas toutes les secondes, elle est mise à jour à peu près toutes les 10 à 30 minutes. On met donc un cache par ville de 10 minutes : un seul appel au fournisseur par ville toutes les 10 minutes, quel que soit le nombre de visiteurs. Pour 1 000 villes, cela fait 144 000 appels par jour, environ 290 € au maximum. On ajoute aussi `Cache-Control: max-age=600` pour que les navigateurs ne rappellent pas l'API.

---

## Cas 7 — La mise à jour du 3 mars
| Où est le problème ? | Quel dégât ? (prix, sécurité, scalabilité) | Quel principe du cours ? |
|----------------------|---------------------------------------------|--------------------------|
| Trois changements cassants ont été publiés dans la v1, alors que des applis installées depuis des mois l'utilisent. | Les anciennes applis affichent un solde vide, l'IBAN disparaît et tous les virements échouent. Résultat : 4 000 appels au support en une journée, et des clients qui pensent que leur compte a été vidé. | Versionnement : dans une version publiée, on peut ajouter, mais jamais renommer, supprimer ou rendre obligatoire. |

**Ligne par ligne :**

| Changement | Cassant ? | Pourquoi |
|---|---|---|
| Ajout de `currency` | Non | L'ancienne appli ignore un champ qu'elle ne connaît pas. |
| `balance` devient `availableBalance` | Oui | L'ancienne appli lit `balance`, qui n'existe plus : solde vide. |
| Suppression de `iban` | Oui | L'écran RIB de l'ancienne appli ne fonctionne plus. |
| `reason` obligatoire | Oui | L'ancienne appli ne l'envoie pas : tous ses virements sont refusés. |
| Ajout de `/cards` | Non | Nouvelle route, personne ne l'appelait avant. |

**Notre correction :**
- En v1 : ajout de `currency`, ajout de `/cards`, ajout de `availableBalance` en gardant `balance`, `reason` facultatif.
- En v2 : suppression de `balance`, `reason` obligatoire, suppression de `iban` si c'est vraiment voulu.
- La v1 reste en ligne, marquée comme dépréciée avec une date de fin annoncée (par exemple 12 mois). On suit combien d'applis l'utilisent encore avant de la couper.

**Questions du cas :**

Pour la ligne 2 : on renvoie les deux champs avec la même valeur, `balance` et `availableBalance`. Les nouvelles applis utilisent `availableBalance`, les anciennes continuent à lire `balance`. `balance` ne disparaît qu'en v2.

---

## Cas 8 — La conversation
| Où est le problème ? | Quel dégât ? (prix, sécurité, scalabilité) | Quel principe du cours ? |
|----------------------|---------------------------------------------|--------------------------|
| Le format de la réponse a été décidé dans un message flou (« en gros »), sans document écrit, puis changé sans prévenir Sarah. | Prix : trois semaines de travail front à reprendre sur tous les écrans. En production, les clients auraient vu « 2490 € » pour une commande de 24,90 €. | Contrat d'API écrit avant le code : noms des champs, types, unités et formats. |

**Notre correction :**

Le premier jour, il fallait écrire un contrat (un fichier OpenAPI dans le dépôt), relu par les deux. Pour cette route :

```
GET /v1/orders/{id}

200 OK
{
  "id": 812,
  "totalCents": 2490,                 // entier, en centimes
  "currency": "EUR",
  "createdAt": "2026-11-20T09:15:00Z" // ISO 8601, UTC
}

404 si la commande n'existe pas
```
Toute modification passe par ce fichier, et donc par une relecture.

**Questions du cas (malentendus) :**
1. Le nom des champs : `price` et `date` annoncés, `amount_cents` et `created` livrés.
2. L'unité du prix : Sarah attend des euros, Tom envoie des centimes.
3. Le format de la date : Sarah attend une date, Tom envoie un timestamp Unix en secondes, alors que JavaScript attend des millisecondes.
4. « En gros » : Tom donnait une idée, Sarah l'a prise pour une spécification.
5. Le champ a été renommé lundi sans version ni annonce, c'est un changement cassant.
6. Tom a prévenu Karim et pas Sarah, qui est pourtant celle qui utilise la route.
7. La devise n'est jamais précisée.

---

## Cas 9 — Le test qui dit toujours oui
| Où est le problème ? | Quel dégât ? (prix, sécurité, scalabilité) | Quel principe du cours ? |
|----------------------|---------------------------------------------|--------------------------|
| Le test vérifie seulement le code 200, pas le montant. Il passe même quand la remise est fausse. | Prix : 4,50 € perdus sur chaque panier de 50 €. Avec 300 commandes par jour pendant deux mois, cela fait environ 80 000 €. Et le test vert a empêché de chercher le bug. | Un test doit vérifier le résultat métier. On vérifie qu'un test sert à quelque chose en cassant volontairement le code : il doit devenir rouge. |

**Notre correction :**
```js
test('BIENVENUE10 retire 10 % une seule fois', async () => {
  // panier 7 : un produit à 50,00 €
  const res = await api.post('/v1/carts/7/checkout', { promoCode: 'BIENVENUE10' });

  expect(res.status).toBe(200);
  expect(res.body.subtotalCents).toBe(5000);
  expect(res.body.discountCents).toBe(500);
  expect(res.body.totalCents).toBe(4500); // avec le bug : 4050, le test est rouge
});
```
Les montants sont en centimes entiers pour éviter les erreurs d'arrondi des nombres à virgule.

**Questions du cas (deux autres tests) :**
1. Un code promo invalide ou expiré : réponse 422, et le total ne change pas.
2. Appeler le checkout deux fois sur le même panier : la remise ne s'applique pas deux fois et une seule commande est créée. C'est exactement le bug de la production.

---

## Cas 10 — Sept lignes, combien de problèmes ?
| Où est le problème ? | Quel dégât ? (prix, sécurité, scalabilité) | Quel principe du cours ? |
|----------------------|---------------------------------------------|--------------------------|
| La route renvoie l'utilisateur complet, plante si l'id n'existe pas, ne pagine pas, ne valide rien, et l'URL ne respecte pas REST. | Sécurité : en changeant `?id=`, on lit les données et le hash du mot de passe de n'importe qui. Scalabilité : toutes les commandes sont envoyées d'un coup. Disponibilité : un id inconnu donne un 500. | Plusieurs règles, détaillées ci-dessous. |

**Les problèmes :**

| # | Problème | Principe |
|---|---|---|
| 1 | `user` est renvoyé en entier (hash, e-mail, téléphone…) | Exposition minimale |
| 2 | N'importe qui peut lire les commandes de n'importe qui en changeant l'id | Contrôle d'accès (bloc 2) |
| 3 | Si l'utilisateur n'existe pas, `user.id` plante : 500 au lieu de 404 | Codes HTTP qui disent la vérité |
| 4 | Les commandes ne sont pas paginées | Pagination |
| 5 | `req.query.id` n'est pas validé (absent, texte…) | Validation des entrées |
| 6 | Verbe dans l'URL, pas de version, id en query au lieu du chemin | REST et versionnement |
| 7 | Aucune gestion d'erreur : une panne de base renvoie un 500 brut, parfois avec la stack trace | Format d'erreur unique |

**Questions du cas :**

Si l'id n'existe pas :
1. `findById` ne trouve rien et renvoie `null`.
2. `user.id` lève une erreur : on ne peut pas lire `id` sur `null`.
3. L'erreur n'est pas attrapée. Avec Express 4, la requête reste sans réponse jusqu'au timeout. Avec Express 5, le client reçoit un 500.
4. Le client ne reçoit jamais le 404 qui serait la bonne réponse.

Si l'id est absent, c'est encore pire : selon la base, `find({ userId: undefined })` peut renvoyer toutes les commandes.

Classement, du plus grave au moins grave :
1. Utilisateur complet renvoyé + pas de contrôle d'accès (1, 2) : une simple boucle suffit pour récupérer les données personnelles de tous les clients, et une fuite ne se rattrape pas.
2. Entrée non validée (5) : peut exposer toutes les commandes de la base.
3. Plantage sur un id inconnu (3) : facile à déclencher, et le client ne sait pas ce qui se passe.
4. Pas de pagination (4) : le problème grossit avec le nombre de commandes.
5. Pas de gestion d'erreur (7).
6. URL et version (6) : pas dangereux tout de suite, mais rend l'API difficile à faire évoluer.

On classe d'abord ce qui fait fuiter des données, parce que c'est irréversible, puis ce qui casse le service, puis ce qui gêne la maintenance.

**Notre correction :**
```js
// GET /v1/users/:id/orders?limit=20&cursor=0
app.get('/v1/users/:id/orders', async (req, res, next) => {
  try {
    const userId = Number(req.params.id);
    const limit = Number(req.query.limit ?? 20);
    const cursor = Number(req.query.cursor ?? 0);

    if (!Number.isInteger(userId) || userId <= 0) {
      return sendError(res, 400, 'userId doit être un entier positif');
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      return sendError(res, 400, 'limit doit être entre 1 et 100');
    }

    const user = await db.users.findById(userId);
    if (!user) {
      return sendError(res, 404, `Utilisateur ${userId} introuvable`);
    }

    const orders = await db.query(
      `SELECT id, status, total_cents, created_at
         FROM orders
        WHERE user_id = ? AND id > ?
        ORDER BY id
        LIMIT ?`,
      [userId, cursor, limit]
    );

    res.json({
      data: orders.map(o => ({
        id: o.id,
        status: o.status,
        totalCents: o.total_cents,
        createdAt: o.created_at,
      })),
      nextCursor: orders.length === limit ? orders[orders.length - 1].id : null,
    });
  } catch (err) {
    next(err); // middleware d'erreur commun : 500 au même format, sans stack trace
  }
});
```
On ne renvoie plus l'utilisateur ici. Si l'écran a besoin de son prénom, il appelle `GET /v1/users/:id`, qui ne renvoie que les champs publics.
