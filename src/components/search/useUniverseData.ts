import { useCallback, useState } from 'react';
import { chunk, CHUNK_SIZE, mergeHistorical, type HistoricalResponse } from '../../engine/universes';
import type { PriceRow } from '../../types';

export interface UniverseData {
  historicalData: PriceRow[];
  symbols: string[];
  failedSymbols: string[];
}

type State =
  | { status: 'idle' }
  | { status: 'loading'; done: number; total: number }
  | { status: 'error'; message: string }
  | { status: 'ready'; data: UniverseData };

/** Downloads a long list of symbols in chunks (the server takes at most 40 per request) and joins them. */
export function useUniverseData() {
  const [state, setState] = useState<State>({ status: 'idle' });

  const load = useCallback(async (tickers: string[], benchmark: string, horizonYears: number): Promise<UniverseData | null> => {
    const groups = chunk(tickers, CHUNK_SIZE);
    setState({ status: 'loading', done: 0, total: groups.length });
    try {
      const responses: HistoricalResponse[] = [];
      for (const group of groups) {
        const res = await fetch('/api/historical', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tickers: group, benchmark, horizonYears }),
        });
        const body = await res.json();
        if (body.error) throw new Error(String(body.error));
        responses.push({ data: body.data ?? [], symbols: body.symbols ?? [], failedSymbols: body.failedSymbols ?? [], fx: Array.isArray(body.fx) ? body.fx : null });
        setState({ status: 'loading', done: responses.length, total: groups.length });
      }
      const merged = mergeHistorical(responses);
      if (merged.historicalData.length === 0 || merged.symbols.length === 0) throw new Error('empty');
      const data = { historicalData: merged.historicalData, symbols: merged.symbols, failedSymbols: merged.failedSymbols };
      setState({ status: 'ready', data });
      return data;
    } catch (e) {
      setState({ status: 'error', message: e instanceof Error ? e.message : String(e) });
      return null;
    }
  }, []);

  return { state, load };
}
