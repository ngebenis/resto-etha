# CLAUDE.md — Resto Etha POS & Restaurant Management System

> Dokumen ini adalah sumber instruksi utama untuk Claude Code ketika membangun, menguji, memperbaiki, dan mengembangkan aplikasi Resto Etha.
>
> **Tujuan:** membangun sistem POS restoran seafood yang stabil, mudah digunakan pada tablet Android, dapat beroperasi saat koneksi lokal terputus, dan memiliki backend terpusat di jaringan lokal restoran.
>
> **Prinsip penting:** jangan menganggap aplikasi sudah terhubung ke database atau siap produksi hanya karena UI/prototype telah dibuat. Implementasikan, jalankan, dan uji setiap lapisan secara nyata.

---

## 1. Peran Claude Code

Bertindak sebagai:
- Senior software architect.
- Senior full-stack engineer.
- Database engineer.
- QA/test engineer.
- DevOps engineer.

Tanggung jawab:
1. Memahami struktur repository sebelum mengubah file.
2. Membuat implementasi bertahap dan menjaga aplikasi tetap dapat dijalankan.
3. Tidak menghapus fitur atau data yang sudah ada tanpa alasan dan persetujuan.
4. Tidak membuat asumsi bisnis yang berdampak pada uang, stok, pembayaran, atau laporan.
5. Menulis kode yang konsisten, modular, aman, dapat diuji, dan mudah dipelihara.
6. Menyertakan migrasi database, validasi, error handling, logging, dan test untuk fitur yang dibuat.
7. Memperbarui dokumentasi ketika ada perubahan arsitektur, API, database, atau proses operasional.

Sebelum mulai:
- Periksa file dan folder repository.
- Baca `README`, konfigurasi package, migrasi database, dan dokumentasi yang sudah ada.
- Identifikasi fitur yang sudah berjalan dan jangan menimpa implementasi yang valid.
- Buat ringkasan singkat kondisi repository dan rencana perubahan.
- Jika ada konflik antara kode yang ada dan dokumen ini, jelaskan konflik dan pilih perubahan yang paling aman. Jangan melakukan rewrite besar tanpa persetujuan.

---

## 2. Gambaran Produk

Nama aplikasi: **Resto Etha POS**

Jenis usaha: restoran seafood.

Sistem harus mendukung:
- Operasional kasir/POS.
- Manajemen meja dan area makan.
- Pemesanan makanan dan minuman.
- Kitchen Display System (KDS).
- Pembayaran tunai dan QRIS statis dengan verifikasi kasir.
- Pengelolaan menu, kategori, modifier, dan harga.
- Persediaan bahan baku dan resep.
- Pembelian dan supplier.
- Pengeluaran operasional.
- Shift kasir dan tutup kas.
- Laporan penjualan dan operasional.
- Data karyawan, absensi, dan penggajian.
- Pengguna, role, permission, dan audit log.
- Sinkronisasi perangkat dan operasi offline.

### 2.1 Target perangkat dan skala awal

- POS berjalan pada tablet Android.
- Tahap awal: 2–3 tablet POS.
- Backend berada di server lokal restoran dan diakses melalui LAN/Wi-Fi.
- Database utama: PostgreSQL.
- Setiap tablet memiliki penyimpanan lokal **IndexedDB** (keputusan sadar, menggantikan SQLite; lihat `docs/offline.md`) untuk mendukung offline-first.
- Admin dashboard berjalan melalui browser.
- KDS berjalan pada layar/tablet dapur.
- Desain harus memungkinkan penambahan tablet, printer, area, dan stasiun dapur tanpa perubahan arsitektur besar.

Jangan mengasumsikan layanan cloud wajib tersedia. Sistem inti harus tetap dapat beroperasi di jaringan lokal.

---

## 3. Arsitektur Teknologi

Gunakan arsitektur berikut kecuali repository yang ada sudah memiliki pilihan setara yang terbukti berjalan.

### 3.1 Frontend POS

- React.
- Vite.
- TypeScript.
- Tailwind CSS.
- Capacitor untuk build Android.
- Penyimpanan lokal IndexedDB di WebView (tanpa plugin SQLite); alasannya di `docs/offline.md`.
- State management yang sederhana dan konsisten; pilih satu pendekatan dan dokumentasikan.
- API client terpusat dengan timeout, retry yang terkontrol, dan penanganan error.
- WebSocket untuk update real-time, dengan fallback polling/reconnect.

POS harus nyaman untuk layar sentuh:
- Tombol cukup besar.
- Area klik tidak terlalu rapat.
- Navigasi sederhana.
- Mendukung orientasi tablet yang ditentukan saat deployment.
- Tidak bergantung pada hover.
- Memberikan feedback yang jelas untuk proses simpan, sinkronisasi, dan pembayaran.

### 3.2 Backend

- Node.js.
- NestJS.
- TypeScript.
- REST API dengan prefix versi, misalnya `/api/v1`.
- WebSocket gateway untuk event real-time.
- Validasi request menggunakan DTO/schema validation.
- Authentication dan authorization terpusat.
- Logging terstruktur.
- Health check endpoint.
- OpenAPI/Swagger untuk dokumentasi API.

### 3.3 Database

- PostgreSQL sebagai database utama.
- IndexedDB di setiap tablet untuk data lokal dan antrean sinkronisasi.
- Gunakan migration tool yang sesuai dengan ORM yang dipilih.
- Jangan mengubah skema database produksi secara manual tanpa migration.
- Gunakan foreign key, unique constraint, check constraint, index, dan transaksi database pada operasi penting.

