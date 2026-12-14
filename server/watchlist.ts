import type Database from "better-sqlite3";
import { INTERVALS, SIGNAL_STRATEGIES, type Interval, type SignalStrategy } from "../src/engine/signals";

export interface WatchItem {
  id: number;
  symbol: string;
  strategy: SignalStrategy;
  interval: Interval;
  /** State seen at the last check; null before the first one */
  lastState: "long" | "flat" | null;
  lastPrice: number | null;
  lastCheck: number | null;
}

export const MAX_WATCHLIST = 30;

export function createWatchlistStore(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS watchlist (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      symbol TEXT NOT NULL,
      strategy TEXT NOT NULL,
      interval TEXT NOT NULL,
      last_state TEXT,
      last_price REAL,
      last_check INTEGER,
      UNIQUE (symbol, strategy, interval)
    )
  `);
  const columns = `id, symbol, strategy, interval, last_state AS lastState, last_price AS lastPrice, last_check AS lastCheck`;
  const list = db.prepare(`SELECT ${columns} FROM watchlist ORDER BY id`);
  const count = db.prepare("SELECT COUNT(*) AS n FROM watchlist");
  const insert = db.prepare("INSERT OR IGNORE INTO watchlist (symbol, strategy, interval) VALUES (?, ?, ?)");
  const remove = db.prepare("DELETE FROM watchlist WHERE id = ?");
  const update = db.prepare("UPDATE watchlist SET last_state = ?, last_price = ?, last_check = ? WHERE id = ?");

  return {
    list: () => list.all() as WatchItem[],
    /** Returns false when the entry already exists or the list is full */
    add(symbol: string, strategy: SignalStrategy, interval: Interval): boolean {
      if (!SIGNAL_STRATEGIES.includes(strategy) || !INTERVALS.includes(interval)) return false;
      if ((count.get() as { n: number }).n >= MAX_WATCHLIST) return false;
      return insert.run(symbol, strategy, interval).changes > 0;
    },
    remove: (id: number) => remove.run(id).changes > 0,
    saveCheck: (id: number, state: "long" | "flat", price: number, checkedAt: number) => { update.run(state, price, checkedAt, id); },
  };
}

export type WatchlistStore = ReturnType<typeof createWatchlistStore>;
