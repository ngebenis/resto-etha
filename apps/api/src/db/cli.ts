import { Pool } from 'pg';
import { loadConfig } from '../config';
import { migrateDown, migrateUp } from './migrator';
import { applyOfficialMenu } from './menu-official';
import { applyFloorLayout, seed } from './seed';

async function main() {
  const cmd = process.argv[2];
  const cfg = loadConfig();
  const pool = new Pool({ connectionString: cfg.databaseUrl });
  const log = (m: string) => console.log(m);
  try {
    if (cmd === 'up') {
      const a = await migrateUp(pool, log);
      log(a.length ? `${a.length} migrasi diterapkan` : 'schema sudah terbaru');
    } else if (cmd === 'down') {
      await migrateDown(pool, log);
    } else if (cmd === 'seed') {
      await seed(pool, cfg, log);
      log('seed selesai');
    } else if (cmd === 'apply-layout') {
      if (!process.argv.includes('--yes')) throw new Error('Ini mengubah label, posisi, dan ukuran meja 1-38. Ulangi dengan --yes bila sudah yakin (cadangkan database dulu).');
      await applyFloorLayout(pool, cfg, log);
    } else if (cmd === 'apply-menu') {
      if (!process.argv.includes('--yes')) throw new Error('Ini memasang menu resmi dan menonaktifkan produk contoh/demo. Ulangi dengan --yes bila sudah yakin (cadangkan database dulu).');
      await applyOfficialMenu(pool, log);
    } else if (cmd === 'reset') {
      if (cfg.nodeEnv === 'production') throw new Error('db:reset dilarang pada production');
      await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
      await migrateUp(pool, log);
      await seed(pool, cfg, log);
      log('database development direset');
    } else {
      console.error('Gunakan: up | down | seed | apply-layout --yes | apply-menu --yes | reset');
      process.exitCode = 1;
    }
  } finally {
    await pool.end();
  }
}
main().catch((e) => {
  console.error(e.message ?? e);
  process.exit(1);
});