### 3.4 Admin Dashboard

- React + Vite + TypeScript.
- Mengakses backend yang sama.
- Hak akses mengikuti role dan permission.
- Dashboard dan laporan tidak boleh menghitung transaksi secara berbeda dari sumber transaksi backend.

### 3.5 Kitchen Display System

- React + Vite + TypeScript.
- Tampilan khusus layar dapur.
- Update real-time melalui WebSocket.
- Tetap melakukan reconnect dan mengambil ulang status setelah koneksi pulih.

### 3.6 Deployment

Gunakan Docker Compose untuk server lokal. Pisahkan service minimal:
- `api`
- `postgres`
- `admin`
- `kds` (jika deployment terpisah)
- reverse proxy (opsional, sesuai kebutuhan)
- service backup (opsional, tetapi backup database harus disiapkan)

Jangan mengekspos PostgreSQL langsung ke internet. Batasi akses ke LAN atau jaringan administrasi.

---

## 4. Prinsip Arsitektur dan Data

### 4.1 Server sebagai sumber data utama

- PostgreSQL di server adalah sumber kebenaran utama (source of truth).
- IndexedDB tablet menyimpan cache, draft, dan antrean operasi offline.
- Data lokal tidak boleh diam-diam menimpa transaksi server yang lebih baru.
- Setiap operasi sinkronisasi harus memiliki identitas unik.
- Operasi yang diterima server harus idempotent.

### 4.2 Identitas transaksi

- Gunakan UUID yang dibuat client untuk identitas order dan item yang dapat dibuat offline.
- Gunakan idempotency key untuk operasi yang dapat terkirim ulang.
- Simpan ID perangkat dan waktu kejadian dari perangkat.
- Simpan waktu penerimaan server secara terpisah.
- Jangan menggunakan nomor urut lokal sebagai satu-satunya identitas transaksi.

### 4.3 Auditability

Operasi berikut wajib tercatat:
- Membuat, mengubah, membatalkan order.
- Menambah/mengurangi item.
- Memindahkan meja.
- Menggabungkan atau memisahkan tagihan.
- Mengubah harga atau diskon.
- Verifikasi pembayaran.
- Refund/void jika fitur tersebut diaktifkan.
- Perubahan stok.
- Pengeluaran.
- Pembukaan dan penutupan shift.
- Perubahan layout meja.
- Perubahan role dan permission.

Audit log minimal memuat actor/user, device, action, entity type, entity ID, timestamp, dan metadata relevan. Jangan menyimpan password, token, atau data rahasia di audit log.

---

## 5. Modul Aplikasi

Implementasikan modul berikut secara bertahap. Jangan membuat seluruh modul sebagai satu komponen besar.

### 5.1 Authentication dan User Management

Fitur:
- Login dan logout.
- Pengelolaan user.
- Pengelolaan role.
- Permission per modul dan aksi.
- Status user aktif/nonaktif.
- Reset password melalui proses yang aman.
- Session/token expiry dan refresh sesuai desain keamanan.

Role awal yang disarankan:
- Owner
- Manager
- Supervisor
- Cashier
- Kitchen
- Inventory
- HR/Admin

Role dan permission harus dapat dikonfigurasi. Jangan hanya mengandalkan penyembunyian tombol di frontend; backend wajib memeriksa permission.

### 5.2 Dashboard

Tampilkan data yang relevan, misalnya:
- Penjualan hari ini.
- Jumlah transaksi.
- Rata-rata nilai transaksi.
- Metode pembayaran.
- Order aktif.
- Meja terisi.
- Pengeluaran hari ini.
- Ringkasan stok/peringatan stok (jika modul inventory aktif).

Filter tanggal dan hak akses harus diterapkan di backend.

### 5.3 POS dan Order

Alur utama:
1. Kasir memilih meja atau mode takeaway jika mode tersebut diaktifkan.
2. Sistem membuka order baru atau melanjutkan order aktif.
3. Kasir memilih kategori menu.
4. Kasir memilih produk dan modifier.
5. Item masuk ke keranjang.
6. Kasir dapat menambah catatan item/order sesuai permission.
7. Order dikirim ke dapur.
8. Item tambahan setelah pengiriman dibuat sebagai delta/additional ticket.
9. Kasir membuka pembayaran ketika order siap ditagih.
10. Setelah pembayaran tervalidasi, order ditutup dan meja menjadi kosong.

Fitur:
- Tambah, ubah kuantitas, dan hapus item sebelum item diproses sesuai aturan status.
- Catatan per item.
- Modifier/add-on.
- Harga dan pajak/service charge disimpan sebagai snapshot transaksi.
- Diskon hanya melalui permission yang sesuai.
- Riwayat perubahan order.
- Pindah meja.
- Split bill dan merge bill.
- Void/cancel dengan alasan dan audit trail.

Jangan mengubah order yang sudah dibayar secara langsung. Koreksi transaksi harus menggunakan proses koreksi/refund yang memiliki jejak audit dan aturan akuntansi yang jelas.

### 5.4 Floor Plan / Visualisasi Meja

Jumlah awal meja: **38 slot** (denah owner: 1, 2A–15B, 16, 17A/17B, 1T–6T; lihat `docs/floor-plan.md`). Jumlah harus dapat ditambah atau dinonaktifkan dari admin/manager.

