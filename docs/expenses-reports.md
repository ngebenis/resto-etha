# Pengeluaran & Laporan (Fase 9)

Cakupan: pengeluaran operasional, dashboard, dan laporan. **HR/absensi/payroll belum dikerjakan.**
Laporan dibaca langsung dari tabel transaksi sumber (tidak ada tabel agregat), sehingga selalu dapat direkonsiliasi.

## Pengeluaran

- **Kategori uang cash dari owner** (di-seed, bukan contoh): Biaya charity/sumbangan, Pengamen & peminta-minta, Iuran keamanan (preman), Belanja kebutuhan cash (es batu, arang, dll), Gaji musik, Gaji tukang parkir, Gaji satpam. Dibuat saat seed dijalankan (aman diulang). **Gaji karyawan dan Bonus** dicatat lewat modul Gaji (`docs/payroll.md`), bukan kategori pengeluaran, supaya tidak tercatat dua kali. 
- **Biaya tanpa uang keluar** (`non_cash_costs`, API `/non-cash-costs`, di POS: Pengeluaran → bagian bawah): *Makan malam karyawan*, *Makanan free charge*, *Bahan/makanan terbuang*. **Dicatat bernilai Rupiah** sesuai keputusan owner. Nilai = harga jual menu × jumlah porsi (snapshot, `basis=SELLING_PRICE`) atau nominal yang diisi sendiri (`MANUAL`). **Tidak** memengaruhi kas laci, rekening, atau total pengeluaran; muncul di laporan Pengeluaran sebagai bagian terpisah. Izin: `expense.create` mencatat, `expense.approve` membatalkan (wajib alasan); semua tercatat di audit log. Catatan: harga jual bukan harga pokok, jadi angka ini *bukan* kerugian bahan sebenarnya; bahan terbuang yang ingin dihitung dengan harga beli perlu nominal manual (stok bahan terbuang di modul Inventory tetap tersendiri dan tidak otomatis masuk di sini).
- Kategori dapat dikelola (permission `expense.approve`). Lima kategori awal adalah **contoh** (`is_sample`): BBM, Keperluan kecil, Live music, Pengamen, Operasional lainnya.
- Sumber dana:
  - `CASH_DRAWER` — diambil dari laci. Wajib ada shift terbuka milik pencatat, tanggal selalu hari ini, dan **mengurangi kas yang seharusnya ada** saat tutup shift.
  - `OTHER` — sumber lain (kas besar/transfer). Boleh bertanggal mundur, tidak boleh masa depan, tidak memengaruhi kas shift.
- Batas persetujuan (`stores.expense_approval_limit`) **default kosong = tidak ada persetujuan**. Jika diisi, pengeluaran di atas batas oleh pengguna tanpa `expense.approve` berstatus `PENDING_APPROVAL` dan tidak dihitung di kas maupun laporan sampai disetujui.
- Status: `PENDING_APPROVAL → APPROVED | REJECTED`; `APPROVED → VOIDED`. Pengeluaran tidak pernah dihapus. Tolak/batalkan wajib alasan.
- Pengeluaran laci hanya bisa dibatalkan selama shift terkait masih terbuka (setelah ditutup, angka tutup kas sudah final).
- Uang laci tidak boleh menjadi negatif (`INSUFFICIENT_CASH`); dicek dengan kunci baris shift sehingga dua pencatatan bersamaan tidak lolos bersamaan.
- Semua aksi tercatat di audit log. Kirim ulang `id` yang sama aman (idempoten).
- Bukti: kolom teks `receiptRef` (no. nota) **dan lampiran foto/PDF** (migrasi 0018, lihat bagian "Lampiran bukti").

## Definisi KPI (berlaku untuk dashboard dan semua laporan)

| Istilah | Definisi |
|---|---|
| Hari bisnis | Tanggal menurut zona waktu toko (`stores.timezone`, default Asia/Jakarta), bukan UTC |
| Order dihitung | Status `PAID`, pada tanggal `closed_at` (order dibayar) |
| Kotor | Jumlah subtotal item (item batal tidak termasuk), sebelum diskon/service/pajak |
| Total | Kotor − diskon + service + pajak (yang ditagih) |
| Refund | `orders.refunded_amount`, **dikaitkan ke tanggal penjualan asal** pada laporan penjualan |
| Bersih | Total − refund. **Bukan laba**; HPP dan laba kotor bahan ada di laporan "HPP & nilai stok" (`docs/costing.md`) |
| Pembayaran | Hanya pembayaran `VERIFIED` untuk order yang dihitung; ada baris rekonsiliasi total order vs pembayaran |
| Penjualan produk | `order_items.line_total` item tidak batal; diskon tingkat order tidak dialokasikan ke item |
| Kasir | Pengguna yang mencatat pembayaran |
| Batal & refund | Order batal, item terkirim yang dibatalkan, dan refund — refund di sini menurut **tanggal refund dibuat** |
| Pengeluaran | Hanya `APPROVED`, menurut `expense_date`; yang pending/ditolak/dibatalkan dilaporkan terpisah |
| Shift | Shift tertutup menurut tanggal tutup, dari snapshot saat ditutup |

