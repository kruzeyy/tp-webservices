# Études de cas, bloc 2 — Groupe : Maxime Pontus (solo)

## Cas 1 — Le bulletin de Léa
- **Le problème :** la route vérifie que Léa est connectée (jeton valide), mais jamais que le bulletin demandé est le sien. Elle cherche le bulletin par son numéro, et c'est tout.
- **Ce que l'attaquant peut faire, concrètement :** Léa appelle `/v1/bulletins/2088` et reçoit le bulletin d'un autre élève : notes, appréciations, absences. Il suffit d'une boucle sur les numéros : `for i in $(seq 1 3000); do curl -H "Authorization: Bearer $JETON" .../v1/bulletins/$i; done`. À 50 requêtes par seconde, les 1 500 bulletins d'un lycée sont récupérés en **moins d'une minute**, sans aucune compétence technique.
- **La règle du cours :** règle 1, « connecté ne veut pas dire autorisé ». Contrôle d'accès par objet (BOLA / IDOR), OWASP API1:2023.
- **Ce que vérifie la route :** que le jeton est valide (qui es-tu ?) et que le bulletin existe. **Ce qu'elle ne vérifie pas :** que ce bulletin appartient à Léa (as-tu le droit sur cet objet ?).
- **Notre correction :**
  ```js
  app.get('/v1/bulletins/:id', verifierJeton, async (req, res) => {
    // Le propriétaire fait partie de la recherche. L'identité vient du jeton, jamais de l'URL.
    const bulletin = await db.bulletins.findOne({ id: req.params.id, eleveId: req.user.id });
    if (!bulletin) return erreur(res, 404, 'Bulletin introuvable.');
    res.json(versBulletinPublic(bulletin));
  });
  ```
  Pour les professeurs et les parents, la règle s'élargit (élèves de ses classes, ses enfants), mais toujours dans la requête.
  Bulletin d'un autre : **404**, avec la même réponse qu'un bulletin inexistant. Un 403 dirait « ce bulletin existe, mais pas pour toi » : l'attaquant apprendrait quels numéros existent, et combien d'élèves a l'école. Le 404 ne lui apprend rien.

## Cas 2 — Deux réponses, une nuit agitée
- **Le problème :** deux failles. (1) La route de connexion accepte un nombre illimité d'essais : 40 000 appels en 3 heures depuis la même adresse, sans blocage ni alerte. (2) Les messages d'erreur sont différents selon que le compte existe (401 « Mot de passe incorrect pour ce compte ») ou non (404 « Aucun compte avec cet e-mail »).
- **Ce qui s'est passé cette nuit :** une **attaque par force brute** (par dictionnaire) : un script a essayé une liste de mots de passe courants sur des comptes. Si les couples e-mail / mot de passe viennent d'une fuite d'un autre site, c'est du **credential stuffing**.
- **Ce que l'attaquant peut faire, concrètement :** en comparant les deux réponses, il sait **quels e-mails ont un compte** (énumération des comptes). Il trie sa liste, ne garde que les vrais clients, puis essaie les mots de passe les plus courants (`azerty`, `123456`, `Paul2024`…) sur ces comptes seulement. À 40 000 essais par nuit, sans limite, il finit par entrer dans des comptes : commandes passées avec la carte enregistrée, adresses de livraison volées. La liste des clients vaut aussi de l'argent pour du hameçonnage ciblé.
- **La règle du cours :** règle 2, « on ne laisse jamais essayer à l'infini ». Authentification cassée, OWASP API2:2023.
- **Notre correction, trois protections :**
  1. **Limiter les essais, par compte ET par adresse IP :** 5 échecs sur un compte, puis blocage de 15 minutes. 20 échecs depuis une IP, puis blocage. Pendant le blocage, même le bon mot de passe est refusé. Délai temporaire, jamais définitif : sinon n'importe qui bloque le compte de Paul pour toujours.
  2. **Le même message dans les deux cas** (compte inexistant ou mauvais mot de passe), et le même temps de réponse (on calcule un hachage même quand le compte n'existe pas).
  3. **Un second facteur** (code d'une appli d'authentification) pour les comptes sensibles, et une **alerte** quand les échecs s'enchaînent (40 000 appels la nuit doivent réveiller quelqu'un).
  Et en plus : des mots de passe hachés avec bcrypt ou Argon2, pour qu'une fuite de la base ne donne rien.

  La réponse une fois protégée, pour un mauvais mot de passe comme pour un compte inconnu :
  ```http
  HTTP/1.1 401 Unauthorized
  Content-Type: application/problem+json

  { "type": "unauthorized", "title": "Identifiants incorrects", "status": 401,
    "detail": "Identifiants incorrects." }
  ```
  Après 5 échecs sur le compte :
  ```http
  HTTP/1.1 429 Too Many Requests
  Retry-After: 900
  Content-Type: application/problem+json

  { "type": "rate-limited", "title": "Trop de tentatives", "status": 429,
    "detail": "Trop de tentatives de connexion. Réessayez dans 15 minutes." }
  ```

