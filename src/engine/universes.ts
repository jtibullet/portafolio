import type { PriceRow } from '../types';

/**
 * Starting lists, editable in the app. Index membership changes: these are best-effort lists of
 * Yahoo Finance symbols, and any that Yahoo does not recognize are reported and skipped.
 * They are TODAY's members, so a backtest over them suffers survivorship bias.
 */
export const NASDAQ_100 = [
  'AAPL', 'ABNB', 'ADBE', 'ADI', 'ADP', 'ADSK', 'AEP', 'AMAT', 'AMD', 'AMGN', 'AMZN', 'APP', 'ARM', 'ASML', 'AVGO', 'AXON', 'AZN',
  'BIIB', 'BKNG', 'BKR', 'CCEP', 'CDNS', 'CDW', 'CEG', 'CHTR', 'CMCSA', 'COST', 'CPRT', 'CRWD', 'CSCO', 'CSGP', 'CSX', 'CTAS', 'CTSH',
  'DASH', 'DDOG', 'DXCM', 'EA', 'EXC', 'FANG', 'FAST', 'FTNT', 'GEHC', 'GFS', 'GILD', 'GOOGL', 'HON', 'IDXX', 'INTC', 'INTU', 'ISRG',
  'KDP', 'KHC', 'KLAC', 'LIN', 'LRCX', 'LULU', 'MAR', 'MCHP', 'MDLZ', 'MELI', 'META', 'MNST', 'MRVL', 'MSFT', 'MSTR', 'MU', 'NFLX',
  'NVDA', 'NXPI', 'ODFL', 'ON', 'ORLY', 'PANW', 'PAYX', 'PCAR', 'PDD', 'PEP', 'PLTR', 'PYPL', 'QCOM', 'REGN', 'ROP', 'ROST', 'SBUX',
  'SNPS', 'TEAM', 'TMUS', 'TRI', 'TSLA', 'TTD', 'TTWO', 'TXN', 'VRSK', 'VRTX', 'WBD', 'WDAY', 'XEL', 'ZS',
];

export const IPSA = [
  'AGUAS-A.SN', 'ANDINA-B.SN', 'BCI.SN', 'BSANTANDER.SN', 'CAP.SN', 'CCU.SN', 'CENCOSHOPP.SN', 'CENCOSUD.SN', 'CHILE.SN', 'CMPC.SN',
  'COLBUN.SN', 'CONCHATORO.SN', 'COPEC.SN', 'ECL.SN', 'ENELAM.SN', 'ENELCHILE.SN', 'ENTEL.SN', 'FALABELLA.SN', 'IAM.SN', 'ITAUCL.SN',
  'LTM.SN', 'MALLPLAZA.SN', 'PARAUCO.SN', 'QUINENCO.SN', 'RIPLEY.SN', 'SALFACORP.SN', 'SECURITY.SN', 'SMU.SN', 'SONDA.SN', 'SQM-B.SN', 'VAPORES.SN',
];

export type UniverseId = 'nasdaq' | 'ipsa' | 'custom';
export const UNIVERSES: Record<Exclude<UniverseId, 'custom'>, { symbols: string[]; benchmark: string; currency: 'USD' | 'CLP' }> = {
  nasdaq: { symbols: NASDAQ_100, benchmark: 'QQQ', currency: 'USD' },
  ipsa: { symbols: IPSA, benchmark: '^IPSA', currency: 'CLP' },
};

/** Largest number of symbols one /api/historical request accepts is 40; stay under it. */
export const CHUNK_SIZE = 38;

export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export interface HistoricalResponse {
  data: PriceRow[];
  symbols: string[];
  failedSymbols: string[];
  fx: number[] | null;
}

/**
 * Joins several /api/historical responses (one per chunk of symbols) into one table on the union
 * of their dates. Each response's USD/CLP series is carried forward to dates only another chunk has.
 */
export function mergeHistorical(responses: HistoricalResponse[]) {
  const rowsByDate = new Map<string, PriceRow>();
  const fxByDate = new Map<string, number>();
  const symbols: string[] = [];
  const failed = new Set<string>();
  for (const r of responses) {
    for (const s of r.symbols) if (!symbols.includes(s)) symbols.push(s);
    r.failedSymbols.forEach(s => failed.add(s));
    r.data.forEach((row, i) => {
      const existing = rowsByDate.get(row.date);
      if (existing) {
        for (const [k, v] of Object.entries(row)) if (k !== 'date' && (existing[k] === undefined || existing[k] === null)) existing[k] = v;
      } else {
        rowsByDate.set(row.date, { ...row });
      }
      const rate = r.fx?.[i];
      if (rate != null && !fxByDate.has(row.date)) fxByDate.set(row.date, rate);
    });
  }
  const dates = Array.from(rowsByDate.keys()).sort();
  const historicalData = dates.map(d => {
    const row = rowsByDate.get(d)!;
    for (const s of symbols) if (row[s] === undefined) row[s] = null;
    return row;
  });
  let fx: number[] | null = null;
  if (fxByDate.size > 0) {
    let last = fxByDate.get(dates.find(d => fxByDate.has(d))!)!;
    fx = dates.map(d => { if (fxByDate.has(d)) last = fxByDate.get(d)!; return last; });
  }
  return { historicalData, symbols, failedSymbols: Array.from(failed).filter(s => !symbols.includes(s)), fx };
}
