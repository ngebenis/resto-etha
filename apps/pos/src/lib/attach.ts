/** Siapkan berkas lampiran: foto diperkecil (JPEG, sisi terpanjang ≤1600 px); PDF dikirim apa adanya (maks 3 MB). */
export interface PreparedFile { filename: string; contentType: string; dataBase64: string }
export const ATT_MAX_BYTES = 3 * 1024 * 1024;

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf); let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export async function prepareFile(file: File): Promise<PreparedFile> {
  if (file.type === 'application/pdf') {
    if (file.size > ATT_MAX_BYTES) throw new Error('PDF terlalu besar (maksimal 3 MB)');
    return { filename: file.name, contentType: 'application/pdf', dataBase64: toBase64(await file.arrayBuffer()) };
  }
  if (!file.type.startsWith('image/')) throw new Error('Hanya foto atau PDF yang bisa dilampirkan');
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale); canvas.height = Math.round(bmp.height * scale);
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  const blob: Blob | null = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.8));
  if (!blob) throw new Error('Gagal memproses foto');
  if (blob.size > ATT_MAX_BYTES) throw new Error('Foto terlalu besar setelah diperkecil');
  return { filename: file.name.replace(/\.[^.]+$/, '') + '.jpg', contentType: 'image/jpeg', dataBase64: toBase64(await blob.arrayBuffer()) };
}