## Cas 3 — Qui es-tu ? Je te crois sur parole
- **Le problème :** la fonction **lit** le jeton sans le **vérifier**. `atob` décode le contenu (du base64), mais personne ne contrôle la signature. Le serveur croit tout ce qui est écrit dans le jeton.
- **Ce que fait la fonction :** elle coupe l'en-tête, prend le morceau du milieu, le décode et lit `sub` et `role`. **Ce qu'elle ne fait pas :** vérifier la signature, l'algorithme, l'expiration, l'émetteur. Elle plante aussi (500) quand l'en-tête `Authorization` est absent.
- **Ce que l'attaquant peut faire, concrètement :** un membre veut devenir coach.
  1. Il se connecte normalement et récupère son jeton `xxxxx.yyyyy.zzzzz` dans l'appli (ou l'onglet réseau).
  2. Il décode le morceau du milieu `yyyyy` sur jwt.io : `{ "sub": 318, "role": "membre" }`.
  3. Il remplace `"membre"` par `"coach"` et réencode en base64.
  4. Il renvoie `xxxxx.<nouveau milieu>.zzzzz` : la signature est fausse, mais personne ne la regarde. Il est coach.

  Il peut aussi changer `sub` pour se faire passer pour n'importe quel membre, ou mettre `"role": "admin"`.
- **Ce qui manque dans le jeton :** une **date d'expiration** (`exp`, et `iat`). Les jetons ne sont jamais renouvelés : un jeton volé (Wi-Fi public, ordinateur partagé, journal d'erreurs) **marche pour toujours**. On ne peut pas le couper, même en changeant le mot de passe du membre.
- **La règle du cours :** règle 3, « un jeton se vérifie à chaque requête ». JWT, OWASP API2:2023.
- **Notre correction :** la fonction vérifie, dans l'ordre :
  1. l'en-tête est présent et de la forme `Bearer <jeton>`, sinon 401 ;
  2. l'**algorithme** fait partie de la liste imposée par le serveur (`HS256`), sans faire confiance à l'en-tête du jeton. `none` est refusé ;
  3. la **signature**, recalculée avec la clé du serveur (32 caractères aléatoires au moins, rangée hors du code) ;
  4. l'**expiration** (`exp`), avec des jetons de 15 minutes et un jeton de rafraîchissement ;
  5. l'**émetteur** et l'**audience** ;
  6. seulement ensuite, la lecture de `sub` et `role`.
  ```js
  function utilisateurCourant(req) {
    const [type, token] = (req.headers.authorization ?? '').split(' ');
    if (type !== 'Bearer' || !token) throw erreur401('Jeton manquant');
    const contenu = jwt.verify(token, process.env.JWT_SECRET, {
      algorithms: ['HS256'], issuer: 'salle-api', audience: 'salle-app',
    }); // lève une erreur -> 401 si signature fausse, algorithme refusé ou jeton expiré
    return { id: contenu.sub, role: contenu.role };
  }
  ```

