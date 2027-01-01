# Agula Terminal

A keyboard-first market terminal in the browser, running on real market data.
**The whole application is one Python file, `agula.py`.** It fetches and caches the
data, and serves the terminal page, which is embedded inside it.

| Key | Function | What it shows |
|-----|----------|---------------|
| F1  | HELP  | Every function, command and shortcut |
| F2  | MON   | Indices, Treasury yields, FX (incl. USD/MNT), commodities, crypto, S&P heatmap, movers, breadth, sectors, market regime |
| F3  | LP    | **Launchpad**: 2–6 tiles, each its own function and security; link tiles by colour so they follow each other; save, load, export layouts |
| F4  | DES   | Quote, chart, key statistics, performance and risk, analyst targets, profile, financials, news; live Binance order book for crypto |
| F5  | CHART | Candles from 1-minute to weekly, 8 overlays, 5 indicators, price levels, return statistics, comparison (`CMP AAPL MSFT NVDA`) |
| F6  | DCF   | Damodaran-style valuation with cost of capital from Damodaran's data, history-based drivers, scenarios, Monte Carlo, reverse DCF, Excel model |
| F7  | OPT   | Real option chains, Greeks, IV smile, volatility surface, strategy builder, pricer |
| F8  | PORT  | Positions, VaR/CVaR (4 methods), backtest, efficient frontier, risk parity, correlation, stress tests |
| F5  | DESK  | **Trading desk** (BOT is now its STRATEGY & PAPER tab): backtest 6 strategies with costs, optimize parameters, run **paper-trading bots** with stops, limits and a kill switch |
| F10 | GEO   | **Geopolitical risk map** built from the latest headlines. **Every country can be opened**: click it on the map, pick it from the all-countries list (filter by region, sort by risk or A–Z), type its name, or step with ◀ ▶ / ← →. Each gets a situation brief from its own news search (themes, escalation, risk, linked markets, headlines) and a **News vs prices** analysis. That analysis compares 30 days of the country's headlines with its markets (country ETF or index, currency, commodities): moves on busy-news vs quiet days, the move in the ~4 trading hours after each major headline, whether escalation news moved prices the risk-off way, and whether today's move is unusual |
| F11 | NEWS  | Market news by theme, each next to the prices it moves |
| F12 | ALRT  | **Alerts manager**: price and day-move alerts, repeat, sound and browser notifications, bot trades |

More functions (type the code, or press the yellow market keys at the bottom left):

