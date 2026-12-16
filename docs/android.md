# Aplikasi Android (Capacitor) untuk tablet kasir

Aplikasi `apps/pos` dibungkus Capacitor 8 (`apps/pos/android`, appId `id.restoetha.pos`). Bundel web ikut di dalam APK; API tetap di server restoran lewat LAN. Capacitor 8 dipilih karena CLI versi 9 butuh Node 24 sedangkan proyek memakai Node 22.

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

## Keputusan dan keterbatasan
- **Lalu lintas LAN tidak terenkripsi (HTTP)**: Android memblokir http dari halaman https sebagai mixed content, jadi sementara dipakai `http` + `usesCleartextTraffic`. Ini risiko yang dicatat di `docs/security.md`; selesai dengan TLS di LAN (belum diputuskan). Jangan pakai di jaringan yang tidak dipercaya.
- **Penyimpanan offline memakai IndexedDB di WebView, bukan plugin SQLite**. CLAUDE.md menyebut SQLite; alur offline/outbox sudah teruji di atas IndexedDB (`docs/offline.md`), jadi tidak ditulis ulang. Data tetap ada selama aplikasi tidak di-uninstall atau datanya dihapus; belum diuji di perangkat nyata. Migrasi ke SQLite bisa dilakukan bila terbukti perlu.
- Printer dicetak dari **server** lewat LAN (bukan dari tablet), jadi tidak butuh plugin native.
- **APK debug saja.** APK rilis butuh keystore penandatangan milik owner; jangan commit keystore. Buat sendiri (`keytool -genkeypair ...`), simpan di luar repositori, lalu atur `signingConfigs` / `./gradlew assembleRelease`. Kehilangan keystore berarti tidak bisa memperbarui aplikasi yang sudah terpasang.
- Ikon dan splash masih bawaan Capacitor. Orientasi mengikuti sensor (belum dikunci); tentukan saat deployment.

## Yang diuji
- `assembleDebug` berhasil; isi APK diperiksa (paket, label, permission INTERNET, bundel web, `usesCleartextTraffic=true`).
- `scripts/e2e-android-server.cjs`: logika alamat server di bundel web yang sama, dengan browser yang menyimulasikan lingkungan native.
- **Belum**: dijalankan di tablet atau emulator (tidak ada KVM di lingkungan dev), uji kamera/sentuh/orientasi, uji offline di perangkat, uji lama pemakaian, dan build rilis.
