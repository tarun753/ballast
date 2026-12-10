import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BallastDB } from './db.ts';
import { seedDatabase } from './seed.ts';
import { createApp } from './app.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const dbPath = process.env.BALLAST_DB_PATH || path.join(rootDir, 'data', 'ballast.db');
const port = Number(process.env.PORT || 3840);
const host = process.env.HOST || '127.0.0.1';
const distDir = path.join(rootDir, 'dist');

const db = new BallastDB(dbPath);
if (db.isEmpty()) {
  seedDatabase(db);
}

const app = createApp(db, distDir);

app.listen(port, host, () => {
  console.log(`Ballast ledger engine running on http://${host}:${port}`);
});