| Code | Function |
|------|----------|
| BMKT (also SOV, CREDIT, OAS, TIPS, RATES; yellow key GOVT) | **Bond market monitor**: US Treasuries, 10y real yield, breakevens and 5y5y inflation, Kim–Wright term premium; 21 sovereign 10-year yields with spreads to Treasuries and Bunds; ICE BofA credit spreads by rating (AAA to CCC, EM, Euro HY) with percentiles, z-scores and breakeven widening; bond ETFs and the MOVE index; an **orientation** score for duration, curve and credit built from factors in the research literature (momentum, term spread, term premium, real-yield value, policy path, spread value and trend, quality, inversion), each shown with its reading and source; curve regime (bull/bear steepener/flattener) and recession watch; a **trade lab** with carry & roll-down by tenor, DV01-neutral curve trades and 2s5s10s butterfly sizing, and a duration-timing backtest (TLT/IEF/LQD/HYG vs SHY/SGOV); a research and data-sources guide |
| WIRP (also FEDWATCH, FOMC) | **Fed meeting odds** from 30-day fed funds futures (the FedWatch method): implied rate, cut / hold / hike probabilities and the target-range distribution after every FOMC decision, with the implied policy path |
| CTD | **Treasury futures basis** for ZT, ZF, ZN, ZB, UB: CME conversion factors, gross / net basis in 32nds, carry, implied repo vs SOFR, cheapest-to-deliver, fair futures price, futures DV01 and hedge ratio. Uses a model basket by default; paste the real deliverables (coupon, maturity, price) for live CTD analysis. Linked from FUT for Treasury and fed funds roots |
| BMOD | **Rates models & probabilities**: 10-year yield probability cone (MOVE-implied or realized vol, random-walk or forward drift), Diebold–Li dynamic Nelson–Siegel 12-month curve forecast, NY Fed recession probit, Vasicek short-rate model with its no-premium curve, 12-month return odds by tenor, spread-implied vs historical default rates |
| BSTR (also BSTRESS, BVAR, KRD, IRRBB) | **Bond portfolio stress lab**: bonds priced off today's Treasury zero curve plus a spread; market value, DV01, duration, convexity and key-rate DV01s; parallel shifts with full repricing against duration and duration + convexity estimates, curve twists, PCA factor shocks and credit-spread widening; replays of real episodes (Lehman 2008, taper tantrum 2013, Covid 2020, the 2022 hikes, SVB and the 2023 bear steepener, the 2024 rally, April 2025) on today's portfolio; the worst historical windows; historical-simulation and PCA Monte Carlo (normal and Student-t) VaR and expected shortfall; level-slope-curvature and DV01 hedges; uses up to 20 years of US Treasury curves |
| SOVR (also SOVSHORT, REGIMES, ANALOGS, CONTAGION, CRISES) | **Sovereign research lab**: an atlas of 38 sovereign and rates shocks from the Volcker shock (1979) to the 2026 long-end sell-off, each with the country's situation, causes, geopolitics, trigger, narrative, market reaction, policy response, aftermath, practical lesson, the short-seller's angle and research questions; measured yield and spread reactions from monthly 10-year yields back to 1960 (OECD) and 1990 (ECB) for 33 countries, plus daily stocks / FX / Treasuries event studies after 2003; episode comparison and median paths by type; country dossiers with auto-detected widening episodes and a World Bank vulnerability score; market switching (two-regime Markov switching, flight-to-quality quadrants, rolling correlation flips); narrow statistics (moments, tail quantiles, expected shortfall, Hill index, Jarque–Bera, Ljung–Box, AR(1) half-life, ADF, Engle–Granger, lead–lag cross-correlation, rolling betas); nearest-neighbour historical analogs of today's path with a 12-month fan; a sovereign short lab (repo carry, roll-down, breakevens, convexity-aware scenario grid, rule-based backtests using filtered regime probabilities) |
| WCRV (also JGB, GILTS, BUNDS, EUSOV, HEDGED) | **World government curves** from official sources (US Treasury, ECB, Bank of England, Japan MoF, Bank of Canada, RBA; no FRED): curves by region with Nelson–Siegel level, slope and curvature, 2s10s and 5s30s; 10-year spreads to Treasuries, same-day spillover betas and a correlation matrix of daily changes, rolling betas; monthly 10-year yields and spreads to Bunds for 17 EU countries with 10-year percentiles; FX-hedged 10-year yields for USD, EUR, GBP and JPY investors |
| CRVM (also PCA, CIR, HW, HULLWHITE, SHORTRATE) | **Curve factors & short-rate simulation** from the US Treasury curve history (no FRED): principal components of daily curve changes (level, slope, curvature loadings, explained variance, factor history), rich / cheap tenors against the three-factor curve, one-month PCA scenario shocks and named steepener / flattener moves; Vasicek and Cox–Ingersoll–Ross fitted to the 3-month bill with their model curves; Hull–White fitted to today's curve; Monte Carlo fan charts of the short rate and distributions of the 2- and 10-year yields 1, 2 or 5 years ahead |
| MMKT (also MONEY, SOFR, ESTR, SONIA, TONA, REPO, RRP) | **Money markets & funding stress**, from the central banks directly (New York Fed, ECB, Bank of England, Bank of Japan, US Treasury; no FRED): SOFR, €STR, SONIA and TONA against their policy rates with changes, percentiles and compounded-in-arrears averages; the Fed corridor (target range, IORB, ON RRP, SOFR 1st–99th percentiles, EFFR, TGCR), ON RRP take-up and SOFR volume; a composite funding-stress index; Ornstein–Uhlenbeck fits of each overnight-minus-policy gap (half-life, long-run gap, volatility), month-, quarter- and year-end effects with t-statistics, spike detection and policy pass-through; a Monte Carlo of the compounded overnight rate under a policy path you set |
| YAS (also BOND) | **Bond yield & spread analysis**: price ↔ yield, yield to call / worst, Macaulay, modified and effective duration, convexity, DV01, G- and Z-spread to the Treasury curve, key-rate durations, rate-shock table, holding-period return and breakeven, a bond portfolio with immunization check, and a plain-language explanation of every result |
| CURVE | US Treasury curve: NSS fit, zero and forward curves, curve shifts, compact bond calculator |
| WEI · GLCO · CRYP | World equity indices by region · commodities · crypto, with 1W/1M/YTD/1Y, 52-week range, session status |
| IMAP | Sector heatmap of 65 US large caps, 1D to 1Y |
| MOST | Gainers, losers, most active, unusual volume, near 52-week highs/lows |
| EVTS | Earnings calendar with EPS estimates (Nasdaq) |
| CORR | Correlation matrix with clustering and rolling correlation |
| FX · SCRN · ECO · SET | FX cross rates · screener · economic calendar · settings (theme, refresh, bot token) |

