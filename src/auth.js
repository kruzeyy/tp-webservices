// Bloc 2, étapes 2, 3 et 10 : les jetons.
// HS256 : une seule clé, qui signe et vérifie. Suffisant ici, car c'est la même API qui émet et vérifie les jetons.
import jwt from 'jsonwebtoken';

export const ROLES = ['client', 'courier', 'admin'];
export const PARTNER_TTL_SEC = 30 * 24 * 3600; // 30 jours, et révocable à tout moment
export const DELEGATED_TTL_SEC = 60 * 60; // bonus OAuth : 1 heure, et révocable par le client

const ISSUER = 'miamzy-api';
const AUDIENCE = 'miamzy-api';
const ALGORITHM = 'HS256';
const BEARER = /^Bearer ([\w-]+\.[\w-]+\.[\w-]*)$/;

export class TokenError extends Error {
  constructor(message, { expired = false } = {}) {
    super(message);
    this.expired = expired;
  }
}

export function createAuth({ secret, accessTtlSec }) {
  const signOptions = { algorithm: ALGORITHM, issuer: ISSUER, audience: AUDIENCE };

  return {
    accessTtlSec,

    // Le strict minimum : qui (sub) et avec quel rôle. Jamais d'e-mail, de téléphone ni de mot de passe :
    // un JWT est signé, pas chiffré, tout le monde peut le lire.
    signAccessToken(user) {
      return jwt.sign({ typ: 'access', role: user.role }, secret, {
        ...signOptions, subject: String(user.id), expiresIn: accessTtlSec,
      });
    },

    // Jeton partenaire : un droit précis (scope) sur un seul restaurant. jti = son numéro en base, pour le révoquer.
    signPartnerToken({ id, restaurantId, scope }) {
      return jwt.sign({ typ: 'partner', scope, rid: restaurantId }, secret, {
        ...signOptions, subject: `partner-${id}`, jwtid: String(id), expiresIn: PARTNER_TTL_SEC,
      });
    },

    // Bonus (étape 12) : jeton délégué par UN client à UNE application, après son accord.
    // jti = numéro de l'accord : le client le révoque, le jeton est refusé à la requête suivante.
    signDelegatedToken({ grantId, userId, clientId, scope }) {
      return jwt.sign({ typ: 'delegated', scope, cid: clientId, uid: userId }, secret, {
        ...signOptions, subject: `app-${clientId}-user-${userId}`, jwtid: String(grantId), expiresIn: DELEGATED_TTL_SEC,
      });
    },

    // verify, jamais decode : on contrôle l'algorithme (liste imposée, donc pas de "none"),
    // la signature, l'expiration, l'émetteur et l'audience. Ensuite seulement on lit le contenu.
    verifyAuthorizationHeader(header) {
      const match = BEARER.exec(header ?? '');
      if (!match) throw new TokenError('En-tête Authorization invalide : attendu "Bearer <jeton>".');

      let payload;
      try {
        payload = jwt.verify(match[1], secret, { algorithms: [ALGORITHM], issuer: ISSUER, audience: AUDIENCE });
      } catch (err) {
        if (err.name === 'TokenExpiredError') {
          throw new TokenError('Jeton expiré : reconnectez-vous avec POST /v1/auth/login.', { expired: true });
        }
        throw new TokenError('Jeton invalide.');
      }
      if (typeof payload.exp !== 'number') throw new TokenError('Jeton invalide.'); // un jeton sans expiration est refusé

      if (payload.typ === 'access' && ROLES.includes(payload.role) && /^\d+$/.test(payload.sub)) {
        return { kind: 'user', id: Number(payload.sub), role: payload.role };
      }
      if (payload.typ === 'partner' && typeof payload.scope === 'string' && Number.isInteger(payload.rid) && /^\d+$/.test(payload.jti ?? '')) {
        return {
          kind: 'partner', id: Number(payload.jti), role: 'partner',
          scopes: payload.scope.split(' '), restaurantId: payload.rid,
        };
      }
      if (payload.typ === 'delegated' && typeof payload.scope === 'string' && Number.isInteger(payload.uid)
          && typeof payload.cid === 'string' && /^\d+$/.test(payload.jti ?? '')) {
        return {
          kind: 'delegated', id: Number(payload.jti), role: 'app',
          scopes: payload.scope.split(' '), userId: payload.uid, clientId: payload.cid,
        };
      }
      throw new TokenError('Jeton invalide.');
    },
  };
}
