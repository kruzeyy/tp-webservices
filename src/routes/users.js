import { notFound, unprocessable } from '../errors.js';
import { toPublicUser } from '../serializers.js';
import { checkText, parseId, requireObject } from '../validation.js';

// Bloc 2, étape 7 : les seuls champs qu'un utilisateur peut modifier sur son profil.
// role, email, password_hash, id… ne sont pas dans la liste : ils n'entrent jamais, même s'ils sont envoyés.
const EDITABLE_FIELDS = { firstName: 'first_name', lastName: 'last_name', city: 'city' };
const PROFILE_SQL = 'SELECT id, first_name, last_name, city, role, created_at FROM users WHERE id = ?';

export default async function usersRoutes(app) {
  const { db } = app;
  const anyUser = { access: { roles: ['client', 'courier', 'admin'] } };

  // Bloc 2, étape 4 : chacun ne voit que son propre profil (l'admin voit tout).
  // Le profil d'un autre : 404, la même réponse que pour un utilisateur qui n'existe pas.
  const ownProfileOr404 = (req, userId) => {
    if (req.identity.role !== 'admin' && req.identity.id !== userId) throw notFound(`L'utilisateur ${userId} n'existe pas.`);
  };

  // Besoin 5 : consulter le profil d'un utilisateur
  app.get('/v1/users/:userId', { config: anyUser }, async (req) => {
    const userId = parseId(req.params.userId, 'userId');
    ownProfileOr404(req, userId);
    // Double protection : on ne lit que les colonnes publiques (pas de SELECT *),
    // et toPublicUser ne recopie que les champs autorisés.
    const row = db.prepare(PROFILE_SQL).get(userId);
    if (!row) throw notFound(`L'utilisateur ${userId} n'existe pas.`);
    return toPublicUser(row);
  });

  // Bloc 2, étape 7 : modifier SON profil. Seulement prénom, nom et ville.
  app.patch('/v1/users/:userId', { config: anyUser }, async (req) => {
    const userId = parseId(req.params.userId, 'userId');
    if (req.identity.id !== userId) throw notFound(`L'utilisateur ${userId} n'existe pas.`);
    requireObject(req.body, '{ "city": "Lyon" }');

    const updates = [];
    const errors = [];
    for (const [field, column] of Object.entries(EDITABLE_FIELDS)) {
      if (req.body[field] === undefined) continue;
      const e = checkText(req.body[field], field);
      if (e) errors.push(e);
      else updates.push([column, req.body[field].trim()]);
    }
    if (errors.length) throw unprocessable('Certains champs du profil sont invalides.', errors);
    if (updates.length === 0) {
      throw unprocessable(`Rien à modifier. Champs modifiables : ${Object.keys(EDITABLE_FIELDS).join(', ')}.`);
    }

    // Les noms de colonnes viennent de EDITABLE_FIELDS (écrits dans le code), jamais du client.
    // Les valeurs passent à part, en paramètres.
    const setClause = updates.map(([column]) => `${column} = ?`).join(', ');
    db.prepare(`UPDATE users SET ${setClause} WHERE id = ?`).run(...updates.map(([, v]) => v), userId);
    return toPublicUser(db.prepare(PROFILE_SQL).get(userId));
  });
}
