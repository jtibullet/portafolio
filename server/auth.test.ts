import { describe, expect, it } from "vitest";
import { createLoginLimiter, createToken, loadAuthConfig, parseCookies, safeEqual, verifyToken } from "./auth";

describe("session tokens", () => {
  it("accepts a fresh token signed with the same secret", () => {
    expect(verifyToken("s3cret", createToken("s3cret"))).toBe(true);
  });
  it("rejects a different secret, tampering, expiry, and junk", () => {
    const t = createToken("s3cret", 1_000_000_000_000, 1000);
    expect(verifyToken("other", t, 1_000_000_000_500)).toBe(false);
    expect(verifyToken("s3cret", t, 1_000_000_001_001)).toBe(false);
    expect(verifyToken("s3cret", t.replace(/^\d/, d => String((Number(d) + 1) % 10)), 1_000_000_000_500)).toBe(false);
    for (const junk of [undefined, "", "abc", ".", "1.2", "99999999999999.x"]) expect(verifyToken("s3cret", junk as string)).toBe(false);
  });
});

describe("helpers", () => {
  it("safeEqual compares values", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
  });
  it("parses cookies, including encoded and malformed ones", () => {
    expect(parseCookies("a=1; qp_session=x%2Ey; bad=%E0%A4%A")).toEqual({ a: "1", qp_session: "x.y" });
    expect(parseCookies(undefined)).toEqual({});
  });
  it("limits failed logins per key within the window", () => {
    const l = createLoginLimiter(3, 1000);
    for (let i = 0; i < 3; i++) l.recordFailure("ip", 100 + i);
    expect(l.isBlocked("ip", 500)).toBe(true);
    expect(l.isBlocked("other", 500)).toBe(false);
    expect(l.isBlocked("ip", 1200)).toBe(false);
    l.recordFailure("ip", 1300); l.reset("ip");
    expect(l.isBlocked("ip", 1301)).toBe(false);
  });
  it("loads config: disabled without password, ephemeral secret without SESSION_SECRET", () => {
    expect(loadAuthConfig({}).enabled).toBe(false);
    const c = loadAuthConfig({ APP_PASSWORD: "pw" });
    expect(c.enabled).toBe(true);
    expect(c.ephemeralSecret).toBe(true);
    const a = loadAuthConfig({ APP_PASSWORD: "pw", SESSION_SECRET: "fixed" });
    expect(a.ephemeralSecret).toBe(false);
    expect(loadAuthConfig({ APP_PASSWORD: "pw", SESSION_SECRET: "fixed" }).secret).toBe(a.secret);
    // Changing the password invalidates old sessions
    expect(loadAuthConfig({ APP_PASSWORD: "pw2", SESSION_SECRET: "fixed" }).secret).not.toBe(a.secret);
  });
});
