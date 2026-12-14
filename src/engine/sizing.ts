/** Position sizing from risk: the stop sits `atrMultiple` ATRs below the entry and the size makes hitting it cost `riskPct` of the account. */
export interface SizingInput {
  equity: number;
  /** Share of the account risked on the trade, e.g. 0.01 */
  riskPct: number;
  entry: number;
  atr: number;
  atrMultiple: number;
  /** Largest share of the account a single position may use, e.g. 0.25 */
  maxPositionPct: number;
  fractional: boolean;
}

export interface SizingResult {
  status: 'ok' | 'invalid' | 'tooSmall';
  stopPrice: number;
  riskPerShare: number;
  shares: number;
  positionValue: number;
  /** What is lost if the stop is hit (after rounding) */
  riskAmount: number;
  /** The position limit, not the risk budget, set the size */
  capped: boolean;
}

const FRACTION_DECIMALS = 4;

export function positionSize(input: SizingInput): SizingResult {
  const { equity, riskPct, entry, atr, atrMultiple, maxPositionPct, fractional } = input;
  const empty = { stopPrice: 0, riskPerShare: 0, shares: 0, positionValue: 0, riskAmount: 0, capped: false };
  if (![equity, riskPct, entry, atr, atrMultiple, maxPositionPct].every(v => Number.isFinite(v) && v > 0)) return { status: 'invalid', ...empty };

  const riskPerShare = atr * atrMultiple;
  const stopPrice = Math.max(entry - riskPerShare, 0);
  const byRisk = (equity * riskPct) / riskPerShare;
  const byLimit = (equity * maxPositionPct) / entry;
  const capped = byLimit < byRisk;
  const raw = Math.min(byRisk, byLimit);
  const factor = fractional ? 10 ** FRACTION_DECIMALS : 1;
  const shares = Math.floor(raw * factor + 1e-9) / factor;
  const base = { stopPrice, riskPerShare, capped };
  if (shares <= 0) return { status: 'tooSmall', ...base, shares: 0, positionValue: 0, riskAmount: 0 };
  return { status: 'ok', ...base, shares, positionValue: shares * entry, riskAmount: shares * (entry - stopPrice) };
}
