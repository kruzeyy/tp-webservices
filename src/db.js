import { DatabaseSync } from 'node:sqlite';

export function openDb(path = process.env.DB_PATH ?? 'data/miamzy.db') {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON;');
  createSchema(db);
  return db;
}

export function createSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id            INTEGER PRIMARY KEY,
      first_name    TEXT NOT NULL,
      last_name     TEXT NOT NULL,
      city          TEXT NOT NULL,
      email         TEXT NOT NULL UNIQUE,
      phone         TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      created_at    TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS restaurants (
      id   INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      city TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS dishes (
      id            INTEGER PRIMARY KEY,
      restaurant_id INTEGER NOT NULL REFERENCES restaurants(id),
      name          TEXT NOT NULL,
      price_cents   INTEGER NOT NULL CHECK (price_cents > 0)
    );

    CREATE TABLE IF NOT EXISTS orders (
      id            INTEGER PRIMARY KEY,
      user_id       INTEGER NOT NULL REFERENCES users(id),
      restaurant_id INTEGER NOT NULL REFERENCES restaurants(id),
      status        TEXT NOT NULL CHECK (status IN ('pending', 'paid')),
      total_cents   INTEGER NOT NULL,
      created_at    TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS order_items (
      id               INTEGER PRIMARY KEY,
      order_id         INTEGER NOT NULL REFERENCES orders(id),
      dish_id          INTEGER NOT NULL REFERENCES dishes(id),
      quantity         INTEGER NOT NULL CHECK (quantity > 0),
      unit_price_cents INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);

    -- UNIQUE(order_id) : même en cas de bug applicatif, la base refuse un 2e paiement pour une commande.
    CREATE TABLE IF NOT EXISTS payments (
      id              INTEGER PRIMARY KEY,
      order_id        INTEGER NOT NULL UNIQUE REFERENCES orders(id),
      amount_cents    INTEGER NOT NULL,
      currency        TEXT NOT NULL,
      status          TEXT NOT NULL,
      idempotency_key TEXT,
      created_at      TEXT NOT NULL
    );

    -- Une ligne par clé d'idempotence : la réponse renvoyée la première fois.
    CREATE TABLE IF NOT EXISTS idempotency_keys (
      key           TEXT PRIMARY KEY,
      order_id      INTEGER NOT NULL,
      status_code   INTEGER NOT NULL,
      response_body TEXT NOT NULL,
      created_at    TEXT NOT NULL
    );

    -- Étape 7 : codes promo
    CREATE TABLE IF NOT EXISTS promo_codes (
      code        TEXT PRIMARY KEY,
      percent_off INTEGER NOT NULL CHECK (percent_off BETWEEN 1 AND 100),
      expires_at  TEXT
    );
  `);

  // Étape 9 (bonus) : livreurs et dernière position connue (une ligne par livreur).
  db.exec(`
    CREATE TABLE IF NOT EXISTS couriers (
      id         INTEGER PRIMARY KEY,
      first_name TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS courier_positions (
      courier_id INTEGER PRIMARY KEY REFERENCES couriers(id),
      lat        REAL NOT NULL,
      lng        REAL NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  // Étape 7 : migration sans casse. On ajoute des colonnes à orders, on ne touche pas aux anciennes.
  // Pour les commandes existantes : pas de remise, sous-total = total.
  const columns = db.prepare('PRAGMA table_info(orders)').all().map((c) => c.name);
  if (!columns.includes('subtotal_cents')) {
    db.exec(`
      ALTER TABLE orders ADD COLUMN subtotal_cents INTEGER;
      ALTER TABLE orders ADD COLUMN discount_cents INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE orders ADD COLUMN promo_code TEXT;
      UPDATE orders SET subtotal_cents = total_cents WHERE subtotal_cents IS NULL;
    `);
  }
}

// Exécute fn dans une transaction : tout est enregistré, ou rien.
export function transaction(db, fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
