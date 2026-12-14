# Arsitektur

## Keputusan teknis
- **PostgreSQL = sumber kebenaran.** Uang `numeric(14,2)` IDR; waktu `timestamptz`; ID order/item/pembayaran dibuat client (UUID) agar aman dikirim ulang.
- **Migrasi SQL polos** (`database/migrations`, runner di `apps/api/src/db/migrator.ts`, advisory lock, satu transaksi per migrasi, ada `.down.sql`). Dipilih ketimbang ORM agar constraint (partial unique index, CHECK) eksplisit dan tidak bergantung binary ORM.
- **Backend** NestJS; response selalu envelope `{success,data,meta.requestId}` / `{success:false,error{code,message,details}}`; validasi DTO (`whitelist + forbidNonWhitelisted`); error PostgreSQL dipetakan (23505→409, dst.) tanpa membocorkan stack.
- **Auth**: JWT access + refresh token opaque (hash SHA-256 di DB, dirotasi; pemakaian ulang token lama mencabut seluruh sesi). Lockout 5 kali gagal. Permission dimuat dari DB **di setiap request** → perubahan role/nonaktif user langsung berlaku. Backend memeriksa permission (`@RequirePermissions`), UI hanya menyembunyikan tombol.
- **State frontend**: zustand (satu store: sesi, koneksi, toast, `tick` untuk memicu muat ulang). Data server di-fetch ulang saat `tick` berubah.
- **Realtime**: socket.io path `/ws`, room per store, envelope `{eventId,eventType,occurredAt,storeId,entityId,version,payload}`. Event hanya *pemicu*: klien membuang duplikat (`eventId`) lalu mengambil ulang state via REST; saat socket mati ada polling 8 detik.

## Aturan bisnis yang tertanam (dan asumsinya)
| Aturan | Implementasi |
|---|---|
| Satu order aktif per meja | partial unique index `orders_one_active_per_table` + `FOR UPDATE` pada meja |
| Layout meja | `stores.layout_revision`; `PUT /tables/layout` wajib `baseRevision`; baris store dikunci → dua manager bersamaan: satu 200, satu 409 `LAYOUT_CONFLICT` |
| Harga/charge snapshot | `order_items.unit_price` & nama disalin saat tambah; `orders.charge_snapshot` dibekukan saat checkout; order lunas tidak berubah walau aturan berubah |
| Pajak/service | `charge_rules` (bps). Service dihitung dulu, lalu pajak (basis `SUBTOTAL` atau `SUBTOTAL_PLUS_SERVICE`). Pembulatan half-up ke Rupiah. **Nilai seed 0% nonaktif — owner harus menetapkan.** |
| Item terkirim ke dapur | tidak bisa diubah qty; pembatalan butuh `order.cancel_item` + alasan, item tetap ada (status CANCELLED) dan tampil di KDS |
| Tiket tambahan | kirim ke-2 dst. per station → `kitchen_tickets.batch_no > 1` |
| Tunai | butuh shift terbuka; `tendered = amount + change` (CHECK DB) |
| QRIS statis | `PENDING_VERIFICATION` → kasir isi referensi merchant → `VERIFIED`. Order **tidak** lunas sebelum itu. Tidak masuk saldo kas tunai |
| Refund / koreksi (setelah lunas) | `POST /orders/:id/refunds` (izin `order.refund`: Owner, Manager, Supervisor). Order tetap `PAID`; tabel `refunds` + `refund_items`, `orders.refunded_amount` (CHECK ≤ total). Per item & qty, alasan wajib, idempotent lewat `id` client, order dikunci agar refund bersamaan tidak melebihi sisa qty |
| Nilai refund | Proporsional dari **total akhir** (`total × nilai item / subtotal`, half-up); refund yang menghabiskan semua item = sisa total persis (tanpa selisih pembulatan) |
| Refund tunai | Dari laci shift pengeluar: butuh shift terbuka & saldo cukup; mengurangi saldo kas sistem shift (`cashRefunds`) |
| Refund QRIS | Dana dikembalikan manual di luar sistem; referensi bukti transfer wajib; tidak mempengaruhi kas laci |
| Cash-out QRIS | **tidak diimplementasikan** (default nonaktif, butuh izin tertulis acquirer) |
| Tutup shift | expected = saldo awal + tunai terverifikasi; selisih ≠ 0 wajib alasan; hanya pembuka shift yang bisa menutup |

## Asumsi yang perlu dikonfirmasi owner
1. Basis & urutan pajak/service (saat ini service → pajak atas subtotal+service, bila diaktifkan).
2. Item yang sudah `SERVED` **sebelum dibayar** masih tidak bisa dibatalkan (hanya setelah lunas lewat refund). Bila perlu, bisa ditambah pembatalan khusus supervisor.
3. Tidak ada split payment; satu pembayaran terverifikasi per order.
4. Tutup shift tidak memerlukan approval supervisor (belum ada kebijakan).
5. Order takeaway (tanpa meja) didukung di API (`tableId` opsional) tetapi belum ada UI-nya.
6. Rumus nilai refund (proporsional dari total akhir) dan siapa yang berhak refund (Owner/Manager/Supervisor).
7. Stok: belum ada modul inventory. Saat ada, aturan pengembalian stok untuk refund harus ditetapkan (usulan: bahan yang sudah dimasak = waste, tidak kembali).
8. Tidak ada batas nilai refund atau approval berlapis.