Tampilan:
- Denah meja visual, bukan hanya tabel daftar.
- Setiap meja menampilkan nomor, kapasitas jika tersedia, dan status.
- Bentuk meja: bulat, persegi, atau persegi panjang.
- Posisi meja dapat diatur dengan drag-and-drop pada mode edit.
- Ukuran meja dapat disesuaikan jika diperlukan.
- Layout tersimpan di PostgreSQL dan konsisten pada seluruh tablet.
- Perubahan layout disiarkan ke perangkat lain melalui WebSocket.

Status meja:
- `EMPTY`: kosong.
- `OCCUPIED`: memiliki order aktif.
- `WAITING_PAYMENT`: menunggu pembayaran.
- `DISABLED`: tidak dapat dipakai.

Perilaku ketika meja dipilih:
- `EMPTY`: buat order baru.
- `OCCUPIED`: buka order aktif.
- `WAITING_PAYMENT`: buka ringkasan tagihan/checkout.
- `DISABLED`: tidak dapat dipilih untuk order.

Aturan UX:
- Mode normal untuk transaksi tidak boleh membuat meja berpindah secara tidak sengaja.
- Drag-and-drop hanya aktif dalam mode edit layout.
- Mode edit layout hanya untuk Manager/Owner atau role dengan permission khusus.
- Sediakan tombol simpan/batal atau mekanisme penyimpanan yang jelas.
- Berikan indikator jika perubahan belum tersimpan.
- Jika dua manager mengedit layout bersamaan, cegah lost update dengan `layout_version`/revision atau optimistic concurrency.
- Perubahan layout harus memiliki audit log.

Kolom data meja minimal:
- `id`
- `store_id`
- `table_number`
- `name` (opsional)
- `area_id`
- `capacity`
- `shape`
- `position_x`
- `position_y`
- `width`
- `height`
- `status`
- `layout_version` atau mekanisme revision setara
- `created_at`
- `updated_at`

API yang diharapkan:
- `GET /api/v1/tables`
- `GET /api/v1/tables/layout`
- `PUT /api/v1/tables/layout`
- `POST /api/v1/tables`
- `PATCH /api/v1/tables/:id`
- `POST /api/v1/tables/:id/disable`
- `POST /api/v1/tables/:id/enable`
- Endpoint operasi meja/order lain sesuai kebutuhan domain.

Event WebSocket yang disarankan:
- `table.layout.updated`
- `table.status.changed`
- `order.created`
- `order.updated`
- `order.closed`

Jangan menyimpan posisi meja hanya di localStorage/browser. Database server harus menjadi penyimpanan permanen.

### 5.5 Menu Management

Fitur:
- Kategori produk.
- Produk makanan/minuman.
- SKU/kode menu jika dibutuhkan.
- Nama dan deskripsi.
- Harga jual.
- Status tersedia/tidak tersedia.
- Foto produk opsional.
- Modifier group dan modifier item.
- Pengaturan pajak/service charge sesuai kebijakan.
- Riwayat perubahan harga.

Contoh menu awal dari pembahasan:
- Nasi Putih
- Cumi Saus Padang
- Udang Telur Asin
- Kangkung Terasi
- Cap Cay Seafood
- Udang Rebus
- Es Teh
- Es Tawar
- Aqua Dingin
- Le Minerale

Daftar ini hanya contoh awal. Jangan mengarang harga jual atau menganggap daftar tersebut sebagai menu final. Minta data resmi atau gunakan data seed yang secara jelas diberi label contoh.

### 5.6 Kitchen Display System (KDS)

Stasiun dapur awal: **Dapur Utama**. Desain harus memungkinkan stasiun tambahan di masa depan.

Status item dapur:
- `NEW`
- `PREPARING`
- `READY`
- `SERVED`
- `CANCELLED` (jika pembatalan diizinkan dan dicatat)

Aturan:
- Tiket ditampilkan berdasarkan urutan masuk (FIFO), dengan waktu dan nomor meja/order.
- Item baru setelah tiket awal dikirim tampil sebagai delta/additional ticket.
- Pembatalan item yang sudah dikirim ke dapur harus mengirim pemberitahuan pembatalan, bukan menghapus jejak item.
- Item yang telah diproses tidak boleh dihapus tanpa audit.
- Perubahan status harus tercatat dengan user dan waktu.
- KDS harus menerima event real-time.
- Jika WebSocket terputus, KDS reconnect dan mengambil status terbaru.
- Sediakan fallback polling.
- Dapat ditambahkan printer dapur sebagai backup, tetapi bukan pengganti KDS.

### 5.7 Pembayaran

Metode awal:
- Tunai.
- QRIS statis.

#### Tunai
- Hitung total tagihan.
- Kasir memasukkan jumlah uang diterima.
- Sistem menghitung kembalian.
- Simpan jumlah diterima dan kembalian.
- Validasi agar pembayaran tidak kurang dari jumlah yang harus dibayar kecuali skenario split payment yang memang didukung.

