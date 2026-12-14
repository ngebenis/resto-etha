import { create } from 'zustand';
import type { ConnState, Me } from '@resto/api-client';
import { ApiError, api, errMsg, hasStoredSession, onSessionChange } from './api';
import { kvGet, kvSet } from '../offline/idb';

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
      const me = await api.get<Me>('/auth/me');
      void kvSet('me', me);
      set({ me, booting: false });
    } catch (e) {
      // Server tidak terjangkau: tetap bisa bekerja offline memakai profil terakhir (izin tetap diperiksa server saat sinkronisasi).
      if (e instanceof ApiError && e.isNetwork) {
        const cached = await kvGet<Me>('me');
        if (cached) return set({ me: cached, booting: false, conn: 'offline' });
      }
      set({ me: null, booting: false });
    }
  },
  login: async (u, p) => {
    const me = await api.login(u.trim(), p, `Tablet POS ${navigator.platform || ''}`.trim(), 'POS');
    void kvSet('me', me);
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
