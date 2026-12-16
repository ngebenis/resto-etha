# Status terhadap CLAUDE.md

| Fase | Status | Catatan |
|---|---|---|
| 0 Assessment | ✅ | Repo kosong saat mulai |
| 1 Foundation | ✅ sebagian | Monorepo, lint, typecheck, test, NestJS, PostgreSQL+migrasi, skeleton POS & KDS, health. **Dashboard admin ✅ (`apps/admin`, port 5175: pengguna, role & izin, perangkat, menu & modifier, laporan, meja, printer, resep, audit log; lihat `docs/admin.md`).** Docker Compose ✅ diuji di lingkungan dev (build 4 image, jalan penuh, seed, backup/restore; `docs/deployment.md`), **belum di server restoran** |
| 2 Auth & master data | ✅ sebagian | Login/refresh/logout, role+permission seed, device register saat login, store/area/meja, kategori/produk (+riwayat harga). **API kelola user/role/izin/device ✅ (buat & ubah pengguna, role kustom, atur izin, cegah eskalasi hak, selalu tersisa admin) dan API master modifier ✅ (grup, modifier, tautan ke produk, ikut di katalog). UI kelola user/role/device/modifier ✅ di dashboard admin. Pemilih modifier di POS ✅ (online & offline)** |
| 3 Floor plan & POS | ✅ sebagian | Denah 17 meja, edit layout drag-drop + revision, order/item/catatan, pindah meja, void dengan alasan. **Split bill per item ✅ dan merge bill ✅ (lihat `docs/split-merge.md`)** |
| 4 KDS | ✅ | Station, tiket FIFO, delta, status, pembatalan terlihat, realtime + polling. Belum: banyak station UI |
| 5 Pembayaran & shift | ✅ sebagian | Tunai, QRIS statis, snapshot charge, shift & selisih. Refund/koreksi order lunas ✅ (tunai & QRIS). **Belum: approval supervisor untuk tutup shift, `cash_movements`, laporan rekonsiliasi** |
| 6 Offline-first | ✅ sebagian | Outbox + sync idempotent + penanganan konflik, teruji di browser dengan API benar-benar dimatikan (lihat `docs/offline.md`). **Penyimpanan lokal memakai IndexedDB, bukan SQLite/Capacitor (deviasi dari CLAUDE.md §3.1); APK debug ada (`docs/android.md`); belum diuji di tablet Android nyata** |
| 7 Printer | ✅ sebagian | Struk + tiket dapur ESC/POS via LAN dari server, antrean + retry + cetak ulang diaudit, UI konfigurasi (lihat `docs/printing.md`). **Belum diuji dengan printer fisik; Bluetooth/USB belum ada** |
| 8 Inventory | ✅ sebagian | Bahan, konversi satuan, saldo awal/opname, waste, koreksi, kartu stok, stok minimum, supplier, PO + penerimaan (lihat `docs/inventory.md`). **Resep/BOM ✅ (lihat `docs/recipes.md`): stok dipotong saat order dikirim ke dapur dari resep terkonfirmasi, dikembalikan bila batal sebelum matang, dan item matang yang dibatalkan jadi porsi siap saji (lama tahan diatur, default 30 menit). Belum: takaran resmi (data dari owner), valuasi stok, modifier yang memengaruhi stok, stok kembali saat refund** |
| 9 Expenses/Report/HR | ✅ sebagian | Pengeluaran (laci/sumber lain, batas persetujuan opsional, void), dashboard & laporan penjualan/produk/pembayaran/kasir/batal-refund/pengeluaran/shift/pembelian/stok sebagai modal POS (lihat `docs/expenses-reports.md`). **HR/absensi/gaji harian ✅ (lihat `docs/payroll.md`). Tidak ada kasbon (keputusan owner). Belum: slip gaji, dashboard admin terpisah, lampiran bukti, export CSV, laba (butuh HPP)** |
| 10 Hardening | ✅ sebagian | Tinjauan keamanan internal + 8 perbaikan, manajemen pengguna/perangkat (API), uji performa pada 30 ribu order, drill backup/restore (termasuk terenkripsi & kasus gagal), SOP draf (lihat `docs/security.md`, `docs/hardening.md`, `docs/sop.md`). **Belum: UAT, pentest independen, TLS di LAN, uji Docker/tablet/printer nyata, UI manajemen user (kini ada di dashboard admin)** |
| Capacitor/APK | ✅ sebagian | APK **debug** berhasil dibuild (Capacitor 8, `npm run android:apk`), alamat server diatur di layar login, `http://localhost` masuk `CORS_ORIGINS`. **Belum diuji di tablet/emulator nyata, belum ada APK rilis (keystore milik owner), LAN masih HTTP** — lihat `docs/android.md` |

## Langkah logis berikutnya
1. Konfirmasi asumsi di `docs/architecture.md` + data resmi menu/harga/pajak.
2. Uji printer fisik (cetak tes, lebar kolom, pemotong) lalu bungkus POS dengan Capacitor dan uji offline di tablet Android nyata (termasuk apakah IndexedDB WebView cukup, atau pindah ke SQLite).
3. Admin dashboard (user/role, menu, laporan) + approval supervisor.
