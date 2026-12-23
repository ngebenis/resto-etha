# Aplikasi Android (Capacitor) untuk tablet kasir

Aplikasi `apps/pos` dibungkus Capacitor 8 (`apps/pos/android`, appId `id.santigaseafood.pos`). Bundel web ikut di dalam APK; API tetap di server restoran lewat LAN. Capacitor 8 dipilih karena CLI versi 9 butuh Node 24 sedangkan proyek memakai Node 22.

## Build APK debug
Butuh JDK 21 dan Android SDK (platform 36, build-tools 36.0.0; `ANDROID_HOME` atau `apps/pos/android/local.properties` berisi `sdk.dir=...`, file itu tidak di-commit).
```bash
npm install
npm run android:apk        # build web, cap sync, gradle assembleDebug
# hasil: apps/pos/android/app/build/outputs/apk/debug/app-debug.apk
```
Pasang ke tablet: aktifkan "instal dari sumber tidak dikenal", salin APK (atau `adb install -r app-debug.apk`).
Bila Gradle gagal dengan HTTP 429 dari Maven Central, ulangi beberapa saat kemudian (pembatasan sementara; unduhan sebelumnya tersimpan).

## Konfigurasi di server (WAJIB)
Aplikasi berasal dari origin `http://localhost` (`androidScheme: http`), jadi tambahkan ke `CORS_ORIGINS` di `deploy/.env` (sudah ada di `.env.example`):
```
CORS_ORIGINS=http://192.168.1.10:8080,http://192.168.1.10:8081,http://192.168.1.10:8082,http://localhost
```
Tanpa itu login dan WebSocket dari APK ditolak. Jalankan ulang `api` setelah mengubahnya.

## Pemakaian di tablet
Saat pertama dibuka, layar login menampilkan **Alamat server**: isi `IP-SERVER:3000` (mis. `192.168.1.10:3000`) lalu **Simpan & hubungkan**. Alamat diuji lewat `/api/v1/health` sebelum disimpan; yang tidak terjangkau ditolak. Untuk mengganti server, keluar (logout) lalu ubah alamat di layar login. Browser biasa tetap memakai host halaman port 3000.

## APK rilis (bertanda tangan)
Keystore adalah identitas aplikasi: **kehilangan keystore atau passwordnya berarti aplikasi terpasang tidak bisa diperbarui** (harus uninstall, data lokal tablet hilang). Buat sekali oleh owner, simpan di luar repositori, cadangkan di dua tempat aman (mis. brankas password + flashdisk):
```bash
keytool -genkeypair -v -keystore resto-etha-release.jks -alias restoetha -keyalg RSA -keysize 2048 -validity 10000
```
Lalu buat `apps/pos/android/keystore.properties` (sudah di-gitignore; jangan commit):
```
storeFile=/jalur/aman/resto-etha-release.jks
storePassword=...
keyAlias=restoetha
keyPassword=...
```
atau, untuk CI/terminal, isi variabel `RESTO_KEYSTORE_FILE`, `RESTO_KEYSTORE_PASSWORD`, `RESTO_KEY_ALIAS`, `RESTO_KEY_PASSWORD`. Build:
```bash
npm run android:release -- -PappVersionCode=2 -PappVersionName=1.0.1
```
(`appVersionCode` harus naik setiap rilis agar tablet mau menimpa versi lama.) Hasil: `apps/pos/android/app/build/outputs/apk/release/app-release.apk`. Tanpa keystore, build rilis **sengaja gagal** dengan pesan jelas, bukan menghasilkan APK tak bertanda tangan. Periksa tanda tangan: `apksigner verify --print-certs app-release.apk`.
Catatan: kode belum di-minify (`minifyEnabled false`); web bundle tetap terbaca di dalam APK, jadi jangan menaruh rahasia di sisi klien (memang tidak ada).

## Keputusan dan keterbatasan
- **Lalu lintas LAN tidak terenkripsi (HTTP)**: Android memblokir http dari halaman https sebagai mixed content, jadi sementara dipakai `http` + `usesCleartextTraffic`. Ini risiko yang dicatat di `docs/security.md`; selesai dengan TLS di LAN (belum diputuskan). Jangan pakai di jaringan yang tidak dipercaya.
- **Penyimpanan offline memakai IndexedDB di WebView, bukan plugin SQLite**. CLAUDE.md menyebut SQLite; alur offline/outbox sudah teruji di atas IndexedDB (`docs/offline.md`), jadi tidak ditulis ulang. Data tetap ada selama aplikasi tidak di-uninstall atau datanya dihapus; belum diuji di perangkat nyata. Migrasi ke SQLite bisa dilakukan bila terbukti perlu. Aplikasi meminta penyimpanan persisten saat dibuka (`navigator.storage.persist()`).
- Printer LAN dicetak dari **server**. Printer **Bluetooth** (khusus struk kasir) dicetak dari tablet lewat plugin native `BtPrinter` (`BtPrinterPlugin.java`); lihat `docs/printing.md`. Menambah izin Bluetooth ke APK: pasang ulang APK baru (versionCode naik).
- **APK rilis**: lihat bagian "APK rilis" di bawah. Keystore dibuat dan disimpan oleh owner; tidak pernah di-commit.
- Ikon dan splash masih bawaan Capacitor. Orientasi POS dikunci **landscape** (`sensorLandscape`: boleh terbalik 180°, tidak pernah portrait). KDS berjalan di browser sehingga orientasinya mengikuti pengaturan tablet dapur (aktifkan kunci putar layar di Android).

## Yang diuji
- `assembleDebug` berhasil; isi APK diperiksa (paket, label, permission INTERNET, bundel web, `usesCleartextTraffic=true`).
- `scripts/e2e-android-server.cjs`: logika alamat server di bundel web yang sama, dengan browser yang menyimulasikan lingkungan native.
- APK rilis: tanpa keystore build ditolak; dengan keystore **uji sekali pakai** (bukan produksi) build berhasil, `apksigner verify` lulus (skema v2), versionCode/versionName dari parameter terbaca benar.
- **Belum**: APK rilis dengan keystore owner, dijalankan di tablet atau emulator (tidak ada KVM di lingkungan dev), uji kamera/sentuh/orientasi, uji offline di perangkat, uji lama pemakaian, dan build rilis.


## Plugin ekspor laporan

`@capacitor/filesystem` dan `@capacitor/share` dipakai untuk ekspor laporan (`apps/pos/src/lib/saveFile.ts`). Wajib `npx cap sync android` setelah menambah plugin. File ke direktori cache lalu lembar Bagikan; belum diuji di perangkat nyata.

## Ikon dan splash
Ikon peluncur (termasuk adaptif dan bulat) dan splash memakai logo Santiga Seafood Abeng di latar putih; berkas PNG ada di `apps/pos/android/app/src/main/res/{mipmap-*,drawable*}`. Aplikasi perlu dibangun ulang dan dipasang ulang agar ikon baru muncul. Nama aplikasi di peluncur (dipendekkan agar tidak terpotong): "Santiga Abeng" (`strings.xml` dan `capacitor.config.ts`). appId diganti dari `id.restoetha.pos` menjadi `id.santigaseafood.pos` (belum ada APK yang dipasang di tablet saat penggantian): APK baru terpasang sebagai aplikasi BARU, bukan menimpa yang lama, dan data lokal (IndexedDB) aplikasi lama tidak ikut. Hapus aplikasi lama bila ada. Ganti appId lagi nanti akan berdampak sama.
