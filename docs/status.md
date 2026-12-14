# Status terhadap CLAUDE.md

| Fase | Status | Catatan |
|---|---|---|
| 0 Assessment | ✅ | Repo kosong saat mulai |
| 1 Foundation | ✅ sebagian | Monorepo, lint, typecheck, test, NestJS, PostgreSQL+migrasi, skeleton POS & KDS, health. **Admin dashboard belum ada.** Docker Compose ditulis tapi **belum diuji** (tidak ada Docker daemon di lingkungan dev) |
| 2 Auth & master data | ✅ sebagian | Login/refresh/logout, role+permission seed, device register saat login, store/area/meja, kategori/produk (+riwayat harga). **Belum ada API/UI kelola user, role, device; modifier hanya skema + validasi di order (belum ada API master modifier)** |
| 3 Floor plan & POS | ✅ sebagian | Denah 17 meja, edit layout drag-drop + revision, order/item/catatan, pindah meja, void dengan alasan. **Belum: split/merge bill** |
| 4 KDS | ✅ | Station, tiket FIFO, delta, status, pembatalan terlihat, realtime + polling. Belum: banyak station UI |
| 5 Pembayaran & shift | ✅ sebagian | Tunai, QRIS statis, snapshot charge, shift & selisih. Refund/koreksi order lunas ✅ (tunai & QRIS). **Belum: approval supervisor untuk tutup shift, `cash_movements`, laporan rekonsiliasi** |
| 6 Offline-first | ❌ | Indikator Online/Offline saja; tidak ada SQLite, outbox, sync. Saat offline aksi gagal dengan pesan jelas |
| 7 Printer | ❌ | |
| 8 Inventory | ❌ | Hanya tabel `units_of_measure` |
| 9 Expenses/Report/HR | ❌ | |
| 10 Hardening | ❌ | Backup/restore script **sudah diuji lokal**; security review, performance test, SOP belum |
| Capacitor/APK | ❌ | POS saat ini web app (PWA belum) |

## Langkah logis berikutnya
1. Konfirmasi asumsi di `docs/architecture.md` + data resmi menu/harga/pajak.
2. Fase 6 (offline/outbox) — risiko terbesar; perlu perangkat Android nyata.
3. Admin dashboard (user/role, menu, laporan) + approval supervisor.
