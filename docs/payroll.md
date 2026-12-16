# Karyawan & Penggajian (Fase 9b)

Aturan dari owner (revisi terakhir menggantikan versi sebelumnya):
- **Upah harian** per hari hadir. **Tidak ada kasbon.** **Tidak ada uang lembur.**
- **Uang makan** tiap hari: siang dan sore, jadi **hari penuh = 2x**.
- **Setengah hari**: upah **1 hari penuh**, uang makan hanya **1x**.
- **Bonus Sabtu/Minggu**: tanpa rumus, **sukarela**, diberikan kepada karyawan yang hadir karena akhir pekan lebih ramai. Dicatat manual (nominal bebas).
- Bonus ekstra harian (opsional, wajib catatan) dan bonus per pekerjaan ekstra untuk yang berhak.
Pajak (PPN/PB1) dan service charge **default nonaktif** (0%).

## Model
| Konsep | Perilaku |
|---|---|
| Karyawan | Nama, jabatan, **upah harian**, **uang makan per kali makan**. Tidak ada nominal bawaan |
| Absensi | Satu baris = satu hari hadir. `day_type` FULL/HALF, `meal_count` 0-2 (default FULL 2, HALF 1). Upah dan uang makan di-**snapshot** saat dicatat. Setengah hari tetap upah penuh. Mengubah jenis hari tanpa menyebut jumlah makan mereset makan (HALF 1, FULL 2). Yang makan siang atau sore tidak dicatat, hanya jumlahnya |
| Bonus Sabtu/Minggu | `POST /weekend-bonuses`: tanggal harus Sabtu/Minggu (bukan masa depan), nominal bebas per orang, satu per karyawan per hari (`ALREADY_GIVEN`), idempoten per id, bisa dibatalkan sebelum dibayar. Hanya untuk karyawan yang **tercatat hadir** pada tanggal itu (`NOT_PRESENT` bila tidak); UI menampilkan yang hadir saja, kosongkan nominal bagi yang tidak diberi |
| Bonus harian | Opsional per hari hadir, **wajib catatan** |
| Bonus pekerjaan ekstra | Karyawan, tanggal, pekerjaan, nominal (`kind=EXTRA_JOB`) |
| Pembayaran | Satu pembayaran melunasi semua item belum dibayar satu karyawan sampai tanggal tertentu. Total = upah + uang makan + bonus Sabtu/Minggu + bonus harian + bonus ekstra |
| Sumber dana | `CASH_DRAWER` (wajib shift terbuka; **mengurangi kas seharusnya**; saldo tidak boleh minus) atau `OTHER` |
| Batal | Absensi/bonus dibatalkan dengan alasan sebelum dibayar; pembayaran dibatalkan dengan alasan (laci: hanya selama shift terbuka). Tidak ada penghapusan |
| Audit | Semua aksi tercatat |

Migrasi `0008_payroll_meals` mengganti kolom `weekend_bonus` (otomatis) dengan uang makan, jenis hari, dan `kind` pada bonus; migrasi menolak berjalan bila ada data bonus akhir pekan lama (agar angka uang tidak hilang diam-diam).

## Izin
`hr.view`, `hr.manage` (karyawan, absensi, bonus), `payroll.pay`. Owner/Manager semua; HR/Admin lihat+kelola (tidak membayar); Kasir/Dapur/Supervisor tidak melihat data gaji.

## Endpoint
`/employees`, `/attendance` (+`/:id/cancel`), `/weekend-bonuses`, `/extra-bonuses` (+`/:id/cancel`), `/payroll/due`, `/payroll/payouts` (+`/:id/void`), `GET /reports/payroll?from&to`.

## Laporan gaji
Menurut **tanggal kerja**: hari, setengah hari, upah, uang makan, bonus Sabtu/Minggu, bonus harian, bonus ekstra, total, dibayar, belum dibayar. Kas keluar menurut tanggal bayar tercantum terpisah. Tidak dicampur ke pengeluaran atau penjualan.

## Asumsi yang perlu dikonfirmasi
1. Bonus Sabtu/Minggu hanya untuk karyawan yang hadir (dikonfirmasi owner); yang nominalnya dikosongkan tidak diberi.
2. Uang makan **per orang** (nominal per kali makan) dan bisa berbeda antar karyawan.
3. Hari dihitung menurut kalender toko (Asia/Jakarta).
4. Upah/makan dari laci mengurangi kas seharusnya shift.
5. Belum ada: slip gaji cetak, potongan, absensi mandiri, jadwal shift.
