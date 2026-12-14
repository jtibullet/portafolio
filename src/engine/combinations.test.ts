import { describe, expect, it } from 'vitest';
import { binomial, deflatedSharpe, runCombinationSearch, runCombinationWalkForward, searchCombinations, simulateTargets, DEFAULT_SEARCH } from './combinations';
import { normalCdf, normalInv } from './normal';
import { chunk, mergeHistorical } from './universes';
import { mulberry32 } from '../utils/quantMath';

function gauss(rnd: () => number) {
  let u = 0, v = 0;
  while (!u) u = rnd();
  while (!v) v = rnd();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** Synthetic prices: n assets with a common market factor; `drift[i]` is the daily log drift. */
function makeData(n: number, days: number, drift: (i: number) => number, seed = 3) {
  const rnd = mulberry32(seed);
  const symbols = Array.from({ length: n }, (_, i) => `S${i}`);
  const p = symbols.map(() => 100);
  const rows: Record<string, any>[] = [];
  for (let t = 0; t < days; t++) {
    const m = gauss(rnd) * 0.006;
    const row: Record<string, any> = { date: new Date(Date.UTC(2018, 0, 1 + t)).toISOString().slice(0, 10) };
    symbols.forEach((s, i) => { p[i] *= Math.exp(drift(i) + m + 0.012 * gauss(rnd)); row[s] = p[i]; });
    row.BENCH = 100 * Math.exp(0.0003 * t + 0.002 * Math.sin(t / 5));
    rows.push(row);
  }
  return { symbols, rows };
}

describe('normal', () => {
  it('matches known values', () => {
    expect(normalCdf(0)).toBeCloseTo(0.5, 6);
    expect(normalCdf(1.96)).toBeCloseTo(0.9750021, 5);
    expect(normalCdf(-1.96)).toBeCloseTo(0.0249979, 5);
    expect(normalInv(0.975)).toBeCloseTo(1.959964, 4);
    expect(normalInv(0.5)).toBeCloseTo(0, 8);
  });
  it('inverse round-trips', () => {
    for (const p of [0.001, 0.05, 0.3, 0.7, 0.99, 0.9999]) expect(normalCdf(normalInv(p))).toBeCloseTo(p, 5);
  });
});

describe('binomial and chunk', () => {
  it('counts combinations', () => {
    expect(binomial(5, 2)).toBe(10);
    expect(binomial(100, 7)).toBe(16007560800);
    expect(binomial(3, 5)).toBe(0);
  });
  it('splits in chunks', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });
});

describe('deflatedSharpe', () => {
  const base = { sharpe: 0.1, observations: 750, skewness: 0, kurtosis: 3, sharpeVariance: 0.0004 };
  it('falls as the number of trials grows', () => {
    const few = deflatedSharpe({ ...base, trials: 10 });
    const many = deflatedSharpe({ ...base, trials: 1e9 });
    expect(many.luckSharpe).toBeGreaterThan(few.luckSharpe);
    expect(many.probability).toBeLessThan(few.probability);
  });
  it('is 0.5 when the Sharpe equals the luck benchmark', () => {
    const { luckSharpe } = deflatedSharpe({ ...base, trials: 1000 });
    expect(deflatedSharpe({ ...base, sharpe: luckSharpe, trials: 1000 }).probability).toBeCloseTo(0.5, 6);
  });
  it('does not blow up with one trial', () => {
    expect(Number.isFinite(deflatedSharpe({ ...base, trials: 1 }).luckSharpe)).toBe(true);
  });
});

describe('searchCombinations', () => {
  // 12 assets, the first 3 clearly better (higher mu, same risk, uncorrelated)
  const n = 12;
  const mu = Array.from({ length: n }, (_, i) => (i < 3 ? 0.2 : 0.06));
  const cov = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 0.04 : 0)));
  const options = { ...DEFAULT_SEARCH, k: 4, minWeight: 0.05, maxWeight: 0.5, randomSample: 40 };

  it('finds the planted assets and respects the weight bounds', () => {
    const r = searchCombinations(mu, cov, options)!;
    expect(r).not.toBeNull();
    expect([0, 1, 2].every(i => r.best.indices.includes(i))).toBe(true);
    expect(r.best.weights.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6);
    r.best.weights.forEach(w => { expect(w).toBeGreaterThanOrEqual(0.05 - 1e-6); expect(w).toBeLessThanOrEqual(0.5 + 1e-6); });
    expect(r.totalCombinations).toBe(binomial(12, 4));
    expect(r.examined).toBeLessThanOrEqual(r.totalCombinations);
    expect(r.top[0].sharpe).toBeGreaterThanOrEqual(r.top[r.top.length - 1].sharpe);
  });
  it('is deterministic for a seed', () => {
    expect(searchCombinations(mu, cov, options)!.best).toEqual(searchCombinations(mu, cov, options)!.best);
  });
  it('rejects impossible settings', () => {
    expect(searchCombinations(mu, cov, { ...options, k: 20 })).toBeNull();
    expect(searchCombinations(mu, cov, { ...options, k: 4, maxWeight: 0.2 })).toBeNull();
  });
});

