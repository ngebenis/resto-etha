# REST0 ETHA — CHEAT SHEET

## KASIR

**Login** → **○ Buka shift** → hitung uang laci → isi saldo awal → simpan (jadi ● Shift terbuka)

**Order:** ketuk meja → tambah menu → atur qty/catatan → **Kirim ke dapur** → tambahan lagi = **Kirim ke dapur** (jadi TAMBAHAN)

**Bayar — Tunai:** Checkout → Tunai → isi **Uang diterima** → lihat **Kembalian** → serahkan

**Bayar — QRIS:** Checkout → QRIS → tampilkan QR → **cek uang masuk di app merchant** → Verifikasi + no. referensi.
⚠️ Jangan verifikasi dari screenshot/pengakuan pelanggan. Tidak masuk = **Tolak**.

**Pengeluaran laci:** Pengeluaran → kategori/nominal/keterangan (+foto bukti)
**Cash-in:** Cash-in → tarik ATM / modal owner / uang masuk
**Titipan (krupuk):** Titipan → QRIS diterima / tunai dibayar

**Refund:** Riwayat → pilih order → item + alasan (hanya Manager/Owner)
**Cetak ulang struk:** Riwayat → order → Cetak ulang (wajib alasan, tanda SALINAN)

**Tutup:** ● Shift terbuka → **Tutup Shift** → hitung uang fisik → isi → selisih? isi alasan → Tutup

**Offline (badge merah):** hanya bisa buka order + isi draft. **Kirim ke dapur & bayar TIDAK bisa.** Sampaikan ke dapur lisan, tahan bayar sampai Online. Jangan Clear data/uninstall.

---

## DAPUR

Lihat tiket urut masuk. Ubah status per item:
**BARU → Mulai masak → DIMASAK → Siap → SIAP → Disajikan → DISAJIKAN**

- Kuning **TAMBAHAN #n** = susulan, masak duluan
- Merah **DIBATALKAN** = jangan dimasak
- Tab stasiun: Semua / Dapur Utama / Dapur Minuman (bar pilih Dapur Minuman)

---

## ADMIN (Owner/Manager)

- **Pengguna / Role / Perangkat** — buat user, atur izin, cabut tablet hilang
- **Menu & modifier** — harga, tandai Habis, isi harga Kepiting
- **Meja & area** — tambah/ubah meja, nonaktifkan
- **Printer** — tambah IP, **Cetak tes**, kalibrasi kolom (penggaris pas 1 baris)
- **Resep** — isi bahan → **Konfirmasi** baru motong stok
- **Laporan** — semua angka bisa di-export PDF/Excel/CSV; Bersih = Total − refund (BUKAN laba)
- **Kas & Bank** — mutasi, impor CSV, rekonsiliasi, batas nominal cash
- **Gaji** — absensi harian, bonus, bayar upah

**Backup harian:** `docker compose exec backup bash /backup.sh` → salin ke media lain

---
> ⚑ = aturan masih default/belum diputus owner. Panduan lengkap: `docs/panduan-operasional.md`