Rentang tanggal maksimal 366 hari; format `YYYY-MM-DD` dan harus tanggal kalender yang ada.

## Endpoint (`report.view` kecuali dicatat)

`GET /reports/dashboard?date=` · `/sales` · `/products?by=product|category` · `/payments` · `/cashiers` · `/voids` · `/expenses` · `/shifts` · `/purchasing` · `/inventory` (semua dengan `from`/`to`).
Pengeluaran: `/expenses` (+ `/categories`, `/settings`, `/:id/approve|reject|void`) dengan `expense.create` / `expense.approve`.

## Ekspor PDF dan Excel

`GET /reports/:type/pdf` dan `GET /reports/:type/xlsx` (Excel) untuk `dashboard` (`?date=`), `sales`, `products` (`&by=product|category`), `payments`, `cashiers`, `voids`, `expenses`, `shifts`, `cashflow`, `bank` (butuh juga `bank.view`), `purchasing`, `inventory` (izin `report.view`) dan `payroll` (izin `hr.view`, PDF diberi catatan rahasia). Parameter `from`/`to` dan batas rentang sama dengan layar laporan.
- **Sumber angka sama persis dengan layar:** PDF dibuat di server dari `ReportsService` yang sama (tidak menghitung ulang), jadi tidak mungkin berbeda dari layar/rekonsiliasi.
- Respons memakai envelope biasa: `{ filename, contentType, dataBase64, bytes }` (agar token/refresh klien tidak berubah). Dashboard admin: tombol **Unduh Excel** dan **Unduh PDF** di tab Laporan mengikuti tab, rentang tanggal, dan pengelompokan yang sedang tampil.
- Isi: judul, toko, periode, waktu pembuatan (zona waktu toko) dan pembuat, tabel (tajuk diulang tiap halaman, total, teks panjang dibungkus maks. 3 baris), catatan definisi KPI, nomor halaman. Layout otomatis landscape bila tabel lebih dari 7 kolom.
- Setiap ekspor tercatat di audit log (`report.exported`: jenis, rentang, ukuran). Laporan gaji memuat data sensitif; batasi penyebarannya.
- Font bawaan PDF (Helvetica): teks dipaksa ASCII (diakritik dibuang), seperti struk.
- **Excel (.xlsx):** satu sheet per bagian laporan; angka tetap **angka** (Rupiah berformat `Rp`, bisa dijumlah/difilter), tanggal bertipe tanggal (waktu dalam zona waktu toko), baris tajuk dibekukan dengan filter otomatis. Baris Total berisi **nilai dari server, bukan rumus**, sehingga sama persis dengan layar. Izin, audit (`format: xlsx`) dan batas rentang sama dengan PDF.
- **Belum ada:** ekspor di aplikasi POS/APK (WebView Android tidak menyimpan berkas unduhan tanpa plugin tambahan; gunakan dashboard admin di browser), ekspor CSV, logo toko, jadwal/email otomatis.

## Keputusan yang perlu dikonfirmasi owner

1. Pengeluaran laci mengurangi kas seharusnya saat tutup shift (pilihan saya; mengubah rumus tutup shift dan batas refund tunai).
2. Angka batas persetujuan pengeluaran (sengaja tidak diisi).
3. Penyetuju boleh menyetujui pengeluarannya sendiri.
4. Refund dilaporkan pada tanggal penjualan asal (laporan penjualan) dan tanggal refund (laporan batal).
5. Kategori pengeluaran final.
6. Tidak ada angka laba bersih. Laba kotor bahan (penjualan bersih − HPP bahan) ada di laporan "HPP & nilai stok" dan hanya lengkap untuk produk yang resepnya terkonfirmasi dan bahannya berharga.


