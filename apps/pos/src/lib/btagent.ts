import { fromBase64 } from './btprinter-codec.ts';

export interface ClaimedJob { id: string; kind: string; dataBase64: string; attempts: number }
export interface AgentDeps {
  claim(): Promise<ClaimedJob[]>;
  print(bytes: Uint8Array): Promise<void>;
  report(id: string, ok: boolean, error?: string): Promise<void>;
}

/**
 * Satu siklus: ambil SATU pekerjaan milik tablet ini, cetak, laporkan hasil ke server; ulangi sampai antrean kosong.
 * Gagal -> dilaporkan (server mengatur antre ulang dengan backoff) dan siklus berhenti agar urutan struk terjaga.
 * Mengembalikan jumlah pekerjaan yang berhasil dicetak (maks. 20 per siklus).
 */
export async function runPrintCycle(d: AgentDeps, maxJobs = 20): Promise<number> {
  let ok = 0;
  while (ok < maxJobs) {
    const [job] = await d.claim();
    if (!job) break;
    try {
      await d.print(fromBase64(job.dataBase64));
    } catch (e) {
      await d.report(job.id, false, e instanceof Error ? e.message : String(e));
      break;
    }
    await d.report(job.id, true);
    ok++;
  }
  return ok;
}
