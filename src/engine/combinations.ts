/**
 * Search for the best k-asset combination of a universe, with the guard rails that make the answer
 * honest: the best Sharpe of thousands of tries is biased upward, so it is deflated for the number
 * of tries (Bailey & López de Prado), and the whole "pick the best k each quarter" rule is tested
 * walk-forward on data it never saw.
 */
import { maximumSharpe, minimumVariance, portfolioStats } from '../optimization';
import { mulberry32 } from '../utils/quantMath';
import { TRADING_DAYS } from '../constants';
import { ledoitWolfCovariance } from './covariance';
import { arimaExpectedReturns } from './portfolioAnalysis';
import { normalCdf, normalInv } from './normal';
import { drawdownStats } from './riskMetrics';
import { rebalanceIndices } from './backtest';
import type { CostModel } from './costs';
import type { PriceRow } from '../types';

export type MuSource = 'historical' | 'arima';

export interface SearchOptions {
  k: number;
  riskFreeRate: number;
  /** Smallest weight of each chosen asset, so all k really are held */
  minWeight: number;
  maxWeight: number;
  /** Local-search starting points (the first is the k best assets one by one) */
  restarts: number;
  /** Swaps ranked by a cheap equal-weight proxy; only this many per step get the full optimization */
  screen: number;
  /** Random combinations scored to estimate the spread of Sharpe ratios among tries */
  randomSample: number;
  seed: number;
}

export const DEFAULT_SEARCH: SearchOptions = { k: 7, riskFreeRate: 0.04, minWeight: 0.05, maxWeight: 0.4, restarts: 12, screen: 30, randomSample: 200, seed: 1 };

export interface Candidate {
  /** Indexes into the universe, ascending */
  indices: number[];
  weights: number[];
  expectedReturn: number;
  volatility: number;
  /** Annualized Sharpe from the expected returns used in the search */
  sharpe: number;
}

export interface SearchResult {
  best: Candidate;
  /** Best distinct combinations scored with the full optimization, best first */
  top: Candidate[];
  /** Distinct combinations looked at (by the proxy or the full optimization) */
  examined: number;
  scored: number;
  /** C(n, k): every combination that exists */
  totalCombinations: number;
  /** Variance of the annualized Sharpe ratio across random combinations */
  sharpeVariance: number;
}

export function binomial(n: number, k: number) {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 1; i <= Math.min(k, n - k); i++) r = (r * (n - i + 1)) / i;
  return Math.round(r);
}

/**
 * Local search over combinations: from several starting sets, repeatedly swap one member for one
 * outsider while the optimized (max-Sharpe, bounded) Sharpe of the set improves.
 * `mu` and `cov` are annualized over the whole universe.
 */
