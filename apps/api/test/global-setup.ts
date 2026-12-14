import './env';
import { Pool } from 'pg';
import { loadConfig } from '../src/config';
import { migrateUp } from '../src/db/migrator';
import { seed } from '../src/db/seed';

export default async function setup() {
  const cfg = loadConfig();
  const pool = new Pool({ connectionString: cfg.databaseUrl });
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrateUp(pool);
  await seed(pool, cfg);
  await pool.end();
}
