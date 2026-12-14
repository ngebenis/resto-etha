/**
 * Semua nilai uang dihitung dalam bilangan bulat Rupiah (IDR tidak memakai sen
 * pada transaksi restoran). Persentase dinyatakan dalam basis points (1% = 100 bps)
 * agar tidak ada floating point. Pembulatan: half-up ke Rupiah terdekat.
 */
export type ChargeKind = 'SERVICE' | 'TAX';
export type ChargeBasis = 'SUBTOTAL' | 'SUBTOTAL_PLUS_SERVICE';

export interface ChargeRule {
  code: string;
  name: string;
  kind: ChargeKind;
  rateBps: number;
  basis: ChargeBasis;
  isActive: boolean;
}

export interface ChargeLine {
  code: string;
  name: string;
  kind: ChargeKind;
  rateBps: number;
  basis: ChargeBasis;
  baseAmount: number;
  amount: number;
}

export interface Totals {
  subtotal: number;
  discount: number;
  charges: ChargeLine[];
  serviceAmount: number;
  taxAmount: number;
  total: number;
}

export function roundHalfUp(numerator: number, denominator: number): number {
  if (!Number.isInteger(numerator) || !Number.isInteger(denominator) || denominator <= 0) {
    throw new Error('roundHalfUp membutuhkan bilangan bulat');
  }
  const sign = numerator < 0 ? -1 : 1;
  const n = Math.abs(numerator);
  return sign * Math.floor((2 * n + denominator) / (2 * denominator));
}

export function percentOf(amount: number, rateBps: number): number {
  return roundHalfUp(amount * rateBps, 10000);
}

export function calculateTotals(subtotal: number, discount: number, rules: ChargeRule[]): Totals {
  if (!Number.isInteger(subtotal) || subtotal < 0) throw new Error('subtotal tidak valid');
  if (!Number.isInteger(discount) || discount < 0 || discount > subtotal) throw new Error('diskon tidak valid');
  const net = subtotal - discount;
  const active = rules.filter((r) => r.isActive);
  // Service charge dihitung lebih dulu agar basis pajak SUBTOTAL_PLUS_SERVICE dapat memakainya.
  const ordered = [...active.filter((r) => r.kind === 'SERVICE'), ...active.filter((r) => r.kind === 'TAX')];
  const charges: ChargeLine[] = [];
  let serviceAmount = 0;
  let taxAmount = 0;
  for (const r of ordered) {
    const base = r.basis === 'SUBTOTAL_PLUS_SERVICE' ? net + serviceAmount : net;
    const amount = percentOf(base, r.rateBps);
    if (r.kind === 'SERVICE') serviceAmount += amount;
    else taxAmount += amount;
    charges.push({ code: r.code, name: r.name, kind: r.kind, rateBps: r.rateBps, basis: r.basis, baseAmount: base, amount });
  }
  return { subtotal, discount, charges, serviceAmount, taxAmount, total: net + serviceAmount + taxAmount };
}

export function calculateChange(total: number, received: number): number {
  if (!Number.isInteger(received) || received < total) throw new Error('uang diterima kurang dari total');
  return received - total;
}

export function formatRupiah(amount: number): string {
  const sign = amount < 0 ? '-' : '';
  const digits = Math.abs(Math.trunc(amount)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${sign}Rp${digits}`;
}

/**
 * Nilai refund: proporsional terhadap TOTAL AKHIR order (sudah termasuk diskon, service, pajak).
 * Bila refund ini menghabiskan seluruh item, nilainya = sisa total yang belum di-refund (tanpa selisih pembulatan).
 * Asumsi bisnis ini didokumentasikan di docs/architecture.md dan perlu dikonfirmasi owner.
 */
export function calculateRefundAmount(order: { total: number; subtotal: number; refundedSoFar: number }, linesValue: number, isFinal: boolean): number {
  const remaining = order.total - order.refundedSoFar;
  if (isFinal) return remaining;
  if (order.subtotal <= 0 || linesValue < 0) throw new Error('data refund tidak valid');
  return Math.min(remaining, roundHalfUp(order.total * linesValue, order.subtotal));
}