describe('mergeHistorical', () => {
  it('joins chunks on the union of dates and carries fx forward', () => {
    const a = { data: [{ date: '2024-01-01', A: 1 }, { date: '2024-01-02', A: 2 }], symbols: ['A'], failedSymbols: ['X'], fx: [900, 910] };
    const b = { data: [{ date: '2024-01-02', B: 5 }, { date: '2024-01-03', B: 6 }], symbols: ['B'], failedSymbols: ['X'], fx: [910, 920] };
    const m = mergeHistorical([a, b]);
    expect(m.historicalData.map(r => r.date)).toEqual(['2024-01-01', '2024-01-02', '2024-01-03']);
    expect(m.historicalData[0].B).toBeNull();
    expect(m.historicalData[2].A).toBeNull();
    expect(m.fx).toEqual([900, 910, 920]);
    expect(m.failedSymbols).toEqual(['X']);
  });
});

describe('simulateTargets', () => {
  const returns = [[null, 0.01, 0.01, 0.01], [null, 0, 0, 0]];
  it('all in one asset grows with it, with no costs', () => {
    const { values } = simulateTargets(returns, [0], [[1, 0]], 4, [0, 0]);
    expect(values[3]).toBeCloseTo(100 * Math.exp(0.03), 6);
  });
  it('all cash stays flat', () => {
    expect(simulateTargets(returns, [0], [[0, 0]], 4, [0, 0]).values[3]).toBeCloseTo(100, 8);
  });
  it('charges the cost on the first purchase', () => {
    const { values } = simulateTargets(returns, [0], [[1, 0]], 4, [0.01, 0]);
    expect(values[0]).toBeCloseTo(99, 8);
  });
});

describe('runCombinationSearch', () => {
  const { symbols, rows } = makeData(15, 600, i => (i < 3 ? 0.001 : 0.0001));
  const input = { historicalData: rows as any, universe: symbols, windowDays: 500, muSource: 'historical' as const, riskFreeRate: 0.02, k: 5, minWeight: 0.05, maxWeight: 0.5 };
  it('returns a valid combination with a deflated probability', () => {
    const r = runCombinationSearch(input);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.best.tickers).toHaveLength(5);
    expect(r.best.weights.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6);
    expect(r.deflatedProbability).toBeGreaterThanOrEqual(0);
    expect(r.deflatedProbability).toBeLessThanOrEqual(1);
  });
  it('works with ARIMA expected returns', () => {
    const r = runCombinationSearch({ ...input, muSource: 'arima' });
    expect(r.ok).toBe(true);
  });
  it('reports too little history', () => {
    expect(runCombinationSearch({ ...input, windowDays: 5000 }).ok).toBe(false);
  });
  it('reports too few assets', () => {
    const r = runCombinationSearch({ ...input, k: 20 });
    expect(r.ok).toBe(false);
  });
});

describe('runCombinationWalkForward', () => {
  const { symbols, rows } = makeData(14, 900, i => 0.0003 + i * 0.00001, 9);
  const input = {
    historicalData: rows as any, universe: symbols, windowDays: 252, muSource: 'historical' as const, riskFreeRate: 0.02,
    k: 4, minWeight: 0.05, maxWeight: 0.5, benchmark: 'BENCH', baseCurrency: 'USD' as const, restarts: 3, randomPortfolios: 5,
    costs: { commission: 0, spread: 0.001, fx: 0.005 } as any,
  };
  it('produces the four paths from the same start', () => {
    const r = runCombinationWalkForward(input);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.paths.map(p => p.id)).toEqual(['rule', 'universe', 'random', 'benchmark']);
    r.paths.forEach(p => { expect(p.values).toHaveLength(r.dates.length); expect(p.values.every(Number.isFinite)).toBe(true); });
    expect(r.picks.length).toBe(r.rebalanceDates.length);
    expect(r.picks[0].tickers).toHaveLength(4);
  });
  it('does not look ahead: changing prices after a date leaves earlier picks unchanged', () => {
    const a = runCombinationWalkForward(input);
    if (!a.ok) throw new Error('walk-forward failed');
    const cut = 600;
    const altered = rows.map((row, t) => (t < cut ? row : { ...row, ...Object.fromEntries(symbols.map((s, i) => [s, 100 + ((t * (i + 3)) % 50)])) }));
    const b = runCombinationWalkForward({ ...input, historicalData: altered as any });
    if (!b.ok) throw new Error('walk-forward failed');
    const cutDate = rows[cut].date as string;
    const before = a.picks.filter(p => p.date <= cutDate);
    expect(before.length).toBeGreaterThan(0);
    expect(b.picks.slice(0, before.length)).toEqual(before);
  });
  it('reports too little history', () => {
    expect(runCombinationWalkForward({ ...input, windowDays: 2000 }).ok).toBe(false);
  });
});

describe('walk-forward references', () => {
  const { symbols, rows } = makeData(12, 800, () => 0.0003, 4);
  const base = {
    universe: symbols, windowDays: 252, muSource: 'historical' as const, riskFreeRate: 0.02, k: 4, minWeight: 0.05, maxWeight: 0.5,
    baseCurrency: 'USD' as const, restarts: 3, randomPortfolios: 5, costs: { commission: 0, spread: 0.001, fx: 0.005 } as any,
  };
  it('drops the benchmark path when its prices are missing', () => {
    const r = runCombinationWalkForward({ ...base, historicalData: rows as any, benchmark: 'MISSING' });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.paths.map(p => p.id)).toEqual(['rule', 'universe', 'random']);
  });
  it('random reference is one real random portfolio (volatility not below the universe)', () => {
    const r = runCombinationWalkForward({ ...base, historicalData: rows as any, benchmark: 'BENCH' });
    if (!r.ok) throw new Error('failed');
    const vol = (id: string) => r.paths.find(p => p.id === id)!.metrics.volatility;
    expect(vol('random')).toBeGreaterThan(vol('universe') * 0.9);
  });
});
