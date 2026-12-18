/** Label meja yang dilihat pengguna (mis. "2A", "1T"). Order lama/lokal tanpa label memakai nomor meja. */
export function tableText(t: { tableLabel?: string | null; tableNumber?: number | null } | null | undefined): string | null {
  if (!t) return null;
  if (t.tableLabel) return t.tableLabel;
  return t.tableNumber != null ? String(t.tableNumber) : null;
}