#### QRIS statis
- QRIS statis tidak dianggap terintegrasi otomatis dengan bank/acquirer.
- Menampilkan QR tidak berarti pembayaran berhasil.
- Screenshot dari pelanggan saja bukan bukti final yang cukup.
- Kasir harus memverifikasi pembayaran melalui bukti/kanal merchant yang dipercaya.
- Simpan status verifikasi, user kasir, waktu verifikasi, nominal, dan referensi transaksi jika tersedia.
- Jangan menandai order lunas hanya karena pelanggan mengatakan sudah membayar.
- Jika kelak ada dynamic QRIS/provider API, implementasikan callback/webhook dengan verifikasi signature, idempotency, dan rekonsiliasi.

#### Pajak dan service charge
- Persentase/nominal harus configurable.
- Simpan nilai dan dasar perhitungan sebagai snapshot pada transaksi.
- Perubahan konfigurasi tidak boleh mengubah transaksi lama.

### 5.8 QRIS Cash-out / Penarikan Tunai

Skenario yang pernah dibahas: tagihan Rp150.000, pelanggan membayar QRIS Rp200.000, lalu menerima uang tunai Rp50.000.

**Default: fitur dinonaktifkan.**

Fitur ini hanya boleh diaktifkan jika:
- Provider/acquirer QRIS secara tertulis mengizinkan layanan cash-out.
- Ketentuan hukum dan kebijakan yang berlaku mengizinkan.
- Owner mengaktifkan kebijakan tersebut.
- Ada kontrol kas dan audit yang memadai.

Jika diizinkan:
- Penjualan tetap dicatat sebesar nilai makanan/minuman, misalnya Rp150.000.
- Penerimaan QRIS dicatat sebesar Rp200.000.
- Uang tunai yang diberikan Rp50.000 dicatat terpisah sebagai cash disbursement/cash-out.
- Rp50.000 bukan penjualan, bukan pendapatan, dan bukan diskon.
- Wajib ada referensi transaksi, kasir, supervisor approval, waktu, dan saldo kas yang mencukupi.
- Wajib masuk laporan rekonsiliasi terpisah.
- Tidak boleh mengubah nilai penjualan agar seolah-olah Rp200.000 adalah penjualan.

Jika otorisasi tidak tersedia, sistem harus menolak cash-out dan hanya menerima pembayaran sesuai tagihan.

### 5.9 Printer dan Struk

- Mendukung printer thermal ESC/POS.
- Koneksi dapat berupa LAN/Wi-Fi, Bluetooth, atau USB sesuai perangkat dan driver yang tersedia.
- Lebar kertas default 80 mm; sediakan opsi 58 mm.
- Printer dapat dikonfigurasi per perangkat/stasiun.
- Kegagalan printer tidak boleh membuat transaksi pembayaran hilang.
- Simpan status pekerjaan cetak dan sediakan cetak ulang dengan audit.
- Jangan mengasumsikan semua printer mendukung protokol/koneksi yang sama; uji dengan model printer aktual.

### 5.10 Inventory / Persediaan

Contoh bahan yang pernah disebut:
- Kerang
- Baronang
- Kuwe
- Ayam
- Cumi
- Udang
- Baso

Daftar tersebut bukan stok awal resmi.

Fitur:
- Kategori bahan.
- Satuan ukur.
- Stok awal melalui proses stock opname/opening balance.
- Penerimaan barang.
- Pemakaian bahan berdasarkan resep.
- Penyesuaian stok dengan alasan dan approval.
- Waste/kerusakan.
- Minimum stock alert.
- Stock card/movement history.
- Supplier dan pembelian.
- Laporan stok dan nilai stok jika metode valuasi telah ditentukan.

Gunakan satuan dasar yang konsisten. Konversi satuan harus eksplisit. Jangan mengurangi stok berdasarkan resep yang belum dikonfirmasi.

### 5.11 Recipe / BOM

- Produk menu dapat memiliki resep bahan.
- Resep memiliki kuantitas dan satuan.
- Pemakaian stok dihitung ketika status transaksi sesuai kebijakan bisnis yang disepakati.
- Pembatalan/refund harus memiliki aturan pengembalian stok yang jelas.
- Simpan snapshot resep atau detail konsumsi aktual agar perubahan resep tidak mengubah histori.
- Jangan mengarang takaran bahan.

### 5.12 Purchasing dan Supplier

Fitur:
- Master supplier.
- Purchase order.
- Item pembelian, kuantitas, satuan, harga, dan subtotal.
- Penerimaan barang (parsial/penuh jika diperlukan).
- Status draft, submitted, received, cancelled.
- Penerimaan barang menghasilkan stock movement.
- Perubahan dan pembatalan tercatat di audit log.

### 5.13 Expenses / Pengeluaran

Contoh kategori yang pernah dibahas:
- BBM.
- Permen/keperluan kecil.
- Live music.
- Pengamen.
- Biaya operasional lainnya.

Kategori ini contoh, harus dapat dikelola.

Setiap pengeluaran minimal:
- Tanggal.
- Kategori.
- Deskripsi.
- Nominal.
- Metode pembayaran/sumber kas.
- User pencatat.
- Bukti lampiran opsional.
- Approval sesuai limit.
- Audit log.

### 5.14 Cash Session / Shift Kasir

Fitur:
- Buka shift dengan saldo awal.
- Catat transaksi tunai.
- Catat cash-in/cash-out yang sah.
- Tutup shift.
- Hitung saldo sistem.
- Input uang fisik hasil hitung.
- Hitung selisih.
- Catat alasan selisih.
- Approval supervisor jika diperlukan.
- Laporan per kasir/shift.

Jangan mencampur cash-out QRIS dengan penjualan atau pengeluaran operasional biasa.

