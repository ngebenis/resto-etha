# Daftar periksa uji tablet dan printer

Centang saat mencoba. Setiap bagian punya **Hasil yang benar**; bila berbeda, catat apa yang terjadi (layar, pesan, jam) dan kabari. Semua uji dengan **data uji**, bukan transaksi sungguhan. Selesai uji, bersihkan data uji (lihat bagian terakhir).

Persiapan: server sudah jalan, denah dan menu resmi sudah diterapkan (`docs/deployment.md`), ada satu printer struk, satu tablet.

## A. Server dan jaringan
- [ ] Dari laptop/HP di Wi-Fi restoran buka `http://IP-SERVER:8085` (POS web) dan login `owner`. **Benar:** halaman muncul, logo dan 38 slot meja tampil.
- [ ] Ganti password `owner` dan buat user kasir sungguhan (Admin (`http://IP-SERVER:8087`) → Pengguna). Nonaktifkan user `manager/kasir/dapur` demo bila ada. **Benar:** login lama ditolak.
- [ ] Admin → Meja: 1, 2A…15B, 16, 17A/B, 1T–6T sesuai denah. Geser meja di POS (mode edit) bila posisi kurang pas, lalu Simpan.
- [ ] Admin → Menu: harga cocok dengan lembar menu. Isi harga **Kepiting** hari ini lalu tekan *Tersedia*.

## B. Printer LAN (struk dan dapur)
Printer: IP tetap (atur di router/printer), port RAW 9100, satu jaringan dengan server.
- [ ] Admin → Printer → tambah printer struk (IP, 80 mm atau 58 mm). Tekan **Tes cetak**.
  **Benar:** kertas keluar, memuat **logo Santiga Seafood Abeng**, penggaris `1234567890…` tepat satu baris, garis `<---->` terlihat di kedua tepi, lalu kertas terpotong.
- [ ] Logo: bersih, tidak miring, tidak terpotong, tidak ada karakter acak. **Bila rusak atau tidak keluar:** Ubah → hilangkan centang **Cetak logo** → tes lagi (struk tetap harus keluar).
- [ ] Lebar kolom: bila teks terpotong/membungkus aneh, isi **Jumlah kolom** (mis. 42 atau 48) lalu tes ulang.
- [ ] Tambah printer dapur untuk stasiun *Dapur Utama* (dan *Dapur Minuman* bila ada printernya).
- [ ] Buat order → **Kirim ke dapur**. **Benar:** tiket keluar di printer dapur, nomor meja memakai label (mis. "Meja 2A"), item dan catatan terbaca.
- [ ] Tambah item setelah terkirim → kirim lagi. **Benar:** keluar tiket **TAMBAHAN #2** berisi item baru saja.
- [ ] Bayar tunai. **Benar:** struk keluar otomatis: nama toko, total, tunai, kembalian benar.
- [ ] Cabut kabel/matikan printer, lalu bayar order lain. **Benar:** pembayaran **tetap berhasil**; job cetak tertunda dan terlihat di Admin → Printer. Nyalakan printer → job terkirim sendiri atau lewat **Coba lagi**.
- [ ] Cetak ulang struk (butuh alasan). **Benar:** struk bertanda **SALINAN** dan tercatat di audit log.

## C. Printer Bluetooth (bila dipakai di tablet kasir)
- [ ] Pasangkan printer di pengaturan Bluetooth Android tablet **kasir** (PIN biasanya 0000 atau 1234).
- [ ] POS → Printer → daftarkan printer Bluetooth, izinkan akses Bluetooth, tekan tes. **Benar:** sama dengan tes LAN (logo, penggaris, potong).
- [ ] Bayar tunai di tablet kasir. **Benar:** struk keluar lewat Bluetooth.
- [ ] Jauhkan tablet dari printer / matikan printer lalu bayar. **Benar:** pembayaran sukses, cetak tertunda, keluar setelah printer tersambung lagi.
- [ ] Hanya tablet kasir yang memiliki printer ini (tablet lain tidak mencetak ke sana).

