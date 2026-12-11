// Remplit la base avec des données réalistes : 20 restaurants, 300 utilisateurs, 5 000 commandes.
// Les données sont générées avec une graine fixe : le même seed donne toujours les mêmes données.
// Bloc 2 : 5 comptes de démonstration (2 clients, 2 livreurs, 1 admin) sont créés en premier (id 1 à 5).
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { loadEnvFile } from './config.js';
import { openDb, transaction } from './db.js';
import { hashPassword } from './passwords.js';

// Comptes de démonstration, à ne jamais créer en production. Aucun mot de passe n'est écrit ici :
// clients et livreurs utilisent DEMO_PASSWORD, l'admin ADMIN_PASSWORD, tous deux lus dans .env.
export const DEMO_ACCOUNTS = [
  { firstName: 'Léa', lastName: 'Martin', city: 'Nantes', email: 'lea@miamzy.test', role: 'client' },
  { firstName: 'Hugo', lastName: 'Bernard', city: 'Lyon', email: 'hugo@miamzy.test', role: 'client' },
  { firstName: 'Samir', lastName: 'Benali', city: 'Nantes', email: 'samir@miamzy.test', role: 'courier' },
  { firstName: 'Yanis', lastName: 'Haddad', city: 'Lyon', email: 'yanis@miamzy.test', role: 'courier' },
  { firstName: 'Inès', lastName: 'Moreau', city: 'Paris', email: 'admin@miamzy.test', role: 'admin' },
];

const FIRST_NAMES = ['Samir', 'Léa', 'Hugo', 'Inès', 'Lucas', 'Chloé', 'Yanis', 'Emma', 'Nathan', 'Sarah', 'Karim', 'Manon', 'Tom', 'Jade', 'Adam', 'Louise', 'Noah', 'Camille', 'Rayan', 'Zoé'];
const LAST_NAMES = ['Martin', 'Bernard', 'Dubois', 'Benali', 'Petit', 'Moreau', 'Laurent', 'Nguyen', 'Garcia', 'Roux', 'Fontaine', 'Diallo', 'Mercier', 'Lefèvre', 'Haddad'];
const CITIES = ['Nantes', 'Lyon', 'Paris', 'Lille', 'Bordeaux', 'Rennes'];
const RESTAURANTS = ['Chez Lucie', 'Le Petit Bao', 'Pizza Nonna', 'Burger Factory', 'Sushi Kaze', 'La Cantine Verte', 'Tacos Loco', 'Le Bistrot du Port', 'Curry House', 'Pho 75', 'Mezze & Co', 'Le Kebab d\'Or', 'Poké Bowl Bar', 'La Crêperie', 'Ramen Ichi', 'Pizzeria Vesuvio', 'Le Comptoir Libanais', 'Bagel Street', 'Trattoria Roma', 'Le Wok Express'];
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

// Bonus (étape 12) : l'application partenaire de démo (scripts/partenaire-demo.js), enregistrée une fois.
export const DEMO_OAUTH_CLIENT = { id: 'statresto', name: 'StatResto', redirectUri: 'http://localhost:4000/callback', scopes: 'orders:read' };