## Cas 4 — Le partenaire nutrition
- **Le problème :** NutriApp a une clé d'API unique qui ouvre les données de santé de **tous** les adhérents. La clé ne dit ni pour quel adhérent, ni pour quelle action, et aucun adhérent n'a donné son accord.
- **À combien d'adhérents NutriApp a-t-elle accès ?** Aux **12 000**. Elle ne devrait avoir accès qu'aux **300** qui utilisent NutriApp et qui ont dit oui, soit 2,5 %. Il suffit de faire défiler `/members/1`, `/members/2`… pour aspirer 11 700 dossiers de santé de personnes qui n'ont jamais entendu parler de NutriApp.
- **Qui a donné son accord ?** Personne. Ni les 11 700, ni même les 300 pour ce partage précis. Le poids, la fréquence cardiaque et les blessures sont des **données de santé**, des données sensibles au sens de l'article 9 du RGPD : leur partage demande le **consentement explicite** de la personne. C'est une violation du RGPD. Sanction possible : jusqu'à 20 M€ ou 4 % du chiffre d'affaires, en plus de la perte de confiance.
- **NutriApp se fait pirater, et sa clé fuit :** il faut **révoquer la clé immédiatement**. Mais c'est la seule clé : la couper coupe **les 300 utilisateurs d'un coup**, qui n'ont plus de suivi jusqu'à ce qu'une nouvelle clé soit installée. On ne peut pas couper seulement l'accès volé. Pendant ce temps, les données des 12 000 adhérents ont pu être aspirées. Il faut **notifier la CNIL sous 72 heures**, et prévenir les adhérents concernés, puisqu'il s'agit de données de santé.
- **La règle du cours :** règle 4, « on délègue un accès limité ». OAuth 2 et les scopes.
- **Notre correction, le fonctionnement qu'il aurait fallu (OAuth 2, parcours Authorization Code + PKCE) :**
  1. NutriApp est **enregistrée une seule fois** auprès de la salle : elle reçoit un identifiant d'application et une adresse de retour autorisée.
  2. Dans NutriApp, l'adhérent clique sur « Connecter ma salle de sport ». NutriApp le **renvoie vers le site de la salle**.
  3. Il se connecte **chez la salle**, avec son mot de passe de la salle. NutriApp ne le voit jamais.
  4. La salle affiche : « NutriApp souhaite lire votre poids et votre fréquence cardiaque. **Refuser / Autoriser** ».
  5. S'il autorise, la salle renvoie vers NutriApp avec un **code** à usage unique, valable quelques secondes.
  6. NutriApp échange ce code, **de serveur à serveur**, contre un **jeton limité** : un seul adhérent (le sien), un seul droit (`health:read`), une durée courte, avec un jeton de rafraîchissement.
  7. L'API de la salle vérifie à chaque requête que le jeton porte le droit `health:read` et que `/members/{id}` est bien l'adhérent du jeton. Sinon : 403.

  L'adhérent peut **retirer son accord** dans son espace de la salle : seul son jeton est coupé. En cas de fuite, on révoque les jetons de NutriApp sans toucher aux autres partenaires, et la fuite se limite aux 300 personnes qui avaient accepté.

## Cas 5 — Le bouton invisible
- **Le problème :** la seule protection de l'export est que le bouton n'est pas **affiché** aux vendeurs. L'API, elle, vérifie le jeton (la personne est connectée), mais pas son rôle.
- **Ce que l'attaquant peut faire, concrètement :** oui, un vendeur connecté obtient l'export. Il lui suffit d'appeler `GET /v1/admin/export-clients` avec son propre jeton, et il reçoit **tout le fichier clients** : noms, adresses, téléphones, historique d'achats. Il peut l'emporter chez un concurrent en partant, ou le revendre.
  **Comment il trouve l'adresse :** dans le code JavaScript de l'application, que chaque navigateur télécharge (la route y est écrite en clair, à côté du bouton). Dans l'onglet réseau du navigateur d'un collègue administrateur. Dans la documentation de l'API. Ou simplement en devinant : `/admin` est la première chose qu'on essaie.
