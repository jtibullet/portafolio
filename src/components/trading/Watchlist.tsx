import { useState } from 'react';
import { Loader2, Trash2 } from 'lucide-react';
import { cn } from '../../lib/cn';
import { useI18n, type MessageKey } from '../../i18n';
import { assetCurrency } from '../../engine/orders';
import { SectionHeader } from '../ui/SectionTitle';
import type { useWatchlist } from './useBars';

export function Watchlist({ list, symbol, strategy, interval }: {
  list: ReturnType<typeof useWatchlist>;
  symbol: string;
  strategy: string;
  interval: string;
}) {
  const { t, f } = useI18n();
  const [test, setTest] = useState<'sent' | 'skipped' | 'failed' | null>(null);
  const btn = "border border-ink px-3 py-2 text-[10px] font-mono uppercase font-bold hover:bg-zinc-100 disabled:opacity-50 transition-colors";

  return (
    <section className="bg-white border border-ink p-4 flex flex-col gap-3">
      <SectionHeader title={t('trading.watch.title')} />
      <div className="flex flex-wrap gap-2">
        <button className={cn(btn, "bg-ink text-paper hover:bg-zinc-800")} disabled={list.busy || !symbol} onClick={() => list.add(symbol, strategy, interval)}>
          {t('trading.watch.add')}
        </button>
        <button className={btn} disabled={list.busy || list.items.length === 0} onClick={() => list.checkNow()}>
          {list.busy ? <Loader2 size={12} className="inline animate-spin mr-1" /> : null}
          {list.busy ? t('trading.watch.checking') : t('trading.watch.checkNow')}
        </button>
        <button className={btn} disabled={list.busy} onClick={async () => setTest(await list.testEmail())}>{t('trading.watch.testEmail')}</button>
      </div>
      {test && <p role="status" className="text-xs">{t(`trading.watch.test.${test}` as MessageKey)}</p>}
      {list.error && <p role="alert" className="text-xs text-red-600">{list.error === 'duplicate' ? t('trading.watch.duplicate') : list.error === 'unavailable' ? t('trading.watch.unavailable') : t('trading.watch.error')}</p>}

      {list.items.length === 0 ? (
        <p className="text-xs text-zinc-500">{t('trading.watch.empty')}</p>
      ) : (
        <ul className="divide-y divide-zinc-200 border border-zinc-200">
          {list.items.map(item => (
            <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 p-2 text-xs">
              <div className="flex flex-col">
                <span className="font-mono font-bold">{item.symbol} · {t(`trading.rule.${item.strategy}` as MessageKey)} · {t(`trading.interval.${item.interval}` as MessageKey)}</span>
                <span className="text-[10px] text-zinc-500 font-mono">
                  {item.lastCheck ? t('trading.watch.last', { when: f.dateTime(item.lastCheck) }) : t('trading.watch.never')}
                  {item.lastPrice != null && ` · ${t('trading.watch.lastPrice', { price: f.money(item.lastPrice, assetCurrency(item.symbol), 2) })}`}
                </span>
              </div>
              <div className="flex items-center gap-2">
                {item.lastState && (
                  <span className={cn("px-2 py-0.5 text-[10px] font-mono uppercase font-bold border", item.lastState === 'long' ? "border-green-600 text-green-700" : "border-zinc-400 text-zinc-500")}>
                    {t(`trading.state.${item.lastState}` as MessageKey)}
                  </span>
                )}
                <button aria-label={t('trading.watch.remove', { symbol: item.symbol })} title={t('trading.watch.remove', { symbol: item.symbol })} disabled={list.busy} onClick={() => list.remove(item.id)} className="p-1.5 border border-zinc-300 hover:bg-zinc-100 disabled:opacity-50">
                  <Trash2 size={12} />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className="text-[10px] text-zinc-500">{list.emailConfigured ? t('trading.watch.emailOn') : t('trading.watch.emailOff')}</p>
      <p className="text-[10px] text-zinc-500">{t('trading.watch.every', { min: list.checkEveryMinutes })}</p>
    </section>
  );
}