**Bloomberg-style commands.** `AAPL US EQUITY DES <GO>`, `7203 JP EQUITY GP`, `SPX INDEX`, `EURUSD CURNCY`, `CL1 COMDTY`,
`GT10 GOVT`, or a yellow key alone (`INDEX`, `CMDTY`, `GOVT`) to open that market. Press **1–9** to open the numbered related
functions under each screen title. `ALERT NVDA > 200`, `ALERT TSLA -5%`. The Classic theme (SET) is black and amber like a Bloomberg screen.

Type a ticker and a function in the command line: `NVDA DES`, `AAPL DCF`, `SPY OPT`, `BTC CHART`, `NVDA DESK`, `CL FUT`, `BOND`.

## What's in this package

```
agula.py             THE APP: server + API + embedded page (the "whole Python code")
requirements.txt     Python packages
.python-version      Python 3.12 (Render reads this)
render.yaml          Render Blueprint (one-click deploy)
Procfile             start command for Render/Railway/Heroku-style hosts
Dockerfile           container image (Cloudflare Containers, any Docker host)
wrangler.jsonc       Cloudflare config
worker/index.js      20-line Cloudflare front door that forwards requests to agula.py
package.json         Cloudflare tooling (wrangler)
run_windows.bat      local start, Windows
run_mac_linux.sh     local start, macOS/Linux
.env.example         optional API keys
dev/                 source for editing: agula_server.py, src/*.js|css|html, build.py, geo/ (world map builder)
```

## 1. Run it on your computer

Requires Python 3.10+. Windows: double-click `run_windows.bat`. macOS/Linux: `./run_mac_linux.sh`. Or:

```bash
pip install -r requirements.txt
python agula.py
```

Your browser opens **http://localhost:8000**. Use `localhost` in the browser, never `0.0.0.0`.

## 2. Deploy on Render

1. Put this folder in a GitHub repository (GitHub → New repository → upload the files,
   keeping `.python-version` and the `worker/` and `dev/` folders).
2. Render dashboard → **New → Blueprint** → choose the repository → **Apply**.
   Render reads `render.yaml`, asks for the optional FRED key (leave blank to skip), builds,
   and gives you a URL like `https://agula-terminal.onrender.com`.

Manual alternative: **New → Web Service** → your repo → Runtime **Python 3** →
Build `pip install -r requirements.txt` →
Start `uvicorn agula:app --host 0.0.0.0 --port $PORT --workers 1` → Health check path `/health`.

What to expect:
- **Free plan:** the service sleeps after 15 minutes without visitors and takes about a minute
  to wake. It has 750 free hours a month. Agula uses about 150 MB of the 512 MB memory.
  A paid instance stays awake and keeps its cache warm.
- **Region:** `render.yaml` uses Singapore, the closest region to Mongolia. Change it before the
  first deploy if you like; it can't be changed later.
- **Yahoo rate limits:** Yahoo sometimes rate-limits shared cloud IP addresses, and it often refuses
  cloud servers the session token its options endpoint needs. Agula then serves option chains from
  Cboe's public delayed quotes, keeps serving its last good data elsewhere, and says clearly when
  something can't be loaded. If Yahoo blocks constantly, use Cloudflare Tunnel (section 3B), which
  uses your own internet connection.
- **FRED timeouts:** FRED can be slow from cloud servers. The yield curve comes from the US Treasury
  first, so it doesn't depend on FRED. For the macro dashboard, add a free `FRED_API_KEY` in Render's
  Environment settings; Agula then uses FRED's official API, which is more reliable.
- **"No bond data" on BMKT:** the bond monitor loads about 50 FRED series in the background (in
  batches of 10, on its own threads) and fills the screen as they arrive. If nothing arrives, the
  screen shows **Test connections**, or open `/api/diag/sources` on your site: it tests FRED, the
  FRED API, US Treasury and Yahoo from the server and reports which ones are blocked or slow.
- **Server can't reach FRED:** the bond monitor then takes Treasury yields, TIPS real yields and
  breakevens from the US Treasury, and EFFR, SOFR and the Fed target range from the New York Fed
  (markets.newyorkfed.org), sovereign 10-year yields from the ECB (EU members) and the OECD's own API
  (the rest), and the Kim–Wright term premium from the Federal Reserve Board. The Fed odds tab keeps
  working. Only the ICE BofA credit spreads have no other free source; the Credit tab then shows an
  ETF-based proxy.
- **Credit spreads (ICE BofA):** since April 2026 FRED publishes only the last 3 years of ICE BofA
  option-adjusted spreads. Agula asks for exactly that window (an earlier start date can fail), retries
  one series at a time, then without a start date, then through FRED's API if `FRED_API_KEY` is set.
  If they still don't arrive, the Credit tab switches to a proxy built from bond ETFs (HYG, JNK, LQD,
  VCSH and EMB, each against a Treasury ETF of similar duration).
