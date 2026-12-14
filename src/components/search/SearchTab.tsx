import { useMemo, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { cn } from '../../lib/cn';
import { useI18n, type MessageKey } from '../../i18n';
import { CHART } from '../../lib/chartTheme';
import { runJob } from '../../worker/client';
import { usePersistentState } from '../../hooks/usePersistentState';
import { DEFAULT_COSTS, type CostModel } from '../../engine/costs';
import { CostSettings } from '../ui/CostSettings';
import { SectionHeader } from '../ui/SectionTitle';
import { UNIVERSES, type UniverseId } from '../../engine/universes';
import type { CombinationResult, MuSource, PathId, WalkForwardResult } from '../../engine/combinations';
import { useUniverseData } from './useUniverseData';

const TRADING_DAYS = 252;
const BENCHMARKS = ['QQQ', 'SPY', 'ACWI', 'ECH'];
const COLORS: Record<PathId, string> = { rule: '#2563eb', universe: '#0891b2', random: '#d97706', benchmark: '#9ca3af' };
const CHART_POINTS = 300;
const axisTick = { fontSize: 10, fontFamily: 'monospace', fill: CHART.axis };
const th = "p-2 text-[10px] font-serif italic border-r border-zinc-200 text-right whitespace-nowrap";
const td = "p-2 border-r border-zinc-200 text-right whitespace-nowrap";
const labelCls = "block text-[10px] uppercase tracking-wider text-zinc-500 font-bold mb-1";

interface Settings {
  universe: UniverseId;
  custom: string;
  customBenchmark: string;
  k: number;
  historyYears: number;
  lookbackYears: number;
  muSource: MuSource;
  minWeight: number;
  maxWeight: number;
}
const DEFAULTS: Settings = { universe: 'nasdaq', custom: '', customBenchmark: 'SPY', k: 7, historyYears: 10, lookbackYears: 3, muSource: 'historical', minWeight: 5, maxWeight: 40 };

export interface UseCombination {
  tickers: string[];
  benchmark: string;
  currency: 'USD' | 'CLP';
}

type Search = Extract<CombinationResult, { ok: true }>;
type Walk = Extract<WalkForwardResult, { ok: true }>;

function downsample<T>(rows: T[]) {
  const stride = Math.max(1, Math.ceil(rows.length / CHART_POINTS));
  const out = rows.filter((_, i) => i % stride === 0);
  if ((rows.length - 1) % stride !== 0) out.push(rows[rows.length - 1]);
  return out;
}

function parseSymbols(text: string) {
  return Array.from(new Set(text.split(/[\s,;]+/).map(s => s.trim().toUpperCase()).filter(Boolean)));
}

function Toggle<T extends string | number>({ value, options, onChange, label, format }: {
  value: T; options: T[]; onChange: (v: T) => void; label: string; format?: (v: T) => string;
}) {
  return (
    <div>
      <span className={labelCls}>{label}</span>
      <div className="flex border border-zinc-300" role="group" aria-label={label}>
        {options.map((o, i) => (
          <button
            key={o}
            aria-pressed={value === o}
            onClick={() => onChange(o)}
            className={cn("flex-1 px-3 py-2 text-[10px] font-bold uppercase transition-colors whitespace-nowrap",
              value === o ? "bg-ink text-paper" : "bg-zinc-50 hover:bg-zinc-200 text-ink", i > 0 && "border-l border-zinc-300")}
          >{format ? format(o) : o}</button>
        ))}
      </div>
    </div>
  );
}

function Notice({ children, tone = 'warn' }: { children: React.ReactNode; tone?: 'warn' | 'info' }) {
  return (
    <div role={tone === 'warn' ? 'alert' : undefined} className={cn("bg-white border px-4 py-3 text-xs border-l-4", tone === 'warn' ? "border-orange-300 border-l-orange-500" : "border-zinc-300 border-l-zinc-500")}>
      {children}
    </div>
  );
}

function ResultCard({ result, benchmarkLabel, onUse }: { result: Search; benchmarkLabel: string; onUse: () => void }) {
  const { t, f } = useI18n();
  const prob = result.deflatedProbability;
  const probText = Number.isFinite(prob) ? f.pct(prob, 0) : '—';
  const tone = !Number.isFinite(prob) ? 'text-zinc-500' : prob >= 0.95 ? 'text-green-600' : prob >= 0.5 ? 'text-orange-600' : 'text-red-600';
  return (
    <div className="flex flex-col gap-4">
      <div>
        <SectionHeader title={t('search.bestTitle')} />
        <div className="bg-white border border-ink overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-ink bg-panel">
                <th className="p-2 text-[10px] font-serif italic border-r border-zinc-200">{t('search.asset')}</th>
                <th className={th}>{t('search.weight')}</th>
              </tr>
            </thead>
            <tbody className="font-mono text-[11px]">
              {result.best.tickers.map((sym, i) => (
                <tr key={sym} className="border-b border-zinc-100">
                  <td className="p-2 border-r border-zinc-200 font-bold">{sym}</td>
                  <td className={td}>{f.pct(result.best.weights[i], 1)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-px bg-zinc-300 border border-ink mt-2 font-mono text-[11px]">
          {[
            [t('search.expectedReturn'), f.pct(result.best.expectedReturn, 1)],
            [t('search.volatility'), f.pct(result.best.volatility, 1)],
            [t('search.sharpeSearch'), f.num(result.best.sharpe, 2)],
            [t('search.sharpeRealized'), f.num(result.realizedSharpe, 2)],
          ].map(([label, value]) => (
            <div key={label} className="bg-white p-3"><div className="text-[9px] uppercase text-zinc-500 mb-1">{label}</div><div className="text-base">{value}</div></div>
          ))}
        </div>
        <button onClick={onUse} className="mt-3 bg-ink text-paper px-4 py-2 text-[11px] font-bold uppercase tracking-wider hover:opacity-80">
          {t('search.use')}
        </button>
        <p className="text-[10px] font-mono text-zinc-500 mt-1">{t('search.useHint', { benchmark: benchmarkLabel })}</p>
      </div>

      <div className="bg-white border border-ink p-4 text-xs flex flex-col gap-2">
        <div className="text-[10px] uppercase tracking-wider text-zinc-500 font-bold">{t('search.dsrTitle')}</div>
        <div className={cn("text-2xl font-mono", tone)}>{probText}</div>
        <p>{t('search.dsrBody', { examined: f.num(result.examined, 0), total: f.num(result.totalCombinations, 0), luck: f.num(result.luckSharpe, 2), sharpe: f.num(result.realizedSharpe, 2) })}</p>
      </div>

      <div>
        <SectionHeader title={t('search.topTitle')} />
        <div className="bg-white border border-ink overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-ink bg-panel">
                <th className="p-2 text-[10px] font-serif italic border-r border-zinc-200">{t('search.combination')}</th>
                <th className={th}>{t('search.sharpeSearch')}</th>
                <th className={th}>{t('search.expectedReturn')}</th>
                <th className={th}>{t('search.volatility')}</th>
              </tr>
            </thead>
            <tbody className="font-mono text-[11px]">
              {result.top.map((c, i) => (
                <tr key={i} className="border-b border-zinc-100">
                  <td className="p-2 border-r border-zinc-200">{c.tickers.join(', ')}</td>
                  <td className={td}>{f.num(c.sharpe, 2)}</td>
                  <td className={td}>{f.pct(c.expectedReturn, 1)}</td>
                  <td className={td}>{f.pct(c.volatility, 1)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function WalkForwardView({ walk, benchmark, k }: { walk: Walk; benchmark: string; k: number }) {
  const { t, f } = useI18n();
  const name = (id: PathId) => (id === 'benchmark' ? t('bt.benchmark', { symbol: benchmark }) : t(`search.path.${id}` as MessageKey));
  const data = useMemo(() => downsample(walk.dates.map((date, i) => ({ date, ...Object.fromEntries(walk.paths.map(p => [p.id, p.values[i]])) }))), [walk]);
  const get = (id: PathId) => walk.paths.find(p => p.id === id)!.metrics;
  const rule = get('rule');
  const beatsUniverse = rule.sharpe > get('universe').sharpe;
  const beatsRandom = rule.sharpe > get('random').sharpe;
  const verdict = beatsUniverse && beatsRandom ? 'beats' : !beatsUniverse && !beatsRandom ? 'loses' : 'mixed';
  const verdictTone = verdict === 'beats' ? 'text-green-600' : verdict === 'loses' ? 'text-red-600' : 'text-orange-600';
  return (
    <div className="flex flex-col gap-4">
      <div>
        <SectionHeader title={t('search.wfTitle', { k })} />
        <p className="text-[11px] font-mono text-zinc-500 mb-2">
          {t('bt.period', { from: walk.dates[0], to: walk.dates[walk.dates.length - 1], n: walk.rebalanceDates.length, years: f.num((walk.dates.length - 1) / TRADING_DAYS, 1) })}
        </p>
        <div className="bg-white border border-ink p-2 sm:p-4">
          <ResponsiveContainer width="100%" height={320}>
            <LineChart data={data} margin={{ top: 10, right: 10, bottom: 0, left: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke={CHART.grid} vertical={false} />
              <XAxis dataKey="date" tick={axisTick} stroke={CHART.axis} minTickGap={40} tickFormatter={(d: string) => `${d.slice(5, 7)}/${d.slice(2, 4)}`} />
              <YAxis domain={['auto', 'auto']} tick={axisTick} stroke={CHART.axis} width={40} tickFormatter={(v: number) => f.num(v, 0)} />
              <Tooltip formatter={(v: number, key: string) => [f.num(v, 1), name(key as PathId)]} contentStyle={{ fontSize: 10, fontFamily: 'monospace' }} />
              <Legend formatter={(key: string) => name(key as PathId)} wrapperStyle={{ fontSize: 10, fontFamily: 'monospace' }} />
              {walk.paths.map(p => (
                <Line key={p.id} dataKey={p.id} stroke={COLORS[p.id]} strokeWidth={p.id === 'rule' ? 2.5 : 1.2} strokeDasharray={p.id === 'benchmark' ? '5 5' : undefined} dot={false} isAnimationActive={false} />
              ))}
            </LineChart>
          </ResponsiveContainer>
        </div>
      </div>

      <div className="bg-white border border-ink overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-ink bg-panel">
              <th className="p-2 text-[10px] font-serif italic border-r border-zinc-200">{t('bt.strategy')}</th>
              <th className={th}>{t('bt.cagr')}</th>
              <th className={th}>{t('bt.vol')}</th>
              <th className={th}>{t('metrics.sharpe')}</th>
              <th className={th}>{t('metrics.maxDrawdown')}</th>
              <th className={th}>{t('bt.final')}</th>
            </tr>
          </thead>
          <tbody className="font-mono text-[11px]">
            {walk.paths.map(p => (
              <tr key={p.id} className={cn("border-b border-zinc-100", p.id === 'rule' && "bg-blue-50")}>
                <td className="p-2 border-r border-zinc-200 font-bold whitespace-nowrap">
                  <span className="inline-block w-2 h-2 mr-2 align-middle" style={{ backgroundColor: COLORS[p.id] }} />{name(p.id)}
                </td>
                <td className={td}>{f.pct(p.metrics.cagr)}</td>
                <td className={td}>{f.pct(p.metrics.volatility)}</td>
                <td className={td}>{f.num(p.metrics.sharpe, 2)}</td>
                <td className={td}>-{f.pct(p.metrics.maxDrawdown, 1)}</td>
                <td className={td}>{f.num(p.metrics.finalValue, 1)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="bg-white border border-ink p-4 text-xs flex flex-col gap-2">
        <div className="text-[10px] uppercase tracking-wider text-zinc-500 font-bold">{t('search.verdictTitle')}</div>
        <p className={cn("font-bold", verdictTone)}>{t(`search.verdict.${verdict}` as MessageKey)}</p>
        <p className="text-zinc-600">{t('search.verdictNote', { turnover: f.pct(walk.annualTurnover, 0) })}</p>
      </div>

      {walk.pickFrequency.length > 0 && (
        <div>
          <SectionHeader title={t('search.pickTitle')} />
          <div className="bg-white border border-ink p-3 flex flex-wrap gap-2 font-mono text-[11px]">
            {walk.pickFrequency.slice(0, 15).map(p => (
              <span key={p.ticker} className="border border-zinc-300 px-2 py-1">{p.ticker} <span className="text-zinc-500">{f.pct(p.share, 0)}</span></span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** Looks for the best k-asset portfolio inside an index and tests whether doing so each quarter would have paid off. */
export function SearchTab({ riskFreeRate, onUse }: { riskFreeRate: number; onUse: (c: UseCombination) => void }) {
  const { t, f } = useI18n();
  const [s, setS] = usePersistentState<Settings>('search:settings', DEFAULTS);
  const [costs, setCosts] = usePersistentState<CostModel>('tradeCosts', DEFAULT_COSTS);
  const { state, load } = useUniverseData();
  const [running, setRunning] = useState<'search' | 'walk' | null>(null);
  const [search, setSearch] = useState<CombinationResult | null>(null);
  const [walk, setWalk] = useState<WalkForwardResult | null>(null);
  const [failed, setFailed] = useState<string[]>([]);
  const [runError, setRunError] = useState<string | null>(null);
  const [ran, setRan] = useState<{ benchmark: string; currency: 'USD' | 'CLP'; k: number } | null>(null);

  const preset = s.universe === 'custom' ? null : UNIVERSES[s.universe];
  const customSymbols = useMemo(() => parseSymbols(s.custom), [s.custom]);
  const universeSymbols = preset ? preset.symbols : customSymbols;
  const benchmark = preset ? preset.benchmark : s.customBenchmark;
  const currency: 'USD' | 'CLP' = preset ? preset.currency : 'USD';
  const busy = state.status === 'loading' || running !== null;
  const invalid = universeSymbols.length < s.k || s.minWeight / 100 * s.k > 1 || s.maxWeight / 100 * s.k < 1 || s.minWeight > s.maxWeight;

  const run = async () => {
    setSearch(null); setWalk(null); setRunError(null); setFailed([]);
    const data = await load(universeSymbols, benchmark, s.historyYears);
    if (!data) return;
    setFailed(data.failedSymbols);
    const universe = data.symbols.filter(sym => sym !== benchmark || universeSymbols.includes(sym));
    const base = {
      historicalData: data.historicalData, universe, windowDays: Math.round(s.lookbackYears * TRADING_DAYS), muSource: s.muSource,
      riskFreeRate, k: s.k, minWeight: s.minWeight / 100, maxWeight: s.maxWeight / 100,
    };
    setRan({ benchmark, currency, k: s.k });
    try {
      setRunning('search');
      setSearch(await runJob('combinationSearch', base));
      setRunning('walk');
      setWalk(await runJob('combinationWalkForward', { ...base, benchmark, costs, baseCurrency: currency }));
    } catch (e) {
      setRunError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(null);
    }
  };

  const reasonText = (r: CombinationResult & { ok: false }) =>
    t(r.reason === 'insufficientData' ? 'search.err.data' : r.reason === 'tooFewAssets' ? 'search.err.assets' : 'search.err.infeasible', { available: r.available ?? 0, k: s.k });

  const field = "bg-white border border-zinc-300 p-1.5 text-xs text-ink focus:outline-none focus:border-ink w-full";
  return (
    <div className="flex flex-col gap-6 sm:gap-8 pb-12">
      <Notice tone="info">{t('search.intro')}</Notice>

      <div className="bg-white border border-ink p-4 flex flex-col gap-4">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label htmlFor="search-universe" className={labelCls}>{t('search.universe')}</label>
            <select id="search-universe" value={s.universe} onChange={e => setS({ ...s, universe: e.target.value as UniverseId })} className={field}>
              <option value="nasdaq">{t('search.universe.nasdaq', { n: UNIVERSES.nasdaq.symbols.length })}</option>
              <option value="ipsa">{t('search.universe.ipsa', { n: UNIVERSES.ipsa.symbols.length })}</option>
              <option value="custom">{t('search.universe.custom')}</option>
            </select>
          </div>
          <div>
            <label htmlFor="search-k" className={labelCls}>{t('search.k')}</label>
            <input id="search-k" type="number" min={2} max={15} value={s.k} onChange={e => setS({ ...s, k: Math.max(2, Math.min(15, Math.round(Number(e.target.value)) || 7)) })} className={field} />
          </div>
          <Toggle label={t('search.muSource')} value={s.muSource} options={['historical', 'arima'] as MuSource[]} onChange={muSource => setS({ ...s, muSource })} format={v => t(`search.mu.${v}` as MessageKey)} />
          <Toggle label={t('search.history')} value={s.historyYears} options={[5, 10]} onChange={historyYears => setS({ ...s, historyYears })} format={v => t('search.years', { n: v })} />
          <Toggle label={t('search.lookback')} value={s.lookbackYears} options={[2, 3, 5]} onChange={lookbackYears => setS({ ...s, lookbackYears })} format={v => t('search.years', { n: v })} />
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label htmlFor="search-min" className={labelCls}>{t('search.minWeight')}</label>
              <input id="search-min" type="number" min={0} max={50} value={s.minWeight} onChange={e => setS({ ...s, minWeight: Number(e.target.value) })} className={field} />
            </div>
            <div>
              <label htmlFor="search-max" className={labelCls}>{t('search.maxWeight')}</label>
              <input id="search-max" type="number" min={5} max={100} value={s.maxWeight} onChange={e => setS({ ...s, maxWeight: Number(e.target.value) })} className={field} />
            </div>
          </div>
        </div>
        {s.universe === 'custom' && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="md:col-span-2">
              <label htmlFor="search-custom" className={labelCls}>{t('search.customList', { n: customSymbols.length })}</label>
              <textarea id="search-custom" rows={3} value={s.custom} onChange={e => setS({ ...s, custom: e.target.value })} placeholder="AAPL, MSFT, NVDA…" className={cn(field, "font-mono")} />
            </div>
            <div>
              <label htmlFor="search-bench" className={labelCls}>{t('search.benchmark')}</label>
              <select id="search-bench" value={s.customBenchmark} onChange={e => setS({ ...s, customBenchmark: e.target.value })} className={field}>
                {BENCHMARKS.map(b => <option key={b} value={b}>{b}</option>)}
              </select>
            </div>
          </div>
        )}
        <CostSettings costs={costs} onChange={setCosts} />
        <div className="flex flex-wrap items-center gap-3">
          <button onClick={run} disabled={busy || invalid} className="bg-ink text-paper px-5 py-2 text-[11px] font-bold uppercase tracking-wider disabled:opacity-40 hover:opacity-80">
            {t('search.run')}
          </button>
          {invalid && <span role="alert" className="text-[10px] font-mono text-orange-600">{t('search.invalid')}</span>}
        </div>
      </div>

      {(busy) && (
        <div role="status" className="flex items-center gap-3 p-4 bg-white border border-ink text-xs font-mono uppercase tracking-widest">
          <Loader2 className="w-4 h-4 animate-spin shrink-0" />
          {state.status === 'loading' ? t('search.loading', { done: state.done, total: state.total }) : running === 'search' ? t('search.searching') : t('search.walking')}
        </div>
      )}
      {state.status === 'error' && <Notice>{t('search.err.load', { message: state.message })}</Notice>}
      {runError && <Notice>{t('search.err.run', { message: runError })}</Notice>}
      {failed.length > 0 && <Notice>{t('search.failed', { n: failed.length, symbols: failed.join(', ') })}</Notice>}

      {search && search.ok === false && <Notice>{reasonText(search)}</Notice>}
      {search && search.ok === true && ran && (
        <ResultCard
          result={search}
          benchmarkLabel={ran.currency === 'CLP' ? 'ECH' : ran.benchmark}
          onUse={() => onUse({ tickers: search.best.tickers, benchmark: ran.currency === 'CLP' ? 'ECH' : ran.benchmark, currency: ran.currency })}
        />
      )}
      {walk && walk.ok === false && <Notice>{t('search.err.walkData', { available: walk.available, needed: walk.needed })}</Notice>}
      {walk && walk.ok === true && ran && <WalkForwardView walk={walk} benchmark={ran.benchmark} k={ran.k} />}

      {(search || walk) && <Notice>{t('search.caveats')}</Notice>}
    </div>
  );
}
