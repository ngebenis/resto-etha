import type { CapacitorConfig } from '@capacitor/cli';

// Tablet kasir (Android). Aplikasi memuat bundel web lokal dan berbicara dengan API di server restoran lewat LAN.
// androidScheme "http": halaman bersumber dari http://localhost, sehingga memanggil API http:// di LAN tidak diblokir
// sebagai mixed content. Konsekuensinya lalu lintas LAN tidak terenkripsi sampai TLS di LAN diputuskan (docs/android.md).
const config: CapacitorConfig = {
  appId: 'id.santigaseafood.pos',
  appName: 'Santiga Seafood Abeng',
  webDir: 'dist',
  server: { androidScheme: 'http', cleartext: true },
  android: { allowMixedContent: false },
};
export default config;