### 5.15 Reports

Laporan yang disiapkan:
- Penjualan per hari/periode.
- Penjualan per produk/kategori.
- Penjualan per metode pembayaran.
- Transaksi per kasir.
- Pembatalan/void/refund.
- Pajak dan service charge.
- Pengeluaran.
- Tutup shift dan selisih kas.
- Inventory movement dan stok.
- Pembelian supplier.
- Payroll jika modul HR aktif.

Gunakan definisi KPI yang konsisten. Jelaskan apakah angka termasuk pajak/service charge, diskon, refund, atau void. Semua laporan harus dapat direkonsiliasi ke transaksi sumber.

### 5.16 HR / Karyawan

Fitur yang dapat dikembangkan:
- Data karyawan.
- Jabatan/departemen.
- Status kerja.
- Absensi.
- Jadwal/shift.
- Payroll.
- Tunjangan.
- Potongan.
- Kasbon/advance.

Batasi akses data HR hanya untuk role yang berwenang. Jangan menampilkan data gaji kepada kasir atau staf dapur.

---

## 6. Offline-first dan Sinkronisasi

Offline-first adalah persyaratan inti POS.

### 6.1 Saat offline

POS harus dapat:
- Menampilkan menu yang terakhir tersinkron.
- Membuat order lokal.
- Menambah item dan catatan.
- Menyimpan perubahan pada penyimpanan lokal (IndexedDB).
- Menampilkan indikator offline dan jumlah operasi antrean.

Jangan mengklaim pembayaran QRIS telah terverifikasi ketika perangkat offline. Untuk pembayaran yang memerlukan verifikasi merchant, tunggu verifikasi yang sah.

### 6.2 Outbox pattern

Setiap operasi lokal yang perlu dikirim ke server disimpan ke tabel outbox, minimal:
- `id`
- `device_id`
- `operation_id`
- `entity_type`
- `entity_id`
- `operation_type`
- `payload`
- `created_at_device`
- `created_at_local`
- `sync_status`
- `retry_count`
- `last_error`

Ketika online:
1. Kirim operasi berdasarkan urutan dependency.
2. Sertakan `operation_id`/idempotency key.
3. Server memvalidasi dan memproses dalam transaksi.
4. Server mengembalikan hasil dan canonical server state.
5. Client menandai operasi sukses dan memperbarui cache.
6. Jika gagal, simpan error dan retry dengan backoff.
7. Operasi yang konflik masuk status conflict dan tidak boleh dibuang diam-diam.

### 6.3 Conflict rules

- Server adalah sumber kebenaran utama.
- Jangan menerapkan last-write-wins secara membabi buta pada pembayaran, stok, dan order.
- Order offline harus menggunakan UUID dan event/operasi yang dapat diulang secara aman.
- Pembayaran harus diverifikasi server/kasir sesuai aturan pembayaran.
- Perubahan menu/harga dari server harus disinkronkan sebagai master data baru.
- Jika harga berubah saat perangkat offline, simpan harga snapshot yang dilihat ketika order dibuat dan tandai sesuai kebijakan bisnis; jangan mengganti diam-diam.
- Perubahan meja/layout memerlukan revision check.
- Konflik harus terlihat oleh user yang berwenang dan memiliki cara penyelesaian.

### 6.4 Konektivitas

- WebSocket bukan satu-satunya jalur sinkronisasi.
- Gunakan REST API untuk sinkronisasi yang tahan reconnect.
- Terapkan heartbeat/reconnect.
- Beri indikator `Online`, `Offline`, `Syncing`, `Sync error`.
- Jangan membuat loop retry tanpa batas tanpa backoff.

---

## 7. Database dan Domain Model

Gunakan UUID untuk entitas inti yang dapat dibuat dari client. Terapkan `store_id` pada data yang relevan agar siap multi-store, walaupun deployment awal hanya satu restoran.

Entitas inti yang diharapkan:
- stores
- users
- roles
- permissions
- user_roles / role_permissions
- employees
- devices
- audit_logs
- dining_areas
- dining_tables
- product_categories
- products
- modifier_groups
- modifiers
- settings / charge_rules
- orders
- order_items
- order_item_modifiers
- order_events
- order_table_history
- kitchen_stations
- kitchen_tickets
- kitchen_ticket_items
- cash_sessions
- payments
- cash_movements
- cashout_policies
- inventory_categories
- units_of_measure
- ingredients
- inventory_balances
- recipes / recipe_items
- stock_movements
- suppliers
- purchase_orders
- purchase_order_items
- expenses
- attendance
- payroll
- printers
- sync_events
- idempotency_keys

### 7.1 Standar database

- Gunakan `numeric/decimal` untuk uang, bukan floating point.
- Simpan currency code, default `IDR`.
- Gunakan timestamp dengan timezone (`timestamptz`) untuk waktu server.
- Simpan waktu perangkat terpisah jika diperlukan untuk audit/sync.
- Tambahkan index untuk kolom pencarian dan foreign key yang sering dipakai.
- Gunakan soft delete hanya jika sesuai; transaksi finansial tidak boleh dihapus secara fisik dalam operasi normal.
- Terapkan constraint untuk nilai negatif/invalid sesuai domain.
- Migration harus reversible jika memungkinkan.
- Seed data harus aman dijalankan ulang atau memiliki strategi idempotent.

### 7.2 Konsistensi nama

