/** Parser CSV sederhana (kutip ganda, pemisah otomatis , ; tab) dan pembaca tanggal/nominal untuk mutasi bank. */
export function parseCsv(text: string): string[][] {
  const t = text.replace(/^\uFEFF/, '');
  const first = t.split(/\r?\n/, 1)[0] ?? '';
  const delim = [';', '\t', ','].map((d) => [d, first.split(d).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = []; let row: string[] = []; let cell = ''; let q = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) { if (ch === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; }
    else if (ch === '"') q = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && t[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some((c) => c.trim() !== '')) rows.push(row); row = []; }
    else cell += ch;
  }
  row.push(cell); if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows.map((r) => r.map((c) => c.trim()));
}

export type DateFormat = 'YMD' | 'DMY';
export function parseDate(s: string, fmt: DateFormat): string | null {
  const m = /^(\d{1,4})[-/.](\d{1,2})[-/.](\d{1,4})/.exec(s.trim());
  if (!m) return null;
  let y: string; let mo: string; let d: string;
  if (fmt === 'YMD') [y, mo, d] = [m[1], m[2], m[3]]; else [d, mo, y] = [m[1], m[2], m[3]];
  if (y.length === 2) y = `20${y}`;
  if (y.length !== 4) return null;
  const iso = `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`;
  const dt = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(dt.getTime()) || dt.toISOString().slice(0, 10) !== iso ? null : iso;
}

export type NumFormat = 'ID' | 'EN';
/** Nominal bertanda (negatif = keluar) dalam Rupiah bulat; null bila tidak terbaca atau berpecahan. Akhiran DB/DR = keluar, CR = masuk. */
export function parseAmount(raw: string, fmt: NumFormat): number | null {
  let s = raw.trim().toUpperCase().replace(/RP\.?/g, '').replace(/\s/g, '');
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (/(DB|DR)$/.test(s)) { neg = true; s = s.replace(/(DB|DR)$/, ''); } else s = s.replace(/CR$/, '');
  if (s.startsWith('-')) { neg = !neg; s = s.slice(1); } else if (s.startsWith('+')) s = s.slice(1);
  s = fmt === 'ID' ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  if (Math.abs(n - Math.round(n)) > 0.004) return null;
  return (neg ? -1 : 1) * Math.round(n);
}