- **Adding the FRED key later:** Render asks for `FRED_API_KEY` only when the Blueprint is first
  created. To add it afterwards: your service → **Environment** → **Add Environment Variable** → Save.
  Render redeploys automatically, and the header chip changes from **FRED** to **FRED + CAL**.
- **Updating an existing Render site:** push the new files to the same GitHub repository. Render
  redeploys on each commit (`autoDeployTrigger: commit`); or click **Manual Deploy → Deploy latest commit**.

## 3. Deploy on Cloudflare

Cloudflare's **Python Workers** can't run Agula: they run Python inside WebAssembly, where
threads don't work and `yfinance`'s networking library (`curl_cffi`) isn't available.
These two Cloudflare options run the same `agula.py` unchanged.

### 3A. Cloudflare Containers (always online, Workers Paid plan)

Cloudflare runs `agula.py` in a container; the small Worker in `worker/index.js` routes
your `*.workers.dev` URL to it. Needs the **Workers Paid plan**, Node.js 18+, and
**Docker Desktop running** on your computer (wrangler builds the image locally).

```bash
npm install
npx wrangler login
npx wrangler secret put FRED_API_KEY        # optional (release calendar)
npx wrangler deploy
```

The first deploy uploads the image; the container may take a few minutes to become
available. After 30 idle minutes the container stops, and the next visit starts it again
in a few seconds (`sleepAfter` in `worker/index.js`). Instance size is `basic`
(1/4 vCPU, 1 GiB) in `wrangler.jsonc`; use `standard-1` if it feels slow.
Logs: `npx wrangler tail`.

### 3B. Cloudflare Tunnel (free, runs on your computer)

Run Agula on your own computer and let Cloudflare give it a public HTTPS address. It's free,
needs no server, and Yahoo sees your normal home IP. The site is online while your computer is.

1. Install `cloudflared`: https://developers.cloudflare.com/tunnel/downloads/
2. Start Agula: `python agula.py`
3. In a second window: `cloudflared tunnel --url http://localhost:8000`

It prints a public `https://….trycloudflare.com` address. No Cloudflare account is needed.
The address changes every time you restart the tunnel, and it's meant for testing and
sharing, with no uptime guarantee. For a permanent address on your own domain, follow
Cloudflare's tunnel guide (https://developers.cloudflare.com/tunnel/get-started/) and point the
tunnel at `http://localhost:8000`.

## 4. Any other host (Docker)

```bash
docker build -t agula .
docker run -p 8080:8080 -e FRED_API_KEY=... agula
```

Works on Railway, Fly.io, Google Cloud Run, or a VPS. Always run **one** worker process,
so every visitor shares one cache.

## Environment variables

| Variable | Default | Purpose |
|----------|---------|---------|
| `PORT` | 8000 (local), 8080 (Docker) | Listening port; Render and Cloudflare set it |
| `HOST` | 127.0.0.1 locally, 0.0.0.0 on Render/Cloudflare | Listening address |
| `FRED_API_KEY` | — | Official FRED release calendar (free key) |
| `AGULA_RATE_LIMIT` | 600 | API requests per minute per visitor (each Launchpad tile polls on its own) |
| `AGULA_DATA_DIR` | `./agula-data` | Where paper bots are saved. On a server, point it at a persistent disk |
| `AGULA_BOT_TOKEN` | — | If set, only browsers that enter this token in SET can create, stop or trade bots (recommended on a public server) |
| `AGULA_BOT_TICK` | 30 | Seconds between paper-bot checks |
| `AGULA_BOTS` | 1 | `0` turns the paper-trading engine off |
| `AGULA_BOT_MAX` | 25 | Maximum number of bots |
| `AGULA_IP_HEADER` | — | Header holding the visitor's IP (`cf-connecting-ip` on Cloudflare; set automatically) |
| `AGULA_CACHE_DIR` | — | Folder for an on-disk cache of slow data |
| `AGULA_WARM` | 1 | Pre-load curve, macro, calendar and screener in the background |
| `AGULA_WARM_INTERVAL` | 1500 | Seconds between warm-ups |
| `AGULA_QUOTE_TTL` | 20 | Seconds a quote is reused |
| `AGULA_DAMODARAN_URL` | https://pages.stern.nyu.edu/~adamodar | Where Damodaran's data files are downloaded from (a mirror, if you keep one) |
| `ALLOWED_ORIGINS` | * | CORS origins if the page is hosted on another domain |
| `NO_BROWSER` | — | Don't open a browser tab on start |

Locally you can put these in a `.env` file next to `agula.py` (see `.env.example`).
API keys stay on the server; the browser never sees them. `GET /health` shows the status.

## The DCF model (F5)

