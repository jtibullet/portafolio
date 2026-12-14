import { useId, useMemo, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Area, CartesianGrid, ComposedChart, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { cn } from '../../lib/cn';
import { useI18n, type MessageKey } from '../../i18n';
import { CHART } from '../../lib/chartTheme';
import { usePersistentState } from '../../hooks/usePersistentState';
import { DEFAULT_COSTS, type CostModel } from '../../engine/costs';
import { assetCurrency, brokerFor, DEFAULT_BROKERS } from '../../engine/orders';
import { bollinger, macd, priorMax, priorMin, rsi, sma } from '../../engine/indicators';
import {
  backtestSignal, completedBars, currentSignal, INTERVALS, latestIndicators, MIN_BARS, PERIODS_PER_YEAR, SIGNAL_PARAMS, SIGNAL_STRATEGIES,
  signalPositions, type Interval, type SignalStrategy,
} from '../../engine/signals';
import { positionSize } from '../../engine/sizing';
import { CostSettings } from '../ui/CostSettings';
import { SectionHeader } from '../ui/SectionTitle';
import { Watchlist } from './Watchlist';
import { useBars, useWatchlist, type BarsRequest } from './useBars';

interface Settings {
  symbol: string;
  interval: Interval;
  strategy: SignalStrategy;
  equity: number;
  riskPct: number;
  atrMultiple: number;
  maxPositionPct: number;
}
const DEFAULTS: Settings = { symbol: 'AAPL', interval: '1d', strategy: 'smaCross', equity: 10000, riskPct: 1, atrMultiple: 2, maxPositionPct: 25 };

/** Candles drawn on the price chart (the rules always run on the full history) */
const DISPLAY_BARS = 250;
const EQUITY_POINTS = 300;
const axisTick = { fontSize: 10, fontFamily: 'monospace', fill: CHART.axis };
const tooltipStyle = { fontSize: 10, fontFamily: 'monospace' };
const th = "p-2 text-[10px] font-serif italic border-r border-zinc-200 text-right whitespace-nowrap";
const td = "p-2 border-r border-zinc-200 text-right whitespace-nowrap";
const labelClass = "block text-[10px] uppercase tracking-wider text-zinc-500 font-bold mb-1";
const inputClass = "w-full bg-white border border-zinc-300 p-2 text-xs text-ink focus:outline-none focus:border-ink";

const timeLabel = (iso: string, interval: Interval) => (interval === '1d' ? iso.slice(0, 10) : `${iso.slice(5, 10)} ${iso.slice(11, 16)}`);
const orNull = (v: number | null | undefined) => (v == null ? undefined : v);

function NumberField({ label, value, onChange, step = 'any' }: { label: string; value: number; onChange: (v: number) => void; step?: string }) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className={labelClass}>{label}</label>
      <input id={id} type="number" inputMode="decimal" min="0" step={step} value={value} onChange={e => onChange(Number(e.target.value))} className={inputClass} />
    </div>
  );
}