export function searchCombinations(mu: number[], cov: number[][], options: SearchOptions): SearchResult | null {
  const { k, riskFreeRate: rf, minWeight, maxWeight } = options;
  const n = mu.length;
  if (n < k || k < 2 || k * maxWeight < 1 - 1e-9 || k * minWeight > 1 + 1e-9) return null;

  const lb = new Array(k).fill(minWeight);
  const ub = new Array(k).fill(maxWeight);
  const random = mulberry32(options.seed);
  const memo = new Map<string, Candidate>();
  const examined = new Set<string>();
  const keyOf = (s: number[]) => s.join(',');

  const score = (subset: number[]): Candidate => {
    const indices = [...subset].sort((a, b) => a - b);
    const key = keyOf(indices);
    const hit = memo.get(key);
    if (hit) return hit;
    examined.add(key);
    const m = indices.map(i => mu[i]);
    const c = indices.map(i => indices.map(j => cov[i][j]));
    let w: number[] | null = null;
    try { w = maximumSharpe(m, c, rf, lb, ub); } catch { w = null; }
    if (!w || w.some(x => !Number.isFinite(x))) {
      try { w = minimumVariance(c, lb, ub); } catch { w = null; }
    }
    if (!w || w.some(x => !Number.isFinite(x))) w = new Array(k).fill(1 / k);
    const stats = portfolioStats(w, m, c);
    const candidate: Candidate = {
      indices, weights: w, expectedReturn: stats.expectedReturn, volatility: stats.volatility,
      sharpe: stats.volatility > 0 ? (stats.expectedReturn - rf) / stats.volatility : -Infinity,
    };
    memo.set(key, candidate);
    return candidate;
  };

  // Cheap proxy for ranking swaps: Sharpe of the equal-weight combination
  const proxy = (subset: number[]) => {
    let ret = 0;
    let variance = 0;
    for (const i of subset) {
      ret += mu[i];
      for (const j of subset) variance += cov[i][j];
    }
    ret /= subset.length;
    variance /= subset.length * subset.length;
    return variance > 0 ? (ret - rf) / Math.sqrt(variance) : -Infinity;
  };

  const randomSubset = () => {
    const pool = Array.from({ length: n }, (_, i) => i);
    for (let i = 0; i < k; i++) {
      const j = i + Math.floor(random() * (n - i));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    return pool.slice(0, k);
  };

  const individual = mu.map((m, i) => (cov[i][i] > 0 ? (m - rf) / Math.sqrt(cov[i][i]) : -Infinity));
  const starts: number[][] = [Array.from({ length: n }, (_, i) => i).sort((a, b) => individual[b] - individual[a]).slice(0, k)];
  while (starts.length < Math.max(options.restarts, 1)) starts.push(randomSubset());

  for (const start of starts) {
    let current = score(start);
    for (let step = 0; step < 100; step++) {
      const inSet = new Set(current.indices);
      const outsiders = Array.from({ length: n }, (_, i) => i).filter(i => !inSet.has(i));
      const swaps: { subset: number[]; proxy: number }[] = [];
      for (let p = 0; p < k; p++) {
        for (const j of outsiders) {
          const subset = current.indices.slice();
          subset[p] = j;
          const key = keyOf([...subset].sort((a, b) => a - b));
          if (!memo.has(key)) examined.add(key);
          swaps.push({ subset, proxy: proxy(subset) });
        }
      }
      swaps.sort((a, b) => b.proxy - a.proxy);
      let best = current;
      for (const swap of swaps.slice(0, options.screen)) {
        const candidate = score(swap.subset);
        if (candidate.sharpe > best.sharpe + 1e-9) best = candidate;
      }
      if (best === current) break;
      current = best;
    }
  }

  // Spread of Sharpe ratios among unselected combinations, for the deflation
  const sample: number[] = [];
  for (let s = 0; s < options.randomSample; s++) {
    const c = score(randomSubset());
    if (Number.isFinite(c.sharpe)) sample.push(c.sharpe);
  }
  const sampleMean = sample.reduce((a, b) => a + b, 0) / Math.max(sample.length, 1);
  const sharpeVariance = sample.length > 1 ? sample.reduce((a, b) => a + (b - sampleMean) ** 2, 0) / (sample.length - 1) : 0;

  const ranked = Array.from(memo.values()).filter(c => Number.isFinite(c.sharpe)).sort((a, b) => b.sharpe - a.sharpe);
  if (ranked.length === 0) return null;
  return { best: ranked[0], top: ranked.slice(0, 10), examined: examined.size, scored: memo.size, totalCombinations: binomial(n, k), sharpeVariance };
}

const EULER_GAMMA = 0.5772156649;

export interface DeflatedSharpeInput {
  /** Sharpe ratio of the chosen portfolio per observation (not annualized) */
  sharpe: number;
  observations: number;
  skewness: number;
  /** Kurtosis, not excess (3 for a normal distribution) */
  kurtosis: number;
  /** Number of combinations tried */
  trials: number;
  /** Variance of the Sharpe ratio across tries, per observation */
  sharpeVariance: number;
}

/**
 * Deflated Sharpe ratio: the probability that the true Sharpe is above what the best of `trials`
 * tries would show by luck alone. Also returns that luck benchmark (per observation).
 */
export function deflatedSharpe(input: DeflatedSharpeInput) {
  const { sharpe, observations, skewness, kurtosis, trials, sharpeVariance } = input;
  const n = Math.max(trials, 2);
  const luck = Math.sqrt(Math.max(sharpeVariance, 0)) * ((1 - EULER_GAMMA) * normalInv(1 - 1 / n) + EULER_GAMMA * normalInv(1 - 1 / (n * Math.E)));
  const denominator = 1 - skewness * sharpe + ((kurtosis - 1) / 4) * sharpe ** 2;
  if (!(observations > 1) || !(denominator > 0)) return { probability: NaN, luckSharpe: luck };
  const z = ((sharpe - luck) * Math.sqrt(observations - 1)) / Math.sqrt(denominator);
  return { probability: normalCdf(z), luckSharpe: luck };
}

export function returnMoments(values: number[]) {
  const n = values.length;
  const mean = values.reduce((a, b) => a + b, 0) / n;
  let m2 = 0, m3 = 0, m4 = 0;
  for (const v of values) { const d = v - mean; m2 += d * d; m3 += d ** 3; m4 += d ** 4; }
  m2 /= n; m3 /= n; m4 /= n;
  const sd = Math.sqrt(m2);
  return { mean, sd: Math.sqrt(m2 * n / Math.max(n - 1, 1)), skewness: sd > 0 ? m3 / sd ** 3 : 0, kurtosis: m2 > 0 ? m4 / (m2 * m2) : 3 };
}

// ---------------------------------------------------------------------------------------------
// Estimation from price tables
// ---------------------------------------------------------------------------------------------

/** An asset joins an estimate only if it has a price on the last day and returns on this share of the window. */
const MIN_COVERAGE = 0.97;

function priceColumns(rows: PriceRow[], symbols: string[]) {
  return symbols.map(sym => rows.map(r => (typeof r[sym] === 'number' && Number.isFinite(r[sym] as number) && (r[sym] as number) > 0 ? (r[sym] as number) : null)));
}

function logReturnColumn(prices: (number | null)[]) {
  const out: (number | null)[] = new Array(prices.length).fill(null);
  for (let t = 1; t < prices.length; t++) {
    const a = prices[t - 1];
    const b = prices[t];
    if (a !== null && b !== null) out[t] = Math.log(b / a);
  }
  return out;
}

export interface Estimate {
  /** Symbols that entered the estimate */
  symbols: string[];
  /** Positions of those symbols in the full table's symbol list */
  columns: number[];
  mu: number[];
  cov: number[][];
  /** Daily log returns of each included symbol over the window (missing days as 0), first row dropped */
  returns: number[][];
}

/**
 * Annualized expected returns and covariance for the rows `from`..`to` (inclusive) of the price
 * columns. Days without a return count as flat so the Ledoit-Wolf complete-case rule does not
 * discard most of the window when different assets miss different days.
 */
export function estimateWindow(columns: (number | null)[][], symbols: string[], from: number, to: number, source: MuSource): Estimate | null {
  const keep: number[] = [];
  const windows: (number | null)[][] = [];
  const prices: (number | null)[][] = [];
  columns.forEach((col, i) => {
    const slice = col.slice(from, to + 1);
    const rets = logReturnColumn(slice).slice(1);
    if (slice[slice.length - 1] === null) return;
    if (rets.filter(r => r !== null).length < MIN_COVERAGE * rets.length) return;
    keep.push(i);
    windows.push(rets);
    prices.push(slice);
  });
  if (keep.length < 2) return null;
  const filled = windows.map(w => w.map(r => r ?? 0));
  const lw = ledoitWolfCovariance(filled);
  if (!lw) return null;
  const cov = lw.cov.map(row => row.map(v => v * TRADING_DAYS));
  const hist = filled.map(w => (w.reduce((a, b) => a + b, 0) / w.length) * TRADING_DAYS);
  const names = keep.map(i => symbols[i]);
  let mu = hist;
  if (source === 'arima') {
    const bySymbol: Record<string, (number | null)[]> = {};
    names.forEach((s, i) => { bySymbol[s] = prices[i]; });
    mu = arimaExpectedReturns(names, bySymbol, hist, cov).expectedReturns;
  }
  if (mu.some(x => !Number.isFinite(x))) return null;
  return { symbols: names, columns: keep, mu, cov, returns: filled };
}

// ---------------------------------------------------------------------------------------------
// In-sample search
// ---------------------------------------------------------------------------------------------

export interface CombinationInput {
  historicalData: PriceRow[];
  universe: string[];
  /** Trading days of the most recent history used */
  windowDays: number;
  muSource: MuSource;
  riskFreeRate: number;
  k: number;
  minWeight: number;
  maxWeight: number;
  seed?: number;
}

export interface ChosenCombination {
  tickers: string[];
  weights: number[];
  expectedReturn: number;
  volatility: number;
  sharpe: number;
}

export type CombinationResult =
  | { ok: false; reason: 'insufficientData' | 'tooFewAssets' | 'infeasible'; available?: number }
  | {
      ok: true;
      /** Universe symbols that had enough data */
      used: string[];
      excluded: string[];
      best: ChosenCombination;
      top: ChosenCombination[];
      examined: number;
      totalCombinations: number;
      /** Sharpe of the chosen weights on the window's actual returns (annualized) */
      realizedSharpe: number;
      /** Annualized Sharpe the best of the tries would show by luck */
      luckSharpe: number;
      /** Probability that the true Sharpe beats the luck benchmark (deflated Sharpe ratio) */
      deflatedProbability: number;
      observations: number;
    };

export function runCombinationSearch(input: CombinationInput): CombinationResult {
  const { historicalData, universe, windowDays, muSource, riskFreeRate, k, minWeight, maxWeight } = input;
  if (historicalData.length < windowDays + 1) return { ok: false, reason: 'insufficientData', available: historicalData.length };
  const columns = priceColumns(historicalData, universe);
  const end = historicalData.length - 1;
  const est = estimateWindow(columns, universe, end - windowDays, end, muSource);
  if (!est || est.symbols.length < k) return { ok: false, reason: 'tooFewAssets', available: est?.symbols.length ?? 0 };

  const search = searchCombinations(est.mu, est.cov, { ...DEFAULT_SEARCH, k, riskFreeRate, minWeight, maxWeight, seed: input.seed ?? 1 });
  if (!search) return { ok: false, reason: 'infeasible' };

  const toChosen = (c: Candidate): ChosenCombination => ({
    tickers: c.indices.map(i => est.symbols[i]), weights: c.weights, expectedReturn: c.expectedReturn, volatility: c.volatility, sharpe: c.sharpe,
  });

  // Realized Sharpe of the chosen weights on the window, and its deflation for the number of tries
  const days = est.returns[0].length;
  const portfolio = Array.from({ length: days }, (_, t) => search.best.indices.reduce((s, i, p) => s + search.best.weights[p] * est.returns[i][t], 0));
  const m = returnMoments(portfolio);
  const perPeriodRf = riskFreeRate / TRADING_DAYS;
  const sharpe = m.sd > 0 ? (m.mean - perPeriodRf) / m.sd : 0;
  const dsr = deflatedSharpe({
    sharpe, observations: days, skewness: m.skewness, kurtosis: m.kurtosis, trials: search.examined,
    sharpeVariance: search.sharpeVariance / TRADING_DAYS,
  });

  return {
    ok: true,
    used: est.symbols,
    excluded: universe.filter(s => !est.symbols.includes(s)),
    best: toChosen(search.best),
    top: search.top.map(toChosen),
    examined: search.examined,
    totalCombinations: search.totalCombinations,
    realizedSharpe: sharpe * Math.sqrt(TRADING_DAYS),
    luckSharpe: dsr.luckSharpe * Math.sqrt(TRADING_DAYS),
    deflatedProbability: dsr.probability,
    observations: days,
  };
}

// ---------------------------------------------------------------------------------------------
// Walk-forward test of the selection rule
// ---------------------------------------------------------------------------------------------

export interface WalkForwardInput extends CombinationInput {
  benchmark: string;
  costs: CostModel;
  /** Currency the account is funded in (a trade in an asset quoted in the other one pays the FX cost) */
  baseCurrency: 'USD' | 'CLP';
  /** Random equal-weight k-asset portfolios averaged as the "no skill" reference */
  randomPortfolios?: number;
  /** Starting points of the local search at each rebalance (fewer than the main search, for speed) */
  restarts?: number;
}

export type PathId = 'rule' | 'universe' | 'random' | 'benchmark';

export interface PathMetrics {
  cagr: number;
  volatility: number;
  sharpe: number;
  maxDrawdown: number;
  finalValue: number;
}

export type WalkForwardResult =
  | { ok: false; reason: 'insufficientData'; available: number; needed: number }
  | {
      ok: true;
      dates: string[];
      rebalanceDates: string[];
      paths: { id: PathId; values: number[]; metrics: PathMetrics }[];
      /** What the rule picked at each rebalance */
      picks: { date: string; tickers: string[] }[];
      /** Share of rebalances in which each symbol was picked, most picked first */
      pickFrequency: { ticker: string; share: number }[];
      /** One-way turnover per year of the rule */
      annualTurnover: number;
    };

function pathMetrics(values: number[], riskFreeRate: number): PathMetrics {
  const logs = values.map((v, t) => (t === 0 ? null : Math.log(v / values[t - 1])));
  const valid = logs.filter((r): r is number => r !== null);
  const m = valid.reduce((a, b) => a + b, 0) / Math.max(valid.length, 1);
  const volatility = Math.sqrt((valid.reduce((s, r) => s + (r - m) ** 2, 0) / Math.max(valid.length - 1, 1)) * TRADING_DAYS);
  const years = (values.length - 1) / TRADING_DAYS;
  const finalValue = values[values.length - 1];
  return {
    cagr: years > 0 ? (finalValue / values[0]) ** (1 / years) - 1 : 0,
    volatility,
    sharpe: volatility > 0 ? (m * TRADING_DAYS - riskFreeRate) / volatility : 0,
    maxDrawdown: drawdownStats(logs).maxDrawdown,
    finalValue,
  };
}

/** Value path of a portfolio that moves to `targets[k]` at rebalance k and drifts with prices in between. */
export function simulateTargets(
  returns: (number | null)[][],
  rebalances: number[],
  targets: number[][],
  length: number,
  tradeRate: number[],
) {
  const start = rebalances[0];
  const rebalanceAt = new Map(rebalances.map((t, k) => [t, k]));
  let value = 100;
  let holdings: number[] = new Array(returns.length).fill(0);
  let turnover = 0;
  const values: number[] = [];
  for (let t = start; t < length; t++) {
    if (t > start) {
      let growth = 0;
      const next = holdings.map((w, i) => {
        const r = returns[i][t];
        const g = w * (r === null ? 1 : Math.exp(r));
        growth += g;
        return g;
      });
      growth += 1 - holdings.reduce((a, b) => a + b, 0);
      value *= growth;
      holdings = growth > 0 ? next.map(g => g / growth) : next;
    }
    const k = rebalanceAt.get(t);
    if (k !== undefined) {
      const target = targets[k];
      const traded = target.map((w, i) => Math.abs(w - holdings[i]));
      value *= 1 - traded.reduce((s, d, i) => s + d * tradeRate[i], 0);
      if (t !== start) turnover += traded.reduce((a, b) => a + b, 0) / 2;
      holdings = target;
    }
    values.push(value);
  }
  return { values, turnover };
}

export function runCombinationWalkForward(input: WalkForwardInput): WalkForwardResult {
  const { historicalData, universe, windowDays, muSource, riskFreeRate, k, minWeight, maxWeight, benchmark, costs, baseCurrency } = input;
  const randomCount = input.randomPortfolios ?? 20;
  const dates = historicalData.map(r => r.date);
  const needed = windowDays + TRADING_DAYS;
  if (dates.length < needed) return { ok: false, reason: 'insufficientData', available: dates.length, needed };

  const prices = priceColumns(historicalData, universe);
  const returns = prices.map(logReturnColumn);
  const [benchPrices] = priceColumns(historicalData, [benchmark]);
  const rebalances = rebalanceIndices(dates, windowDays, 'quarterly');
  const tradeRate = universe.map(sym => costs.commission + costs.spread / 2 + ((baseCurrency === 'CLP') !== sym.endsWith('.SN') ? costs.fx : 0));

  const ruleTargets: number[][] = [];
  const universeTargets: number[][] = [];
  const randomTargets: number[][][] = Array.from({ length: randomCount }, () => []);
  const picks: { date: string; tickers: string[] }[] = [];
  const pickCount = new Map<string, number>();
  const empty = () => new Array(universe.length).fill(0);

  rebalances.forEach((t, step) => {
    const est = estimateWindow(prices, universe, t - windowDays, t, muSource);
    const rule = empty();
    const uni = empty();
    const rand = randomTargets.map(() => empty());
    if (est && est.symbols.length >= k) {
      est.columns.forEach(c => { uni[c] = 1 / est.columns.length; });
      const search = searchCombinations(est.mu, est.cov, {
        ...DEFAULT_SEARCH, k, riskFreeRate, minWeight, maxWeight, restarts: input.restarts ?? 4, screen: 20, randomSample: 0, seed: (input.seed ?? 1) + step,
      });
      if (search) {
        search.best.indices.forEach((i, p) => { rule[est.columns[i]] = search.best.weights[p]; });
        const names = search.best.indices.map(i => est.symbols[i]);
        picks.push({ date: dates[t], tickers: names });
        names.forEach(s => pickCount.set(s, (pickCount.get(s) ?? 0) + 1));
      }
      const random = mulberry32((input.seed ?? 1) * 7919 + step);
      rand.forEach(target => {
        const pool = est.columns.slice();
        for (let i = 0; i < k; i++) {
          const j = i + Math.floor(random() * (pool.length - i));
          [pool[i], pool[j]] = [pool[j], pool[i]];
          target[pool[i]] = 1 / k;
        }
      });
    }
    ruleTargets.push(rule);
    universeTargets.push(uni);
    rand.forEach((target, r) => randomTargets[r].push(target));
  });

  const length = dates.length;
  const ruleSim = simulateTargets(returns, rebalances, ruleTargets, length, tradeRate);
  const uniSim = simulateTargets(returns, rebalances, universeTargets, length, tradeRate);
  const randomValues = randomTargets.map(t => simulateTargets(returns, rebalances, t, length, tradeRate).values);
  // The median-Sharpe random portfolio: averaging the paths would diversify away the single-name risk a real 7-asset pick carries
  const medianRandom = randomValues.length
    ? randomValues.map(v => ({ v, sharpe: pathMetrics(v, riskFreeRate).sharpe })).sort((a, b) => a.sharpe - b.sharpe)[Math.floor(randomValues.length / 2)].v
    : uniSim.values;

  const start = rebalances[0];
  let last = benchPrices[start];
  for (let t = start; last === null && t < length; t++) last = benchPrices[t];
  const base = last ?? 1;
  const benchValues = dates.slice(start).map((_, i) => {
    const p = benchPrices[start + i];
    if (p !== null) last = p;
    return (100 * (last ?? base)) / base;
  });

  const years = (length - 1 - start) / TRADING_DAYS;
  const frequency = Array.from(pickCount.entries()).map(([ticker, c]) => ({ ticker, share: c / Math.max(picks.length, 1) })).sort((a, b) => b.share - a.share);
  const series: { id: PathId; values: number[] }[] = [
    { id: 'rule', values: ruleSim.values }, { id: 'universe', values: uniSim.values }, { id: 'random', values: medianRandom },
  ];
  // A benchmark that failed to download is left out rather than drawn as a flat 0% line
  if (benchPrices.some(p => p !== null)) series.push({ id: 'benchmark', values: benchValues });
  return {
    ok: true,
    dates: dates.slice(start),
    rebalanceDates: rebalances.map(t => dates[t]),
    paths: series.map(s => ({ ...s, metrics: pathMetrics(s.values, riskFreeRate) })),
    picks,
    pickFrequency: frequency,
    annualTurnover: years > 0 ? ruleSim.turnover / years : 0,
  };
}
