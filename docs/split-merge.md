# Split bill per item & merge bill

Keputusan owner: split **per item** (bukan per jumlah rata). Dibuat di migrasi `0009_split_merge`; izin baru `order.split_merge` (Owner, Manager, Supervisor, Kasir).

## Split — `POST /orders/:id/split` `{ newOrderId, itemIds[] }`
- Hanya order **OPEN** (belum checkout). Item yang dipilih dipindah **utuh (satu baris dengan jumlahnya)** ke order baru di **meja yang sama**; order baru mencatat `split_from_order_id`.
- Tagihan asal harus tetap punya minimal satu item (`SPLIT_ALL_ITEMS`); item batal tidak bisa dipindah.
- Subtotal dihitung ulang untuk kedua order; jumlah subtotal sebelum = sesudah. Pajak/service (default 0%) dihitung ulang per order sesuai aturan aktif.
- **Order dengan diskon ditolak** (`ORDER_HAS_DISCOUNT`): cara membagi diskon belum ditetapkan owner.
- Idempoten: `newOrderId` yang sama mengembalikan hasil yang sama (`replay: true`).
- Tiap tagihan dibayar sendiri-sendiri (tunai/QRIS biasa). Satu pembayaran terverifikasi per order tidak berubah.

## Merge — `POST /orders/:id/merge` `{ sourceOrderId }`
- Menggabung order sumber **ke** order pada URL; keduanya harus OPEN, tanpa diskon, boleh beda meja.
- Semua item pindah; order sumber berstatus **MERGED** (total 0): bukan penjualan, bukan pembatalan, tidak muncul sebagai order aktif. Idempoten.

## Meja
Status meja mengikuti **semua** order aktif di meja itu (`syncTableStatus`): OCCUPIED bila ada yang OPEN, WAITING_PAYMENT bila semua menunggu bayar, EMPTY hanya setelah semua tagihan selesai/batal. Order induk tetap satu per meja (indeks unik hanya untuk order non-split), jadi meja yang punya tagihan aktif tidak bisa dibuka order baru. `GET /tables` mengembalikan satu baris per meja dengan `activeOrderCount` dan total gabungan. Pindah meja ditolak untuk kelompok tagihan hasil split (`SPLIT_GROUP_MOVE`); gabungkan dulu.

## UI POS
Tombol **Pisah tagihan** dan **Gabung tagihan** di order terbuka; daftar “Tagihan lain di meja ini”; meja dengan >1 tagihan menampilkan pemilih tagihan.

## Batasan
- **Online saja**: tombol nonaktif saat offline (butuh server sebagai sumber kebenaran).
- Satu baris tidak bisa dibagi per porsi (mis. 3 Nasi dipecah 1+2); catat item terpisah sebelum kirim ke dapur bila perlu.
- Tiket dapur tetap atas nomor order asal (item sudah dikirim tidak diubah); struk dicetak per order.
- Belum ada pembagian diskon, split rata, dan rollback `0009` ditolak bila sudah ada data split/merge.
