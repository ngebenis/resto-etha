import { Capacitor } from '@capacitor/core';
import { ApiClient, ApiError, Session, uuid } from '@resto/api-client';

const SESSION_KEY = 'resto.session';
const DEVICE_KEY = 'resto.deviceId';

export function deviceId(): string {
  let id = localStorage.getItem(DEVICE_KEY);
  if (!id) {
    id = uuid();
    localStorage.setItem(DEVICE_KEY, id);
  }
  return id;
}

let current: Session | null = JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null');
const listeners = new Set<(s: Session | null) => void>();
export const onSessionChange = (fn: (s: Session | null) => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

/** Berjalan di dalam aplikasi Android (Capacitor), bukan browser biasa. */
export const isNative = Capacitor.isNativePlatform();
const SERVER_KEY = 'resto.serverUrl';
export const getServerUrl = () => localStorage.getItem(SERVER_KEY);
/** Rapikan input alamat server: tambah http:// bila kosong skema, buang garis miring akhir dan "/api...". Mengembalikan null bila tidak valid. */
export function normalizeServerUrl(raw: string): string | null {
  let v = raw.trim();
  if (!v) return null;
  if (!/^https?:\/\//i.test(v)) v = `http://${v}`;
  try {
    const u = new URL(v);
    if (!u.hostname) return null;
    return `${u.protocol}//${u.host}`;
  } catch { return null; }
}
export function setServerUrl(url: string | null) { if (url) localStorage.setItem(SERVER_KEY, url); else localStorage.removeItem(SERVER_KEY); }

// Browser: VITE_API_URL, atau host halaman ini port 3000. Aplikasi Android: alamat server yang disimpan di perangkat (diatur di layar login).
export const apiBase = (import.meta.env.VITE_API_URL as string | undefined) || getServerUrl() || (isNative ? '' : `${location.protocol}//${location.hostname}:3000`);

export const api = new ApiClient({
  baseUrl: apiBase,
  deviceId: deviceId(),
  getSession: () => current,
  onSession: (s) => {
    current = s;
    if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s));
    else localStorage.removeItem(SESSION_KEY);
    listeners.forEach((l) => l(s));
  },
});

export const hasStoredSession = () => current !== null;
export const errMsg = (e: unknown) => (e instanceof ApiError ? e.message : e instanceof Error ? e.message : 'Terjadi kesalahan');
export { ApiError, uuid };
