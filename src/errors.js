// Toutes les erreurs de l'API passent par ici : une seule forme pour toutes.
// { type, title, status, detail, errors? }  (inspiré de la RFC 9457, application/problem+json)

export class ApiError extends Error {
  constructor(status, type, title, detail, errors) {
    super(detail);
    this.status = status;
    this.type = type;
    this.title = title;
    this.errors = errors;
  }
}

export const badRequest = (detail, errors) =>
  new ApiError(400, 'bad-request', 'Requête invalide', detail, errors);

// Bloc 2 : 401 = on ne sait pas qui vous êtes (pas de jeton, jeton invalide ou expiré).
export const unauthorized = (detail) =>
  new ApiError(401, 'unauthorized', 'Authentification requise', detail);

// Bloc 2 : 403 = on sait qui vous êtes, et c'est non (rôle ou droit du jeton insuffisant).
export const forbidden = (detail) =>
  new ApiError(403, 'forbidden', 'Accès refusé', detail);

export const notFound = (detail) =>
  new ApiError(404, 'not-found', 'Ressource introuvable', detail);

export const conflict = (detail) =>
  new ApiError(409, 'conflict', 'Conflit avec l\'état actuel', detail);

export const unprocessable = (detail, errors) =>
  new ApiError(422, 'unprocessable', 'Requête impossible à traiter', detail, errors);

export const tooManyRequests = (detail) =>
  new ApiError(429, 'rate-limited', 'Trop de requêtes', detail);

export function sendProblem(reply, err) {
  const body = { type: err.type, title: err.title, status: err.status, detail: err.message };
  if (err.errors) body.errors = err.errors;
  if (err.status === 401) reply.header('WWW-Authenticate', 'Bearer');
  return reply.code(err.status).type('application/problem+json; charset=utf-8').send(body);
}

// Traduit n'importe quelle erreur (la nôtre, celle de Fastify, un bug) en réponse au bon format.
export function errorHandler(err, req, reply) {
  if (err instanceof ApiError) return sendProblem(reply, err);

  switch (err.code) {
    case 'FST_ERR_CTP_INVALID_MEDIA_TYPE':
      return sendProblem(reply, new ApiError(415, 'unsupported-media-type', 'Type de contenu non supporté',
        'Envoyez le corps en JSON, avec l\'en-tête Content-Type: application/json.'));
    case 'FST_ERR_CTP_EMPTY_JSON_BODY':
      return sendProblem(reply, badRequest('Le corps de la requête est vide alors que Content-Type vaut application/json.'));
    case 'FST_ERR_CTP_BODY_TOO_LARGE':
      return sendProblem(reply, new ApiError(413, 'payload-too-large', 'Corps trop volumineux',
        'Le corps de la requête dépasse la taille autorisée.'));
  }

  // JSON illisible : Fastify lève une SyntaxError avec statusCode 400.
  if (err instanceof SyntaxError || err.code === 'FST_ERR_CTP_INVALID_JSON_BODY') {
    return sendProblem(reply, new ApiError(400, 'invalid-json', 'JSON illisible',
      `Le corps n'est pas du JSON valide : ${err.message}`));
  }

  // Autre erreur 4xx connue de Fastify.
  if (err.statusCode >= 400 && err.statusCode < 500) {
    return sendProblem(reply, badRequest(err.message));
  }

  // Bug ou panne : on le note dans les logs, mais on ne montre jamais la stack au client.
  req.log.error(err);
  return sendProblem(reply, new ApiError(500, 'internal-error', 'Erreur interne',
    'Une erreur inattendue est survenue. Réessayez plus tard.'));
}

export function notFoundHandler(req, reply) {
  return sendProblem(reply, new ApiError(404, 'route-not-found', 'Route introuvable',
    `La route ${req.method} ${req.url} n'existe pas. Consultez openapi.yaml.`));
}
