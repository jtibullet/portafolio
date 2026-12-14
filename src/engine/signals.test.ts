import { describe, expect, it } from 'vitest';
import { atr, bollinger, ema, macd, priorMax, priorMin, rsi, sma, type Bar } from './indicators';
import { backtestPositions, backtestSignal, completedBars, currentSignal, signalPositions, SIGNAL_STRATEGIES, type SignalBacktestOptions } from './signals';
import { positionSize } from './sizing';

const OPTS: SignalBacktestOptions = { costs: { commission: 0, spread: 0, fx: 0 }, periodsPerYear: 252, riskFreeRate: 0 };

function bars(closes: number[], spread = 1): Bar[] {
  return closes.map((c, i) => ({ time: new Date(Date.UTC(2024, 0, 1 + i)).toISOString(), open: c, high: c + spread, low: c - spread, close: c }));
}
/** Deterministic wavy series with a slow trend */
function wave(n: number, trend = 0.05) {
  return Array.from({ length: n }, (_, i) => 100 + trend * i + 8 * Math.sin(i / 7) + 3 * Math.sin(i / 2.3));
}

describe('indicators', () => {
  it('sma averages the window and is null until it fills', () => {
    expect(sma([1, 2, 3, 4, 5], 3)).toEqual([null, null, 2, 3, 4]);
  });
  it('ema seeds with the simple average then smooths with 2/(n+1)', () => {
    const e = ema([1, 2, 3, 4], 3);
    expect(e).toEqual([null, null, 2, 3]); // alpha 0.5: 0.5*4 + 0.5*2
  });
  it('rsi matches an independent calculation (Wilder, 14)', () => {
    const c = [44, 44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.1, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28];
    expect(rsi(c, 14)[14]).toBeCloseTo(72.4409, 3);
  });
  it('rsi is 100 on a pure rise, 0 on a pure fall and 50 on a flat line', () => {
    const up = Array.from({ length: 30 }, (_, i) => 100 + i);
    expect(rsi(up)[29]).toBe(100);
    expect(rsi(up.map(x => 200 - x))[29]).toBe(0);
    expect(rsi(new Array(30).fill(10))[29]).toBe(50);
  });
  it('macd of a constant series is zero and the histogram is signal-aligned', () => {
    const m = macd(new Array(60).fill(5));
    expect(m.macd[59]).toBeCloseTo(0, 12);
    expect(m.histogram[59]).toBeCloseTo(0, 12);
    expect(m.macd[24]).toBeNull();
    expect(m.macd[25]).not.toBeNull();
    expect(m.signal[32]).toBeNull();
    expect(m.signal[33]).not.toBeNull();
  });
  it('bollinger uses the population standard deviation', () => {
    const b = bollinger([1, 2, 3], 3, 2);
    expect(b.middle[2]).toBe(2);
    expect(b.upper[2]).toBeCloseTo(2 + 2 * Math.sqrt(2 / 3), 12);
    expect(b.lower[2]).toBeCloseTo(2 - 2 * Math.sqrt(2 / 3), 12);
  });
  it('atr equals the range when every bar has the same range and no gaps', () => {
    const a = atr(bars(new Array(30).fill(50), 1.5), 14); // range = 3
    expect(a[14]).toBeCloseTo(3, 12);
    expect(a[29]).toBeCloseTo(3, 12);
    expect(a[13]).toBeNull();
  });
  it('atr counts gaps through the true range', () => {
    const b = bars(new Array(20).fill(50), 0.5);
    b[10] = { ...b[10], open: 60, high: 60.5, low: 59.5, close: 60 }; // gap of 10 from the prior close
    expect(atr(b, 5)[10]!).toBeGreaterThan(2);
  });
  it('priorMax/priorMin exclude the current bar', () => {
    expect(priorMax([1, 5, 2, 3], 2)).toEqual([null, null, 5, 5]);
    expect(priorMin([4, 1, 2, 3], 2)).toEqual([null, null, 1, 1]);
  });
});

