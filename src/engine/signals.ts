/**
 * Rule-based trading signals on OHLC bars and a single-asset backtest of each rule.
 * Every rule decides at the close of a bar using only data up to that bar (no look-ahead);
 * the position it asks for is held over the following bar.
 */
import { atr, bollinger, macd, priorMax, priorMin, rsi, sma, type Bar } from './indicators';
import { drawdownStats } from './riskMetrics';
import type { CostModel } from './costs';

export type SignalStrategy = 'rsi' | 'macd' | 'bollinger' | 'smaCross' | 'breakout';
export const SIGNAL_STRATEGIES: SignalStrategy[] = ['rsi', 'macd', 'bollinger', 'smaCross', 'breakout'];

export type Interval = '1d' | '1h' | '15m';
export const INTERVALS: Interval[] = ['1d', '1h', '15m'];
export const INTERVAL_MS: Record<Interval, number> = { '1d': 86_400_000, '1h': 3_600_000, '15m': 900_000 };
/** Bars per year, to annualize returns (intraday assumes a 6.5-hour session). */
export const PERIODS_PER_YEAR: Record<Interval, number> = { '1d': 252, '1h': 252 * 6.5, '15m': 252 * 26 };

/** Fixed, conventional parameters (the textbook values). */
export const SIGNAL_PARAMS = {
  rsiPeriod: 14, rsiBuy: 30, rsiSell: 50,
  macdFast: 12, macdSlow: 26, macdSignal: 9,
  bbPeriod: 20, bbK: 2,
  smaFast: 50, smaSlow: 200,
  breakoutEntry: 20, breakoutExit: 10,
  atrPeriod: 14,
} as const;

/** Desired position (1 = long, 0 = flat) after the close of each bar. */
export function signalPositions(bars: Bar[], strategy: SignalStrategy): (0 | 1)[] {
  const closes = bars.map(b => b.close);
  const P = SIGNAL_PARAMS;
  const pos: (0 | 1)[] = new Array(bars.length).fill(0);
  let state: 0 | 1 = 0;

  switch (strategy) {
    case 'rsi': {
      const r = rsi(closes, P.rsiPeriod);
      for (let i = 0; i < bars.length; i++) {
        const v = r[i];
        if (v != null) {
          if (state === 0 && v < P.rsiBuy) state = 1;
          else if (state === 1 && v > P.rsiSell) state = 0;
        }
        pos[i] = state;
      }
      break;
    }
    case 'macd': {
      const m = macd(closes, P.macdFast, P.macdSlow, P.macdSignal);
      for (let i = 0; i < bars.length; i++) pos[i] = m.macd[i] != null && m.signal[i] != null && m.macd[i]! > m.signal[i]! ? 1 : 0;
      break;
    }
    case 'bollinger': {
      const b = bollinger(closes, P.bbPeriod, P.bbK);
      for (let i = 0; i < bars.length; i++) {
        if (b.lower[i] != null) {
          if (state === 0 && closes[i] < b.lower[i]!) state = 1;
          else if (state === 1 && closes[i] > b.middle[i]!) state = 0;
        }
        pos[i] = state;
      }
      break;
    }
    case 'smaCross': {
      const fast = sma(closes, P.smaFast);
      const slow = sma(closes, P.smaSlow);
      for (let i = 0; i < bars.length; i++) pos[i] = fast[i] != null && slow[i] != null && fast[i]! > slow[i]! ? 1 : 0;
      break;
    }
    case 'breakout': {
      const entry = priorMax(bars.map(b => b.high), P.breakoutEntry);
      const exit = priorMin(bars.map(b => b.low), P.breakoutExit);
      for (let i = 0; i < bars.length; i++) {
        if (entry[i] != null && exit[i] != null) {
          if (state === 0 && closes[i] > entry[i]!) state = 1;
          else if (state === 1 && closes[i] < exit[i]!) state = 0;
        }
        pos[i] = state;
      }
      break;
    }
  }
  return pos;
}

/** Bars needed before every rule can have an opinion. */
export const MIN_BARS = SIGNAL_PARAMS.smaSlow + 20;

export interface SignalBacktestOptions {
  costs: CostModel;
  periodsPerYear: number;
  riskFreeRate: number;
}

export interface SignalStats {
  totalReturn: number;
  cagr: number;
  volatility: number;
  sharpe: number;
  maxDrawdown: number;
}

export interface SignalBacktest {
  positions: (0 | 1)[];
  /** Length of the tested history in years; annualized figures are only meaningful from about one year */
  years: number;
  /** Value of 100 invested at the first bar */
  equity: number[];
  buyHold: number[];
  strategy: SignalStats & {
    /** Times the rule bought */
    trades: number;
    /** Share of closed trades with a gain after costs; null before the first closed trade */
    winRate: number | null;
    /** Share of bars spent invested */
    exposure: number;
  };
  benchmark: SignalStats;
}

