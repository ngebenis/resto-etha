import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Pool } from 'pg';

export const MIGRATIONS_DIR = resolve(__dirname, '../../../../database/migrations');
const LOCK_ID = 727301;

interface Migration {
  id: string;
  up: string;
  down?: string;
}

export function listMigrations(dir = MIGRATIONS_DIR): Migration[] {
  const files = readdirSync(dir);
  return files
    .filter((f) => f.endsWith('.up.sql'))
    .sort()
    .map((f) => {
      const id = f.replace('.up.sql', '');
      const downFile = `${id}.down.sql`;
      return {
        id,
        up: readFileSync(join(dir, f), 'utf8'),
        down: files.includes(downFile) ? readFileSync(join(dir, downFile), 'utf8') : undefined,
      };
    });
}

async function ensureTable(pool: Pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS schema_migrations (id text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
}

export async function migrateUp(pool: Pool, log: (m: string) => void = () => undefined): Promise<string[]> {
  const client = await pool.connect();
  const applied: string[] = [];
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_ID]);
    await ensureTable(pool);
    const done = new Set((await client.query<{ id: string }>('SELECT id FROM schema_migrations')).rows.map((r) => r.id));
    for (const m of listMigrations()) {
      if (done.has(m.id)) continue;
      try {
        await client.query('BEGIN');
        await client.query(m.up);
        await client.query('INSERT INTO schema_migrations(id) VALUES ($1)', [m.id]);
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK');
        throw new Error(`Migrasi ${m.id} gagal: ${(e as Error).message}`);
      }
      applied.push(m.id);
      log(`applied ${m.id}`);
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_ID]).catch(() => undefined);
    client.release();
  }
  return applied;
}

/** Rollback migrasi terakhir (khusus development). */
export async function migrateDown(pool: Pool, log: (m: string) => void = () => undefined): Promise<string | null> {
  await ensureTable(pool);
  const last = (await pool.query<{ id: string }>('SELECT id FROM schema_migrations ORDER BY id DESC LIMIT 1')).rows[0];
  if (!last) return null;
  const m = listMigrations().find((x) => x.id === last.id);
  if (!m?.down) throw new Error(`Migrasi ${last.id} tidak punya file .down.sql`);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(m.down);
    await client.query('DELETE FROM schema_migrations WHERE id = $1', [last.id]);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
  log(`rolled back ${last.id}`);
  return last.id;
}
