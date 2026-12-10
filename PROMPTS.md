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
