# Resto Etha POS

Sistem POS & manajemen restoran seafood (spesifikasi lengkap: [CLAUDE.md](CLAUDE.md)).
Monorepo: NestJS + PostgreSQL (API), React/Vite/Tailwind (POS tablet, KDS).

## Status (jujur)

Selesai & teruji: **Fase 1–10 (10 = hardening: keamanan, performa, backup/restore, SOP — bukan UAT; 9 = pengeluaran, dashboard & laporan di POS, + gaji harian/absensi/bonus (9b); 8 = persediaan & pembelian tanpa resep/pemakaian otomatis; 6 = offline-first di web, belum di perangkat Android nyata; 7 = printer LAN ESC/POS, baru diuji dengan printer tiruan)** dari CLAUDE.md §16 (fondasi, auth/RBAC, master data, denah 17 meja +
edit layout ber-revision, order/POS, KDS dengan tiket tambahan, tunai & QRIS statis + verifikasi kasir, shift kas, refund/koreksi order lunas).
**Sudah ada juga:** dashboard admin, resep/BOM dan pengurangan stok otomatis (resep resmi masih menunggu data owner), valuasi stok/HPP (rata-rata bergerak atau FIFO, `docs/costing.md`), slip gaji, lampiran bukti pengeluaran, ekspor PDF/Excel/CSV, build APK Capacitor. Denah meja 38 slot berlabel A/B (`docs/floor-plan.md`, `npm run db:apply-layout -- --yes` untuk DB lama). Menu resmi Santiga Seafood Abeng (81 produk): `npm run db:apply-menu -- --yes` (`docs/deployment.md`).
**Belum dikerjakan / belum teruji:** uji APK dan offline di tablet nyata, uji printer fisik (LAN dan Bluetooth; BLE/USB belum ada), UAT, TLS di LAN, dan uji di server nyata (sisa Fase 10).
Rincian: [docs/status.md](docs/status.md). **Aplikasi belum siap operasional** (lihat §18 CLAUDE.md).

## Menjalankan (development)

Butuh Node ≥ 20 dan PostgreSQL 16.

```bash
cp .env.example .env            # sesuaikan DATABASE_URL
npm install
npm run db:reset                # drop schema → migrasi → seed (HANYA development)
npm run dev:api                 # http://localhost:3000/api/v1  · Swagger: /api/docs
npm run dev:pos                 # http://localhost:5173
npm run dev:kds                 # http://localhost:5174
npm run dev:admin               # http://localhost:5175 (dashboard admin: pengguna, role, perangkat, menu & modifier)
```

Akun seed demo (hanya saat `SEED_DEMO=true`, default di non-production): `owner/owner123`,
`manager/demo123`, `kasir/demo123`, `dapur/demo123`. Menu seed berlabel **CONTOH** — harga adalah placeholder, bukan harga resmi.
Pajak & service charge seed **nonaktif (0%)** sampai owner menetapkan kebijakan.

Tablet/perangkat lain di LAN: buka `http://<ip-server>:5173`, tambahkan origin tersebut ke `CORS_ORIGINS`.

## Pengujian

```bash
npm run lint && npm run typecheck && npm run build
npm test                                  # shared (unit) + API (integrasi ke PostgreSQL)
node scripts/e2e-ui.cjs ./shots           # E2E UI Playwright (API+POS+KDS harus jalan)
node scripts/e2e-inventory.cjs ./shots    # E2E persediaan (DB segar; API+POS jalan)
node scripts/e2e-expenses.cjs ./shots     # E2E pengeluaran & laporan (DB segar; API+POS jalan)
node scripts/e2e-payroll.cjs ./shots      # E2E karyawan & gaji (DB segar; API+POS jalan)
node scripts/perf-seed.cjs && node scripts/perf-test.cjs   # uji performa (DB terpisah resto_perf)
node scripts/e2e-printer.cjs ./shots      # E2E printer (DB segar; API+POS jalan; printer ditiru soket TCP)
npm run db:reset && node scripts/e2e-offline.cjs ./shots  # E2E offline: skrip menjalankan & MEMATIKAN API sendiri (POS dev :5173 harus jalan)
```

Test API memakai database `resto_etha_test` (dibuat ulang tiap run). Default URL: `TEST_DATABASE_URL`
atau `postgresql://resto:resto_dev@localhost:5432/resto_etha_test`.

## Struktur

| Path | Isi |
|---|---|
| `apps/api` | NestJS API, WebSocket gateway, test integrasi |
| `apps/pos` | POS tablet (denah, order, pembayaran, shift) |
| `apps/kds` | Kitchen Display System |
| `packages/shared` | Konstanta, permission, kalkulasi uang (dipakai API & frontend) |
| `packages/api-client` | Klien REST + realtime (timeout, refresh token, dedupe event) |
| `database/migrations` | SQL `NNNN_nama.up.sql` / `.down.sql` |
| `deploy` | Docker Compose, Dockerfile, `.env.example` |
| `scripts` | backup, uji restore, E2E UI |
| `docs` | arsitektur, status, operasional |