export function TradingTab({ quickSymbols }: { quickSymbols: string[] }) {
  const { t, f } = useI18n();
  const [settings, setSettings] = usePersistentState<Settings>('trading:settings', DEFAULTS);
  const [costs, setCosts] = usePersistentState<CostModel>('tradeCosts', DEFAULT_COSTS);
  const [draftSymbol, setDraftSymbol] = useState(settings.symbol);
  const [request, setRequest] = useState<BarsRequest | null>({ symbol: settings.symbol, interval: settings.interval });
  const { bars, loading, failed } = useBars(request);
  const watchlist = useWatchlist();
  const symbolId = useId();
  const set = (patch: Partial<Settings>) => setSettings(s => ({ ...DEFAULTS, ...s, ...patch }));
  const s = { ...DEFAULTS, ...settings };

  const load = (symbol: string, interval: Interval = s.interval) => {
    const clean = symbol.trim().toUpperCase();
    if (!clean) return;
    setDraftSymbol(clean);
    set({ symbol: clean, interval });
    setRequest(prev => ({ symbol: clean, interval, nonce: (prev?.nonce ?? 0) + 1 }));
  };

  const loadedSymbol = request?.symbol ?? s.symbol;
  const loadedInterval = request?.interval ?? s.interval;
  const complete = useMemo(() => (bars ? completedBars(bars, loadedInterval) : []), [bars, loadedInterval]);
  const enough = complete.length >= MIN_BARS;

  const analysis = useMemo(() => {
    if (!enough) return null;
    const opts = { costs, periodsPerYear: PERIODS_PER_YEAR[loadedInterval], riskFreeRate: 0 };
    return SIGNAL_STRATEGIES.map(strategy => ({
      strategy,
      backtest: backtestSignal(complete, strategy, opts)!,
      now: currentSignal(complete, strategy)!,
    }));
  }, [complete, enough, costs, loadedInterval]);

  const selected = analysis?.find(a => a.strategy === s.strategy) ?? analysis?.[0] ?? null;
  const ruleName = (k: SignalStrategy) => t(`trading.rule.${k}` as MessageKey);
  const currency = assetCurrency(loadedSymbol);

  const chart = useMemo(() => {
    if (!selected) return null;
    const closes = complete.map(b => b.close);
    const P = SIGNAL_PARAMS;
    const pos = signalPositions(complete, selected.strategy);
    const extra: Record<string, (number | null)[]> = {};
    if (selected.strategy === 'smaCross') { extra.fast = sma(closes, P.smaFast); extra.slow = sma(closes, P.smaSlow); }
    if (selected.strategy === 'bollinger') { const b = bollinger(closes, P.bbPeriod, P.bbK); extra.upper = b.upper; extra.middle = b.middle; extra.lower = b.lower; }
    if (selected.strategy === 'breakout') { extra.high = priorMax(complete.map(b => b.high), P.breakoutEntry); extra.low = priorMin(complete.map(b => b.low), P.breakoutExit); }
    const r = rsi(closes, P.rsiPeriod);
    const m = macd(closes, P.macdFast, P.macdSlow, P.macdSignal);
    const from = Math.max(0, complete.length - DISPLAY_BARS);
    const price = complete.slice(from).map((b, k) => {
      const i = from + k;
      const row: Record<string, number | string | undefined> = { label: timeLabel(b.time, loadedInterval), close: b.close, long: pos[i], rsi: orNull(r[i]), hist: orNull(m.histogram[i]), macd: orNull(m.macd[i]), signal: orNull(m.signal[i]) };
      for (const [key, series] of Object.entries(extra)) row[key] = orNull(series[i]);
      return row;
    });
    const stride = Math.max(1, Math.ceil(selected.backtest.equity.length / EQUITY_POINTS));
    const equity = selected.backtest.equity
      .map((v, i) => ({ label: timeLabel(complete[i].time, loadedInterval), rule: v, hold: selected.backtest.buyHold[i] }))
      .filter((_, i, all) => i % stride === 0 || i === all.length - 1);
    return { price, equity };
  }, [selected, complete, loadedInterval]);

  const indicators = useMemo(() => (enough ? latestIndicators(complete) : null), [complete, enough]);
  const lastClose = complete.length ? complete[complete.length - 1].close : null;
  const fractional = DEFAULT_BROKERS[brokerFor(loadedSymbol)].fractional;
  const sizing = useMemo(() => (lastClose != null && indicators?.atr != null
    ? positionSize({ equity: s.equity, riskPct: s.riskPct / 100, entry: lastClose, atr: indicators.atr, atrMultiple: s.atrMultiple, maxPositionPct: s.maxPositionPct / 100, fractional })
    : null), [lastClose, indicators, s.equity, s.riskPct, s.atrMultiple, s.maxPositionPct, fractional]);

  const toggle = (active: boolean, i: number) => cn(
    "flex-1 px-3 py-2 text-[10px] font-bold uppercase transition-colors whitespace-nowrap",
    active ? "bg-ink text-paper" : "bg-zinc-50 hover:bg-zinc-200 text-ink",
    i > 0 && "border-l border-zinc-300",
  );

  return (
    <div className="flex flex-col gap-6 sm:gap-8">
      <section className="bg-white border border-ink p-4 flex flex-col gap-4">
        <SectionHeader title={t('trading.title')} />
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <form className="flex flex-col gap-2" onSubmit={e => { e.preventDefault(); load(draftSymbol); }}>
            <label htmlFor={symbolId} className={labelClass}>{t('trading.symbol')}</label>
            <div className="flex gap-2">
              <input id={symbolId} value={draftSymbol} onChange={e => setDraftSymbol(e.target.value.toUpperCase())} maxLength={20} autoCapitalize="characters" className={inputClass} />
              <button type="submit" className="bg-ink text-paper px-3 text-[10px] font-mono uppercase font-bold hover:bg-zinc-800">{t('trading.load')}</button>
            </div>
            {quickSymbols.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {quickSymbols.slice(0, 12).map(sym => (
                  <button key={sym} type="button" onClick={() => load(sym)} className="px-2 py-0.5 text-[10px] font-mono border border-zinc-300 hover:bg-zinc-100">{sym}</button>
                ))}
              </div>
            )}
          </form>
          <div>
            <span className={labelClass}>{t('trading.interval')}</span>
            <div className="flex border border-zinc-300" role="group" aria-label={t('trading.interval')}>
              {INTERVALS.map((iv, i) => (
                <button key={iv} aria-pressed={s.interval === iv} onClick={() => load(draftSymbol || s.symbol, iv)} className={toggle(s.interval === iv, i)}>
                  {t(`trading.interval.${iv}` as MessageKey)}
                </button>
              ))}
            </div>
            <p className="mt-1 text-[10px] text-zinc-500">{t('trading.intervalHint')}</p>
          </div>
          <CostSettings costs={costs} onChange={setCosts} />
        </div>
      </section>

      {loading && (
        <div role="status" className="flex items-center gap-3 p-4 bg-white border border-ink text-xs font-mono uppercase tracking-widest">
          <Loader2 className="w-4 h-4 animate-spin shrink-0" />{t('trading.loading', { symbol: request?.symbol ?? '' })}
        </div>
      )}
      {failed && !loading && <div role="alert" className="border border-red-300 border-l-4 border-l-red-600 bg-white text-red-700 text-xs p-3">{t('trading.error', { symbol: request?.symbol ?? '' })}</div>}
      {!request && !loading && <p className="text-sm text-zinc-500">{t('trading.empty')}</p>}
      {bars && !enough && !loading && <div role="alert" className="border border-amber-400 bg-white text-xs p-3">{t('trading.notEnough', { count: complete.length, min: MIN_BARS })}</div>}

      {analysis && selected && chart && (
        <>
          <section className="bg-white border border-ink p-4 flex flex-col gap-3">
            <SectionHeader title={t('trading.rulesTitle', { symbol: loadedSymbol })} />
            <div className="overflow-x-auto border border-zinc-200">
              <table className="w-full text-xs font-mono">
                <thead>
                  <tr className="border-b border-zinc-300 bg-zinc-50">
                    <th className={cn(th, "text-left")}>{t('trading.col.rule')}</th>
                    <th className={th}>{t('trading.col.state')}</th>
                    <th className={th}>{t('trading.col.return')}</th>
                    <th className={th}>{t('trading.col.cagr')}</th>
                    <th className={th}>{t('trading.col.sharpe')}</th>
                    <th className={th}>{t('trading.col.drawdown')}</th>
                    <th className={th}>{t('trading.col.trades')}</th>
                    <th className={th}>{t('trading.col.win')}</th>
                    <th className={th}>{t('trading.col.exposure')}</th>
                  </tr>
                </thead>
                <tbody>
                  {analysis.map(({ strategy, backtest, now }) => (
                    <tr key={strategy} className={cn("border-b border-zinc-200", strategy === selected.strategy && "bg-zinc-100")}>
                      <td className={cn(td, "text-left")}>
                        <button aria-pressed={strategy === selected.strategy} onClick={() => set({ strategy })} title={t(`trading.rule.${strategy}.desc` as MessageKey)} className="font-bold underline decoration-dotted text-left">
                          {ruleName(strategy)}
                        </button>
                      </td>
                      <td className={td}>
                        <span className={now.state === 'long' ? "text-green-700 font-bold" : "text-zinc-500"}>{t(`trading.state.${now.state}` as MessageKey)}</span>
                        {now.since && <div className="text-[9px] text-zinc-400">{t('trading.since', { date: timeLabel(now.since, loadedInterval) })}</div>}
                      </td>
                      <td className={td}>{f.signedPct(backtest.strategy.totalReturn, 1)}</td>
                      <td className={td}>{backtest.years >= 1 ? f.signedPct(backtest.strategy.cagr, 1) : '—'}</td>
                      <td className={td}>{f.num(backtest.strategy.sharpe, 2)}</td>
                      <td className={td}>{f.pct(-backtest.strategy.maxDrawdown, 1)}</td>
                      <td className={td}>{backtest.strategy.trades}</td>
                      <td className={td}>{backtest.strategy.winRate == null ? '—' : f.pct(backtest.strategy.winRate, 0)}</td>
                      <td className={td}>{f.pct(backtest.strategy.exposure, 0)}</td>
                    </tr>
                  ))}
                  <tr className="bg-zinc-50">
                    <td className={cn(td, "text-left font-bold")}>{t('trading.buyHold')}</td>
                    <td className={td}>—</td>
                    <td className={td}>{f.signedPct(selected.backtest.benchmark.totalReturn, 1)}</td>
                    <td className={td}>{selected.backtest.years >= 1 ? f.signedPct(selected.backtest.benchmark.cagr, 1) : '—'}</td>
                    <td className={td}>{f.num(selected.backtest.benchmark.sharpe, 2)}</td>
                    <td className={td}>{f.pct(-selected.backtest.benchmark.maxDrawdown, 1)}</td>
                    <td className={td}>1</td>
                    <td className={td}>—</td>
                    <td className={td}>100%</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p className="text-[10px] text-zinc-500">{t(`trading.rule.${selected.strategy}.desc` as MessageKey)} {t('trading.note')}{selected.backtest.years < 1 ? ` ${t('trading.shortSample', { years: f.num(selected.backtest.years, 2) })}` : ''}</p>
          </section>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 sm:gap-8">
            <section className="bg-white border border-ink p-4 min-w-0">
              <SectionHeader title={t('trading.chartPrice', { rule: ruleName(selected.strategy) })} />
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={chart.price} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                    <CartesianGrid stroke={CHART.grid} vertical={false} />
                    <XAxis dataKey="label" tick={axisTick} minTickGap={40} interval="preserveStartEnd" />
                    <YAxis yAxisId="p" domain={['auto', 'auto']} tick={axisTick} width={52} tickFormatter={(v: number) => f.num(v, 0)} />
                    <YAxis yAxisId="pos" domain={[0, 1]} hide />
                    <Tooltip contentStyle={tooltipStyle} formatter={(v: number, key: string) => [key === 'long' ? (v ? t('trading.state.long') : t('trading.state.flat')) : f.num(v, 2), key === 'close' ? t('trading.series.close') : key === 'long' ? t('trading.invested') : key]} />
                    <Area yAxisId="pos" dataKey="long" type="stepAfter" stroke="none" fill="#16a34a" fillOpacity={0.12} isAnimationActive={false} />
                    <Line yAxisId="p" dataKey="close" stroke={CHART.ink} dot={false} strokeWidth={1.5} isAnimationActive={false} />
                    {selected.strategy === 'smaCross' && <Line yAxisId="p" dataKey="fast" stroke="#2563eb" dot={false} strokeWidth={1} isAnimationActive={false} />}
                    {selected.strategy === 'smaCross' && <Line yAxisId="p" dataKey="slow" stroke="#d97706" dot={false} strokeWidth={1} isAnimationActive={false} />}
                    {selected.strategy === 'bollinger' && ['upper', 'middle', 'lower'].map(k => <Line key={k} yAxisId="p" dataKey={k} stroke="#9333ea" strokeDasharray={k === 'middle' ? '4 3' : undefined} dot={false} strokeWidth={1} isAnimationActive={false} />)}
                    {selected.strategy === 'breakout' && ['high', 'low'].map(k => <Line key={k} yAxisId="p" dataKey={k} stroke="#9333ea" dot={false} strokeWidth={1} isAnimationActive={false} />)}
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
              {(selected.strategy === 'rsi' || selected.strategy === 'macd') && (
                <div className="h-28 mt-2">
                  <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart data={chart.price} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                      <CartesianGrid stroke={CHART.grid} vertical={false} />
                      <XAxis dataKey="label" hide />
                      {selected.strategy === 'rsi'
                        ? <YAxis domain={[0, 100]} ticks={[30, 50, 70]} tick={axisTick} width={52} />
                        : <YAxis tick={axisTick} width={52} tickFormatter={(v: number) => f.num(v, 2)} />}
                      <Tooltip contentStyle={tooltipStyle} formatter={(v: number, key: string) => [f.num(v, 2), key]} />
                      {selected.strategy === 'rsi' && <ReferenceLine y={30} stroke={CHART.muted} strokeDasharray="3 3" />}
                      {selected.strategy === 'rsi' && <ReferenceLine y={50} stroke={CHART.muted} strokeDasharray="3 3" />}
                      {selected.strategy === 'rsi' && <Line dataKey="rsi" stroke="#2563eb" dot={false} strokeWidth={1.2} isAnimationActive={false} />}
                      {selected.strategy === 'macd' && <Area dataKey="hist" stroke="none" fill="#9ca3af" fillOpacity={0.5} isAnimationActive={false} />}
                      {selected.strategy === 'macd' && <Line dataKey="macd" stroke="#2563eb" dot={false} strokeWidth={1.2} isAnimationActive={false} />}
                      {selected.strategy === 'macd' && <Line dataKey="signal" stroke="#d97706" dot={false} strokeWidth={1.2} isAnimationActive={false} />}
                    </ComposedChart>
                  </ResponsiveContainer>
                </div>
              )}
            </section>

            <section className="bg-white border border-ink p-4 min-w-0">
              <SectionHeader title={t('trading.chartEquity', { rule: ruleName(selected.strategy) })} />
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={chart.equity} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                    <CartesianGrid stroke={CHART.grid} vertical={false} />
                    <XAxis dataKey="label" tick={axisTick} minTickGap={40} />
                    <YAxis domain={['auto', 'auto']} tick={axisTick} width={52} tickFormatter={(v: number) => f.num(v, 0)} />
                    <Tooltip contentStyle={tooltipStyle} formatter={(v: number, key: string) => [f.num(v, 1), key === 'rule' ? t('trading.series.rule') : t('trading.series.hold')]} />
                    <Line dataKey="rule" stroke="#2563eb" dot={false} strokeWidth={1.5} isAnimationActive={false} />
                    <Line dataKey="hold" stroke={CHART.muted} dot={false} strokeWidth={1.2} isAnimationActive={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </section>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 sm:gap-8">
            <section className="bg-white border border-ink p-4 flex flex-col gap-3">
              <SectionHeader title={t('trading.sizing.title')} />
              <div className="grid grid-cols-2 gap-3">
                <NumberField label={t('trading.sizing.equity', { currency })} value={s.equity} onChange={v => set({ equity: v })} />
                <NumberField label={t('trading.sizing.risk')} value={s.riskPct} onChange={v => set({ riskPct: v })} step="0.1" />
                <NumberField label={t('trading.sizing.atr')} value={s.atrMultiple} onChange={v => set({ atrMultiple: v })} step="0.5" />
                <NumberField label={t('trading.sizing.maxPos')} value={s.maxPositionPct} onChange={v => set({ maxPositionPct: v })} step="5" />
              </div>
              {sizing?.status === 'invalid' && <p role="alert" className="text-xs text-red-600">{t('trading.sizing.invalid')}</p>}
              {sizing?.status === 'tooSmall' && <p role="alert" className="text-xs text-amber-700">{t('trading.sizing.tooSmall')}</p>}
              {sizing && sizing.status !== 'invalid' && lastClose != null && indicators?.atr != null && (
                <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs font-mono border border-zinc-200 p-3 bg-zinc-50">
                  <dt className="text-zinc-500">{t('trading.sizing.entry')}</dt><dd className="text-right">{f.money(lastClose, currency, 2)}</dd>
                  <dt className="text-zinc-500">{t('trading.sizing.atrValue')}</dt><dd className="text-right">{f.money(indicators.atr, currency, 2)}</dd>
                  <dt className="text-zinc-500">{t('trading.sizing.stop')}</dt><dd className="text-right">{f.money(sizing.stopPrice, currency, 2)}</dd>
                  <dt className="text-zinc-500">{t('trading.sizing.shares')}</dt><dd className="text-right font-bold">{f.num(sizing.shares, fractional ? 4 : 0)}</dd>
                  <dt className="text-zinc-500">{t('trading.sizing.value')}</dt><dd className="text-right">{f.money(sizing.positionValue, currency, 2)}</dd>
                  <dt className="text-zinc-500">{t('trading.sizing.loss')}</dt><dd className="text-right">{f.money(sizing.riskAmount, currency, 2)}</dd>
                </dl>
              )}
              {sizing?.capped && sizing.status === 'ok' && <p className="text-[10px] text-amber-700">{t('trading.sizing.capped')}</p>}
              <p className="text-[10px] text-zinc-500">{fractional ? t('trading.sizing.fractional') : t('trading.sizing.whole')}</p>
            </section>

            <Watchlist list={watchlist} symbol={loadedSymbol} strategy={selected.strategy} interval={loadedInterval} />
          </div>
        </>
      )}

      {!analysis && <Watchlist list={watchlist} symbol={loadedSymbol} strategy={s.strategy} interval={loadedInterval} />}
    </div>
  );
}