## Pengelompokan biaya (migrasi 0016)
Laporan Pengeluaran memuat ringkasan tiga kelompok sesuai susunan owner:
1. **Biaya bahan makanan** = nilai barang diterima dari pembelian supplier (PO tidak dibatalkan, sama dengan laporan Pembelian) + pengeluaran kategori kelompok FOOD (mis. "Belanja bahan makanan (tunai)"). Catat satu belanja hanya sekali: lewat PO atau lewat pengeluaran tunai, jangan keduanya.
2. **Biaya kas kecil** = kategori kelompok PETTY_CASH: charity, pengamen & peminta-minta, iuran keamanan, es batu, arang, gaji musik/parkir/satpam, dll. Gaji karyawan dan bonus tetap lewat modul Gaji (bukan kategori) agar tidak ganda.
3. **Biaya lain-lain** = input manual tanpa uang keluar (makan karyawan, free charge, bahan terbuang).
Kategori punya kolom `expense_group` (`FOOD` atau `PETTY_CASH`); dapat diatur lewat API `POST/PATCH /expenses/categories` (`group`). Pada POS, pilihan kategori dikelompokkan. Migrasi menambah kategori Es batu, Arang, dan Belanja bahan makanan (tunai); kategori lama "Belanja kebutuhan cash (es batu, arang, dll)" tetap ada pada database yang sudah berjalan. Ringkasan ini bukan HPP: belum ada penilaian stok awal/akhir. Kategori dikelola di dashboard admin, tab **Kategori biaya** (izin `expense.approve`): tambah, ubah nama, ubah kelompok, nonaktifkan/aktifkan; tidak ada hapus. Mengubah kelompok juga memindahkan pengeluaran lama di laporan.


## Ekspor CSV dan slip gaji
- **CSV** (`GET /reports/:type/csv`, dashboard admin: tombol *Unduh CSV*; izin sama dengan PDF/Excel, payroll butuh `hr.view`): isi sama dengan PDF/Excel, UTF-8 dengan BOM agar terbaca di Excel. Angka mentah (uang = Rupiah bulat tanpa "Rp"), tanggal ISO. Laporan berbagian ditulis berurutan: judul bagian, header, baris, baris kosong. Sel teks yang diawali `=`, `+`, `-`, `@` diberi tanda petik di depan untuk mencegah injeksi rumus spreadsheet. Dipisah koma.
- **Slip gaji** (`GET /reports/payroll/slip?employeeId&from&to`, izin `hr.view`; admin: Laporan → Gaji → *Unduh slip gaji (PDF)*): satu karyawan per periode, menurut **tanggal kerja** seperti laporan Gaji: ringkasan (hari kerja, setengah hari, upah, uang makan, bonus harian, bonus Sabtu/Minggu, bonus ekstra, total, sudah/belum dibayar), rincian harian, bonus tambahan, dan pembayaran pada periode. Setiap unduhan tercatat di audit log (`payslip.exported`). Dokumen rahasia. Tidak ada potongan, lembur, atau kasbon (keputusan owner), dan belum ada tanda tangan atau nomor slip.

## Lampiran bukti (migrasi 0018)
- Tabel `expense_attachments`: berkas disimpan sebagai `bytea` di PostgreSQL sehingga ikut backup. Hapus bersifat soft delete (alasan wajib, tercatat di audit).
- Batas: JPEG/PNG/WebP/PDF, maks 3 MB per berkas, maks 3 berkas aktif per pengeluaran. Jenis diperiksa dari isi berkas (magic bytes), bukan hanya content-type.
- Endpoint: `POST /expenses/:id/attachments` (`{id, filename, contentType, dataBase64}`, idempoten per `id`), `GET /expenses/:id/attachments` (metadata), `GET /expenses/attachments/:attId` (isi base64), `POST /expenses/attachments/:attId/remove` (`expense.approve`, alasan wajib). Unggah: pencatat pengeluaran atau pemegang `expense.approve`. Audit: `expense.attachment_added` / `expense.attachment_removed`.
- Batas body JSON API dinaikkan ke 5 MB (`bootstrap.ts`).
- POS: kolom "Foto bukti" di form (foto diperkecil di tablet ke JPEG sisi terpanjang 1600 px sebelum diunggah) dan tombol "Bukti (n)" di tiap pengeluaran. Admin: tab "Pengeluaran" menampilkan daftar dan bukti (hanya lihat).
- Lampiran dikirim online; belum masuk antrean offline (outbox). Jika gagal, pengeluaran tetap tersimpan dan bukti bisa ditambah lagi dari tombol Bukti.


## Ekspor dari aplikasi POS / APK

Tab Gaji di POS juga punya tombol **Slip PDF** per karyawan (`hr.view`). Modal Laporan di POS punya tombol **PDF / Excel / CSV** (izin `report.view`, payroll `hr.view`; endpoint sama dengan admin). Di browser file diunduh biasa. Di APK (Capacitor) file ditulis ke cache aplikasi lewat `@capacitor/filesystem` lalu dibuka lewat lembar Bagikan Android (`@capacitor/share`) untuk disimpan/dikirim. Setelah `npm install`, jalankan `npx cap sync android` sebelum membangun APK. Jalur APK belum diuji di tablet nyata; jalur browser diuji `scripts/e2e-pos-export.cjs`.
