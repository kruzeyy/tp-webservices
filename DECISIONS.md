# Journal de décisions — Maxime Pontus (solo)

Langage et framework choisis : Node.js 22 + Fastify
Base de données choisie : SQLite (module `node:sqlite` intégré à Node)

| Étape | Ce qu'on a décidé | Pourquoi | Ce qu'on a écarté |
|-------|-------------------|----------|-------------------|
| 0 | Node + Fastify + SQLite. Contrat OpenAPI (`openapi.yaml`) écrit avant le code. Ressources : `orders`, `restaurants/{id}/orders`, `orders/{id}/payments`, `users`. Prix en centimes entiers, dates ISO 8601 UTC. | 5 routes, un seul serveur : pas besoin de plus. SQLite tient dans un fichier, rien à installer. Fastify gère bien le JSON et les erreurs de parsing. Les centimes évitent les erreurs d'arrondi des nombres à virgule. | Microservices, Docker, PostgreSQL : trop lourd pour 5 routes. Prix en euros décimaux (`24.9`) : arrondis faux. Timestamps Unix : illisibles et ambigus (secondes ou millisecondes). |
