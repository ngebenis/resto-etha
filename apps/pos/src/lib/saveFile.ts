import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

export type ExportFormat = 'pdf' | 'xlsx' | 'csv';
export const EXPORT_MIME: Record<ExportFormat, string> = {
  pdf: 'application/pdf',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv;charset=utf-8',
};

/**
 * Simpan berkas ekspor.
 * - Browser: unduhan biasa.
 * - APK (Capacitor): tulis ke cache aplikasi lalu buka lembar Bagikan Android (simpan ke Drive/File, kirim WhatsApp/email, dll).
 *   Membagikan butuh `@capacitor/filesystem` dan `@capacitor/share`; belum diuji di tablet nyata (docs/android.md).
 */
export async function saveFile(filename: string, dataBase64: string, mime: string): Promise<void> {
  if (Capacitor.isNativePlatform()) {
    const safe = filename.replace(/[^\w.-]+/g, '_');
    const w = await Filesystem.writeFile({ path: safe, data: dataBase64, directory: Directory.Cache });
    await Share.share({ title: safe, files: [w.uri], dialogTitle: 'Simpan atau bagikan laporan' });
    return;
  }
  const bin = atob(dataBase64); const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  const a = document.createElement('a'); a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