## D. Aplikasi Android di tablet
Bangun APK di laptop ber-JDK 21 + Android SDK: `npm run android:apk` (lihat `docs/android.md`). **Catatan:** appId berganti (`id.santigaseafood.pos`) sehingga terpasang sebagai aplikasi **baru**; hapus aplikasi lama bila ada.
- [ ] Pasang APK. **Benar:** ikon logo Santiga dan nama **Santiga Abeng** di layar utama; splash berlogo.
- [ ] Buka aplikasi → isi **Alamat server** `IP-SERVER:3000` → Simpan & hubungkan. **Benar:** berhasil terhubung; alamat salah ditolak dengan pesan jelas.
- [ ] Login kasir. **Benar:** denah 38 slot tampil pas di layar, tombol cukup besar disentuh, keranjang terlihat di samping menu.
- [ ] Putar tablet (portrait/landscape) sesuai pemakaian. **Benar:** tidak ada bagian terpotong.
- [ ] Buka shift, buat order di meja 2A dan 2B (dua slot satu meja fisik) dengan menu berbeda. **Benar:** dua tagihan terpisah; fitur *Gabung tagihan* bisa menyatukan.
- [ ] Menu per ons/ekor (mis. "Ikan Kakap (per ons)" × 5). **Benar:** harga = 5 × Rp20.000.
- [ ] Produk **Kepiting** yang masih Habis tidak bisa dipilih.

## E. Dua tablet + dapur (realtime)
- [ ] Tablet 1 buat order, **Kirim ke dapur**. **Benar:** tiket muncul di layar dapur (KDS `http://IP-SERVER:8086`) dalam beberapa detik.
- [ ] Dapur ubah status Menyiapkan → Siap. **Benar:** status terlihat di tablet.
- [ ] Tablet 2 membuka meja yang sama. **Benar:** order sama, tidak dobel.
- [ ] Manager mengedit layout meja di tablet 1 sambil tablet 2 terbuka. **Benar:** tablet 2 menerima perubahan; dua orang edit bersamaan → yang kedua mendapat peringatan konflik.

## F. Offline (paling penting)
- [ ] Matikan Wi-Fi tablet kasir. **Benar:** lencana berubah **Offline**; menu tetap tampil.
- [ ] Buat order dan tambah item saat offline. **Benar:** tersimpan, lencana menunjukkan jumlah antrean.
- [ ] Coba **Bayar** saat offline. **Benar:** pembayaran QRIS **tidak** dianggap terverifikasi; ikuti pesan di layar.
- [ ] Tutup paksa aplikasi lalu buka lagi saat masih offline. **Benar:** order offline masih ada (data lokal tidak hilang).
- [ ] Nyalakan Wi-Fi. **Benar:** antrean menjadi 0, order muncul di server dan KDS, **tidak dobel** (cek Admin/Laporan).
- [ ] Biarkan offline > 30 menit dengan antrean. **Benar:** muncul peringatan merah "antrean tertahan".
- [ ] Ubah harga di Admin saat tablet offline, buat order lama di tablet, sambungkan. **Benar:** harga yang dilihat saat dibuat dipakai dan diberi penanda perbedaan harga (tidak diganti diam-diam).

## G. Pembayaran dan kas
- [ ] Tunai: input uang diterima → kembalian benar → order tertutup, meja kembali kosong.
- [ ] QRIS statis: tampil kode; **tanpa verifikasi kasir order tidak lunas**. Verifikasi dengan referensi → lunas.
- [ ] Tutup shift: hitung uang fisik, selisih tercatat.
- [ ] Refund satu item dari order lunas (butuh manager). **Benar:** tercatat, laporan bersih berkurang.
- [ ] Pengeluaran + lampiran foto (kamera tablet). **Benar:** tersimpan dan terbuka lagi.

## H. Laporan dan ekspor
- [ ] Laporan Penjualan → **PDF**. **Benar:** logo di kanan atas, angka sama dengan layar.
- [ ] Ekspor **Excel** dan **CSV** dari tablet. **Benar:** Share-sheet Android muncul dan berkas bisa dibuka di aplikasi lain (belum pernah diuji di tablet).
- [ ] Slip gaji PDF dari tab Gaji (hanya owner/HR).

## I. Cadangan
- [ ] Jalankan backup manual (`docker compose exec backup bash /backup.sh`), salin ke media lain.
- [ ] Uji restore ke database terpisah (`docs/deployment.md`). **Benar:** jumlah order cocok.

## Membersihkan data uji
Jangan hapus manual lewat SQL. Bila data uji sudah tercampur transaksi sungguhan, tanyakan dulu cara memisahkannya. Sebelum buka resmi: pastikan semua order uji selesai/dibatalkan dan shift uji ditutup; laporan hari uji dapat dibedakan dari tanggalnya.

## Catatan hasil
| Bagian | Lulus/Gagal | Catatan (layar, pesan, jam) |
|---|---|---|
| A Server | | |
| B Printer LAN | | |
| C Bluetooth | | |
| D Tablet | | |
| E Realtime | | |
| F Offline | | |
| G Pembayaran | | |
| H Laporan | | |
| I Cadangan | | |