export function seedDatabase(db, { restaurants = 20, users = 300, orders = 5000, seed = 42, adminPassword, demoPassword, oauthClientSecret } = {}) {
  if (typeof adminPassword !== 'string' || adminPassword.length < 12) {
    throw new Error('ADMIN_PASSWORD absent ou trop court (12 caractères minimum). Lancez "npm run init-env".');
  }
  if (typeof demoPassword !== 'string' || demoPassword.length < 12) {
    throw new Error('DEMO_PASSWORD absent ou trop court (12 caractères minimum). Lancez "npm run init-env".');
  }
  if (typeof oauthClientSecret !== 'string' || oauthClientSecret.length < 32) {
    throw new Error('OAUTH_CLIENT_SECRET absent ou trop court (32 caractères minimum). Lancez "npm run init-env".');
  }
  const rand = rng(seed);
  const int = (min, max) => min + Math.floor(rand() * (max - min + 1));
  const pick = (arr) => arr[int(0, arr.length - 1)];


  const end = Date.UTC(2026, 10, 1); // 1er novembre 2026
  const start = end - 180 * 24 * 3600 * 1000; // 6 mois d'historique

  transaction(db, () => {
    const insertUser = db.prepare('INSERT INTO users (first_name, last_name, city, email, phone, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    const clientIds = [];
    const courierUsers = [];
    for (const a of DEMO_ACCOUNTS) {
      const { lastInsertRowid } = insertUser.run(a.firstName, a.lastName, a.city, a.email, `06 ${int(10, 99)} ${int(10, 99)} ${int(10, 99)} ${int(10, 99)}`,
        hashPassword(a.role === 'admin' ? adminPassword : demoPassword), a.role, new Date(start).toISOString());
      if (a.role === 'client') clientIds.push(Number(lastInsertRowid));
      if (a.role === 'courier') courierUsers.push({ id: Number(lastInsertRowid), firstName: a.firstName });
    }
    // Les autres utilisateurs sont des clients avec un mot de passe aléatoire : personne ne peut se connecter avec.
    for (let i = 1; i <= users; i++) {
      const first = pick(FIRST_NAMES);
      const last = pick(LAST_NAMES);
      const email = `${first}.${last}.${i}`.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '') + '@example.com';
      const phone = `06 ${int(10, 99)} ${int(10, 99)} ${int(10, 99)} ${int(10, 99)}`;
      const { lastInsertRowid } = insertUser.run(first, last, pick(CITIES), email, phone, hashPassword(randomBytes(12).toString('hex')), 'client', new Date(start - int(0, 365) * 86400000).toISOString());
      clientIds.push(Number(lastInsertRowid));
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

    // Les deux premiers livreurs sont reliés aux comptes livreurs de démo : eux seuls envoient leur position.
    const insertCourier = db.prepare('INSERT INTO couriers (first_name, user_id) VALUES (?, ?)');
    for (let c = 1; c <= 10; c++) {
      const account = courierUsers[c - 1];
      insertCourier.run(account ? account.firstName : pick(FIRST_NAMES), account ? account.id : null);
    }

    // Le secret de l'application est rangé haché (SHA-256 suffit : c'est une valeur aléatoire de 256 bits, pas un mot de passe).
    db.prepare('INSERT INTO oauth_clients (id, name, redirect_uri, secret_hash, scopes) VALUES (?, ?, ?, ?, ?)')
      .run(DEMO_OAUTH_CLIENT.id, DEMO_OAUTH_CLIENT.name, DEMO_OAUTH_CLIENT.redirectUri,
        createHash('sha256').update(oauthClientSecret).digest('hex'), DEMO_OAUTH_CLIENT.scopes);

    const insertPromo = db.prepare('INSERT INTO promo_codes (code, percent_off, expires_at) VALUES (?, ?, ?)');
    insertPromo.run('BIENVENUE10', 10, null);
    insertPromo.run('MIAM20', 20, '2027-06-30T23:59:59.000Z');
    insertPromo.run('ETE2026', 15, '2026-08-31T23:59:59.000Z'); // expiré

    const insertOrder = db.prepare('INSERT INTO orders (user_id, restaurant_id, status, total_cents, subtotal_cents, courier_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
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
      // Une commande payée sur trois a un livreur de démo ; la moitié de celles-là est déjà livrée.
      const courierId = paid && rand() < 0.3 ? pick(courierUsers).id : null;
      const status = !paid ? 'pending' : courierId && rand() < 0.5 ? 'delivered' : 'paid';
      const { lastInsertRowid } = insertOrder.run(pick(clientIds), restaurantId, status, total, total, courierId, createdAt);
      for (const l of lines) insertItem.run(lastInsertRowid, l.dish.id, l.quantity, l.dish.price);
      if (paid) insertPayment.run(lastInsertRowid, total, createdAt);
    }
  });
}

// Lancé directement : `npm run seed` recrée la base de zéro.
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  loadEnvFile();
  const path = process.env.DB_PATH ?? 'data/miamzy.db';
  mkdirSync('data', { recursive: true });
  for (const suffix of ['', '-wal', '-shm']) rmSync(path + suffix, { force: true });
  const db = openDb(path);
  seedDatabase(db, {
    adminPassword: process.env.ADMIN_PASSWORD,
    demoPassword: process.env.DEMO_PASSWORD,
    oauthClientSecret: process.env.OAUTH_CLIENT_SECRET,
  });
  const count = (table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
  console.log(`Base ${path} créée : ${count('restaurants')} restaurants, ${count('dishes')} plats, ${count('users')} utilisateurs, ${count('orders')} commandes, ${count('payments')} paiements, ${count('promo_codes')} codes promo, ${count('couriers')} livreurs.`);
  console.log('Comptes de démo : lea@miamzy.test et hugo@miamzy.test (clients), samir@miamzy.test et yanis@miamzy.test (livreurs) avec DEMO_PASSWORD, admin@miamzy.test avec ADMIN_PASSWORD (voir .env).');
}
