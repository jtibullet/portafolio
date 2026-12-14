import { completedBars, currentSignal, latestIndicators, type Interval, type SignalStrategy } from "../src/engine/signals";
import type { Bar } from "../src/engine/indicators";
import type { SendResult } from "./email";
import type { WatchItem } from "./watchlist";

const STRATEGY_NAMES: Record<SignalStrategy, string> = {
  rsi: "RSI", macd: "MACD", bollinger: "Bandas de Bollinger", smaCross: "Cruce de medias 50/200", breakout: "Ruptura de canal",
};

/** Stop distance suggested in the message, in ATRs (same default as the position sizer). */
const STOP_ATR_MULTIPLE = 2;

export function buildAlertEmail(item: WatchItem, state: "long" | "flat", close: number, bars: Bar[]) {
  const ind = latestIndicators(bars);
  const buy = state === "long";
  const lines = [
    `${item.symbol} · ${STRATEGY_NAMES[item.strategy]} · velas de ${item.interval}`,
    buy ? "La regla pasó a COMPRA (posición larga)." : "La regla pasó a SALIDA (sin posición).",
    `Último cierre: ${close.toFixed(2)}`,
  ];
  if (ind.rsi != null) lines.push(`RSI(14): ${ind.rsi.toFixed(1)}`);
  if (buy && ind.atr != null) lines.push(`ATR(14): ${ind.atr.toFixed(2)} · stop sugerido (${STOP_ATR_MULTIPLE} ATR): ${Math.max(close - STOP_ATR_MULTIPLE * ind.atr, 0).toFixed(2)}`);
  lines.push("", "Señal automática basada en reglas con resultados pasados. No es asesoría financiera.");
  return { subject: `${buy ? "Señal de COMPRA" : "Señal de SALIDA"}: ${item.symbol} (${STRATEGY_NAMES[item.strategy]}, ${item.interval})`, text: lines.join("\n") };
}

export interface AlertDeps {
  fetchBars: (symbol: string, interval: Interval) => Promise<Bar[] | null>;
  sendEmail: (message: { subject: string; text: string }) => Promise<SendResult>;
  saveCheck: (id: number, state: "long" | "flat", price: number, checkedAt: number) => void;
  now?: () => number;
}

export type CheckOutcome = "baseline" | "unchanged" | "changed" | "retry" | "noData";

/**
 * Looks at one watched rule. The first check only records the state (no email for something that
 * was already true when it was added). A change is saved once the email went out or email is not
 * set up; if sending fails the old state is kept so the next round tries again.
 */
export async function checkItem(item: WatchItem, deps: AlertDeps): Promise<CheckOutcome> {
  const now = deps.now?.() ?? Date.now();
  const raw = await deps.fetchBars(item.symbol, item.interval);
  if (!raw) return "noData";
  const bars = completedBars(raw, item.interval, now);
  const signal = currentSignal(bars, item.strategy);
  if (!signal) return "noData";

  if (item.lastState === null) {
    deps.saveCheck(item.id, signal.state, signal.close, now);
    return "baseline";
  }
  if (item.lastState === signal.state) {
    deps.saveCheck(item.id, signal.state, signal.close, now);
    return "unchanged";
  }
  const result = await deps.sendEmail(buildAlertEmail(item, signal.state, signal.close, bars));
  if (result === "failed") return "retry";
  deps.saveCheck(item.id, signal.state, signal.close, now);
  return "changed";
}

export async function checkWatchlist(items: WatchItem[], deps: AlertDeps): Promise<Record<number, CheckOutcome>> {
  const outcomes: Record<number, CheckOutcome> = {};
  for (const item of items) {
    try { outcomes[item.id] = await checkItem(item, deps); }
    catch (err) { console.error(`Watchlist check failed for ${item.symbol}:`, err); outcomes[item.id] = "noData"; }
  }
  return outcomes;
}