**Cost of capital, from Aswath Damodaran's data (NYU Stern).** The server downloads his files
(industry betas, cost of capital, margins, sales-to-capital, working capital, tax rates, returns on
capital, revenue growth, country risk premiums, the synthetic-rating table and the monthly implied
equity risk premium), keeps them for a day, and matches the company to one of his ~95 industries
(you can pick another, and another country).

- Beta: the industry's unlevered beta (corrected for cash) relevered at the company's market
  debt-to-equity, βL = βU × (1 + (1 − t) × D/E). Or Yahoo's regression beta, the industry levered beta, or your own.
- Cost of equity = 10-year Treasury + beta × (implied ERP + country risk adjustment).
- Cost of debt = Treasury + the default spread for the synthetic rating implied by interest coverage
  (EBIT ÷ interest) + the country's default spread; or interest ÷ debt; or your own.
- After the high-growth years the cost of capital fades to a stable-growth WACC (beta → 1, industry debt ratio).

**Forecast drivers from history.** Revenue growth, target EBIT margin, effective tax rate,
sales-to-capital, D&A, capex and working capital are each computed from the company's past years by a
method you pick (average, recent-weighted average, median, latest year, linear trend, CAGR) or taken
from the Damodaran industry average, or typed in. Use the last 3 years or all years.

**Model.** FCFF = EBIT × (1 − tax) − reinvestment, with reinvestment = Δ revenue ÷ sales-to-capital
(or capex − D&A + working capital). Growth, the tax rate (effective → marginal) and the cost of capital
fade to stable values; the terminal value reinvests g ÷ ROIC, so growth is never free. Exit-multiple and
blended terminal values, mid-year discounting, per-year growth and margin edits are available.

**Excel export.** Built on the server: Summary dashboard with nine native charts (smooth lines,
areas, waterfall, football field, histogram), Inputs, Cost of capital, DCF and Drivers sheets with
live formulas (blue cells are inputs), colour-scaled sensitivity grids, scenarios and Monte Carlo,
Excel tables of historicals, peers and Damodaran's data, and notes. Every formula also stores the
value shown on screen; recalculated from scratch, the workbook reproduces Agula's value exactly.