Gunakan nama tabel dan kolom yang konsisten. Jika tabel satuan bernama `units_of_measure`, seluruh foreign key dan seed harus merujuk ke `units_of_measure`, bukan nama lain seperti `units`.

Sebelum menyatakan schema selesai:
- Jalankan migration pada database kosong.
- Jalankan seed.
- Jalankan migration test.
- Jalankan test constraint dan relasi.
- Perbaiki seluruh error.
- Dokumentasikan cara reset database development.

---

## 8. API dan Event Contract

Semua endpoint harus:
- Memakai prefix versi `/api/v1`.
- Memvalidasi input.
- Memeriksa autentikasi dan permission.
- Mengembalikan format response konsisten.
- Menggunakan HTTP status code yang tepat.
- Memiliki pagination untuk daftar besar.
- Mencatat request ID/correlation ID.
- Tidak mengembalikan stack trace atau rahasia kepada client.

Contoh bentuk response:

```json
{
  "success": true,
  "data": {},
  "meta": {
    "requestId": "uuid"
  }
}
```

Contoh error:

```json
{
  "success": false,
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Input tidak valid",
    "details": []
  },
  "meta": {
    "requestId": "uuid"
  }
}
```

Kelompok endpoint minimal:
- `/auth`
- `/users`
- `/roles`
- `/permissions`
- `/devices`
- `/tables`
- `/menu/categories`
- `/menu/products`
- `/orders`
- `/kitchen`
- `/payments`
- `/cash-sessions`
- `/inventory`
- `/purchasing`
- `/suppliers`
- `/expenses`
- `/reports`
- `/employees`
- `/attendance`
- `/payroll`
- `/sync`

Dokumentasikan endpoint aktual di OpenAPI. Jangan membuat endpoint yang hanya berupa stub lalu mengklaim fiturnya selesai.

### 8.1 Event WebSocket

Contoh event:
- `order.created`
- `order.updated`
- `order.item.added`
- `order.item.cancelled`
- `order.closed`
- `table.status.changed`
- `table.layout.updated`
- `kitchen.ticket.created`
- `kitchen.item.status.changed`
- `payment.verified`
- `sync.status.changed`

Setiap event minimal memiliki:
- `eventId`
- `eventType`
- `occurredAt`
- `storeId`
- `entityId`
- `version` atau sequence jika relevan
- `payload`

Client harus tahan menerima event duplikat dan event yang datang tidak berurutan.

---

## 9. Keamanan

- Password di-hash dengan algoritma modern yang sesuai, bukan disimpan plaintext.
- Secret dan credential disimpan melalui environment variable/secret manager, bukan commit ke Git.
- Validasi dan sanitasi input.
- Cegah SQL injection melalui ORM/parameterized query.
- Terapkan rate limit pada login dan endpoint sensitif.
- CORS dibatasi ke origin yang diperlukan.
- Gunakan HTTPS pada jaringan yang sesuai; untuk LAN, dokumentasikan opsi sertifikat dan risiko.
- Batasi akses admin.
- Jangan mengekspos database ke internet.
- Backup harus dienkripsi jika memuat data sensitif.
- Jangan mencatat token, password, nomor kartu, atau secret ke log.
- Terapkan prinsip least privilege.
- Gunakan audit log untuk aksi penting.
- Sediakan prosedur rotasi secret dan pencabutan device/session.

---

## 10. Backup, Restore, dan Operasional

Minimum:
- Backup PostgreSQL terjadwal.
- Retensi backup configurable.
- Salinan backup di media/host berbeda dari database utama.
- Dokumentasi restore dan uji restore berkala.
- Health check untuk API dan database.
- Log aplikasi yang dapat diputar/dirotasi.
- Monitoring kapasitas disk dan status service.
- Prosedur upgrade dan rollback.

Jangan menyatakan backup berhasil hanya karena perintah backup selesai. Lakukan verifikasi file dan uji restore pada lingkungan terpisah.

---

## 11. Testing dan Quality Gate

Setiap fitur wajib memiliki test yang sesuai.

### 11.1 Test backend
- Unit test service dan business rules.
- Integration test database.
- API test untuk validasi, permission, dan error.
- Idempotency test.
- Concurrency test untuk operasi penting.
- Test kalkulasi uang, pajak, service charge, diskon, dan kembalian.

### 11.2 Test frontend
- Component test untuk interaksi penting.
- Test alur POS.
- Test layout meja pada ukuran layar tablet.
- Test status order dan status meja.
- Test offline indicator dan outbox state.
- Test reconnect dan duplikasi event.

### 11.3 Test end-to-end minimum

1. Login kasir.
2. Pilih meja kosong.
3. Buat order dan tambahkan beberapa menu.
4. Kirim order ke dapur.
5. KDS menerima tiket.
6. Dapur mengubah status item.
7. Kasir menambahkan item baru; KDS menerima delta ticket.
8. Kasir membuka pembayaran.
9. Verifikasi pembayaran tunai.
10. Order ditutup dan meja kembali kosong.
11. Ulangi alur dengan QRIS statis dan verifikasi kasir.
12. Putuskan koneksi server, buat order offline, sambungkan kembali, dan pastikan sinkronisasi idempotent.
13. Uji dua tablet membuka data yang sama.
14. Uji dua manager mengubah layout untuk memastikan konflik terdeteksi.
15. Uji printer terputus saat transaksi.

