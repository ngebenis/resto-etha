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

## Izin bawaan
Owner dan Manager: semuanya. Supervisor: `cash.movement` dan `bank.view`. Kasir: tidak ada (kasir hanya melihat total uang masuk di ringkasan tutup shift). Ubah lewat tab Role & izin.

## Belum ada / perlu keputusan
- Setor tunai ke rekening, penarikan owner, dan tukar receh.
- Impor otomatis mutasi bank (CSV/m-banking): pencocokan saat ini manual lewat saldo akhir.
- Approval supervisor untuk cash-in besar (tidak ada batas nominal saat ini).
- Mutasi tertentu (QRIS) belum bisa dicocokkan satu per satu dengan transaksi POS; hanya total periode.
