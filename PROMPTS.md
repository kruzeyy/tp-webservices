# Journal de prompts — Maxime Pontus (solo)

IA utilisée : un assistant de code (IA générative), dans VS Code.

## Partie 1 — Études de cas
**Ce qu'on a demandé à l'IA :**
> Remplir REPONSES.md pour les 10 cas, puis réécrire les réponses de façon plus claire et plus directe.

**Ce qu'elle a bien fait :**
- Elle a suivi le format du sujet pour chaque cas : un tableau (où est le problème, quel dégât, quel principe), puis la correction.
- Chaque réponse donne un « parce que » et un dégât concret, comme le demande la règle du TP.
- Elle a repéré les cas qui cachent deux problèmes (par exemple le `delete=true` dans un `GET` au cas 1, et l'ordre insertion / débit au cas 4).

**Ce qu'on a dû corriger, et pourquoi :**
- La première version était trop longue et trop scolaire. On a demandé une réécriture plus courte et plus directe, parce que chaque cas doit pouvoir se présenter en deux minutes au tableau.
- On a relu chaque cas pour vérifier qu'on savait défendre la réponse à l'oral, sans les notes.

## Étapes 0 à 9 — L'API
**Ce qu'on a demandé à l'IA :**
> Coder l'API Miamzy en Node + Fastify + SQLite sur le port 3001, en commençant par le contrat OpenAPI et le journal de décisions, puis les étapes 1 à 9 du sujet.

**Ce qu'elle a bien fait :**
- Elle a respecté l'ordre demandé : le contrat `openapi.yaml` et `DECISIONS.md` ont été commités avant le code (commit « Étape 0 »).
- Elle a gardé une architecture simple (un seul serveur, SQLite intégré à Node), sans dépendance inutile.
- Elle a centralisé les erreurs dans une seule fonction (`src/errors.js`) et les champs exposés dans une liste blanche (`src/serializers.js`).
- Les tests vérifient le résultat métier (nombre de paiements en base, lignes lues, champs présents) et pas seulement le code HTTP.

**Ce qu'on a dû corriger, et pourquoi :**
- **Vérifier que les tests peuvent échouer.** Un test vert ne prouve rien tout seul (cas 9 de la partie 1). On a saboté volontairement le paiement (le serveur ignore une clé d'idempotence déjà vue) : le test du double paiement passe au rouge, les autres restent verts. Le résultat est dans `preuves/etape8-test-rouge-sabotage.txt`.
- **Preuves écrasées par erreur.** On a relancé `scripts/preuves.sh` sans avoir fait `npm run seed` avant. L'API répondait des 500, et le script a réécrit tous les fichiers de `preuves/` avec ces erreurs. Il a aussi supprimé les deux preuves de l'étape 8, parce qu'il vide le dossier sans les recréer. On s'en est rendu compte en relisant le diff avant de commiter, et on a restauré les bonnes versions avec `git checkout -- preuves/`. À retenir : toujours lancer `npm run seed && npm start` avant de générer les preuves.

---

# Journal de prompts, bloc 2 — Maxime Pontus (solo)

## Partie 1 — Études de cas (`REPONSES-BLOC2.md`)
**Ce qu'on a demandé à l'IA :**
> Fais tout le TP à ma place, y compris les études de cas.

Les réponses de `REPONSES-BLOC2.md` ont été rédigées avec l'IA. Le professeur a autorisé l'IA pour cette partie : l'interdiction écrite dans l'énoncé n'est plus d'actualité.

**Ce qu'elle a bien fait :**
- Pour chaque cas : la faille, ce qu'un attaquant en fait concrètement (chiffres, étapes), la règle du cours et une correction en code.
- Elle a relevé les détails piégeux : `LIKE '%%'` qui renvoie toute la table au cas 7, la route du cas 9 qui marche sans aucun jeton.

**Ce qu'on a dû corriger, et pourquoi :**
- À relire et à s'approprier avant la mise en commun : chaque réponse doit pouvoir être expliquée au tableau en deux minutes, sans notes.

## Partie 2 — Sécuriser l'API (étapes 1 à 12)
**Ce qu'on a demandé à l'IA :**
> Voici l'énoncé du TP 2. Fais la partie 2 (étapes 1 à 11), à partir de l'API du TP 1 telle qu'elle est. Puis : fais tout, y compris le bonus.

**Ce qu'elle a bien fait :**
- Elle est partie du code existant sans le réécrire : format d'erreur, validation, pagination et paiement idempotent du TP 1 sont réutilisés.
- Elle a placé le contrôle d'accès à un seul endroit (hook `onRequest`), avec un refus par défaut : une route sans règle empêche l'API de démarrer.
- Elle a utilisé `jwt.verify` avec l'algorithme imposé, jamais `jwt.decode`.
- Elle a écrit un test par attaque du cours, qui vérifie le refus et l'état de la base.

**Ce qu'on a dû corriger ou vérifier, et pourquoi :**
- **Une faille du TP 1 repérée en relisant :** le compteur de requêtes comptait par en-tête `X-Api-Key`, que personne ne vérifiait. En changeant cet en-tête à chaque requête, on n'était jamais limité. Il compte maintenant par compte vérifié, et un test le prouve.
- **Les tests ont été sabotés volontairement**, pour vérifier qu'ils peuvent échouer : sans contrôle du propriétaire, avec `decode` au lieu de `verify`, avec du texte collé dans la requête SQL, avec `role` modifiable. Chaque sabotage fait passer au moins un test au rouge (`preuves/bloc2/etape11-sabotage.txt`).
- **Le contrat a été vérifié avec un validateur OpenAPI** (`@apidevtools/swagger-parser`). Il a trouvé une erreur : une description contenant une virgule cassait le YAML. On l'a corrigée.
- **Le script de preuves du TP 1** effaçait tout le dossier `preuves/`, y compris les preuves de l'étape 8 du TP 1, et il n'aurait plus obtenu que des 401. Il est désactivé, et le script du bloc 2 ne supprime que ses propres fichiers.
- **Les mots de passe des 300 utilisateurs générés** étaient `motdepasse1`, `motdepasse2`… avec un scrypt au coût réduit. Ce sont maintenant des mots de passe aléatoires au coût normal : personne ne peut se connecter avec ces comptes.
- **Le bonus a été testé de bout en bout dans un vrai navigateur** (Chrome, captures `preuves/bloc2/etape12-*.png`), avec l'application partenaire sur son propre port, en plus des 8 tests automatiques. Le sabotage 5 (ne plus vérifier la révocation) fait passer 2 tests au rouge.
- **Le script de preuves du bloc 2** supprimait tous les fichiers `etape*.txt`, donc aussi la preuve des sabotages et celle du bonus. Il ne supprime plus que ses propres fichiers.
- **SonarCloud a bloqué le premier envoi du TP 2** (note de sécurité E). Il a trouvé une faille XSS dans l'application de démo StatResto : du texte reçu de l'API (numéros de commande, puis le message `detail` des erreurs) entrait dans la page. Un premier correctif, avec un échappement fait à la main, n'a pas suffi pour l'analyse. La page n'affiche donc plus aucun texte venu de Miamzy : des messages fixes choisis selon le code HTTP, des nombres convertis avec `Number()`, des statuts pris dans une liste connue. Elle interdit aussi l'exécution de scripts (en-tête CSP). Il a aussi relevé les mots de passe des comptes de démo, écrits dans `seed.js` et dans le script de preuves : ils sont maintenant lus dans `.env` (`DEMO_PASSWORD`) et masqués dans les preuves. Les mots de passe de test sont tirés au hasard.
