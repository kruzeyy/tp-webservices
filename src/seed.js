// Remplit la base avec des données réalistes : 20 restaurants, 300 utilisateurs, 5 000 commandes.
// Les données sont générées avec une graine fixe : le même seed donne toujours les mêmes données.
import { scryptSync } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { openDb, transaction } from './db.js';

const FIRST_NAMES = ['Samir', 'Léa', 'Hugo', 'Inès', 'Lucas', 'Chloé', 'Yanis', 'Emma', 'Nathan', 'Sarah', 'Karim', 'Manon', 'Tom', 'Jade', 'Adam', 'Louise', 'Noah', 'Camille', 'Rayan', 'Zoé'];
const LAST_NAMES = ['Martin', 'Bernard', 'Dubois', 'Benali', 'Petit', 'Moreau', 'Laurent', 'Nguyen', 'Garcia', 'Roux', 'Fontaine', 'Diallo', 'Mercier', 'Lefèvre', 'Haddad'];
const CITIES = ['Nantes', 'Lyon', 'Paris', 'Lille', 'Bordeaux', 'Rennes'];
const RESTAURANTS = ['Chez Lucie', 'Le Petit Bao', 'Pizza Nonna', 'Burger Factory', 'Sushi Kaze', 'La Cantine Verte', 'Tacos Loco', 'Le Bistrot du Port', 'Curry House', 'Pho 75', 'Mezze & Co', 'Le Kebab d\'Or', 'Poké Bowl Bar', 'La Crêperie', 'Ramen Ichi', 'Green Salad', 'Le Comptoir Libanais', 'Bagel Street', 'Trattoria Roma', 'Le Wok Express'];
const DISHES = ['Menu du jour', 'Plat signature', 'Formule midi', 'Salade', 'Dessert maison', 'Boisson', 'Entrée du chef', 'Plat végétarien'];

// Générateur pseudo-aléatoire avec graine (mulberry32).
function rng(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function seedDatabase(db, { restaurants = 20, users = 300, orders = 5000, seed = 42 } = {}) {
  const rand = rng(seed);
  const int = (min, max) => min + Math.floor(rand() * (max - min + 1));
  const pick = (arr) => arr[int(0, arr.length - 1)];

  // Hash du mot de passe (scrypt, sel aléatoire). Coût réduit pour que le seed reste rapide.
  const hash = (password) => {
    const salt = Math.floor(rand() * 1e16).toString(16).padStart(14, '0');
    return `scrypt$${salt}$${scryptSync(password, salt, 32, { N: 1024 }).toString('hex')}`;
  };

  const end = Date.UTC(2026, 10, 1); // 1er novembre 2026
  const start = end - 180 * 24 * 3600 * 1000; // 6 mois d'historique

  transaction(db, () => {
    const insertUser = db.prepare('INSERT INTO users (first_name, last_name, city, email, phone, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (let i = 1; i <= users; i++) {
      const first = pick(FIRST_NAMES);
      const last = pick(LAST_NAMES);
      const email = `${first}.${last}.${i}`.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '') + '@example.com';
      const phone = `06 ${int(10, 99)} ${int(10, 99)} ${int(10, 99)} ${int(10, 99)}`;
      insertUser.run(first, last, pick(CITIES), email, phone, hash(`motdepasse${i}`), new Date(start - int(0, 365) * 86400000).toISOString());
    }

    const insertRestaurant = db.prepare('INSERT INTO restaurants (name, city) VALUES (?, ?)');
    const insertDish = db.prepare('INSERT INTO dishes (restaurant_id, name, price_cents) VALUES (?, ?, ?)');
    const dishesByRestaurant = [];
    for (let r = 1; r <= restaurants; r++) {
      insertRestaurant.run(RESTAURANTS[(r - 1) % RESTAURANTS.length], pick(CITIES));
      const list = [];
      for (const name of DISHES) {
        const price = int(3, 19) * 100 + pick([0, 50, 90]);
        const { lastInsertRowid } = insertDish.run(r, name, price);
        list.push({ id: Number(lastInsertRowid), price });
      }
      dishesByRestaurant[r] = list;
    }

    const insertCourier = db.prepare('INSERT INTO couriers (first_name) VALUES (?)');
    for (let c = 1; c <= 10; c++) insertCourier.run(pick(FIRST_NAMES));

    const insertPromo = db.prepare('INSERT INTO promo_codes (code, percent_off, expires_at) VALUES (?, ?, ?)');
    insertPromo.run('BIENVENUE10', 10, null);
    insertPromo.run('MIAM20', 20, '2027-06-30T23:59:59.000Z');
    insertPromo.run('ETE2026', 15, '2026-08-31T23:59:59.000Z'); // expiré

    const insertOrder = db.prepare('INSERT INTO orders (user_id, restaurant_id, status, total_cents, subtotal_cents, created_at) VALUES (?, ?, ?, ?, ?, ?)');
    const insertItem = db.prepare('INSERT INTO order_items (order_id, dish_id, quantity, unit_price_cents) VALUES (?, ?, ?, ?)');
    const insertPayment = db.prepare("INSERT INTO payments (order_id, amount_cents, currency, status, idempotency_key, created_at) VALUES (?, ?, 'EUR', 'succeeded', NULL, ?)");
    for (let o = 1; o <= orders; o++) {
      const restaurantId = int(1, restaurants);
      const lines = [];
      const used = new Set();
      for (let n = int(1, 4); n > 0; n--) {
        const dish = pick(dishesByRestaurant[restaurantId]);
        if (used.has(dish.id)) continue;
        used.add(dish.id);
        lines.push({ dish, quantity: int(1, 3) });
      }
      const total = lines.reduce((s, l) => s + l.dish.price * l.quantity, 0);
      // Dates croissantes avec l'id, comme dans la vraie vie.
      const createdAt = new Date(start + Math.floor(((end - start) * o) / orders)).toISOString();
      const paid = rand() < 0.8; // 80 % des commandes sont déjà payées
      const { lastInsertRowid } = insertOrder.run(int(1, users), restaurantId, paid ? 'paid' : 'pending', total, total, createdAt);
      for (const l of lines) insertItem.run(lastInsertRowid, l.dish.id, l.quantity, l.dish.price);
      if (paid) insertPayment.run(lastInsertRowid, total, createdAt);
    }
  });
}

// Lancé directement : `npm run seed` recrée la base de zéro.
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const path = process.env.DB_PATH ?? 'data/miamzy.db';
  mkdirSync('data', { recursive: true });
  for (const suffix of ['', '-wal', '-shm']) rmSync(path + suffix, { force: true });
  const db = openDb(path);
  seedDatabase(db);
  const count = (table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
  console.log(`Base ${path} créée : ${count('restaurants')} restaurants, ${count('dishes')} plats, ${count('users')} utilisateurs, ${count('orders')} commandes, ${count('payments')} paiements, ${count('promo_codes')} codes promo, ${count('couriers')} livreurs.`);
}