function statsFrom(returns: number[], equity: number[], opts: SignalBacktestOptions): SignalStats {
  const n = returns.length;
  const mean = n ? returns.reduce((a, b) => a + b, 0) / n : 0;
  const variance = n > 1 ? returns.reduce((a, r) => a + (r - mean) ** 2, 0) / (n - 1) : 0;
  const volatility = Math.sqrt(variance * opts.periodsPerYear);
  const totalReturn = equity[equity.length - 1] / equity[0] - 1;
  const years = n / opts.periodsPerYear;
  const cagr = years > 0 && equity[equity.length - 1] > 0 ? (equity[equity.length - 1] / equity[0]) ** (1 / years) - 1 : 0;
  const sharpe = volatility > 0 ? (mean * opts.periodsPerYear - opts.riskFreeRate) / volatility : 0;
  const logReturns = returns.map(r => Math.log(1 + r));
  return { totalReturn, cagr, volatility, sharpe, maxDrawdown: drawdownStats(logReturns).maxDrawdown };
}

/** Per-side trading cost (commission + half the spread); no currency conversion for a single asset. */
const sideCost = (c: CostModel) => c.commission + c.spread / 2;

/**
 * Runs a position series over the bars. The position chosen at the close of bar t-1 earns the
 * return of bar t; changing position pays the per-side cost on the position's value.
 */
export function backtestPositions(bars: Bar[], positions: (0 | 1)[], opts: SignalBacktestOptions): SignalBacktest {
  const n = bars.length;
  const cost = sideCost(opts.costs);
  const equity = [100];
  const buyHold = [100];
  const stratReturns: number[] = [];
  const bhReturns: number[] = [];
  let invested = 0;
  let entries = 0;
  const closed: number[] = [];
  let entryPrice = 0;

  for (let t = 1; t < n; t++) {
    const held = positions[t - 1];
    const before = t >= 2 ? positions[t - 2] : 0;
    const asset = bars[t].close / bars[t - 1].close - 1;
    let r = held * asset;
    if (held !== before) r -= cost;
    if (held === 1) invested++;
    if (held === 1 && before === 0) { entries++; entryPrice = bars[t - 1].close; }
    if (held === 0 && before === 1) closed.push((bars[t - 1].close / entryPrice) * (1 - cost) ** 2 - 1);
    stratReturns.push(r);
    bhReturns.push(asset);
    equity.push(equity[t - 1] * (1 + r));
    buyHold.push(buyHold[t - 1] * (1 + asset));
  }

  return {
    positions,
    years: (n - 1) / opts.periodsPerYear,
    equity,
    buyHold,
    strategy: {
      ...statsFrom(stratReturns, equity, opts),
      trades: entries,
      winRate: closed.length ? closed.filter(x => x > 0).length / closed.length : null,
      exposure: n > 1 ? invested / (n - 1) : 0,
    },
    benchmark: statsFrom(bhReturns, buyHold, opts),
  };
}

/** Backtest of one rule, or null when there is too little history. */
export function backtestSignal(bars: Bar[], strategy: SignalStrategy, opts: SignalBacktestOptions): SignalBacktest | null {
  if (bars.length < MIN_BARS) return null;
  return backtestPositions(bars, signalPositions(bars, strategy), opts);
}

export interface SignalState {
  state: 'long' | 'flat';
  /** Time of the bar where the current state began (null if it has held since the start) */
  since: string | null;
  /** Time and close of the last bar used */
  time: string;
  close: number;
}

export function currentSignal(bars: Bar[], strategy: SignalStrategy): SignalState | null {
  if (bars.length < MIN_BARS) return null;
  const pos = signalPositions(bars, strategy);
  const last = pos.length - 1;
  let i = last;
  while (i > 0 && pos[i - 1] === pos[last]) i--;
  return { state: pos[last] === 1 ? 'long' : 'flat', since: i > 0 ? bars[i].time : null, time: bars[last].time, close: bars[last].close };
}

/** Drops the bar still forming: a bar is complete once its start plus its length is in the past. */
export function completedBars(bars: Bar[], interval: Interval, now = Date.now()): Bar[] {
  const ms = INTERVAL_MS[interval];
  return bars.filter(b => new Date(b.time).getTime() + ms <= now);
}

/** Latest values of the indicators, for messages and the position sizer. */
export function latestIndicators(bars: Bar[]) {
  const closes = bars.map(b => b.close);
  const last = <T,>(s: (T | null)[]) => s[s.length - 1] ?? null;
  const P = SIGNAL_PARAMS;
  return {
    rsi: last(rsi(closes, P.rsiPeriod)),
    macdHistogram: last(macd(closes, P.macdFast, P.macdSlow, P.macdSignal).histogram),
    atr: last(atr(bars, P.atrPeriod)),
    smaFast: last(sma(closes, P.smaFast)),
    smaSlow: last(sma(closes, P.smaSlow)),
  };
}
