import { ApiClient, ApiError, Session, uuid } from '@resto/api-client';

const SESSION_KEY = 'resto.admin.session';
const DEVICE_KEY = 'resto.admin.deviceId';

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

export const apiBase = (import.meta.env.VITE_API_URL as string | undefined) || `${location.protocol}//${location.hostname}:3000`;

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
