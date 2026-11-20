import { mkdirSync } from 'node:fs';
import { buildApp } from './app.js';
import { openDb } from './db.js';

mkdirSync('data', { recursive: true });
const db = openDb();

const { n } = db.prepare('SELECT COUNT(*) AS n FROM orders').get();
if (n === 0) console.warn('La base est vide : lancez "npm run seed" d\'abord.');

const app = buildApp({ db, logger: true });
const port = Number(process.env.PORT ?? 3001);

app.listen({ port, host: '127.0.0.1' }).catch((err) => {
  console.error(err);
  process.exit(1);
});
