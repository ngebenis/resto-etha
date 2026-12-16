import { registerPlugin } from '@capacitor/core';
import { isNative } from './api';
import { toBase64 } from './btprinter-codec';

/** Plugin native (Java) `BtPrinterPlugin`: printer Bluetooth Classic (SPP) untuk struk kasir. */
interface BtPrinterNative {
  status(): Promise<{ supported: boolean; enabled: boolean; permissionGranted: boolean }>;
  requestAccess(): Promise<{ granted: boolean }>;
  listPaired(): Promise<{ devices: { name: string; address: string }[] }>;
  print(o: { address: string; dataBase64: string }): Promise<{ bytes: number }>;
}
const native = registerPlugin<BtPrinterNative>('BtPrinter');

export const btSupported = isNative;
const KEY = 'resto.btPrinter';
export interface LocalBtPrinter { address: string; name: string; serverPrinterId: string }
export const getLocalBt = (): LocalBtPrinter | null => { try { return JSON.parse(localStorage.getItem(KEY) ?? 'null'); } catch { return null; } };
export const setLocalBt = (p: LocalBtPrinter | null) => { if (p) localStorage.setItem(KEY, JSON.stringify(p)); else localStorage.removeItem(KEY); };

export const bt = {
  status: () => native.status(),
  async ensureAccess() { const s = await native.status(); if (!s.supported) throw new Error('Tablet ini tidak punya Bluetooth'); if (!s.permissionGranted && !(await native.requestAccess()).granted) throw new Error('Izin Bluetooth ditolak. Izinkan di Pengaturan > Aplikasi > Resto Etha POS > Izin.'); },
  async listPaired() { await bt.ensureAccess(); return (await native.listPaired()).devices; },
  async print(address: string, bytes: Uint8Array) { await bt.ensureAccess(); await native.print({ address, dataBase64: toBase64(bytes) }); },
};