- **Où est la règle aujourd'hui :** dans le front (`{user.isAdmin && <button>}`), c'est-à-dire chez le client, que l'attaquant contrôle. **Où elle devrait être :** dans l'API, devant la route, sous la forme d'un contrôle de rôle refusé par défaut.
- **Différence avec le cas 1 :** les deux sont des problèmes d'autorisation, mais pas au même niveau. Au **cas 1**, autorisation **par objet** (BOLA) : Léa a le droit de lire un bulletin, mais pas **celui-là**. Au **cas 5**, autorisation **par fonction** (BFLA) : le vendeur n'a le droit de faire **cette action** sur aucun objet. Il faut les deux contrôles.
- **La règle du cours :** règle 5, « une route sans règle est fermée ». OWASP API5:2023.
- **Notre correction :**
  ```js
  // Le rôle est lu dans le jeton VÉRIFIÉ, et contrôlé par l'API.
  app.get('/v1/admin/export-clients', verifierJeton, exigerRole('admin'), async (req, res) => {
    res.json(await db.clients.findAll({ select: CHAMPS_EXPORT })); // liste blanche des champs exportés
  });

  function exigerRole(...roles) {
    return (req, res, next) => roles.includes(req.user.role)
      ? next()
      : erreur(res, 403, 'Cette action est réservée aux administrateurs.');
  }
  ```
  Et le refus par défaut : toute route sans `exigerRole` est refusée, pour qu'un oubli se voie tout de suite.
  Réponse reçue par le vendeur :
  ```http
  HTTP/1.1 403 Forbidden
  Content-Type: application/problem+json

  { "type": "forbidden", "title": "Accès refusé", "status": 403,
    "detail": "Cette action est réservée aux administrateurs." }
  ```
  403 et pas 401 : on sait qui il est (jeton valide), mais c'est non.

## Cas 6 — Le tarif qui n'existe pas
- **Le problème :** la route recopie **tout le corps** de la requête dans la base (`...req.body`). Le client choisit lui-même quelles colonnes il remplit, y compris le prix et la validation du billet.
- **Les trois choses anormales dans la requête d'hier :**
  1. `"tarif": "agent"`, un tarif qui n'est pas dans la liste (plein, jeune, senior) : un tarif réservé au personnel ;
  2. `"prix": 0` : le prix est envoyé par le client, et il a choisi 0 € ;
  3. `"valide": true` : le billet se déclare lui-même validé, sans paiement ni contrôle.
- **Ce que l'attaquant peut faire, concrètement :** voyager gratuitement, sans limite, sur n'importe quel trajet, et le partager : le script se diffuse sur un forum en une soirée. Avec `...req.body`, il peut aussi écrire dans toute autre colonne de la table (`id`, `date_emission`, `classe`…).
- **Pourquoi la liste déroulante n'a rien empêché :** elle n'existe que dans l'appli. L'attaquant n'utilise pas l'appli : il envoie sa requête lui-même avec curl ou Postman, avec le contenu qu'il veut. Le formulaire aide l'utilisateur honnête, il ne protège rien.
- **Champs que le client a le droit d'envoyer :** `trajet` et `tarif` (et éventuellement la date ou le passager). **Champs calculés par le serveur :** `prix` (à partir du trajet et du tarif en base), `valide` (après paiement), `userId` (depuis le jeton), `id`, la date d'émission. Le droit au tarif jeune ou senior se vérifie aussi à partir de la date de naissance du profil.
- **La règle du cours :** règle 6, « le formulaire aide, l'API vérifie ». Affectation de masse, OWASP API3:2023.
- **Notre correction :**
  ```js
  const TARIFS = ['plein', 'jeune', 'senior'];

  app.post('/v1/billets', verifierJeton, async (req, res) => {
    const { trajet, tarif } = req.body; // liste blanche : rien d'autre n'entre
    if (!TARIFS.includes(tarif)) {
      return erreur(res, 422, 'Tarif inconnu.', [{ field: 'tarif', message: 'valeurs possibles : plein, jeune, senior' }]);
    }
    const t = await db.trajets.findById(trajet);
    if (!t) return erreur(res, 422, 'Trajet inconnu.', [{ field: 'trajet', message: 'trajet inexistant' }]);
    if (!(await aDroitAuTarif(req.user.id, tarif))) return erreur(res, 422, 'Ce tarif ne correspond pas à votre profil.');

    const billet = await db.billets.insert({
      trajet: t.id, tarif, userId: req.user.id,
      prix: calculerPrix(t, tarif), // calculé par le serveur, en centimes
      valide: false,                // passe à true après le paiement, par une autre route
    });
    res.status(201).json(versBilletPublic(billet));
  });
  ```
  Réponse pour un tarif inconnu :
  ```http
  HTTP/1.1 422 Unprocessable Entity
  Content-Type: application/problem+json

  { "type": "unprocessable", "title": "Requête invalide", "status": 422,
    "detail": "Tarif inconnu.",
    "errors": [{ "field": "tarif", "message": "valeurs possibles : plein, jeune, senior" }] }
  ```

