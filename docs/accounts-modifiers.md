# Pengguna, role, dan master modifier (API)

## Pengguna & role (`user.manage`, `role.manage`)
| Endpoint | Fungsi |
|---|---|
| `POST /users` | Buat pengguna: `username` (huruf kecil/angka/`._-`), `fullName`, `password` (min. 8, bukan yang mudah ditebak), `roleCodes` (min. 1) |
| `PATCH /users/:id` | Ubah nama dan/atau role. Mengubah role mencabut semua sesi pengguna itu |
| `GET /roles`, `GET /permissions` | Daftar role beserta izin dan jumlah pengguna; daftar semua kode izin |
| `POST /roles` | Role kustom (`code` huruf besar, mis. `RUNNER`) dengan daftar izin |
| `PUT /roles/:id/permissions` | Ganti seluruh izin role (berlaku segera, tanpa login ulang) |

Aturan keamanan:
- **Tidak ada eskalasi hak**: aktor hanya boleh memberi role/izin yang izinnya sudah ia miliki, dan tidak boleh mencabut role pengguna lain yang izinnya melebihi miliknya (`FORBIDDEN_ROLE`).
- **Selalu tersisa admin**: setelah perubahan role/izin harus ada pengguna aktif dengan `user.manage` dan dengan `role.manage` (`LAST_ADMIN`).
- Semua aksi diaudit (`user.created`, `user.roles_changed`, `role.created`, `role.permissions_changed`); password tidak pernah masuk audit.
- Penghapusan pengguna/role tidak ada (nonaktifkan pengguna yang sudah ada: `/users/:id/deactivate`).
- Seed hanya menambah izin bawaan role sistem; penyesuaian owner tidak ditimpa.

## Master modifier (`menu.view` / `menu.manage`)
`GET/POST /menu/modifier-groups`, `PATCH /menu/modifier-groups/:id` (min/max pilihan), `POST /menu/modifier-groups/:id/modifiers`, `PATCH /menu/modifiers/:id` (nama, tambahan harga >= 0, aktif), `PUT /menu/products/:id/modifier-groups` (ganti seluruh grup produk). `GET /menu/catalog` kini memuat `modifierGroups` (modifier aktif + `productIds`).
Modifier di-**snapshot** ke item order (nama & tambahan harga); mengubah harga atau menonaktifkan modifier tidak mengubah order lama. Tidak ada penghapusan grup/modifier (nonaktifkan).
UI kelola modifier ada di dashboard admin (`docs/admin.md`). Belum: pemilih modifier di POS (online & offline).
