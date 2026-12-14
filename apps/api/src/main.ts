import 'reflect-metadata';
import { createApp } from './bootstrap';
import { loadConfig } from './config';

async function main() {
  const cfg = loadConfig();
  const app = await createApp();
  app.enableShutdownHooks();
  await app.listen(cfg.port, '0.0.0.0');
  console.log(`API Resto Etha berjalan di http://0.0.0.0:${cfg.port}/api/v1 (docs: /api/docs)`);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
