# Kas laci, buku rekening, dan rekonsiliasi

Menggantikan catatan manual: saldo rekening bank, transaksi lewat rekening (QRIS masuk, tarik ATM, biaya), serta uang tunai di laci (omzet tunai, uang masuk, pengeluaran, gaji).

## Alur uang

```
Rekening bank --(tarik ATM)--> Laci (cash-in) --(belanja/gaji/refund)--> keluar
QRIS pelanggan --(settlement bank)--> Rekening bank
Omzet tunai --> Laci
```

- **Shift** (sudah ada): buka dengan uang receh awal, tutup dengan hitung fisik. `Kas seharusnya = awal + omzet tunai + cash-in − refund tunai − pengeluaran laci − upah laci`.
- **Cash-in laci** (`cash_movements`, izin `cash.movement`): `ATM_WITHDRAWAL` (tarik tunai ATM), `OWNER_CAPITAL` (modal dari owner), `OTHER_IN`. Dicatat ke shift yang **sedang terbuka** (manager memilih shift kasir). Wajib ada keterangan. Ikut dalam kas seharusnya, sehingga bisa dipakai membayar gaji/belanja dari laci.
- **Tarik ATM** membutuhkan rekening: dalam **satu transaksi** server membuat mutasi keluar di rekening (tanggal hari ini) dan cash-in di laci. Jadi "apakah tarikan ATM sudah masuk catatan cash" selalu terjawab; laporan Rekening menampilkan selisihnya (harus 0).
- **Pembatalan cash-in**: hanya selama shift masih terbuka, wajib alasan, dan ditolak jika kas laci jadi negatif (`INSUFFICIENT_CASH`). Membatalkan tarik ATM ikut membatalkan mutasi bank terkait. Mutasi ATM tidak bisa dibatalkan langsung (`USE_CASH_MOVEMENT`).
- Cash-out laci tidak punya tabel sendiri: sudah dicatat sebagai **pengeluaran laci** (per kategori) dan **upah dari laci**, jadi "untuk apa saja" terlihat di laporan Arus kas laci. Setor tunai ke rekening dan penarikan owner **belum ada** (butuh aturan bisnis).

## Buku rekening (`bank_accounts`, `bank_entries`)

- Rekening: nama, bank, 4 digit terakhir (bukan nomor lengkap), **saldo awal + tanggal saldo awal**. Izin `bank.view` (lihat), `bank.manage` (ubah).
- Mutasi manual: `QRIS_SETTLEMENT`, `TRANSFER_IN`, `OTHER_IN` (masuk); `BANK_FEE`, `TRANSFER_OUT`, `OTHER_OUT` (keluar). Tanggal tidak boleh di masa depan atau sebelum tanggal saldo awal. Mutasi tidak dihapus, hanya dibatalkan dengan alasan. Kirim ulang `id` yang sama aman (idempoten).
- **Saldo buku** = saldo awal + mutasi masuk − mutasi keluar (yang tidak dibatalkan).

## Rekonsiliasi saldo bank (`bank_reconciliations`)

Anda memasukkan **tanggal dan saldo akhir menurut mutasi bank**. Server menghitung saldo buku pada tanggal itu dan menyimpan selisih. Selisih ≠ 0 wajib diberi catatan (mis. biaya admin belum dicatat). Setiap pengecekan tersimpan sebagai riwayat dan masuk audit log; yang terakhir tampil di daftar rekening dan laporan.

## Laporan (dashboard admin → Laporan; juga PDF/Excel)

- **Arus kas laci** (`/reports/cashflow`): untuk shift yang **ditutup** pada periode: saldo awal, omzet tunai, cash-in per jenis, refund, pengeluaran per kategori, upah, kas seharusnya vs hitung fisik, serta daftar cash-in (tanggal, keterangan, rekening, pencatat).
- **Rekening** (`/reports/bank`, butuh `report.view` dan `bank.view`): per rekening saldo awal periode, QRIS masuk, masuk lain, tarik ATM, biaya, keluar lain, saldo akhir (buku), dan cek bank terakhir. Ada pembanding **QRIS POS vs QRIS masuk rekening** (wajar berbeda 1–2 hari karena settlement tertunda) dan **ATM keluar rekening vs masuk laci**.
- **Shift** kini memiliki kolom Cash-in.

