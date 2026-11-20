import { badRequest } from './errors.js';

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

// Vérifie la forme du corps de création de commande.
// Les erreurs de forme (types) donnent un 400. Le panier vide est traité à part (422) dans la route.
export function checkCreateOrderShape(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw badRequest('Le corps doit être un objet JSON : { "userId": 1, "items": [{ "dishId": 1, "quantity": 2 }] }.');
  }
  const errors = [];
  if (!isPositiveInt(body.userId)) errors.push({ field: 'userId', message: 'entier positif obligatoire' });
  if (!Array.isArray(body.items)) {
    errors.push({ field: 'items', message: 'tableau obligatoire, ex. [{ "dishId": 1, "quantity": 2 }]' });
  } else {
    body.items.forEach((item, i) => {
      if (item === null || typeof item !== 'object') {
        errors.push({ field: `items[${i}]`, message: 'objet { dishId, quantity } attendu' });
        return;
      }
      if (!isPositiveInt(item.dishId)) errors.push({ field: `items[${i}].dishId`, message: 'entier positif obligatoire' });
      if (!Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 99) {
        errors.push({ field: `items[${i}].quantity`, message: 'entier entre 1 et 99' });
      }
    });
  }
  if (body.promoCode !== undefined && body.promoCode !== null &&
      (typeof body.promoCode !== 'string' || body.promoCode.trim() === '' || body.promoCode.length > 30)) {
    errors.push({ field: 'promoCode', message: 'texte de 1 à 30 caractères, facultatif' });
  }
  if (errors.length) throw badRequest('Le corps de la commande contient des champs invalides.', errors);
}
