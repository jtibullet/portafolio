// Browser smoke test: starts dist/server.cjs and checks the shell in ES/EN, light/dark, desktop/mobile.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { console.log('SKIP: playwright not installed'); process.exit(0); }

const PORT = process.env.SMOKE_PORT || '3111';
const url = `http://localhost:${PORT}`;
const server = spawn('node', ['dist/server.cjs'], { env: { ...process.env, PORT, NODE_ENV: 'production', DB_PATH: ':memory:' }, stdio: 'ignore' });
const stop = () => { try { server.kill(); } catch {} };
process.on('exit', stop);

async function waitUp() {
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(url + '/api/health')).ok) return; } catch {}
    await new Promise(r => setTimeout(r, 500));
  }
  throw new Error('server did not start');
}

const failures = [];

// Authentication check: a second server with a password must block everything until login
{
  const AUTH_PORT = '3113', base = `http://localhost:${AUTH_PORT}`;
  const authServer = spawn('node', ['dist/server.cjs'], { env: { ...process.env, PORT: AUTH_PORT, NODE_ENV: 'production', DB_PATH: ':memory:', APP_PASSWORD: 'test-pass', SESSION_SECRET: 'x'.repeat(32) }, stdio: 'ignore' });
  try {
    for (let i = 0; i < 60; i++) { try { if ((await fetch(base + '/api/health')).ok) break; } catch {} await new Promise(r => setTimeout(r, 500)); }
    const api = await fetch(base + '/api/portfolios');
    if (api.status !== 401) failures.push(`auth: /api/portfolios without login returned ${api.status}, expected 401`);
    const page = await fetch(base + '/', { redirect: 'manual' });
    if (page.status !== 303 || !page.headers.get('location')?.includes('/login')) failures.push('auth: / did not redirect to /login');
    const bad = await fetch(base + '/login', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'password=nope', redirect: 'manual' });
    if (bad.status !== 401) failures.push(`auth: wrong password returned ${bad.status}, expected 401`);
    const ok = await fetch(base + '/login', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'password=test-pass', redirect: 'manual' });
    const cookie = ok.headers.get('set-cookie')?.split(';')[0];
    if (ok.status !== 303 || !cookie) failures.push('auth: correct password did not log in');
    else {
      const withCookie = await fetch(base + '/api/portfolios', { headers: { cookie } });
      if (withCookie.status === 401) failures.push('auth: valid session was rejected');
      const shell = await fetch(base + '/', { headers: { cookie } });
      if (!shell.ok) failures.push(`auth: app shell with session returned ${shell.status}`);
    }
    const manifest = await fetch(base + '/manifest.webmanifest', { redirect: 'manual' });
    if (manifest.status !== 303 && manifest.status !== 401) failures.push('auth: static files must also require login');
  } catch (e) { failures.push('auth: ' + e); }
  try { authServer.kill(); } catch {}
}

try {
  await waitUp();
  const browser = await chromium.launch();
  for (const lang of ['es', 'en'])
    for (const theme of ['light', 'dark'])
      for (const [name, vp] of [['desktop', { width: 1280, height: 800 }], ['mobile', { width: 390, height: 844 }]]) {
        const ctx = await browser.newContext({ viewport: vp });
        const page = await ctx.newPage();
        const errs = [];
        page.on('pageerror', e => errs.push('pageerror: ' + e.message));
        page.on('console', m => { if (m.type() === 'error' && !/api\/|Failed to load resource/.test(m.text())) errs.push('console: ' + m.text()); });
        await page.addInitScript(([l, t]) => { try { localStorage.setItem('lang', l); localStorage.setItem('theme', t); } catch {} }, [lang, theme]);
        await page.goto(url, { waitUntil: 'networkidle' });
        const { scroll, text } = await page.evaluate(() => ({
          scroll: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
          text: document.body.innerText,
        }));
        const tag = `${lang}/${theme}/${name}`;
        if (errs.length) failures.push(`${tag}: ${errs.join(' | ')}`);
        if (scroll) failures.push(`${tag}: horizontal scroll`);
        if (/\bNaN\b|\bundefined\b/.test(text)) failures.push(`${tag}: NaN/undefined in text`);
        if (text.trim().length < 50) failures.push(`${tag}: page looks empty`);
        await ctx.close();
      }
  await browser.close();
} catch (e) { failures.push(String(e)); }
stop();
if (failures.length) { console.error('SMOKE FAILED\n' + failures.join('\n')); process.exit(1); }
console.log('SMOKE OK (8 combinations)');