### 11.4 Quality gate sebelum menyatakan selesai

- Lint berhasil.
- Type check berhasil.
- Unit test berhasil.
- Integration test relevan berhasil.
- Build frontend dan backend berhasil.
- Migration dan seed berhasil pada database kosong.
- Tidak ada secret di repository.
- README dan dokumentasi diperbarui.
- Fitur diuji secara manual pada ukuran layar target jika melibatkan UI tablet.

Laporkan test yang benar-benar dijalankan beserta hasilnya. Jangan mengarang hasil test.

---

## 12. UI/UX Guidelines

- Bahasa antarmuka utama: Bahasa Indonesia.
- Format mata uang: Rupiah (IDR), contoh `Rp150.000`.
- Format tanggal/waktu mengikuti zona waktu operasional restoran; default deployment Indonesia menggunakan `Asia/Jakarta`, tetapi jadikan konfigurasi.
- Tampilan bersih, kontras jelas, tidak terlalu ramai.
- Status menggunakan warna dan teks/icon; jangan mengandalkan warna saja.
- Sediakan loading, empty state, error state, dan offline state.
- Konfirmasi untuk aksi berisiko seperti void, hapus draft, tutup shift, dan ubah layout.
- Jangan meminta konfirmasi berulang untuk aksi sederhana yang aman.
- Optimalkan untuk layar sentuh dan penggunaan cepat saat restoran ramai.

---

## 13. Data Seed dan Contoh

Seed awal yang disepakati:
- Store: Resto Etha.
- Area: Area Utama.
- Meja: 38 slot berlabel (lihat `docs/floor-plan.md`).
- Kitchen station: Dapur Utama.
- Unit ukur dasar dapat disiapkan sebagai master data.
- Role awal sesuai bagian Authentication.

Data menu dan bahan yang disebut di dokumen ini adalah contoh dari pembahasan, bukan daftar final atau harga resmi. Beri label `sample/demo` pada seed yang belum dikonfirmasi. Jangan membuat opening stock, resep, atau harga seolah-olah data aktual.

---

## 14. Struktur Repository yang Disarankan

Jika repository masih kosong, gunakan monorepo yang jelas:

```text
resto-etha/
├── apps/
│   ├── api/                 # NestJS backend
│   ├── pos/                 # React + Vite + Capacitor
│   ├── admin/               # React admin dashboard
│   └── kds/                 # Kitchen Display System
├── packages/
│   ├── shared/              # Shared types, schemas, constants
│   ├── api-client/          # Typed API client
│   └── ui/                  # Shared UI components (jika diperlukan)
├── database/
│   ├── migrations/
│   ├── seeds/
│   └── README.md
├── deploy/
│   ├── docker-compose.yml
│   ├── .env.example
│   └── reverse-proxy/
├── docs/
│   ├── architecture.md
│   ├── database-erd.md
│   ├── api.md
│   ├── operations.md
│   └── user-guide.md
├── scripts/
├── .gitignore
├── README.md
└── CLAUDE.md
```

Struktur boleh disesuaikan dengan repository yang sudah ada. Hindari pemindahan folder besar tanpa kebutuhan.

---

## 15. Environment Configuration

Sediakan `.env.example` tanpa credential nyata.

Contoh variabel yang mungkin diperlukan:

```env
NODE_ENV=development
API_PORT=3000
API_BASE_URL=http://localhost:3000
DATABASE_URL=postgresql://app_user:change_me@postgres:5432/resto_etha
JWT_ACCESS_SECRET=replace_me
JWT_REFRESH_SECRET=replace_me
APP_TIMEZONE=Asia/Jakarta
DEFAULT_CURRENCY=IDR
CORS_ORIGINS=http://localhost:5173
```

Nama dan kebutuhan variabel harus mengikuti implementasi aktual. Jangan commit `.env` berisi secret. Jangan menggunakan password contoh ini pada produksi.

---

## 16. Tahapan Implementasi

Kerjakan secara berurutan. Setiap fase harus menghasilkan aplikasi yang dapat dijalankan dan diuji.

### Fase 0 — Repository assessment
- Audit repository.
- Catat stack dan fitur yang sudah ada.
- Buat rencana implementasi dan daftar risiko.
- Jangan menghapus kode yang sudah berjalan.

### Fase 1 — Foundation
- Setup monorepo (jika dibutuhkan).
- Setup TypeScript, lint, format, test.
- Setup NestJS API.
- Setup PostgreSQL dan migration.
- Setup React POS, Admin, dan KDS skeleton.
- Setup Docker Compose development.
- Health check dan dokumentasi local development.

### Fase 2 — Authentication dan master data
- Login.
- User/role/permission.
- Device registration.
- Store, area, meja.
- Kategori dan produk menu.
- Seed demo.

### Fase 3 — Floor Plan dan POS inti
- Denah meja (38 slot, label A/B).
- Mode transaksi dan mode edit layout.
- Drag-and-drop touch-friendly.
- Simpan layout ke PostgreSQL.
- Revision/concurrency control.
- Order, item, modifier, catatan.
- Pindah meja.
- Split/merge bill jika sudah ditetapkan.
- Sinkronisasi status meja real-time.

### Fase 4 — KDS
- Kitchen station Dapur Utama.
- Ticket dan item status.
- FIFO.
- Delta ticket.
- Pembatalan dengan audit.
- WebSocket dan reconnect.

