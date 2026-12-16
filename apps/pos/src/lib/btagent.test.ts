import test from 'node:test';
import assert from 'node:assert/strict';
import { runPrintCycle, type ClaimedJob } from './btagent.ts';
import { toBase64 } from './btprinter-codec.ts';

const job = (id: string, text: string): ClaimedJob => ({ id, kind: 'RECEIPT', attempts: 1, dataBase64: toBase64(new TextEncoder().encode(text)) });
const mk = (queue: ClaimedJob[], failOn: string[] = []) => {
  const printed: string[] = []; const reports: [string, boolean, string?][] = [];
  return {
    printed, reports,
    deps: {
      claim: async () => (queue.length ? [queue.shift()!] : []),
      print: async (b: Uint8Array) => { const t = new TextDecoder().decode(b); if (failOn.includes(t)) throw new Error('Bluetooth terputus'); printed.push(t); },
      report: async (id: string, ok: boolean, e?: string) => { reports.push([id, ok, e]); },
    },
  };
};

test('mencetak berurutan dan melaporkan SENT untuk tiap pekerjaan', async () => {
  const m = mk([job('1', 'A'), job('2', 'B')]);
  assert.equal(await runPrintCycle(m.deps), 2);
  assert.deepEqual(m.printed, ['A', 'B']);
  assert.deepEqual(m.reports, [['1', true, undefined], ['2', true, undefined]]);
});
test('gagal: melaporkan galat dan berhenti (urutan terjaga, pekerjaan berikut tidak diambil)', async () => {
  const q = [job('1', 'A'), job('2', 'B'), job('3', 'C')];
  const m = mk(q, ['B']);
  assert.equal(await runPrintCycle(m.deps), 1);
  assert.deepEqual(m.reports, [['1', true, undefined], ['2', false, 'Bluetooth terputus']]);
  assert.equal(q.length, 1); // 'C' belum diambil
});
test('antrean kosong: tidak mencetak apa pun', async () => {
  const m = mk([]);
  assert.equal(await runPrintCycle(m.deps), 0);
  assert.equal(m.reports.length, 0);
});
test('batas pekerjaan per siklus', async () => {
  const m = mk(Array.from({ length: 5 }, (_, i) => job(String(i), 'x')));
  assert.equal(await runPrintCycle(m.deps, 3), 3);
});
test('base64 round-trip untuk byte biner ESC/POS (termasuk 0x00 dan >0x7f)', async () => {
  const { fromBase64 } = await import('./btprinter-codec.ts');
  const b = new Uint8Array([0x1b, 0x40, 0x00, 0xff, 0x80, 0x1d, 0x56, 0x42, 0x00]);
  assert.deepEqual([...fromBase64(toBase64(b))], [...b]);
  const big = new Uint8Array(70000).map((_, i) => i % 256);
  assert.deepEqual([...fromBase64(toBase64(big))], [...big]);
});