## Cas 7 — La recherche
- **Le problème :** le texte tapé par l'utilisateur est **collé** dans la requête SQL. Ce qui devait être une donnée devient du code SQL.
- **La requête quand `q` vaut `harry` :**
  ```sql
  SELECT * FROM livres WHERE titre LIKE '%harry%'
  ```
- **La requête quand `q` vaut `%' OR '1'='1` :**
  ```sql
  SELECT * FROM livres WHERE titre LIKE '%%' OR '1'='1%'
  ```
  L'apostrophe de l'attaquant ferme la chaîne. `LIKE '%%'` est vrai pour tous les titres : la base renvoie **toute la table** `livres`, avec toutes ses colonnes (`SELECT *`).
- **La table `adherents` est-elle en danger ?** Oui, parce qu'elle est dans la même base et que l'attaquant écrit maintenant du SQL. Avec `UNION`, il ajoute les lignes d'une autre table au résultat :
  ```
  q = ' UNION SELECT id, email, mot_de_passe, telephone, adresse FROM adherents --
  ```
  Il trouve le bon nombre de colonnes en quelques essais. La route n'est même pas protégée : **n'importe qui sur Internet**, sans compte, lit les e-mails, adresses et mots de passe (hachés, au mieux) de tous les adhérents. Selon le pilote de base de données, il peut aussi modifier ou supprimer des tables.
- **La règle du cours :** règle 7, « une donnée n'est jamais du code ». Injection SQL, OWASP Top 10 (A03), CWE-89.
- **Notre correction :** une requête préparée. La structure et les valeurs voyagent séparément.
  ```js
  app.get('/v1/livres', async (req, res) => {
    const q = String(req.query.q ?? '');
    if (q.length > 100) return erreur(res, 422, 'Recherche trop longue (100 caractères au plus).');
    const motif = '%' + q.replace(/[\\%_]/g, (c) => '\\' + c) + '%'; // % et _ cherchés tels quels
    const livres = await db.query(
      "SELECT id, titre, auteur FROM livres WHERE titre LIKE ? ESCAPE '\\' ORDER BY titre LIMIT 20",
      [motif],
    );
    res.json({ data: livres });
  });
  ```
  Avec `%' OR '1'='1`, la base cherche un livre dont le titre contient ce texte : 0 résultat. On ajoute un compte de base avec le minimum de droits (lecture seule sur `livres`) et des erreurs SQL jamais renvoyées au client.
  **Avec un ORM, serait-elle protégée d'office ?** Pour ses méthodes normales (`Livre.findAll({ where: { titre: { [Op.like]: motif } } })`), oui : l'ORM fait des requêtes préparées. Mais **pas d'office** : dès qu'on écrit du SQL brut en collant du texte (`sequelize.query("... LIKE '%" + q + "%'")`), on retombe exactement sur la même faille. L'ORM ne protège que si on l'utilise comme prévu.

## Cas 8 — « C'est bon, je l'ai retirée »
- **Le problème :** la clé a été retirée du fichier, mais elle est **toujours dans l'historique Git**, et le dépôt est public.
- **La clé est-elle encore accessible ?** Oui, pour tout le monde : `git clone` puis `git show 7be0d13:config.js`, ou directement sur GitHub en cliquant sur le commit « ajoute l'envoi d'e-mails ». Des robots parcourent GitHub en continu à la recherche de clés : une clé poussée sur un dépôt public est en général copiée **en quelques minutes**.
- **Ce que l'attaquant peut faire, concrètement :** avec `MAIL_API_KEY`, envoyer des millions de courriels d'hameçonnage **au nom de la startup**. La facture arrive chez elle, et son nom de domaine finit sur les listes noires : ses vrais courriels (factures, mots de passe oubliés) ne sont plus délivrés. Avec `DB_PASSWORD`, si la base est joignable, lire ou effacer toutes les données.
- **Le second problème, indépendant de Git :** `DB_PASSWORD: "admin123"`, un mot de passe **faible, par défaut**, qu'on devine en quelques secondes, même sans lire le dépôt. Plus largement, les secrets sont **écrits dans le code** : tous ceux qui ont le code ont les secrets.
- **La première chose à faire, avant même de toucher au dépôt :** **changer les deux secrets** (rotation). Révoquer la clé chez le fournisseur d'e-mails et en générer une nouvelle, changer le mot de passe de la base. Le secret est déjà copié : le supprimer de l'historique ne le « décopie » pas. Ensuite : lire les journaux du fournisseur (des e-mails envoyés par quelqu'un d'autre ?) et de la base, nettoyer l'historique (`git filter-repo`, puis `push --force`), prévenir l'équipe, et les personnes concernées si des données sont sorties (RGPD).
- **La règle du cours :** règle 8, « un secret dans le code n'en est plus un ». OWASP API8:2023.
- **Notre correction, comment ranger ces deux valeurs :**
  ```js
  // config.js : aucune valeur, seulement des lectures
  module.exports = {
    MAIL_API_KEY: process.env.MAIL_API_KEY,
    DB_PASSWORD: process.env.DB_PASSWORD,
  };
  ```
  Les valeurs vivent dans un fichier `.env` sur chaque poste, **ignoré par Git** (`.env` dans `.gitignore`). On commite un `.env.example` avec les noms des variables, **sans valeurs**. En production : les secrets de l'hébergeur ou un coffre à secrets (Vault, AWS Secrets Manager), avec accès tracés et rotation. Le mot de passe de la base devient une longue valeur aléatoire. Et un outil comme `gitleaks` en hook de pré-commit, ou le *secret scanning* de GitHub, bloque le prochain oubli avant qu'il parte.

