import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/** Constant-time string comparison (hashes both sides so lengths don't leak). */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHmac("sha256", "cmp").update(a).digest();
  const hb = createHmac("sha256", "cmp").update(b).digest();
  return timingSafeEqual(ha, hb);
}

export const SESSION_COOKIE = "qp_session";
export const SESSION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** Signed, expiring session token: "<expiryMs>.<hmac>". Stateless, so it survives restarts when the secret is stable. */
export function createToken(secret: string, now = Date.now(), maxAgeMs = SESSION_MAX_AGE_MS): string {
  const expires = String(now + maxAgeMs);
  const sig = createHmac("sha256", secret).update(expires).digest("base64url");
  return `${expires}.${sig}`;
}

export function verifyToken(secret: string, token: string | undefined, now = Date.now()): boolean {
  if (!token) return false;
  const dot = token.indexOf(".");
  if (dot < 1) return false;
  const expires = token.slice(0, dot);
  if (!/^\d{10,16}$/.test(expires) || Number(expires) < now) return false;
  const expected = createHmac("sha256", secret).update(expires).digest("base64url");
  return safeEqual(expected, token.slice(dot + 1));
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i < 1) continue;
    const key = part.slice(0, i).trim();
    try { out[key] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignore malformed cookie */ }
  }
  return out;
}

/** Limits failed login attempts per key (IP): `max` failures within `windowMs` block further attempts. */
export function createLoginLimiter(max = 5, windowMs = 15 * 60 * 1000) {
  const failures = new Map<string, number[]>();
  const recent = (key: string, now: number) => (failures.get(key) ?? []).filter(t => now - t < windowMs);
  return {
    isBlocked(key: string, now = Date.now()) { return recent(key, now).length >= max; },
    recordFailure(key: string, now = Date.now()) {
      failures.set(key, [...recent(key, now), now]);
      if (failures.size > 5000) failures.clear(); // memory guard
    },
    reset(key: string) { failures.delete(key); },
  };
}

export interface AuthConfig {
  /** Empty when authentication is disabled (local development) */
  password: string;
  secret: string;
  enabled: boolean;
  /** True when the secret was generated at boot (sessions end on restart) */
  ephemeralSecret: boolean;
}

export function loadAuthConfig(env: NodeJS.ProcessEnv = process.env): AuthConfig {
  const password = env.APP_PASSWORD ?? "";
  const given = env.SESSION_SECRET ?? "";
  const base = given || randomBytes(32).toString("hex");
  return {
    password,
    enabled: password.length > 0,
    // The signing key also depends on the password, so changing APP_PASSWORD signs everyone out
    secret: createHmac("sha256", base).update(password).digest("hex"),
    ephemeralSecret: given.length === 0,
  };
}

const PAGE_TEXT = {
  es: { title: "Iniciar sesión", label: "Contraseña", button: "Entrar", wrong: "Contraseña incorrecta", blocked: "Demasiados intentos. Espera unos minutos." },
  en: { title: "Sign in", label: "Password", button: "Sign in", wrong: "Wrong password", blocked: "Too many attempts. Wait a few minutes." },
};

export function loginPage(lang: "es" | "en", error?: "wrong" | "blocked"): string {
  const t = PAGE_TEXT[lang];
  const msg = error ? `<p class="err" role="alert">${t[error]}</p>` : "";
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="theme-color" content="#141414">
<title>Quant Portfolio – ${t.title}</title>
<style>
:root{color-scheme:light dark;--bg:#f5f5f4;--fg:#141414;--card:#fff;--bd:#d6d3d1}
@media (prefers-color-scheme:dark){:root{--bg:#141414;--fg:#f5f5f4;--card:#1c1c1c;--bd:#3f3f46}}
*{box-sizing:border-box}body{margin:0;min-height:100dvh;display:grid;place-items:center;background:var(--bg);color:var(--fg);font:16px system-ui,sans-serif;padding:16px}
form{width:100%;max-width:340px;background:var(--card);border:1px solid var(--bd);border-radius:12px;padding:24px}
h1{font-size:20px;margin:0 0 16px}label{display:block;font-size:14px;margin-bottom:6px}
input{width:100%;font-size:16px;padding:10px 12px;border:1px solid var(--bd);border-radius:8px;background:transparent;color:inherit}
button{margin-top:16px;width:100%;font-size:16px;padding:10px;border:0;border-radius:8px;background:#141414;color:#fff;cursor:pointer}
@media (prefers-color-scheme:dark){button{background:#f5f5f4;color:#141414}}
.err{color:#b91c1c;font-size:14px;margin:12px 0 0}
</style></head><body>
<form method="post" action="/login"><h1>Quant Portfolio</h1>
<label for="p">${t.label}</label><input id="p" name="password" type="password" autocomplete="current-password" autofocus required>
<button type="submit">${t.button}</button>${msg}</form></body></html>`;
}
