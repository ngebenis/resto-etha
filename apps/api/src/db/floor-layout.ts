/**
 * Denah meja Resto Etha (dari sketsa owner): hanya meja pelanggan. Kasir, dapur, meja checker, minuman, tangga,
 * wastafel, dan area musik tidak digambar.
 * - Meja 1 dan 16: satu slot.
 * - Meja 2-15 dan 17: dua slot (A dan B), digambar menyatu sebagai satu meja panjang. Tiap slot adalah meja sendiri
 *   (order dan tagihan terpisah); rombongan yang memakai dua slot dapat memakai fitur gabung tagihan.
 * - Meja 1T-6T: kolom tengah, satu slot.
 * `n` = nomor unik internal (urutan), `label` = yang tampil di aplikasi.
 */
export interface FloorTable { n: number; label: string; x: number; y: number; w: number; h: number; capacity: number }

const H = 56;
const ROW0 = 330; const STEP = 72;
const rowY = (i: number) => ROW0 + i * STEP;

const pairs: { group: string; x: number; y: number; wSlot: number }[] = [
  // kanan atas (kolom dekat minuman)
  { group: '2', x: 640, y: 130, wSlot: 122 }, { group: '3', x: 640, y: 220, wSlot: 122 },
  // kanan bawah: 4-9 (B kiri, A kanan)
  ...[4, 5, 6, 7, 8, 9].map((g, i) => ({ group: String(g), x: 670, y: rowY(i), wSlot: 188 })),
  // kiri bawah: 15 turun ke 10
  ...[15, 14, 13, 12, 11, 10].map((g, i) => ({ group: String(g), x: 50, y: rowY(i), wSlot: 150 })),
  // kiri atas dekat kasir
  { group: '17', x: 60, y: 130, wSlot: 125 },
];

export function buildFloorLayout(): FloorTable[] {
  const items: { label: string; order: number; x: number; y: number; w: number }[] = [];
  items.push({ label: '1', order: 1, x: 720, y: 40, w: 160 });
  for (const g of [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 17]) {
    const p = pairs.find((q) => q.group === String(g))!;
    // B di kiri, A di kanan (sesuai sketsa)
    items.push({ label: `${g}A`, order: g * 10 + 1, x: p.x + p.wSlot + 4, y: p.y, w: p.wSlot });
    items.push({ label: `${g}B`, order: g * 10, x: p.x, y: p.y, w: p.wSlot });
  }
  items.push({ label: '16', order: 160, x: 55, y: 220, w: 190 });
  // 1T..6T sejajar baris kolom kiri/kanan: 1T di baris teratas, 6T di baris terbawah
  for (let i = 1; i <= 6; i++) items.push({ label: `${i}T`, order: 1000 + i, x: 420, y: rowY(i - 1), w: 175 });
  // urutan nomor: "1", lalu 2A,2B,3A,3B,..., 16, 17A, 17B, 1T..6T
  const rank = (x: { label: string }) => {
    if (x.label === '1') return [0, 0, ''] as const;
    if (x.label.endsWith('T')) return [3, Number.parseInt(x.label, 10), ''] as const;
    const g = Number.parseInt(x.label, 10); const slot = x.label.replace(/\d+/, '');
    return [g === 17 ? 2 : 1, g, slot] as const;
  };
  items.sort((a, b) => { const ra = rank(a); const rb = rank(b); return ra[0] - rb[0] || ra[1] - rb[1] || ra[2].localeCompare(rb[2]); });
  return items.map((x, i) => ({ n: i + 1, label: x.label, x: x.x, y: x.y, w: x.w, h: H, capacity: 4 }));
}