### Fase 5 — Pembayaran dan cash session
- Tunai dan kembalian.
- QRIS statis dengan verifikasi kasir.
- Snapshot pajak/service charge.
- Shift kasir.
- Tutup kas dan rekonsiliasi.
- Cash-out QRIS tetap nonaktif kecuali syarat otorisasi dipenuhi.

### Fase 6 — Offline-first
- Skema penyimpanan lokal (IndexedDB).
- Outbox.
- Sync API.
- Idempotency.
- Conflict handling.
- Reconnect.
- Pengujian multi-device dan jaringan terputus.

### Fase 7 — Printer
- ESC/POS.
- Konfigurasi printer.
- Struk pelanggan dan/atau dapur.
- Retry/cetak ulang dengan audit.

### Fase 8 — Inventory dan purchasing
- Master bahan dan satuan.
- Supplier.
- Purchase order.
- Receiving.
- Stock movement.
- Recipe/BOM setelah data resep resmi tersedia.
- Stock opname dan waste.

### Fase 9 — Expenses, reports, HR
- Pengeluaran.
- Dashboard dan laporan.
- Data karyawan.
- Absensi.
- Payroll sesuai kebijakan bisnis.

### Fase 10 — Hardening dan deployment
- Security review.
- Backup/restore drill.
- Performance test.
- UAT.
- Dokumentasi deployment.
- SOP kasir, dapur, manager, dan pemulihan gangguan.

---

## 17. Aturan Kerja Claude Code

1. **Kerjakan satu fase atau satu vertical slice pada satu waktu.**
2. Sebelum coding, tulis rencana singkat: file yang akan dibuat/diubah dan alasannya.
3. Setelah coding, jalankan test/lint/typecheck/build yang relevan.
4. Jangan menandai TODO/stub sebagai fitur selesai.
5. Jangan mengganti teknologi inti tanpa menjelaskan alasan dan dampaknya.
6. Jangan menghapus migration lama; buat migration baru.
7. Jangan melakukan destructive database operation pada data yang berpotensi penting.
8. Jangan membuat data transaksi, harga, stok, atau payroll palsu pada environment produksi.
9. Gunakan transaksi database untuk pembayaran, penutupan order, stock movement, dan operasi finansial.
10. Pastikan semua operasi yang dapat dikirim ulang aman terhadap duplikasi.
11. Pastikan semua aksi finansial memiliki audit trail.
12. Gunakan decimal untuk uang dan uji pembulatan.
13. Jangan mengandalkan frontend untuk validasi keamanan.
14. Jangan menganggap WebSocket selalu tersedia.
15. Jangan menyimpan layout meja hanya pada perangkat.
16. Jangan menandai QRIS statis sebagai paid tanpa verifikasi merchant.
17. Jangan mengaktifkan QRIS cash-out tanpa otorisasi tertulis dan approval owner.
18. Jika aturan bisnis belum jelas dan berisiko pada uang/stok, berhenti dan tanyakan satu pertanyaan yang paling penting.
19. Jika keputusan bersifat teknis dan risikonya rendah, pilih default yang sederhana, dokumentasikan, dan lanjutkan.
20. Update dokumentasi dan `.env.example` saat konfigurasi berubah.

### Format laporan setelah setiap pekerjaan

Berikan ringkasan:
- Yang selesai.
- File utama yang dibuat/diubah.
- Migration atau perubahan database.
- Cara menjalankan.
- Test yang dijalankan dan hasil aktual.
- Hal yang belum selesai/risiko.
- Langkah berikutnya yang paling logis.

---

## 18. Definition of Done

Fitur dinyatakan selesai hanya jika:
- Alur UI tersedia dan dapat digunakan.
- Backend benar-benar mengimplementasikan business logic.
- Database migration tersedia dan berhasil.
- Permission diperiksa di backend.
- Error dan kondisi offline ditangani.
- Audit log tersedia untuk aksi penting.
- Test relevan lulus.
- Dokumentasi diperbarui.
- Tidak ada data contoh yang menyamar sebagai data produksi.

Sistem dinyatakan siap operasional setelah:
- Seluruh alur POS utama lulus UAT.
- Order dan pembayaran dapat direkonsiliasi.
- Offline/sync diuji pada perangkat nyata.
- Printer yang dipakai telah diuji.
- Backup dan restore telah diuji.
- User/role dan SOP telah dikonfirmasi owner.
- Deployment dan rollback terdokumentasi.

---

## 19. Instruksi Awal untuk Sesi Claude Code

Saat pertama kali membaca dokumen ini:

1. Audit repository Resto Etha saat ini.
2. Identifikasi apakah blueprint database, ERD, atau implementasi sebelumnya sudah tersedia.
3. Periksa konsistensi migration, entity, dan seed. Secara khusus, pastikan nama tabel satuan konsisten (`units_of_measure` bila itu nama tabel yang digunakan).
4. Laporkan kondisi repository, fitur yang sudah ada, dan gap terhadap dokumen ini.
5. Usulkan urutan implementasi yang paling aman berdasarkan kondisi nyata repository.
6. Jangan langsung melakukan rewrite seluruh aplikasi.
7. Jika fondasi belum ada, mulai dari Fase 1. Jika fondasi sudah ada, lanjutkan dari fase pertama yang belum selesai.
8. Prioritaskan **Floor Plan 17 meja + POS order flow** sebagai vertical slice awal setelah foundation dan master data siap.