Cash-in juga bisa dicatat dan dibatalkan (alasan wajib; hanya selama shift terbuka dan kas tidak jadi negatif) dari **POS**: tombol **Cash-in** (muncul bila shift terbuka dan user punya `cash.movement`; memilih rekening butuh `bank.view`). Di admin tetap tersedia di tab Kas & Bank.

## Setor tunai, penarikan owner, dan batas nominal (migrasi 0017)
- **Setor tunai ke rekening** (POS: Cash-in → "Uang keluar laci", `POST /cash/outs` jenis `BANK_DEPOSIT`): mengurangi kas laci dan menambah saldo rekening (mutasi `CASH_DEPOSIT`) dalam satu transaksi. Butuh shift terbuka dan kas cukup (`INSUFFICIENT_CASH`). Dibatalkan hanya lewat catatan uang keluar (bukan lewat mutasi bank, `USE_CASH_OUT`) dan hanya selama shift terbuka.
- **Penarikan owner dari laci** (`OWNER_WITHDRAWAL`): uang keluar laci yang dibawa owner. Bukan biaya, bukan gaji, dan tidak masuk laporan Pengeluaran; tampil di Arus kas laci dan kolom "Setor/tarik owner" laporan Shift. **Penarikan owner dari rekening** dicatat di admin (Kas & Bank → mutasi, jenis "Penarikan owner").
- **Admin (Kas & Bank → "Uang keluar laci")**: form dan daftar setor tunai/penarikan owner untuk shift yang sedang terbuka, plus pembatalan dengan alasan (hanya selama shift terbuka). Aturan dan batas nominal sama dengan POS.
- **Batas nominal** (admin: Kas & Bank → "Batas nominal", izin `cash.approve`, API `GET/POST /cash/settings`): default **tanpa batas**. Bila diisi, cash-in, setor tunai, dan penarikan owner di atas batas oleh user **tanpa** `cash.approve` tidak dicatat langsung, tetapi masuk **antrean persetujuan** (lihat bawah). User dengan `cash.approve` (Owner/Manager) mencatat langsung. Pada database yang sudah berjalan, tambahkan izin `cash.approve` ke role lewat tab Role & izin.

## Impor mutasi bank (CSV)
Admin → Kas & Bank → **Impor mutasi bank (CSV)** (izin `bank.manage`, API `POST /bank/accounts/:id/import/preview` dan `/import`, maks. 500 baris per impor). Format CSV tiap bank berbeda, jadi kolom dipetakan sendiri: tanggal, keterangan, referensi (opsional), nominal (satu kolom bertanda +/− atau akhiran CR/DB, atau dua kolom debit/kredit), format tanggal (hari/bulan/tahun atau tahun-bulan-hari), dan format angka (1.234,56 atau 1,234.56). Nominal berpecahan (bukan Rupiah bulat) ditolak. Pemisah `,` `;` atau tab terdeteksi otomatis.
- Pratinjau mengusulkan jenis (QRIS/transfer masuk, biaya bank/keluar lain) dari kata kunci keterangan; **periksa dan ubah per baris** sebelum impor.
- **Anti-ganda:** tiap baris punya sidik jari (rekening, tanggal, arah, nominal, referensi/keterangan, urutan kemunculan). Impor ulang berkas yang sama dilewati. Baris yang sama tanggal, arah, dan nominalnya dengan catatan manual (mis. tarik ATM atau biaya bank yang sudah dicatat) juga dilewati, kecuali dicentang "paksa".
- Baris impor bertanda `source=IMPORT`; tanggal tidak boleh di masa depan atau sebelum tanggal saldo awal rekening. Seluruh impor satu transaksi dan tercatat di audit log (`bank.import`). Mutasi hasil impor dapat dibatalkan seperti mutasi manual.
- Tidak ada impor otomatis lewat API bank: berkas diunduh dan diunggah manual. Format bank tertentu (mis. kolom ganda atau baris ringkasan di akhir berkas) mungkin perlu dirapikan dulu.

## Rekonsiliasi QRIS per transaksi
Laporan **Cocok QRIS** (`/reports/qrismatch`, butuh `report.view` dan `bank.view`; PDF/Excel) mencocokkan tiap pembayaran QRIS POS dan tiap catatan QRIS titipan dengan mutasi bank jenis "QRIS masuk": (1) nomor referensi dan nominal sama; (2) nominal sama dan masuk rekening 0–3 hari setelah pembayaran; (3) satu mutasi sama dengan jumlah beberapa pembayaran pada hari yang sama (settlement gabungan). Hasil: transaksi cocok, pembayaran **belum masuk rekening** (perlu dicek di aplikasi merchant), dan mutasi **masuk tanpa pembayaran** (periksa apakah uang titipan atau salah catat). Batasan: pencocokan memakai nominal, sehingga potongan biaya MDR membuat nominal berbeda dan baris tampil belum cocok; belum ada pencocokan manual satu per satu.

