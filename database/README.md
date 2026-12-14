# Database
- Migrasi: `migrations/NNNN_nama.up.sql` (+ `.down.sql`). Jangan edit migrasi yang sudah dipakai; buat nomor baru.
- Runner: `npm run db:migrate | db:rollback | db:seed | db:reset` (lihat `apps/api/src/db`).
- Seed idempoten (aman dijalankan ulang; tidak menimpa password user yang sudah ada). Seed demo hanya bila `SEED_DEMO=true`.
- Constraint penting: lihat komentar di `0001_init.up.sql` dan `apps/api/test/migration.spec.ts`.
