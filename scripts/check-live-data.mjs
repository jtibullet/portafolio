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
    const rows = Array.isArray(j.data) ? j.data : [];
    if (rows.length < 400) bad.push(`only ${rows.length} dated rows for 3 years`);
    if (j.failedSymbols?.length) bad.push(`symbols that failed: ${j.failedSymbols.join(', ')}`);
    for (const sym of j.symbols ?? []) {
      const vals = rows.map(r => r[sym]).filter(v => v !== null && v !== undefined);
      const nonFinite = vals.filter(v => !Number.isFinite(v) || v <= 0).length;
      console.log(`${sym}: ${vals.length}/${rows.length} prices, last ${vals.at(-1)}`);
      if (vals.length < 400) bad.push(`${sym}: only ${vals.length} prices for 3 years`);
      if (nonFinite) bad.push(`${sym}: ${nonFinite} non-finite or non-positive prices`);
    }
    const fxVals = (j.fx ?? []).filter(v => v !== null && v !== undefined);
    if (fxVals.length) console.log(`fx CLP per USD: ${fxVals.length} points, last ${fxVals.at(-1)}`);
    if (!j.fx) bad.push('missing fx series (CLP=X)');
  }
} catch (e) { bad.push(String(e)); }
stop();
if (bad.length) { console.error('LIVE CHECK FAILED\n' + bad.join('\n')); process.exit(1); }
console.log('LIVE CHECK OK');