If Damodaran's site can't be reached, the DCF still works with labelled fallbacks (the January 2026
implied ERP of 4.23%, Yahoo's beta, interest ÷ debt) and says so.

## Trading desk, derivatives, strategy lab, risk and crypto

BOT has been folded into **DESK** (F5). Typing `BOT` still works and opens DESK; its backtests, sweeps and paper bots live in DESK's **STRATEGY & PAPER BOTS** tab.

| Code | Screen |
|------|--------|
| `DESK` | A committee in the style of the multi-agent trading repos, built from rules. Seven analysts each give a score and the evidence behind it: technical, fundamental, news, macro and geopolitics (from the GSIM news radar), options, crypto funding and open interest, and risk. Then the Bull and Bear argue, three risk desks (aggressive, neutral, conservative) vote, and the trader's setup is walk-forward tested. The final call is BUY / SELL / WAIT / REDUCE / STAND ASIDE. Position size is capped by arithmetic: risk % ≤ 2% in code. Also: kill switch, dry run, schedule (1h/4h/1d while the tab is open), Pine Script export, paper orders, and a journal that grades every call after 1, 5 and 21 days. With LEARN on, analysts are weighted by their graded record |
| `DRV` | Option strategy lab. It ranks 15+ structures by expected profit per unit of risk under a view you set (or the DESK score). Also: payoff today and at expiry, a P&L grid over price × time, Greeks, smile, term structure, 3D vol surface, max pain and gamma exposure. It uses a synthetic Black-Scholes chain, labelled as such, when the data source has no option prices |
| `FUT` | Eight tabs. **CURVE**: term structure for 18 markets from Yahoo contract-month quotes, drawn now vs 1 week and 1 month ago, with roll yield, implied convenience yield, every adjacent calendar spread (1W/1M change, 3-month z-score), a front-spread chart and a written read (shape, kink, front-led or parallel move). **SCAN**: carry (annualised roll between the two nearest contracts) plus 12-1 month time-series momentum across all 18 markets, cross-sectional scores, a carry-vs-momentum quadrant, risk-balanced weights for a target volatility, contract counts for your capital, sector-concentration and roll-gap warnings. **SEASONALITY**: month-of-year returns of the continuous contract with hit rates, t-stats, a year × month heat map and a multiple-testing caution. **COT**: CFTC Commitments of Traders (legacy futures-only): speculator, commercial and small-trader net positions as % of open interest, COT index over 1–3 years, rolling index, price-vs-positioning divergence. Also: cost-of-carry fair value, minimum-variance hedge, contract specs and leverage, crypto perpetuals (funding, open interest, long/short ratio, dated-futures basis, cash-and-carry) from Binance, falling back to Bybit |
| `RISK` | Asset-vs-market return scatter with the regression line. Beta in four versions (plain, robust, without outliers, Dimson), rolling beta, VaR/CVaR three ways, drawdowns, capture ratios, return distribution, volatility cone, position risk |
| `LAB` | Eleven rule-based strategies on daily bars, each at its textbook settings, compared first-60% vs last-40%. Fills at the next open, with costs on every change of position. Also: parameter map, walk-forward, bootstrap confidence ranges, regimes, an ensemble, and a deflated-Sharpe haircut for how many rules were tried |
| `DAY` | **Day trading playbook** (also `INTRADAY`, `ORB`, `VWAP`, `RVOL`). Splits 5-minute (about a month) or 1-minute (about a week) bars into sessions. Shows today's price with session VWAP and ±1σ/±2σ bands, the opening range and the prior day's high, low and close. A **morning read** turns the numbers below into a few lines. **Opening-range breakout backtest** on this security's own sessions: the signal is a bar closing beyond the range, the fill is at the next bar's open, stops are checked inside each bar (stop assumed first when a bar touches both stop and target), costs on both sides, results in R, with first-half vs second-half and a t-statistic. Also: gap-fill odds by gap size, relative volume vs the same time of day, average return by half-hour with a multiple-testing caution, and a position sizer capped at 2% risk |
| `CRX` | Crypto analytics: Mayer multiple, trend stretch, drawdown from the high, halving phase, 365-day volatility cone, correlation with stocks, gold, the dollar and other coins |

**GSIM news radar.** The server runs 12 targeted news searches, one per scenario, every 10 minutes (`/api/geo/radar`), and GSIM re-reads them every 10 minutes. Each scenario gets a heat score (0–100) and a tone (escalating or calming), plus a 7-day heat history kept in your browser. You can let heat tilt the scenario probabilities, with adjustable strength and capped, and apply a news-implied severity with one click. Heat is a keyword filter, not language understanding, so read the headlines it shows.

**GSIM keeps watching while you are away.** The server re-runs the scenario searches every 10 minutes in the background and keeps every new headline in a 14-day archive (`radar_archive.json` in the data folder; `/api/geo/radar/history?days=7`). GSIM rebuilds each scenario's heat hour by hour from that archive, so the 7-day heat chart has no gaps when the screen was closed. On top of that: a **jump alert** (banner and notice) when a scenario's heat rises 20+ points within 6 hours; an optional **automatic severity** mode that moves the severity slider towards the news-implied level by at most 0.15× per refresh, logs every change, and turns itself off when you move the slider by hand; and **new stories** — clusters of headlines from at least two sources that match none of the 12 scenarios, each with a one-click “Model as custom scenario” that pre-fills guessed shocks for you to review. Set `AGULA_RADAR=0` to switch the background searches off, `AGULA_RADAR_DAYS` to change how long headlines are kept.

**Design.** The default theme is Neo: graphite cards, amber function codes, teal data. Classic and Agula are still available in `SET`. Type is Inter for text (optical sizing, smoothing on) and JetBrains Mono for numbers (tabular figures, ligatures off), with slightly larger table, label and note sizes; charts use the same two fonts.

New endpoints: `/api/futures/roots`, `/api/futures/curve`, `/api/futures/scan`, `/api/futures/cot?root=CL`, `/api/crypto/derivs`, `/api/geo/radar`. Tests: `node --test tests/engine.test.js tests/engines2.test.js tests/futures.test.js` (DAY: `node --test day.test.js`, BMKT: `node --test bond.test.js rates.test.js`) and `python3 -m pytest tests/test_server.py`.

**About AI trading agents.** Multi-agent LLM desks (one model proposes, others debate, a judge decides) look convincing but have rarely been validated out of sample. Their debates can reuse the same blind spots, and LLMs may have seen the historical prices they backtest on. DESK keeps the structure but makes every step a transparent rule with stated evidence. It tests the plan only on the half of history it was not chosen on, records every call, and grades it. Treat its output as a structured checklist, not a signal.

## Financials, simulator, history and country screens

Type a code in the command line (`NVDA FA`, `MSFT RATIO`, `GSIM`), pick it from the **menu bar** (F10 or Alt+M), or search the **MENU** directory.

| Code | Screen |
|------|--------|
| `FA` | Income statement, balance sheet and cash flow: annual or quarterly (with trailing twelve months), as values, % of revenue or growth; chart and CSV export |
| `RATIO` | About 60 ratios (profitability, liquidity, leverage, efficiency, valuation), DuPont, Altman Z, Piotroski F, and a side-by-side compare |
| `HDS` / `DVD` | Holders and insiders; dividend history, yield and growth |
| `GSIM` | Geopolitical scenario simulator: 12 scenarios plus a custom builder, a causal network of 47 nodes and 147 links drawn in 3D, impact table, Monte-Carlo fan chart, tornado, 3D response surface, scenario matrix, portfolio stress test, and a check of the links against ten years of weekly prices |
| `HIST` | 45 market-moving events since 1973 with S&P 500, VIX, oil, gold, yield and dollar reactions measured from price data; compare events and see how the simulator's answer differs from history |
| `CTRY` | 58 countries, 23 World Bank indicators, trends, comparison and an exposure radar |
| `MENU`, `CALC` | Function directory with workflows; time-value, loan, position-size and Kelly calculators |

**Read this before relying on GSIM.** It is scenario analysis, not a forecast. The link sizes are priors written from economic reasoning, the scenario probabilities are illustrative, and the model leaves out policy responses and regime changes. Compared with real episodes it tends to be more pessimistic. Use the ranges, the tornado and the calibration table to challenge the assumptions. The history texts are short summaries; the price reactions come from data.

New endpoints: `/api/statements`, `/api/events/study`, `/api/country`, `/api/holders`, `/api/dividends`. Statements, holders and dividends come from Yahoo through `yfinance`; country data from the World Bank. These need internet access to those sites.

Tests: `node --test tests/engine.test.js` (causal engine) and `python3 -m pytest tests/test_server.py` (new endpoints, with a fake Yahoo). They don't touch the network.

## Data sources

| Data | Source |
|------|--------|
| Quotes, history, profiles, statements, options, news, search | Yahoo Finance via `yfinance` (delayed, unofficial) |
| Option chains when Yahoo refuses the server | Cboe delayed quotes (15 min, public) |
| Treasury yield curve and spreads | US Treasury daily par yield curve (official); backups: FRED, then Yahoo's 4 yield indices |
| Macro indicators, policy rates | FRED, St. Louis Fed (the free FRED_API_KEY makes it more reliable) |
| Cost of capital, industry benchmarks, country risk, implied ERP | Aswath Damodaran, NYU Stern (pages.stern.nyu.edu/~adamodar), refreshed daily |
| Country indicators (CTRY) | World Bank open data API |
| Crypto order book and trades | Binance public market data |
| Futures positioning (FUT COT) | CFTC Commitments of Traders, legacy futures-only report, via publicreporting.cftc.gov (weekly, positions as of Tuesday, released Friday) |
| Futures curves and scan (FUT) | Yahoo Finance contract-month symbols (e.g. `CLZ26.NYM`) and continuous front contracts (`CL=F`) |
| NEWS themes, extra company headlines, GEO map | Google News RSS (tagged by country and theme on the server) |
| Earnings calendar (EVTS) | Nasdaq's public earnings calendar; Yahoo company calendars as a fallback |
| World map (GEO) | Natural Earth 1:110m countries (public domain) via world-atlas, drawn in the Natural Earth projection |
| Mongolian policy rate (MNT carry) | Entered in the code (`RATE_FALLBACK["MNT"]`, 12.5%); update when the Bank of Mongolia changes it |

For research only, not investment advice. Check anything important against an official source.

## Trading bot (F9 BOT)

**Paper trading only: simulated money on real, delayed prices. Agula never sends an order to a broker.**

* **Strategies:** moving-average crossover, MACD, RSI mean reversion, Bollinger reversion, Donchian breakout, time-series momentum, and Manual (trade by hand). Long only, or long and short.
* **Backtest:** the signal is taken on a closed bar and filled at the next bar's open (no look-ahead), with commission and slippage. Stop-loss, take-profit and trailing stop are checked inside each bar. Results: return vs buy & hold, CAGR, Sharpe, Sortino, max drawdown, win rate, profit factor, trades, monthly returns, and an **out-of-sample** split to show overfitting.
* **Optimize:** a grid of up to 144 backtests over two parameters, scored by Sharpe, return, CAGR, Calmar or drawdown.
* **Paper bots:** a background engine on the server checks every bot every 30 seconds. It acts on each closed bar's signal and applies stops, a daily loss limit (pauses until the next day) and a max-drawdown halt. US stocks trade only in the regular session unless you turn that off. Each bot has a manual order ticket, an equity curve, an order list and a log. Trades also appear as alerts. The **kill switch** stops every bot and closes every position.
* **Keeping bots:** bots are saved to `AGULA_DATA_DIR`. Free cloud plans (Render free) erase that disk and stop the engine while the service sleeps. Agula therefore keeps a backup of your bots in your browser and offers to restore them, and **Export / Import** saves them as a file. For bots that keep running around the clock, use an always-on plan with a persistent disk. Set `AGULA_BOT_TOKEN` on public servers.

## Bond analysis (YAS)

Enter a coupon, maturity, frequency (or zero coupon), day count (ACT/ACT, 30/360, ACT/360, ACT/365), settlement date and a yield, clean price or spread to the Treasury curve; optionally a call date and price. Presets cover generic 2/5/10/30-year Treasuries (coupon set from today's curve), an investment-grade and a high-yield corporate, a 10-non-call-3 callable and a 20-year zero.
It shows clean and dirty price, accrued interest, yield to maturity, call and worst, current yield, Macaulay / modified / effective duration, convexity, DV01, G- and Z-spread, and key-rate durations. It also runs a rate-shock table from −300bp to +300bp comparing exact repricing with the duration and duration + convexity estimates, holding-period total return, and the breakeven yield rise. A "where the duration comes from" picture shows the payments as weights balancing at the Macaulay duration, and the interpretation explains each number in plain words. Add bonds to a portfolio to see value-weighted duration, DV01, ±100bp P&L and whether it is immunized for the date you need the money.
Formulas use street conventions (yield compounded at the coupon frequency, zero-coupon bonds semi-annually); results match a textbook calculation to every decimal.

## Changing the app

Edit the files in `dev/` (server: `dev/agula_server.py`; page: `dev/src/`), then run
`python dev/build.py`. It regenerates `agula.py` with the page embedded.
`python dev/build.py --html` also writes `agula_terminal.html` for inspection. While that file sits next to `agula.py`, the
server serves it instead of the embedded page, so delete it before you deploy.

## API

```
GET  /health
GET  /api/quotes?symbols=AAPL,MSFT          GET /api/history?symbol=AAPL&tf=1D   (1m 5m 1H 1D 1W)
GET  /api/profile?symbol=AAPL               GET /api/fundamentals?symbol=AAPL
GET  /api/options?symbol=AAPL               GET /api/options/chain?symbol=AAPL&expiry=2026-11-20
GET  /api/options/surface?symbol=AAPL&spot=232
GET  /api/curve  /api/macro  /api/calendar  /api/fx/rates  /api/universe
GET  /api/news?symbol=AAPL  /api/book?symbol=BTC-USD  /api/search?q=tesla
GET  /api/sparks?symbols=...  /api/meta?symbols=...
GET  /api/headlines                         news by theme, with the symbols each theme moves
GET  /api/damodaran?industry=&sector=&country=   Damodaran's tables + the matched industry and country
POST /api/dcf/xlsx                           Excel model from the DCF screen's model (JSON in, .xlsx out)
GET  /api/perf?symbols=...                  1W/1M/3M/YTD/1Y, 52-week range, 20-day volume
GET  /api/earnings                          earnings calendar, two weeks ahead
GET  /api/geo                               geopolitical headlines tagged by country, sea lane and theme, with risk scores
GET  /api/geo/country?name=Mongolia&region=Asia-Pacific   one country's situation from its own news search
GET  /api/geo/reaction?name=Mongolia&region=Asia-Pacific  30 days of that country's news vs the price moves of its markets
GET  /api/bot/strategies  /api/bot/list  /api/bot/{id}  /api/bot/events?since=ms  /api/bot/export
POST /api/bot/backtest  /api/bot/sweep       (JSON: symbol, tf, strategy, params, risk, oos_pct)
POST /api/bot  /api/bot/{id}/start|stop|reset|delete|update|order  /api/bot/kill  /api/bot/import   (x-agula-token if set)
```

## BMKT: bond market monitor

New endpoint `/api/bonds` (FRED: Treasury, TIPS, breakevens, Kim–Wright term premium, ICE BofA option-adjusted spreads, OECD long-term rates for 21 sovereigns; cached 2 hours, series that fail are listed in `missing`). The analytics live in `bond_engine.js` (no DOM, runs in Node) and the screen in `screens_bmkt.js`. ICE BofA history on FRED is limited, so spread percentiles are measured over the history FRED serves and the screen says from when. Orientation scores and the backtest describe historical tendencies; they are not forecasts or investment advice.

BMKT also has **Fed odds**, **Futures basis**, **Models & odds** and **Alerts** tabs (WIRP, CTD and BMOD open them directly). Bond alerts trigger on a level or a historical percentile of any BMKT series (curve inversion, HY spread above its 90th percentile, MOVE above 120, …). They are checked every 30 minutes while Agula is open and fire once each time a condition turns true. New endpoint `/api/bonds/fed` returns the ZQ contracts and the FOMC decision calendar (`FOMC_DECISIONS` in `agula_server.py`; 2027 uses the revised tentative schedule of Nov 12, 2026). New futures roots: ZT, ZF, ZB, UB, ZQ. The math lives in `rates_engine.js`.
