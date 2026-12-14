import { useEffect } from 'react';
import { startRealtime } from '@resto/api-client';
import { WS_EVENTS } from '@resto/shared';
import { api, apiBase } from './api';
import { useApp } from './store';
import { flush } from '../offline/sync';

/** Satu koneksi realtime untuk seluruh aplikasi POS. */
export function useRealtime(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    const { setConn, bump } = useApp.getState();
    return startRealtime({
      baseUrl: apiBase,
      getToken: () => api.accessToken,
      events: Object.values(WS_EVENTS),
      onEvent: bump,
      onState: (s) => { setConn(s); if (s === 'online') void flush(); },
      onResync: bump,
    });
  }, [enabled]);
}