## Cas 9 — Neuf lignes, combien de failles ?
- **Le problème :** la route ne vérifie pas qui appelle, laisse le client choisir quel compte il modifie et quelles colonnes il écrit, colle ses données dans le SQL, écrit la clé secrète dans les journaux et renvoie la ligne complète.

### Les failles de sécurité
| # | Ligne | Faille | Règle du cours | Ce que l'attaquant fait |
|---|---|---|---|---|
| 1 | `jwt.decode(req.headers.authorization)` | Le jeton est **lu, jamais vérifié** (pas de signature, pas d'expiration). Pire : `moi` n'est utilisé que dans le `console.log`, et la route fonctionne **sans aucun jeton**. | 3 (JWT) | Il appelle la route sans jeton, ou avec un jeton inventé. |
| 2 | `WHERE id=" + req.body.id` | Le compte modifié vient du **corps de la requête**, pas du jeton. Aucun contrôle du propriétaire. | 1 (contrôle par objet) | Il modifie le profil de n'importe qui : `{"id": 1, "fields": {"email": "pirate@mail.fr"}}`, puis « mot de passe oublié », et il prend le compte de l'admin. |
| 3 | `Object.entries(req.body.fields)` | **Affectation de masse** : le client choisit les colonnes. | 6 (validation) | `{"fields": {"role": "admin"}}` le rend administrateur. Il change aussi `password_hash`, `email` ou `solde`. |
| 4 | `nom + "='" + valeur + "'"` et `"WHERE id=" + req.body.id` | **Injection SQL** : les noms, les valeurs et l'id sont collés dans la requête. | 7 (injection) | `"id": "1 OR 1=1"` modifie **tous** les comptes d'un coup. Une valeur comme `x', role='admin` ajoute une colonne. Avec une sous-requête, il lit d'autres tables. |
| 5 | `console.log(..., process.env.JWT_SECRET)` | La **clé de signature** est écrite dans les journaux à chaque appel. | 8 (secrets) | Toute personne qui lit les journaux (prestataire, outil de logs, fuite) signe des jetons valides pour n'importe quel compte, admin compris, pour toujours. |
| 6 | `SELECT * FROM users` dans la réponse | La réponse renvoie **la ligne complète** : hash du mot de passe, e-mail, téléphone, rôle. | DTO du bloc 1, OWASP API3:2023 | Il récupère les hachés pour les casser hors ligne, et les données personnelles. |
| 7 | `console.log('update par', moi, ...)` | Le contenu du jeton (et donc des données personnelles) part dans les journaux. | 8, et RGPD | Fuite de données personnelles par les journaux. |

### Les défauts vus au bloc 1
1. **Un verbe dans l'URL et la mauvaise méthode :** `POST /api/updateUser`. Il faudrait `PATCH /v1/users/me` : une ressource, et la méthode qui dit « modifier en partie ».
2. **Pas de version** dans l'URL (`/api/` au lieu de `/v1/`) : impossible de faire évoluer la route sans casser les applis installées.
3. **Pas de gestion d'erreur :** un `id` inexistant renvoie 200 avec un tableau vide au lieu d'un 404. Une erreur SQL (fréquente ici) remonte en 500, avec peut-être le message SQL qui guide l'attaquant. Un corps sans `fields` fait planter `Object.entries`.
4. **Pas de DTO en sortie** (`SELECT *`), déjà compté ci-dessus côté sécurité.

### La plus grave
**L'injection SQL (faille 4)**, parce qu'elle ne demande **ni compte, ni jeton** (faille 1) et qu'elle ne se limite pas à cette route : avec `"id": "1 OR 1=1"`, une seule requête anonyme réécrit **tous** les utilisateurs (tous admins, ou tous avec l'e-mail de l'attaquant), et une sous-requête lit n'importe quelle table de la base. Les failles 2 et 3 permettent « seulement » de prendre un compte à la fois. La faille 5 est presque aussi grave (elle donne des jetons admin éternels), mais elle demande d'abord un accès aux journaux.

### La route réécrite
```js
const CHAMPS_MODIFIABLES = { firstName: 'first_name', lastName: 'last_name', city: 'city' };

// PATCH, une ressource, une version. On ne modifie que SON profil : l'identité vient du jeton.
app.patch('/v1/users/me', verifierJeton, async (req, res) => {
  // verifierJeton : jwt.verify(jeton, process.env.JWT_SECRET, { algorithms: ['HS256'] }),
  // sinon 401. Il remplit req.user = { id, role }.
  const corps = req.body;
  if (!corps || typeof corps !== 'object') return erreur(res, 400, 'Corps JSON attendu.');

  // Liste blanche des champs, et valeurs vérifiées. role, email, password_hash… n'entrent jamais.
  const colonnes = [];
  const valeurs = [];
  const erreurs = [];
  for (const [champ, colonne] of Object.entries(CHAMPS_MODIFIABLES)) {
    if (corps[champ] === undefined) continue;
    if (typeof corps[champ] !== 'string' || corps[champ].trim().length < 1 || corps[champ].length > 50) {
      erreurs.push({ field: champ, message: 'texte de 1 à 50 caractères' });
    } else {
      colonnes.push(`${colonne} = ?`); // noms de colonnes écrits dans le code, jamais reçus du client
      valeurs.push(corps[champ].trim());
    }
  }
  if (erreurs.length) return erreur(res, 422, 'Champs invalides.', erreurs);
  if (colonnes.length === 0) return erreur(res, 422, 'Rien à modifier : firstName, lastName ou city.');

  // Requête préparée : les valeurs passent à part.
  await db.query(`UPDATE users SET ${colonnes.join(', ')} WHERE id = ?`, [...valeurs, req.user.id]);

  // Journal sans secret et sans données personnelles.
  req.log.info({ event: 'profile_updated', userId: req.user.id, fields: Object.keys(corps) });

  // DTO : seules les colonnes publiques sortent.
  const [u] = await db.query('SELECT id, first_name, last_name, city FROM users WHERE id = ?', [req.user.id]);
  res.json({ id: u.id, firstName: u.first_name, lastName: u.last_name, city: u.city });
});
```

### Les consignes qu'on aurait données à une IA
> Écris la route `PATCH /v1/users/me` pour modifier son profil.
> - L'identité vient du jeton, vérifié avec `jwt.verify` et l'algorithme HS256 imposé. Jamais `jwt.decode`, jamais d'identifiant pris dans l'URL ou le corps.
> - Champs acceptés : `firstName`, `lastName`, `city`, de 1 à 50 caractères. Tout autre champ est ignoré, en particulier `role`, `email` et `password`. Valeur invalide : 422 au format d'erreur commun.
> - Requêtes préparées uniquement, sans aucun texte reçu collé dans le SQL.
> - Aucun secret ni donnée personnelle dans les journaux. La clé vient de `process.env`.
> - La réponse ne contient que `id`, `firstName`, `lastName`, `city`.
> - Écris aussi les tests : sans jeton, 401. `"role": "admin"`, le rôle ne change pas en base. Une injection dans `city` est enregistrée comme du texte.

Ensuite, on relit ce qu'elle produit en cherchant précisément : `decode` au lieu de `verify`, `req.body` recopié tel quel, du texte concaténé dans une requête, un `SELECT *`, un `console.log` de trop.