describe('signals', () => {
  const b = bars(wave(400));
  it('only asks for 0 or 1 and stays flat before its indicators warm up', () => {
    for (const s of SIGNAL_STRATEGIES) {
      const pos = signalPositions(b, s);
      expect(pos).toHaveLength(b.length);
      expect(pos.every(p => p === 0 || p === 1)).toBe(true);
    }
    expect(signalPositions(b, 'smaCross').slice(0, 199).every(p => p === 0)).toBe(true);
  });
  it('never looks ahead: positions on a prefix equal the same prefix of the full series', () => {
    for (const s of SIGNAL_STRATEGIES) {
      const full = signalPositions(b, s);
      const cut = signalPositions(b.slice(0, 300), s);
      expect(cut).toEqual(full.slice(0, 300));
    }
  });
  it('smaCross is long in a steady uptrend', () => {
    const up = bars(Array.from({ length: 300 }, (_, i) => 100 + i));
    expect(signalPositions(up, 'smaCross')[299]).toBe(1);
  });
  it('breakout buys a break above the 20-bar high and sells below the 10-bar low', () => {
    const c = [...new Array(30).fill(100), 110, 111, 112, ...new Array(12).fill(90)];
    const pos = signalPositions(bars(c, 0.5), 'breakout');
    expect(pos[30]).toBe(1);
    expect(pos[c.length - 1]).toBe(0);
  });
  it('rsi buys an oversold dip and exits once RSI recovers above 50', () => {
    const c = [...Array.from({ length: 30 }, (_, i) => 100 + (i % 2)), ...Array.from({ length: 12 }, (_, i) => 100 - 3 * (i + 1)), ...Array.from({ length: 20 }, (_, i) => 64 + 4 * i)];
    const pos = signalPositions(bars(c), 'rsi');
    expect(pos.slice(30, 45).includes(1)).toBe(true);
    expect(pos[pos.length - 1]).toBe(0);
  });
  it('currentSignal reports the state, when it began and the last close', () => {
    const c = [...new Array(30).fill(100), 110, 111, 112, ...new Array(3).fill(112)];
    const padded = bars([...new Array(200).fill(100), ...c]);
    const s = currentSignal(padded, 'breakout')!;
    expect(s.state).toBe('long');
    expect(s.since).toBe(padded[230].time);
    expect(s.close).toBe(112);
    expect(currentSignal(bars([1, 2, 3]), 'rsi')).toBeNull();
  });
  it('completedBars drops the bar still forming', () => {
    const t0 = Date.UTC(2024, 0, 1, 10);
    const x: Bar[] = [0, 1, 2].map(i => ({ time: new Date(t0 + i * 3_600_000).toISOString(), open: 1, high: 1, low: 1, close: 1 }));
    expect(completedBars(x, '1h', t0 + 2.5 * 3_600_000)).toHaveLength(2);
    expect(completedBars(x, '1h', t0 + 3 * 3_600_000)).toHaveLength(3);
  });
});

describe('backtestPositions', () => {
  const b = bars(wave(300));
  it('always invested with no costs is the same as buy and hold', () => {
    const r = backtestPositions(b, new Array(b.length).fill(1), OPTS);
    // position of bar t-1 earns bar t, so holding from the first bar matches buy and hold
    expect(r.equity[r.equity.length - 1]).toBeCloseTo(r.buyHold[r.buyHold.length - 1], 6);
    expect(r.strategy.exposure).toBeCloseTo(1, 12);
    expect(r.years).toBeCloseTo(299 / 252, 12);
  });
  it('never invested stays at 100 with no trades', () => {
    const r = backtestPositions(b, new Array(b.length).fill(0), OPTS);
    expect(r.equity.every(v => v === 100)).toBe(true);
    expect(r.strategy.trades).toBe(0);
    expect(r.strategy.winRate).toBeNull();
  });
  it('charges costs per position change', () => {
    const flat = bars(new Array(10).fill(100));
    const pos: (0 | 1)[] = [0, 1, 1, 0, 0, 0, 0, 0, 0, 0];
    const r = backtestPositions(flat, pos, { ...OPTS, costs: { commission: 0.01, spread: 0, fx: 0 } });
    expect(r.equity[9]).toBeCloseTo(100 * 0.99 * 0.99, 8); // one buy and one sell on a flat price
    expect(r.strategy.trades).toBe(1);
    expect(r.strategy.winRate).toBe(0);
  });
  it('counts a winning round trip', () => {
    const c = [100, 100, 110, 120, 120, 120];
    const r = backtestPositions(bars(c), [0, 1, 1, 0, 0, 0], OPTS);
    expect(r.strategy.winRate).toBe(1);
    expect(r.equity[5]).toBeCloseTo(100 * (120 / 100), 8);
  });
  it('backtestSignal needs enough history', () => {
    expect(backtestSignal(bars(wave(100)), 'macd', OPTS)).toBeNull();
    const r = backtestSignal(bars(wave(500)), 'macd', OPTS)!;
    expect(r.equity).toHaveLength(500);
    expect(Number.isFinite(r.strategy.sharpe)).toBe(true);
    expect(r.strategy.maxDrawdown).toBeGreaterThanOrEqual(0);
  });
});

describe('positionSize', () => {
  const base = { equity: 10000, riskPct: 0.01, entry: 100, atr: 2, atrMultiple: 2, maxPositionPct: 0.5, fractional: false };
  it('risks the chosen share of the account between entry and stop', () => {
    const r = positionSize(base); // stop 96, risk/share 4, budget 100 -> 25 shares
    expect(r.stopPrice).toBe(96);
    expect(r.shares).toBe(25);
    expect(r.riskAmount).toBe(100);
    expect(r.positionValue).toBe(2500);
    expect(r.capped).toBe(false);
  });
  it('caps the position at the account limit', () => {
    const r = positionSize({ ...base, maxPositionPct: 0.1 });
    expect(r.shares).toBe(10);
    expect(r.capped).toBe(true);
    expect(r.riskAmount).toBe(40);
  });
  it('rounds down to whole shares or to 4 decimals when fractional', () => {
    expect(positionSize({ ...base, atr: 3 }).shares).toBe(16); // 100 / 6 = 16.67
    expect(positionSize({ ...base, atr: 3, fractional: true }).shares).toBe(16.6666);
  });
  it('reports a position too small and invalid inputs', () => {
    expect(positionSize({ ...base, entry: 50000, maxPositionPct: 0.9 }).status).toBe('tooSmall');
    expect(positionSize({ ...base, atr: 0 }).status).toBe('invalid');
    expect(positionSize({ ...base, equity: NaN }).status).toBe('invalid');
  });
});
