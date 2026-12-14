# Quant Portfolio

Quantitative portfolio optimization web app: Markowitz (max Sharpe and minimum variance),
risk parity, hierarchical risk parity (HRP), Ledoit-Wolf shrinkage covariance, CAPM,
Black-Litterman with a market-cap prior, Monte Carlo, ARIMA forecasts, stress testing,
tail-risk metrics (Sortino, max drawdown, Calmar), transaction-cost estimates,
a walk-forward backtest of every portfolio rule with trading costs, analysis in USD or CLP
with historical exchange rates, share orders under Zesty/Racional rules, rebalancing bands,
tracking of saved portfolios and Monte Carlo goals with monthly contributions,
sentiment and asset recommendations.
Market data comes from Yahoo Finance; saved portfolios are stored in a local SQLite file (`portfolios.db`).

## Requirements

- **Node.js 20 or newer** (includes npm)
- Internet access to Yahoo Finance (`*.finance.yahoo.com`)

## Run (development)

```bash
npm install
npm run dev
```

Open http://localhost:3000, expand **Parameters & Asset Selection** and click
**Update Data & Run Optimization**.

To use another port: `PORT=4000 npm run dev` (on Windows PowerShell: `$env:PORT=4000; npm run dev`).

## Run (production)

```bash
npm run build
npm start
```

`npm run build` bundles the frontend into `dist/` and the server into `dist/server.cjs`;
`npm start` serves both on port 3000 (or `PORT`).

## Checks

```bash
npm run lint   # TypeScript type check
npm test       # Unit tests (Vitest)
```

GitHub Actions runs the type check, tests and build on every pull request.

## Code layout

| Path | Contents |
|---|---|
| `src/engine/` | Pure analysis pipeline: statistics, Ledoit-Wolf covariance, objectives (risk parity, HRP), risk metrics, trading costs, walk-forward backtest, currency conversion, broker orders, saved-portfolio tracking, Black-Litterman, recommendations, chart data |
| `src/optimization.ts`, `src/qp.ts` | Exact max-Sharpe / min-variance optimizer (quadratic programming via `quadprog`) |
| `src/utils/quantMath.ts`, `src/advancedQuant.ts`, `src/monteCarlo.ts` | Core math |
| `src/worker/` | Web Worker that runs the analysis, Black-Litterman and Monte Carlo off the UI thread |
| `src/hooks/` | React state: parameters, market data, analysis, server data, UI state, theme |
| `src/i18n/` | Spanish/English text and locale-aware number formatting |
| `src/components/<tab>/` | One folder per tab (`dashboard`, `analytics`, `ai`, `validation`), plus `layout` and shared `ui` |
| `server.ts`, `server/` | Express API (Yahoo Finance, SQLite), price cache and static hosting |

## Caching

Daily prices are cached for 4 hours in `portfolios.db` (tables `price_history` and `price_fetches`),
so repeated runs don't call Yahoo Finance again. The exchange rate is cached for 1 minute and company
metadata for 12 hours (in memory). Deleting the two price tables, or the whole file, clears the cache —
note that the file also holds your saved portfolios.

## Legacy Python prototype (optional)

`backend/` holds the original Streamlit prototype (Phase 1: data extraction only). It is not
used by the web app. Requires Python 3.10+:

```bash
cd backend
python -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate
pip install -r requirements.txt
streamlit run main.py
```

## Troubleshooting

- **"Failed to fetch data for: …"**: Yahoo Finance could not be reached or the ticker does not exist.
  Check your connection and the ticker symbol (Chilean stocks use the `.SN` suffix, e.g. `SQM-B.SN`).
- **`better-sqlite3` install errors**: use Node 20/22/24 (prebuilt binaries exist for these);
  other versions need C++ build tools.
- **Saved portfolios disabled**: the server could not open `portfolios.db`; check file permissions
  or move the file aside. It is never deleted automatically.

## Verification loop

- `npm run verify`: lint + tests + build + browser smoke (ES/EN, light/dark, desktop/mobile). A change is done only when this passes.
- `npm run check:live`: run on your own computer (needs Yahoo Finance access) to sanity-check real data.
- Optional `DB_PATH` env var sets where the SQLite file lives.

## Authentication and deployment (Render)

Environment variables (never put them in the code):

| Variable | Purpose |
|---|---|
| `APP_PASSWORD` | Password for the login page. If unset, the app is open (fine for local use only). |
| `SESSION_SECRET` | Long random text that signs the session cookie. Without it, sign-ins end on every restart. |
| `DB_PATH` | Where the SQLite file lives. On Render it must point inside the persistent disk (`/data/portfolios.db`). |

Local test with a password (PowerShell): `$env:APP_PASSWORD="mi-clave"; npm run dev`.

**Free options (recommended):** see [`docs/DEPLOY.md`](docs/DEPLOY.md): run it on your own PC, or on a free Google Cloud e2-micro machine, and reach it privately from your phone with Tailscale. Setup scripts are in `deploy/`. Render's free plan is not suitable (it sleeps and loses its disk).

Publishing on Render instead (paid: about US$7/month plus ~US$0.25/month for the 1 GB disk):
1. Create an account at render.com and connect your GitHub account.
2. New > Blueprint, pick this repository and the branch `main`. Render reads `render.yaml`.
3. When asked for `APP_PASSWORD`, type the password you want. Render generates `SESSION_SECRET` itself.
4. Wait for the first deploy, then open the `https://...onrender.com` address on your computer and phone.
5. On the phone, use "Add to home screen" to install it like an app.

## Trading signals and email alerts

The **Trading** tab evaluates five rules (RSI, MACD, Bollinger, 50/200 cross, channel breakout) on daily, 1-hour or 15-minute candles, backtests each against buy and hold with your costs, sizes a position from risk (ATR stop) and keeps a watchlist saved on the server.

Email alerts (the server checks the watchlist every `ALERT_CHECK_MINUTES`, default 15, and emails when a rule changes state):

| Variable | Purpose |
|---|---|
| `RESEND_API_KEY` | API key from resend.com (free plan). Never put it in the code. |
| `ALERT_EMAIL_TO` | Address that receives the alerts. With Resend's shared test sender this must be the email of your Resend account. |
| `ALERT_EMAIL_FROM` | Optional sender, e.g. `Quant <alerts@yourdomain.com>` once you verify a domain in Resend. |
| `ALERT_CHECK_MINUTES` | Optional, minutes between checks (minimum 5). |

On Render add them in the service's Environment tab. Press "Send test email" in the Trading tab to confirm they work. Alerts only fire while the server is running, which is why the app needs to be published.

## Combination search (7 assets)

The **Search** tab looks, inside the NASDAQ-100, the IPSA or a list you type, for the k-asset combination (7 by default) with the best Sharpe, and then tests that rule with a quarterly walk-forward against the whole universe, random k-asset portfolios and a benchmark, with your trading costs. It shows a deflated Sharpe (probability that the result is not just luck from trying thousands of combinations) and a button to load the chosen assets into the normal analysis.

Caveats: the universes are today's index members (survivorship bias), the search is local rather than exhaustive, the deflated Sharpe is an approximation, and the IPSA series is a CLP price index without dividends. The symbol lists live in `src/engine/universes.ts`; Yahoo may reject some of them, which the tab reports and skips. Real downloads of ~100 symbols happen in chunks and need Yahoo access (your PC, not the cloud sandbox).
