import { useEffect, useState } from 'react';
import type { Bar } from '../../engine/indicators';
import type { Interval } from '../../engine/signals';

/** `nonce` changes on every press of Load, so the same symbol can be downloaded again (e.g. after a failure) */
export interface BarsRequest { symbol: string; interval: Interval; nonce?: number }

/** Downloads candles for the committed request (symbol + candle size). */
export function useBars(request: BarsRequest | null) {
  const [bars, setBars] = useState<Bar[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!request) return;
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    fetch('/api/ohlc', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbol: request.symbol, interval: request.interval }),
    })
      .then(async res => {
        const json = await res.json().catch(() => null);
        if (!res.ok || !Array.isArray(json?.bars)) throw new Error('bad response');
        if (!cancelled) setBars(json.bars as Bar[]);
      })
      .catch(() => { if (!cancelled) { setBars(null); setFailed(true); } })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [request?.symbol, request?.interval, request?.nonce]);

  return { bars, loading, failed };
}

export interface WatchItem {
  id: number;
  symbol: string;
  strategy: string;
  interval: string;
  lastState: 'long' | 'flat' | null;
  lastPrice: number | null;
  lastCheck: number | null;
}

interface WatchlistState { items: WatchItem[]; emailConfigured: boolean; checkEveryMinutes: number }
export type WatchlistError = 'error' | 'duplicate' | 'unavailable' | null;

/** The server-side watchlist: add, remove, check now and send a test email. */
export function useWatchlist() {
  const [state, setState] = useState<WatchlistState>({ items: [], emailConfigured: false, checkEveryMinutes: 15 });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<WatchlistError>(null);

  const call = async (url: string, init?: RequestInit) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(url, init);
      const json = await res.json().catch(() => null);
      if (res.ok && json?.items) setState(json as WatchlistState);
      else setError(res.status === 409 ? 'duplicate' : res.status === 503 ? 'unavailable' : 'error');
      return res.ok ? json : null;
    } catch {
      setError('error');
      return null;
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => { void call('/api/watchlist'); }, []);

  const json = { 'Content-Type': 'application/json' };
  return {
    ...state,
    busy,
    error,
    add: (symbol: string, strategy: string, interval: string) => call('/api/watchlist', { method: 'POST', headers: json, body: JSON.stringify({ symbol, strategy, interval }) }),
    remove: (id: number) => call(`/api/watchlist/${id}`, { method: 'DELETE' }),
    checkNow: () => call('/api/watchlist/check', { method: 'POST' }),
    testEmail: async (): Promise<'sent' | 'skipped' | 'failed'> => {
      try {
        const res = await fetch('/api/watchlist/test-email', { method: 'POST' });
        const j = await res.json();
        return j?.result === 'sent' || j?.result === 'skipped' ? j.result : 'failed';
      } catch { return 'failed'; }
    },
  };
}
