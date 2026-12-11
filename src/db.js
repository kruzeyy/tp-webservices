import { DatabaseSync } from 'node:sqlite';

export function openDb(path = process.env.DB_PATH ?? 'data/miamzy.db') {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON;');
  createSchema(db);
  return db;
}

export function createSchema(db) {
  // Une base créée avant le bloc 2 n'a pas la colonne users.role : on s'arrête avec un message clair.
  const userColumns = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  if (userColumns.length > 0 && !userColumns.includes('role')) {
    throw new Error('Base créée avant le bloc 2 (pas de colonne users.role). Relancez "npm run seed".');
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id            INTEGER PRIMARY KEY,
      first_name    TEXT NOT NULL,
      last_name     TEXT NOT NULL,
      city          TEXT NOT NULL,
      email         TEXT NOT NULL UNIQUE,
      phone         TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      -- Bloc 2 : rôle. Par défaut client ; seul un script (seed) crée livreurs et admins.
      role          TEXT NOT NULL DEFAULT 'client' CHECK (role IN ('client', 'courier', 'admin')),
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
      status        TEXT NOT NULL CHECK (status IN ('pending', 'paid', 'delivered')),
      total_cents   INTEGER NOT NULL,
      -- Bloc 2 : livreur (un utilisateur de rôle courier) affecté à la commande.
      courier_id    INTEGER REFERENCES users(id),
      created_at    TEXT NOT NULL
    );
    -- Bloc 2 : chaque rôle ne lit que ses commandes. Ces index gardent la liste paginée rapide.
    CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id, id);
    CREATE INDEX IF NOT EXISTS idx_orders_courier ON orders(courier_id, id);
    CREATE INDEX IF NOT EXISTS idx_orders_restaurant ON orders(restaurant_id, id);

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
    -- Bloc 2 : la clé est rangée par utilisateur. La clé d'un autre ne donne jamais accès à sa réponse.
    CREATE TABLE IF NOT EXISTS idempotency_keys (
      user_id       INTEGER NOT NULL,
      key           TEXT NOT NULL,
      order_id      INTEGER NOT NULL,
      status_code   INTEGER NOT NULL,
      response_body TEXT NOT NULL,
      created_at    TEXT NOT NULL,
      PRIMARY KEY (user_id, key)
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
      first_name TEXT NOT NULL,
      -- Bloc 2 : le compte (rôle courier) qui a le droit d'envoyer la position de ce livreur.
      user_id    INTEGER UNIQUE REFERENCES users(id)
    );
    CREATE TABLE IF NOT EXISTS courier_positions (
      courier_id INTEGER PRIMARY KEY REFERENCES couriers(id),
      lat        REAL NOT NULL,
      lng        REAL NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  // Bloc 2, étape 10 : jetons partenaires. Le jeton lui-même n'est pas stocké, seulement son identifiant :
  // on peut ainsi en révoquer un seul sans toucher aux autres.
  db.exec(`
    CREATE TABLE IF NOT EXISTS partner_tokens (
      id            INTEGER PRIMARY KEY,
      partner_name  TEXT NOT NULL,
      restaurant_id INTEGER NOT NULL REFERENCES restaurants(id),
      scope         TEXT NOT NULL,
      created_at    TEXT NOT NULL,
      expires_at    TEXT NOT NULL,
      revoked_at    TEXT
    );
  `);

  // Bloc 2, étape 12 (bonus) : OAuth 2 simplifié (parcours Authorization Code).
  // oauth_clients : les applications partenaires, enregistrées une fois (adresse de retour exacte, secret haché).
  // oauth_grants  : l'accord donné par UN client à UNE application. Révocable par le client.
  // oauth_codes   : codes à usage unique (60 s), rangés hachés.
  db.exec(`
    CREATE TABLE IF NOT EXISTS oauth_clients (
      id           TEXT PRIMARY KEY,
      name         TEXT NOT NULL,
      redirect_uri TEXT NOT NULL,
      secret_hash  TEXT NOT NULL,
      scopes       TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS oauth_grants (
      id         INTEGER PRIMARY KEY,
      user_id    INTEGER NOT NULL REFERENCES users(id),
      client_id  TEXT NOT NULL REFERENCES oauth_clients(id),
      scope      TEXT NOT NULL,
      created_at TEXT NOT NULL,
      revoked_at TEXT
    );
    CREATE TABLE IF NOT EXISTS oauth_codes (
      code_hash    TEXT PRIMARY KEY,
      grant_id     INTEGER NOT NULL REFERENCES oauth_grants(id),
      client_id    TEXT NOT NULL,
      redirect_uri TEXT NOT NULL,
      expires_at   TEXT NOT NULL,
      used_at      TEXT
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
