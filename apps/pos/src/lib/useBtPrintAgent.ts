import { useEffect, useState } from 'react';
import { api } from './api';
import { runPrintCycle, type ClaimedJob } from './btagent';
import { bt, getLocalBt } from './btprinter';
import { useApp } from './store';

/** Berjalan hanya di APK yang sudah punya printer Bluetooth terdaftar; polling 5 dtk + dipicu event realtime. */
export function useBtPrintAgent(enabled: boolean) {
  const tick = useApp((s) => s.tick);
  const [cfgVer, setCfgVer] = useState(0);
  useEffect(() => { const f = () => setCfgVer((v) => v + 1); window.addEventListener('resto-bt-changed', f); return () => window.removeEventListener('resto-bt-changed', f); }, []);
  useEffect(() => {
    const cfg = enabled ? getLocalBt() : null;
    if (!cfg) return;
    let busy = false;
    const run = async () => {
      if (busy) return;
      busy = true;
      try {
        await runPrintCycle({
          claim: () => api.post<ClaimedJob[]>('/print-jobs/claim', { limit: 1 }),
          print: (bytes) => bt.print(cfg.address, bytes),
          report: async (id, ok, error) => { await api.post(`/print-jobs/${id}/result`, { ok, ...(error ? { error } : {}) }); },
        });
      } catch { /* offline/server tidak terjangkau: coba lagi pada siklus berikut */ } finally { busy = false; }
    };
    void run();
    const t = setInterval(() => void run(), 5000);
    return () => clearInterval(t);
  }, [enabled, tick, cfgVer]);
}
