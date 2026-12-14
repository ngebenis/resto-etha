import { create } from 'zustand';
import type { ConnState, Me } from '@resto/api-client';
import { api, errMsg, hasStoredSession, onSessionChange } from './api';

interface AppState {
  me: Me | null;
  booting: boolean;
  conn: ConnState;
  /** naik setiap ada event realtime / resync, layar yang tertarik cukup memuat ulang saat berubah */
  tick: number;
  toast: { msg: string; kind: 'ok' | 'err' } | null;
  boot: () => Promise<void>;
  login: (u: string, p: string) => Promise<void>;
  logout: () => Promise<void>;
  setConn: (c: ConnState) => void;
  bump: () => void;
  notify: (msg: string, kind?: 'ok' | 'err') => void;
  fail: (e: unknown) => void;
  can: (perm: string) => boolean;
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;

export const useApp = create<AppState>((set, get) => ({
  me: null,
  booting: true,
  conn: 'connecting',
  tick: 0,
  toast: null,
  boot: async () => {
    if (!hasStoredSession()) return set({ booting: false });
    try {
      set({ me: await api.get<Me>('/auth/me'), booting: false });
    } catch {
      set({ me: null, booting: false });
    }
  },
  login: async (u, p) => {
    const me = await api.login(u.trim(), p, `Tablet POS ${navigator.platform || ''}`.trim(), 'POS');
    set({ me });
  },
  logout: async () => {
    await api.logout();
    set({ me: null });
  },
  setConn: (conn) => set({ conn }),
  bump: () => set((s) => ({ tick: s.tick + 1 })),
  notify: (msg, kind = 'ok') => {
    clearTimeout(toastTimer);
    set({ toast: { msg, kind } });
    toastTimer = setTimeout(() => set({ toast: null }), 3500);
  },
  fail: (e) => get().notify(errMsg(e), 'err'),
  can: (perm) => !!get().me?.permissions.includes(perm),
}));

onSessionChange((s) => {
  if (!s) useApp.setState({ me: null });
});
