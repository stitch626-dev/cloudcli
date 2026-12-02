import { Activity } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { api } from '@/shared/api';

const PROBE_INTERVAL_MS = 15_000;
const PROBE_TIMEOUT_MS = 8_000;

type Sample = number | 'pending' | 'timeout' | 'unavailable';

/** WorkspaceConnectionStatus shows this round-trip measurement beside the workspace title. */
export default function WorkspaceLatency() {
  const { t } = useTranslation();
  // Retain the last completed foreground probe between measurements.
  const [sample, setSample] = useState<Sample>('pending');

  useEffect(() => {
    let timer: number | undefined;
    let active: AbortController | undefined;

    async function measure() {
      const request = new AbortController();
      active = request;
      const deadline = window.setTimeout(() => request.abort(), PROBE_TIMEOUT_MS);
      const start = performance.now();
      try {
        const response = await api.health(request.signal);
        if (!response.ok || (await response.json()).status !== 'ok') {
          throw new Error('Invalid health response');
        }
        if (active === request) {
          setSample(Math.max(1, Math.round(performance.now() - start)));
        }
      } catch {
        if (active === request) setSample(request.signal.aborted ? 'timeout' : 'unavailable');
      } finally {
        window.clearTimeout(deadline);
        if (active === request) {
          active = undefined;
          timer = window.setTimeout(measure, PROBE_INTERVAL_MS);
        }
      }
    }

    function stop() {
      window.clearTimeout(timer);
      const request = active;
      active = undefined;
      request?.abort();
    }
    function refresh() {
      stop();
      setSample('pending');
      if (!document.hidden) void measure();
    }
    refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => {
      document.removeEventListener('visibilitychange', refresh);
      stop();
    };
  }, []);

  const label = typeof sample === 'number' ? `${sample} ms`
    : sample === 'pending' ? '…'
    : t(sample === 'timeout' ? 'status.latencyTimeout' : 'status.latencyUnavailable');
  let color = 'text-muted-foreground';
  if (typeof sample === 'number') {
    if (sample < 500) color = 'text-emerald-700 dark:text-emerald-400';
    else if (sample < 1500) color = 'text-amber-700 dark:text-amber-400';
    else color = 'text-red-700 dark:text-red-400';
  } else if (sample !== 'pending') {
    color = 'text-red-700 dark:text-red-400';
  }

  return (
    <span title={t('status.latencyTitle')} className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs tabular-nums ${color}`}>
      <Activity className="h-3.5 w-3.5" aria-hidden="true" />
      <span className="sr-only">{t('status.latencyTitle')} </span>
      {label}
    </span>
  );
}
