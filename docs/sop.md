# SOP Operasional (draf untuk dikonfirmasi owner)

Draf berdasarkan fitur yang ada. **Aturan bisnis bertanda ⚑ belum diputuskan owner** — jangan dianggap final sebelum dikonfirmasi.

## Kasir
**Buka:** login → `Buka shift` → hitung uang di laci → isi saldo awal → simpan.
**Melayani:** pilih meja → tambah menu/catatan → `Kirim ke dapur` → saat pelanggan minta bon: `Checkout` → pilih metode.
- **Tunai:** isi uang diterima; sistem menghitung kembalian; serahkan kembalian.
- **QRIS statis:** tampilkan QR → **cek di aplikasi/kanal merchant bahwa uang masuk dengan nominal tepat** → baru `Verifikasi` dan isi no. referensi. Jangan verifikasi hanya dari screenshot atau pengakuan pelanggan. Bila tidak masuk: `Tolak`.
- Struk gagal tercetak: pembayaran tetap sah; cetak ulang dari riwayat (tercatat).
- Pengeluaran kecil dari laci: menu `Pengeluaran` → kategori, nominal, keterangan, no. nota ⚑ (batas persetujuan belum ditentukan).
- Cash-out QRIS: **tidak tersedia**; tolak permintaan pelanggan.
**Tutup:** `Shift` → hitung uang fisik → isi → bila ada selisih, isi alasan → `Tutup shift`. ⚑ Persetujuan supervisor untuk selisih belum diwajibkan.

## Dapur
Layar KDS menampilkan tiket urut masuk. Ubah status item: Baru → Disiapkan → Siap. Tiket bertanda tambahan = item susulan. Item dibatalkan tampil sebagai pembatalan (jangan dimasak). Layar putus: tunggu "tersambung kembali" — status diambil ulang otomatis; bila lama, minta kasir membacakan pesanan dari POS.

## Manager / Supervisor
- Pagi: cek `Laporan → Ringkasan` kemarin, `Stok` (stok rendah), pengeluaran menunggu persetujuan.
- Refund/koreksi order lunas: `Riwayat` → pilih order → item + alasan. Kasir tidak punya izin ini. ⚑ Item yang sudah disajikan dan dibatalkan sebelum bayar (opsi B) belum ada.
- Edit layout meja: hanya di mode edit; bila muncul peringatan konflik, muat ulang dan ulangi perubahan.
- Penerimaan barang/opname/waste: menu `Stok`. ⚑ Pemakaian stok otomatis dari penjualan belum ada.
- Karyawan keluar / perangkat hilang: lihat `docs/security.md` (nonaktifkan pengguna / cabut perangkat; saat ini via API).

## Gaji harian (manager)
Tombol **Gaji**: tiap hari catat siapa yang hadir (tab Absensi; hari penuh = upah + uang makan 2x; centang *Setengah hari* = upah penuh, uang makan 1x). Bonus Sabtu/Minggu bersifat sukarela: tab *Bonus Sabtu/Minggu*, isi nominal per orang. Bonus harian/bonus pekerjaan ekstra dicatat dengan catatan. Tidak ada kasbon. Saat membayar: tab *Bayar upah* → pilih sumber (laci shift Anda atau sumber lain) → **Bayar**. Tidak ada uang lembur. ⚑ Nominal upah/bonus per orang diisi oleh manager sesuai kebijakan owner.

## Gangguan dan pemulihan
| Gejala | Tindakan |
|---|---|
| Wi-Fi/server tidak terjangkau (badge **Offline**) | Offline hanya bisa **membuka order dan mengisi item draft/catatan** (tersimpan di tablet). **Kirim ke dapur, checkout, dan pembayaran (tunai maupun QRIS) tidak bisa offline** — sampaikan pesanan ke dapur secara lisan/tertulis dan tahan pembayaran sampai badge **Online**. Setelah pulih, buka `Sinkron` dan selesaikan konflik (mis. meja sudah terisi tablet lain) |
| Badge **Sync error / konflik** | Buka `Sinkron`; jangan hapus data tablet / logout paksa sebelum antrean kosong |
| Badge merah **antrean tertahan >30 mnt** | Ada order yang hanya tersimpan di tablet. Periksa Wi-Fi/server, tunggu sampai terkirim; jangan Clear data atau uninstall |
| Printer mati | Transaksi tidak terpengaruh. Perbaiki printer; antrean cetak otomatis dikirim ulang; cetak ulang manual dari riwayat |
| Server API/DB mati | Pada server: `docker compose ps`, `docker compose logs api`; mulai ulang `docker compose up -d`. Cek disk (`df -h`) |
| Data rusak / salah hapus | Hentikan API, restore backup terbaru (`docs/operations.md`), lalu laporkan transaksi setelah waktu backup untuk dimasukkan ulang dari catatan tablet/struk |
| Tablet hilang | Cabut perangkat + nonaktifkan pengguna (lihat atas); order offline di tablet itu yang belum tersinkron tidak bisa dipulihkan |

## Berkala (pemilik server)
- Harian: pastikan `backups/` bertambah; salin ke media/host lain.
- Mingguan: `scripts/restore-test.sh` pada backup terbaru (harus `RESTORE OK`).
- Bulanan: `npm audit --omit=dev`, pembaruan OS/Docker, rotasi password admin, periksa ruang disk.
