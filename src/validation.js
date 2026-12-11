import { badRequest, unprocessable } from './errors.js';

export const DEFAULT_LIMIT = 20;
export const MAX_LIMIT = 100;

const isPositiveInt = (n) => Number.isInteger(n) && n > 0;

// "12" -> 12. Refuse "abc", "1.5", "-3", "0", "12abc".
export function parseId(value, name) {
  const n = /^\d+$/.test(String(value)) ? Number(value) : NaN;
  if (!isPositiveInt(n)) {
    throw badRequest(`${name} doit être un entier positif (reçu : "${value}").`, [
      { field: name, message: 'entier positif attendu' },
    ]);
  }
  return n;
}

export function parseLimit(value) {
  if (value === undefined) return DEFAULT_LIMIT;
  const n = /^\d+$/.test(String(value)) ? Number(value) : NaN;
  if (!Number.isInteger(n) || n < 1 || n > MAX_LIMIT) {
    throw badRequest(`limit doit être un entier entre 1 et ${MAX_LIMIT} (reçu : "${value}"). Pour aller plus loin, utilisez nextCursor.`, [
      { field: 'limit', message: `entier entre 1 et ${MAX_LIMIT}` },
    ]);
  }
  return n;
}

export function parseCursor(value) {
  if (value === undefined) return 0;
  const n = /^\d+$/.test(String(value)) ? Number(value) : NaN;
  if (!Number.isInteger(n)) {
    throw badRequest(`cursor doit être la valeur nextCursor d'une page précédente (reçu : "${value}").`, [
      { field: 'cursor', message: 'entier positif ou nul attendu' },
    ]);
  }
  return n;
}

// Bloc 2, étape 7 : on ne lit que les champs prévus. Tout le reste est ignoré :
// userId (l'identité vient du jeton), un prix, un total, un statut… n'entrent jamais en base.
// Erreur de type (texte au lieu d'un nombre) : 400. Valeur hors des bornes (quantité négative) : 422.
export function checkCreateOrder(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw badRequest('Le corps doit être un objet JSON : { "items": [{ "dishId": 1, "quantity": 2 }] }.');
  }
  const typeErrors = [];
  const valueErrors = [];
  if (!Array.isArray(body.items)) {
    typeErrors.push({ field: 'items', message: 'tableau obligatoire, ex. [{ "dishId": 1, "quantity": 2 }]' });
  } else {
    body.items.forEach((item, i) => {
      if (item === null || typeof item !== 'object') {
        typeErrors.push({ field: `items[${i}]`, message: 'objet { dishId, quantity } attendu' });
        return;
      }
      if (!Number.isInteger(item.dishId)) typeErrors.push({ field: `items[${i}].dishId`, message: 'entier obligatoire' });
      else if (item.dishId < 1) valueErrors.push({ field: `items[${i}].dishId`, message: 'entier positif' });
      if (!Number.isInteger(item.quantity)) typeErrors.push({ field: `items[${i}].quantity`, message: 'entier obligatoire' });
      else if (item.quantity < 1 || item.quantity > 99) valueErrors.push({ field: `items[${i}].quantity`, message: 'entier entre 1 et 99' });
    });
  }
  if (body.promoCode !== undefined && body.promoCode !== null) {
    if (typeof body.promoCode !== 'string') typeErrors.push({ field: 'promoCode', message: 'texte attendu' });
    else if (body.promoCode.trim() === '' || body.promoCode.length > 30) valueErrors.push({ field: 'promoCode', message: 'texte de 1 à 30 caractères, facultatif' });
  }
  if (typeErrors.length) throw badRequest('Le corps de la commande contient des champs invalides.', typeErrors);
  if (valueErrors.length) throw unprocessable('Certaines valeurs de la commande ne sont pas permises.', valueErrors);

  // On ne garde que ce qui est prévu.
  return {
    items: body.items.map((it) => ({ dishId: it.dishId, quantity: it.quantity })),
    promoCode: body.promoCode ?? null,
  };
}

// Vérifie un texte court (prénom, ville…). Renvoie l'erreur à ajouter, ou null.
export function checkText(value, field, { min = 1, max = 50 } = {}) {
  if (typeof value !== 'string' || value.trim().length < min || value.trim().length > max) {
    return { field, message: `texte de ${min} à ${max} caractères` };
  }
  return null;
}

export function requireObject(body, example) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw badRequest(`Le corps doit être un objet JSON, par exemple ${example}.`);
  }
}
