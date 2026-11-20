import { notFound } from '../errors.js';
import { toPublicUser } from '../serializers.js';
import { parseId } from '../validation.js';

export default async function usersRoutes(app) {
  const { db } = app;

  // Besoin 5 : consulter le profil d'un utilisateur
  app.get('/v1/users/:userId', async (req) => {
    const userId = parseId(req.params.userId, 'userId');
    // Double protection : on ne lit que les colonnes publiques (pas de SELECT *),
    // et toPublicUser ne recopie que les champs autorisés.
    const row = db.prepare('SELECT id, first_name, last_name, city, created_at FROM users WHERE id = ?').get(userId);
    if (!row) throw notFound(`L'utilisateur ${userId} n'existe pas.`);
    return toPublicUser(row);
  });
}
