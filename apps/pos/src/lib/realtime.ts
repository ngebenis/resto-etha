import { useEffect } from 'react';
import { startRealtime } from '@resto/api-client';
import { WS_EVENTS } from '@resto/shared';
import { api, apiBase } from './api';
import { useApp } from './store';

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
      onState: setConn,
      onResync: bump,
    });
  }, [enabled]);
}
