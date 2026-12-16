import { matchQris, QrisBank, QrisSource } from '../src/modules/reports/qris-match';

const S = (id: string, date: string, amount: number, reference: string | null = null): QrisSource => ({ id, date, amount, reference, label: id, origin: 'POS' });
const B = (id: string, date: string, amount: number, reference: string | null = null): QrisBank => ({ id, date, amount, reference, description: id });

describe('matchQris', () => {
  it('cocok per referensi walau nominal kembar', () => {
    const r = matchQris([S('p1', '2025-01-01', 50_000, 'ABC-123'), S('p2', '2025-01-01', 50_000, 'XYZ-999')], [B('b1', '2025-01-02', 50_000, 'xyz999'), B('b2', '2025-01-02', 50_000, 'abc123')]);
    expect(r.pairs.map((p) => [p.sources[0].id, p.bank.id, p.by])).toEqual([['p1', 'b2', 'REFERENSI'], ['p2', 'b1', 'REFERENSI']]);
  });
  it('cocok per nominal dalam 0..3 hari; lewat 3 hari atau sebelum tanggal bayar tidak cocok', () => {
    const r = matchQris([S('p1', '2025-01-01', 40_000), S('p2', '2025-01-01', 70_000), S('p3', '2025-01-10', 20_000)], [B('b1', '2025-01-03', 40_000), B('b2', '2025-01-05', 70_000), B('b3', '2025-01-09', 20_000)]);
    expect(r.pairs.map((p) => p.sources[0].id)).toEqual(['p1']);
    expect(r.unmatchedSources.map((s) => s.id)).toEqual(['p2', 'p3']);
    expect(r.unmatchedBank.map((b) => b.id)).toEqual(['b2', 'b3']);
  });
  it('satu pembayaran hanya cocok sekali; nominal kembar dipasangkan satu per satu', () => {
    const r = matchQris([S('p1', '2025-01-01', 30_000), S('p2', '2025-01-01', 30_000)], [B('b1', '2025-01-01', 30_000)]);
    expect(r.pairs).toHaveLength(1);
    expect(r.unmatchedSources).toHaveLength(1);
  });
  it('settlement gabungan: satu mutasi = jumlah beberapa pembayaran sehari', () => {
    const r = matchQris([S('p1', '2025-01-01', 30_000), S('p2', '2025-01-01', 45_000), S('p3', '2025-01-02', 10_000)], [B('b1', '2025-01-02', 75_000)]);
    expect(r.pairs).toHaveLength(1);
    expect(r.pairs[0]).toMatchObject({ by: 'BATCH' });
    expect(r.pairs[0].sources.map((s) => s.id)).toEqual(['p1', 'p2']);
    expect(r.unmatchedSources.map((s) => s.id)).toEqual(['p3']);
  });
});
