# Mode Offline (Fase 6)

## Cara kerja
- **Server (PostgreSQL) tetap sumber kebenaran.** Tablet menyimpan cache menu/denah/profil dan *outbox* di IndexedDB (`apps/pos/src/offline/idb.ts`).
- Saat server tidak terjangkau, kasir dapat: membuka meja (order lokal `LOKAL-xxxx`), menambah item, mengubah qty/catatan, menghapus item draft.
  Total yang tampil berlabel **estimasi** (dihitung dari aturan pajak/service yang ter-cache).
- Tiap operasi masuk outbox bersama `operation_id` (UUID), `device_id`, waktu perangkat, `user_id`. Disimpan atomik bersama order lokalnya.
- Saat tersambung, `POST /api/v1/sync/push` mengirim operasi berurutan (maks 50 per batch). Server memprosesnya lewat service yang sama dengan jalur online,
  mencatat `operation_id` di `sync_operations` → pengiriman ulang menghasilkan `DUPLICATE`, bukan data ganda.
- Retry memakai backoff eksponensial (1 dtk … maks 30 dtk) + pemicu event `online`, realtime pulih, dan interval 15 dtk selama ada antrean.

## Kebijakan (keputusan desain — mohon dikonfirmasi owner)
| Boleh offline | Hanya online |
|---|---|
| Buka order, tambah/ubah/hapus item draft, catatan | Kirim ke dapur, checkout/bayar (tunai & QRIS), pindah meja, batalkan item terkirim/order, refund, edit layout, shift |

Alasan: pembayaran, dapur, dan stok tidak boleh diputuskan dari data usang. QRIS tidak pernah ditandai terverifikasi saat offline.
Aksi online-only memanggil `requireSynced()`: antrean order itu dikirim dulu; bila masih ada yang gagal, aksi ditolak dengan pesan.

## Harga berubah saat offline
Item membawa `seenPrice`. Server menerima harga itu hanya bila ada di `product_price_history` (harga lama sah). Item diberi `price_flag = OFFLINE_PRICE_DIFFERS`,
order mendapat event `PRICE_DIFFERS_OFFLINE`, dan UI menampilkan penanda. Harga yang tidak dikenal ditolak (`PRICE_NOT_RECOGNIZED`).
**Asumsi yang perlu keputusan owner:** apakah harga lama dihormati (default sekarang) atau kasir harus menyetujui selisih.

## Konflik
Operasi yang gagal **tidak dibuang diam-diam**: status `CONFLICT`/`REJECTED`, operasi berikutnya pada order yang sama `BLOCKED`.
Lencana di header membuka *Status sinkronisasi* dengan aksi: **Coba lagi**, **Pilih meja lain** (meja bentrok/nonaktif), **Buang perubahan order ini** (dengan konfirmasi).
Logout tidak menghapus outbox; operasi milik pengguna lain hanya dikirim saat pengguna itu masuk.

## Batasan yang diketahui
- IndexedDB, bukan SQLite (keputusan sadar). Alasan: data lokal kecil (cache menu/denah/profil + antrean order draft), server PostgreSQL tetap sumber kebenaran, IndexedDB identik di browser dan WebView Capacitor sehingga tanpa plugin native yang harus dipelihara dan diuji di perangkat. Pindah ke SQLite baru layak bila kelak butuh data lokal besar (mis. laporan atau ribuan order di tablet).
- Perlindungan data lokal: POS memanggil `navigator.storage.persist()` saat dibuka (best effort; tergantung WebView), dan lencana sinkron menjadi merah "antrean tertahan >30 mnt" bila ada operasi yang belum terkirim lebih dari 30 menit. **Jangan Clear data / uninstall aplikasi selama antrean belum kosong** (satu-satunya cara order offline hilang). Belum diuji di WebView Android / tablet nyata; browser dapat menghapus data situs saat penyimpanan penuh.
- Item dengan modifier belum didukung offline (master modifier belum ada).
- Dua perangkat tidak saling melihat order offline sebelum sinkron (denah offline bisa usang).
- Perubahan menu/harga baru hanya terlihat setelah online sekali.

## Pengujian
- `apps/api/test/sync.spec.ts` (10 tes): idempotensi, konflik, blokir, harga, izin.
- `apps/pos/src/offline/reducers.test.ts` (5 tes).
- `scripts/e2e-offline.cjs`: mematikan proses API sungguhan, membuat order offline lewat UI, reload saat offline, menyalakan API, konflik meja dengan tablet lain, perubahan harga, penyelesaian konflik.
- `scripts/e2e-offline-stale.cjs`: antrean offline dibuat berumur 31 menit (IndexedDB), lencana merah "antrean tertahan >30 mnt" muncul, lalu hilang setelah server kembali dan sinkron.
- `scripts/e2e-pos-modstock.cjs`: pesanan dari layar POS dengan modifier; stok bahan berkurang hanya resep dasar saat stok modifier nonaktif, dan resep + modifier saat aktif.
- `scripts/e2e-pos-refund-approval.cjs`: layar POS untuk refund (pilihan nasib bahan menurut status dapur: belum dimasak → stok kembali, sudah disajikan → hanya Terbuang; QRIS wajib referensi) dan antrean persetujuan cash-in di atas batas (kasir tidak bisa menyetujui; manager setuju/tolak).
- `scripts/e2e-costing.cjs`: opname dari POS dengan harga opsional, panel valuasi di admin (ganti metode oleh owner, manager tidak bisa), laporan "HPP & nilai stok" beserta PDF.
