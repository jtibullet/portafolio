// Run on YOUR computer (Yahoo Finance reachable): npm run build && npm run check:live
// Starts the server, requests real data and checks it is sane.
import { spawn } from 'node:child_process';
const PORT = '3112', url = `http://localhost:${PORT}`;
const server = spawn('node', ['dist/server.cjs'], { env: { ...process.env, PORT, NODE_ENV: 'production', DB_PATH: ':memory:' }, stdio: 'ignore' });
const stop = () => { try { server.kill(); } catch {} };
process.on('exit', stop);
for (let i = 0; i < 60; i++) { try { if ((await fetch(url + '/api/health')).ok) break; } catch {} await new Promise(r => setTimeout(r, 500)); }
const bad = [];
try {
  const res = await fetch(url + '/api/historical', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tickers: ['AAPL', 'MSFT', 'SQM-B.SN', 'BCI.SN'], benchmark: 'SPY', horizonYears: 3 }) });
  const j = await res.json();
  if (!res.ok) bad.push(`/api/historical HTTP ${res.status}: ${JSON.stringify(j).slice(0, 200)}`);
  else {
    const raw = JSON.stringify(j);
    if (/NaN|null,null/.test(raw)) bad.push('NaN/null runs in response');
    console.log('response keys:', Object.keys(j));
    for (const [k, v] of Object.entries(j.historicalData ?? j.data ?? {})) {
      const n = Array.isArray(v) ? v.length : Object.keys(v).length;
      console.log(k, n, 'points');
      if (n < 400) bad.push(`${k}: only ${n} points for 3 years`);
    }
    if (!j.fx) bad.push('missing fx series (CLP=X)');
  }
} catch (e) { bad.push(String(e)); }
stop();
if (bad.length) { console.error('LIVE CHECK FAILED\n' + bad.join('\n')); process.exit(1); }
console.log('LIVE CHECK OK');
