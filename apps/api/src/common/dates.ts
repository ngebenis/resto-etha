const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** YYYY-MM-DD dan benar-benar tanggal kalender yang ada (mis. 2026-02-30 ditolak). */
export function isValidDate(v: string): boolean {
  if (!ISO.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}