## Titipan (krupuk, dll.) — `consignment_vendors`, `consignment_entries`
Penjual lain menitipkan dagangan; pelanggan membayarnya lewat **QRIS restoran**, lalu owner membayar penjualnya **tunai dari laci**. Uang ini **bukan penjualan, bukan pajak/service, bukan biaya**.
- Catatan `QRIS_RECEIVED`: QRIS yang masuk atas nama penitip. Wajib isi bukti (no. referensi/jam di aplikasi merchant): kasir memverifikasi dulu, bukan dari pengakuan pelanggan. Menambah saldo utang ke penitip; tidak menyentuh kas laci.
- Catatan `CASH_PAID`: tunai dibayarkan ke penitip dari laci. Butuh shift terbuka, tidak boleh melebihi saldo penitip (`PAYOUT_EXCEEDS_BALANCE`) maupun kas laci (`INSUFFICIENT_CASH`). Mengurangi kas seharusnya saat tutup shift; tampil sebagai "Bayar titipan" di tutup shift, laporan Shift dan Arus kas laci.
- Saldo penitip = QRIS diterima − tunai dibayar. Void (izin `consignment.manage`, wajib alasan): QRIS tidak bisa dibatalkan bila saldo jadi negatif; tunai hanya selama shift terkait masih terbuka.
- Laporan **Titipan** (`/reports/consignment`, PDF/Excel) dan baris pembanding "QRIS titipan" di laporan Rekening: uang QRIS masuk rekening mencakup titipan, jadi selisih = POS + titipan − rekening.
- Izin: `consignment.record` (Supervisor, Kasir, Manager, Owner) mencatat; `consignment.manage` (Manager, Owner) menambah/menonaktifkan penitip dan void. POS: tombol **Titipan**; admin: tab **Titipan**.
- Belum: penitip dibayar lewat transfer/bank (saat ini hanya tunai dari laci), dan setoran tunai penitip tanpa QRIS.

## Izin bawaan
Owner dan Manager: semuanya. Supervisor dan Kasir: `cash.movement` dan `bank.view`. Keputusan owner: peran supervisor tidak dipakai karena kasir adalah owner sendiri, sehingga kasir boleh mencatat cash-in. Pada database yang sudah berjalan, seed tidak mengubah role yang ada: tambahkan izin lewat tab Role & izin. Ubah lewat tab Role & izin bila nanti ada kasir lain.

## Belum ada / perlu keputusan
- Tukar receh.
- Antrean persetujuan cash-in besar (saat ini hanya batas nominal: di atas batas harus dicatat user dengan `cash.approve`).
- Pencocokan QRIS manual satu per satu (saat ini otomatis berdasarkan nominal/referensi).

## Antrean persetujuan (migrasi 0019)
- Tabel `cash_approval_requests` (id = id catatan yang akan dibuat, jadi kirim ulang idempoten). Respons `POST /cash/movements` atau `/cash/outs` berisi `status: "PENDING_APPROVAL"` bila diantre. Permintaan **belum memengaruhi kas laci maupun rekening**.
- `GET /cash/approvals?status=PENDING_APPROVAL|APPROVED|REJECTED` (izin `cash.movement`); `POST /cash/approvals/:id/approve` dan `/reject` (alasan wajib) butuh `cash.approve`. Saat disetujui, catatan dibuat atas nama pemohon dalam satu transaksi dengan aturan yang sama (shift terbuka, kas laci cukup, rekening); bila gagal (mis. kas tidak lagi cukup), persetujuan dibatalkan dan permintaan tetap menunggu sampai ditolak.
- **Shift tidak bisa ditutup** selama ada permintaan yang menunggu (`CASH_REQUEST_PENDING`).
- Audit: `cash.request.created|approved|rejected`. Kode galat `APPROVAL_REQUIRED` tidak dipakai lagi.
- UI: POS (Cash-in → bagian "Menunggu persetujuan", tombol Setujui/Tolak bila punya `cash.approve`) dan admin (Kas & Bank → antrean). Karena kasir adalah owner dan batas diset "tanpa batas", antrean tidak aktif sampai batas diisi.
