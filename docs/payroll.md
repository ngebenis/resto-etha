# Karyawan & Penggajian (Fase 9b)

Aturan dari owner (dikonfirmasi pada percakapan): **upah harian**, **bonus ekstra harian bila ada**, **tidak ada uang lembur**, **bonus setiap Sabtu dan Minggu**, dan **sebagian orang mendapat bonus per pekerjaan ekstra**.
Pajak (PPN/PB1) dan service charge **default nonaktif** (0%) — sudah demikian sejak seed awal; tidak ada perubahan.

## Model
| Konsep | Perilaku |
|---|---|
| Karyawan | Nama, jabatan, **upah harian**, **bonus Sabtu/Minggu per hari** (per orang; 0 bila tidak berhak). Tidak ada nominal bawaan — manajer mengisi |
| Absensi | Satu baris = satu hari hadir. Tidak hadir = tidak ada baris. Upah dan bonus akhir pekan di-**snapshot** saat dicatat (mengubah upah tidak mengubah hari yang sudah tercatat) |
| Bonus akhir pekan | Otomatis jika tanggal kerja Sabtu/Minggu (kalender toko) = bonus karyawan itu |
| Bonus harian | Opsional per hari hadir, **wajib catatan** |
| Bonus pekerjaan ekstra | Catatan terpisah: karyawan, tanggal, pekerjaan, nominal |
| Lembur | Tidak ada (tidak ada kolom/perhitungannya) |
| Pembayaran | Satu pembayaran melunasi semua item belum dibayar milik satu karyawan sampai tanggal tertentu (default hari ini). Tidak bisa dibayar dua kali |
| Sumber dana | `CASH_DRAWER` (wajib shift terbuka milik pembayar; **mengurangi kas seharusnya** saat tutup shift; saldo tidak boleh minus) atau `OTHER` (tidak memengaruhi kas shift) |
| Batal | Absensi/bonus dibatalkan dengan alasan sebelum dibayar. Pembayaran dibatalkan dengan alasan → item kembali "belum dibayar"; pembayaran dari laci hanya bisa dibatalkan selama shiftnya terbuka. Tidak ada penghapusan |
| Audit | Semua aksi (termasuk perubahan upah dengan nilai lama) tercatat |

## Izin
`hr.view` (lihat karyawan/gaji/laporan gaji), `hr.manage` (karyawan, absensi, bonus), `payroll.pay` (bayar/batalkan pembayaran). Owner/Manager semua; **HR/Admin** `hr.view` + `hr.manage` (tidak bisa membayar); Kasir/Dapur/Supervisor tidak melihat data gaji sama sekali.

## Endpoint
`/employees`, `/attendance` (+`/:id/cancel`), `/extra-bonuses` (+`/:id/cancel`), `/payroll/due`, `/payroll/payouts` (+`/:id/void`), `GET /reports/payroll?from&to` (butuh `hr.view`).
UI: tombol **Gaji** di POS (Absensi, Bonus ekstra, Bayar upah, Karyawan) dan tab **Gaji** di Laporan.

## Laporan gaji
Menurut **tanggal kerja**: hari, upah, bonus akhir pekan, bonus harian, bonus ekstra, total, dibayar, belum dibayar. Kas keluar untuk upah ditampilkan terpisah menurut **tanggal bayar** (laci vs sumber lain). Upah tidak dicampur ke laporan pengeluaran dan tidak dihitung sebagai penjualan.

## Keputusan saya yang perlu dikonfirmasi
1. **Bonus akhir pekan = nominal per orang per hari hadir** di Sabtu/Minggu (bukan satu angka untuk semua, bukan sekali per akhir pekan).
2. **Satu hari hadir = satu upah penuh**; belum ada setengah hari atau potongan keterlambatan/absen.
3. **Hari dihitung menurut kalender toko** (Asia/Jakarta); bila shift melewati tengah malam, dicatat di tanggal mulai kerja.
4. **Upah dibayar dari laci mengurangi kas seharusnya** shift (sama seperti pengeluaran laci).
5. Pembayaran harian bisa menggabungkan beberapa hari yang belum dibayar sekaligus.
6. Belum ada: kasbon/potongan, slip gaji cetak, absensi mandiri oleh karyawan, penghubungan karyawan ke akun login, jadwal shift.
