/** Pencocokan QRIS per transaksi: sumber (pembayaran QRIS POS / titipan) vs mutasi bank QRIS_SETTLEMENT. Murni (tanpa DB) agar mudah diuji. */
export interface QrisSource { id: string; date: string; amount: number; reference: string | null; label: string; origin: 'POS' | 'TITIPAN' }
export interface QrisBank { id: string; date: string; amount: number; reference: string | null; description: string }
export type MatchBy = 'REFERENSI' | 'NOMINAL' | 'BATCH';
export interface QrisPair { sources: QrisSource[]; bank: QrisBank; by: MatchBy }

/** Toleransi keterlambatan masuk rekening (hari) setelah tanggal pembayaran. */
export const QRIS_LAG_DAYS = 3;

const norm = (s: string | null) => (s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const addDays = (d: string, n: number) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const within = (srcDate: string, bankDate: string) => bankDate >= srcDate && bankDate <= addDays(srcDate, QRIS_LAG_DAYS);

export function matchQris(sources: QrisSource[], banks: QrisBank[]) {
  const srcs = [...sources].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const bnks = [...banks].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const usedS = new Set<string>(); const usedB = new Set<string>(); const pairs: QrisPair[] = [];

  // 1) nomor referensi sama + nominal sama
  for (const s of srcs) {
    const ref = norm(s.reference); if (ref.length < 4) continue;
    const b = bnks.find((x) => !usedB.has(x.id) && x.amount === s.amount && norm(x.reference) === ref && x.date >= s.date);
    if (b) { usedS.add(s.id); usedB.add(b.id); pairs.push({ sources: [s], bank: b, by: 'REFERENSI' }); }
  }
  // 2) nominal sama, masuk rekening 0..3 hari setelah pembayaran (yang paling awal lebih dulu)
  for (const s of srcs) {
    if (usedS.has(s.id)) continue;
    const b = bnks.find((x) => !usedB.has(x.id) && x.amount === s.amount && within(s.date, x.date));
    if (b) { usedS.add(s.id); usedB.add(b.id); pairs.push({ sources: [s], bank: b, by: 'NOMINAL' }); }
  }
  // 3) satu mutasi = jumlah beberapa pembayaran pada tanggal yang sama (settlement gabungan)
  for (const b of bnks) {
    if (usedB.has(b.id)) continue;
    const byDate = new Map<string, QrisSource[]>();
    for (const s of srcs) if (!usedS.has(s.id) && within(s.date, b.date)) byDate.set(s.date, [...(byDate.get(s.date) ?? []), s]);
    const hit = [...byDate.entries()].find(([, list]) => list.length >= 2 && list.reduce((x, y) => x + y.amount, 0) === b.amount);
    if (hit) { for (const s of hit[1]) usedS.add(s.id); usedB.add(b.id); pairs.push({ sources: hit[1], bank: b, by: 'BATCH' }); }
  }
  return {
    pairs,
    unmatchedSources: srcs.filter((s) => !usedS.has(s.id)),
    unmatchedBank: bnks.filter((b) => !usedB.has(b.id)),
  };
}
