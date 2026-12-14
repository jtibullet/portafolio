import Database from "better-sqlite3";
import { describe, expect, it, vi } from "vitest";
import type { Bar } from "../src/engine/indicators";
import { buildAlertEmail, checkItem, checkWatchlist } from "./alerts";
import { loadEmailConfig, sendEmail } from "./email";
import { createWatchlistStore, MAX_WATCHLIST, type WatchItem } from "./watchlist";

const T0 = Date.UTC(2024, 0, 1);
const DAY = 86_400_000;
function series(closes: number[]): Bar[] {
  return closes.map((c, i) => ({ time: new Date(T0 + i * DAY).toISOString(), open: c, high: c + 0.5, low: c - 0.5, close: c }));
}
/** 230 flat bars then a jump: the 20-bar breakout turns long on the jump */
const flat = new Array(230).fill(100);
const NOW = T0 + 400 * DAY;
const item = (over: Partial<WatchItem> = {}): WatchItem => ({ id: 1, symbol: "AAPL", strategy: "breakout", interval: "1d", lastState: null, lastPrice: null, lastCheck: null, ...over });

function deps(closes: number[], send: "sent" | "skipped" | "failed" = "sent") {
  const saved: unknown[][] = [];
  const sendEmailFn = vi.fn(async (_message: { subject: string; text: string }) => send);
  return {
    saved, sendEmailFn,
    d: { fetchBars: async () => series(closes), sendEmail: sendEmailFn, saveCheck: (...a: unknown[]) => { saved.push(a); }, now: () => NOW },
  };
}

describe("checkItem", () => {
  it("records a baseline on the first check without emailing", async () => {
    const { d, sendEmailFn, saved } = deps([...flat, 110]);
    expect(await checkItem(item(), d as any)).toBe("baseline");
    expect(sendEmailFn).not.toHaveBeenCalled();
    expect(saved[0].slice(0, 3)).toEqual([1, "long", 110]);
  });
  it("emails when the state changes and then saves it", async () => {
    const { d, sendEmailFn, saved } = deps([...flat, 110]);
    expect(await checkItem(item({ lastState: "flat" }), d as any)).toBe("changed");
    expect(sendEmailFn).toHaveBeenCalledOnce();
    expect(sendEmailFn.mock.calls[0][0].subject).toContain("COMPRA");
    expect(saved).toHaveLength(1);
  });
  it("stays quiet when nothing changed", async () => {
    const { d, sendEmailFn } = deps([...flat, 110]);
    expect(await checkItem(item({ lastState: "long" }), d as any)).toBe("unchanged");
    expect(sendEmailFn).not.toHaveBeenCalled();
  });
  it("keeps the old state when the email fails so the next round retries", async () => {
    const { d, saved } = deps([...flat, 110], "failed");
    expect(await checkItem(item({ lastState: "flat" }), d as any)).toBe("retry");
    expect(saved).toHaveLength(0);
  });
  it("saves the new state when email is not configured", async () => {
    const { d, saved } = deps([...flat, 110], "skipped");
    expect(await checkItem(item({ lastState: "flat" }), d as any)).toBe("changed");
    expect(saved).toHaveLength(1);
  });
  it("ignores the bar that is still forming", async () => {
    // The last bar (the jump) is still open at NOW, so it must not trigger anything
    const closes = [...flat, 110];
    const { d } = deps(closes);
    const forming = { ...d, now: () => T0 + (closes.length - 1) * DAY + DAY / 2 };
    expect(await checkItem(item({ lastState: "flat" }), forming as any)).toBe("unchanged");
  });
  it("reports no data for a short history or a failed download", async () => {
    expect(await checkItem(item(), deps([1, 2, 3]).d as any)).toBe("noData");
    expect(await checkItem(item(), { ...deps([]).d, fetchBars: async () => null } as any)).toBe("noData");
  });
  it("one failing item does not stop the others", async () => {
    const { d } = deps([...flat, 110]);
    const calls: string[] = [];
    const out = await checkWatchlist([item({ id: 1, symbol: "BAD" }), item({ id: 2 })], {
      ...d, fetchBars: async (s: string) => { calls.push(s); if (s === "BAD") throw new Error("boom"); return series([...flat, 110]); },
    } as any);
    expect(out).toEqual({ 1: "noData", 2: "baseline" });
    expect(calls).toEqual(["BAD", "AAPL"]);
  });
});

describe("email", () => {
  it("builds a message with the price, RSI and a stop for buys", () => {
    const bars = series([...flat, 110]);
    const m = buildAlertEmail(item(), "long", 110, bars);
    expect(m.subject).toContain("AAPL");
    expect(m.text).toContain("Último cierre: 110.00");
    expect(m.text).toContain("stop sugerido");
    expect(buildAlertEmail(item(), "flat", 90, bars).text).not.toContain("stop sugerido");
  });
  it("needs both the key and the destination", () => {
    expect(loadEmailConfig({})).toBeNull();
    expect(loadEmailConfig({ RESEND_API_KEY: "k" })).toBeNull();
    expect(loadEmailConfig({ RESEND_API_KEY: "k", ALERT_EMAIL_TO: "a@b.c" })).toMatchObject({ to: "a@b.c" });
  });
  it("posts to Resend with the key in the Authorization header only", async () => {
    const f = vi.fn(async () => new Response("{}", { status: 200 }));
    const cfg = { apiKey: "secret-key", to: "a@b.c", from: "x@y.z" };
    expect(await sendEmail(cfg, { subject: "s", text: "t" }, f as any)).toBe("sent");
    const [url, init] = f.mock.calls[0] as any;
    expect(url).toBe("https://api.resend.com/emails");
    expect(init.headers.Authorization).toBe("Bearer secret-key");
    expect(init.body).not.toContain("secret-key");
  });
  it("reports skipped without config and failed on errors", async () => {
    expect(await sendEmail(null, { subject: "s", text: "t" })).toBe("skipped");
    const bad = vi.fn(async () => new Response("no", { status: 401 }));
    expect(await sendEmail({ apiKey: "k", to: "a", from: "b" }, { subject: "s", text: "t" }, bad as any)).toBe("failed");
    const down = vi.fn(async () => { throw new Error("network"); });
    expect(await sendEmail({ apiKey: "k", to: "a", from: "b" }, { subject: "s", text: "t" }, down as any)).toBe("failed");
  });
});

describe("watchlist store", () => {
  it("adds, lists, deduplicates, saves checks and removes", () => {
    const store = createWatchlistStore(new Database(":memory:"));
    expect(store.add("AAPL", "rsi", "1d")).toBe(true);
    expect(store.add("AAPL", "rsi", "1d")).toBe(false);
    expect(store.add("AAPL", "nope" as any, "1d")).toBe(false);
    expect(store.list()).toMatchObject([{ symbol: "AAPL", lastState: null }]);
    const id = store.list()[0].id;
    store.saveCheck(id, "long", 12.5, 1000);
    expect(store.list()[0]).toMatchObject({ lastState: "long", lastPrice: 12.5, lastCheck: 1000 });
    expect(store.remove(id)).toBe(true);
    expect(store.list()).toEqual([]);
  });
  it("refuses entries beyond the limit", () => {
    const store = createWatchlistStore(new Database(":memory:"));
    for (let i = 0; i < MAX_WATCHLIST; i++) expect(store.add(`S${i}`, "rsi", "1d")).toBe(true);
    expect(store.add("EXTRA", "rsi", "1d")).toBe(false);
  });
});
