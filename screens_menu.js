/* ============================================================================
   Agula Terminal — MENU directory, Bloomberg-style menu bar with dropdowns, and CALC (financial calculators)
   ========================================================================== */
'use strict';

const MENUS = [
  ['Markets', [['MON', 'Market monitor', 'World indices, yields, FX, commodities, crypto, heatmap'], ['WEI', 'World indices', 'By region with 1W / 1M / YTD / 1Y'], ['IMAP', 'Equity heatmap', 'S&P sectors sized by market cap'], ['MOST', 'Movers and volume', 'Most active, gainers, losers, 52-week highs and lows'], ['GLCO', 'Commodities', 'Energy, metals, grains, softs, livestock'], ['CRYP', 'Crypto', 'Crypto monitor'], ['CRX', 'Crypto analytics', 'Cycle, stretch, drawdown, vol cone, correlation', true], ['FX', 'Currencies', 'Cross rates, converter, carry, forwards'], ['CURVE', 'Treasury curve', 'Fitted, zero and forward curves'], ['BMKT', 'Bond market monitor', 'Sovereigns, credit spreads, inflation, orientation, trade lab'], ['WIRP', 'Fed meeting odds', 'Cut / hold / hike probabilities from fed funds futures'], ['CTD', 'Treasury futures basis', 'Cheapest-to-deliver, net basis, implied repo'], ['BMOD', 'Rates models', 'Yield cone, curve forecast, recession odds, Vasicek'], ['MMKT', 'Money markets', 'SOFR, €STR, SONIA, TONA, funding stress, simulations'], ['CRVM', 'Curve factors & short rates', 'PCA, Vasicek, CIR, Hull–White Monte Carlo'], ['BSTR', 'Bond stress lab', 'Portfolio scenarios, historical episodes, VaR, factor hedges'], ['SOVR', 'Sovereign research lab', 'Shock atlas 1979–2026, regimes, statistics, analogs, short backtests'], ['WCRV', 'World government curves', 'US, euro area, UK, Japan, Canada, Australia; EU spreads; hedged yields'], ['YAS', 'Bond analytics', 'Yield, duration, convexity, spreads'], ['ECO', 'Economic calendar', 'Releases and macro dashboard'], ['EVTS', 'Earnings calendar', 'Reports and estimates']]],
  ['Equity', [['DES', 'Security overview', 'Quote, statistics, profile, news', true], ['FA', 'Financial statements', 'Income, balance sheet, cash flow, annual / quarterly / TTM', true], ['RATIO', 'Ratio analysis', 'Margins, returns, leverage, DuPont, Altman Z, Piotroski', true], ['DCF', 'DCF valuation', 'Cost of capital, drivers, scenarios, Excel model', true], ['OPT', 'Options chain', 'Chains, Greeks, smile and surface', true], ['DRV', 'Option strategy lab', 'Optimal strategies under your view, payoff graphs, P&L grid', true], ['FUT', 'Futures & perpetuals', 'Curve vs 1W/1M, calendar spreads, carry + trend scan, seasonality, CFTC positioning, hedge, crypto funding'], ['HDS', 'Holders and insiders', 'Institutions, funds, insider transactions', true], ['DVD', 'Dividends and splits', 'History, growth, yield, payout', true], ['SCRN', 'Screener', 'Filter 65 US large caps'], ['CORR', 'Correlation', 'Matrix, clustering, rolling'], ['NEWS', 'News', 'By theme next to the prices it moves']]],
  ['Technical analysis', [['CHART', 'Technical analysis', 'Chart, 23-indicator summary, pivots, support/resistance, Fibonacci, patterns, timeframes', true], ['DAY', 'Day trading playbook', 'VWAP bands, opening-range backtest, gaps, relative volume', true], ['LAB', 'Strategy lab', 'Backtest rules out of sample, walk-forward, bootstrap', true], ['MOST', 'Scanner', 'Movers, unusual volume, 52-week highs and lows'], ['IMAP', 'Sector heatmap', 'Relative strength by sector, 1D to 1Y'], ['CORR', 'Correlation', 'Matrix, clustering, rolling correlation'], ['RISK', 'Risk and beta', 'Volatility cone, drawdowns, VaR', true], ['ALRT', 'Alerts', 'Price and move alerts on your levels']]],
  ['Macro & geopolitics', [['GEO', 'Geopolitical risk map', 'Countries, sea lanes and themes from the news'], ['GSIM', 'Scenario simulator', 'Causal model with 3D network, ranges, sensitivity, portfolio stress'], ['HIST', 'History of shocks', '45 events and the measured market reaction'], ['CTRY', 'Country profile', 'World Bank macro data and shock exposure'], ['ECO', 'Economic calendar', 'Releases and macro dashboard'], ['CURVE', 'Treasury curve', 'Rates backdrop'], ['NEWS', 'News', 'Wire by theme']]],
  ['Portfolio & trading', [['PORT', 'Portfolio risk', 'P&L, VaR, frontier, stress tests'], ['DESK', 'Trading desk', 'Seven analysts, debate, risk desks, final call, journal, paper bots', true], ['LAB', 'Strategy lab', 'Rank strategies, walk-forward, bootstrap, regimes', true], ['RISK', 'Risk and beta', 'Regression beta, VaR, drawdown, capture, vol cone', true], ['ALRT', 'Alerts', 'Price and move alerts'], ['LP', 'Launchpad', 'Tile layouts of any functions']]],
  ['Tools', [['CALC', 'Calculators', 'Time value, loans, position size, returns, Kelly'], ['MENU', 'Function directory', 'Every function and ready-made workflows'], ['HELP', 'Help and commands', 'Command syntax and keys'], ['SET', 'Settings', 'Theme, refresh, risk-free rate, server status']]],
];
const FLOWS = [
  ['Is this company healthy?', ['FA', 'RATIO', 'HDS', 'DVD'], 'Read the statements, check margins, leverage and the two scores, then see who owns it and whether it pays out.'],
  ['What if a chokepoint closes?', ['GSIM', 'HIST', 'GEO', 'GLCO'], 'Run the scenario, compare with the closest past episodes, check the live news map and the commodity prices.'],
  ['Which countries are exposed to an oil shock?', ['CTRY', 'GSIM', 'FX', 'WEI'], 'Profile the country, run an energy scenario, look at its currency and index.'],
  ['Value a stock', ['DES', 'FA', 'RATIO', 'DCF', 'OPT'], 'Overview, statements, ratios, then a DCF, then the option market\'s view.'],
  ['Read a chart properly', ['CHART', 'DAY', 'LAB', 'ALRT'], 'Technical summary and levels on several timeframes, the intraday playbook, then test the rule out of sample before trusting it, and set alerts at the levels.'],
  ['Find a trade, then size it', ['DESK', 'LAB', 'DAY', 'RISK', 'DRV'], 'Let the committee argue, check the rule out of sample, measure beta and VaR, then express the view with options.'],
  ['Futures macro sweep', ['FUT', 'GLCO', 'GSIM'], 'FUT SCAN for carry and trend across 18 markets, COT for crowding, then the geopolitical drivers.'],
  ['Crypto positioning check', ['CRX', 'FUT', 'DESK'], 'Cycle and drawdown, funding and open interest, then the committee call.'],
  ['Stress my portfolio', ['PORT', 'GSIM', 'HIST'], 'Standard risk, then the scenario simulator\'s portfolio test, then how past shocks hit.'],
];
const MENUBAR = (() => {
  const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
  let openIdx = -1;
  function close() { openIdx = -1; $$('#menubar .mb').forEach(b => { b.setAttribute('aria-expanded', 'false'); b.classList.remove('on'); }); $$('#menubar .mdrop').forEach(d => { d.hidden = true; }); }
  function open(i) { close(); openIdx = i; const b = $$('#menubar .mb')[i], d = $$('#menubar .mdrop')[i]; b.setAttribute('aria-expanded', 'true'); b.classList.add('on'); d.hidden = false; const r = b.getBoundingClientRect(); d.style.top = $('#menubar').getBoundingClientRect().bottom + 'px'; d.style.left = Math.max(4, Math.min(r.left, innerWidth - d.offsetWidth - 6)) + 'px'; }
  function init() {
    const bar = $('#menubar'); if (!bar) return;
    bar.innerHTML = MENUS.map(([name, items], i) => `<div class="mnu"><button class="mb" aria-haspopup="true" aria-expanded="false" data-i="${i}">${name}</button><div class="mdrop" role="menu" hidden>${items.filter(it => APP.SCREENS[it[0]]).map(([c, t, d]) => `<button role="menuitem" data-code="${c}"><span class="mc">${c}</span><span class="mt">${t}</span><span class="md">${d}</span></button>`).join('')}</div></div>`).join('') + '<button class="mb mdir" data-code="MENU" title="Every function, with workflows">MENU</button>';
    bar.addEventListener('click', e => {
      const it = e.target.closest('[data-code]'); if (it) { close(); APP.open(it.dataset.code); return; }
      const b = e.target.closest('.mb[data-i]'); if (b) { +b.dataset.i === openIdx ? close() : open(+b.dataset.i); }
    });
    bar.addEventListener('mouseover', e => { const b = e.target.closest('.mb[data-i]'); if (b && openIdx >= 0 && +b.dataset.i !== openIdx) open(+b.dataset.i); });
    bar.addEventListener('keydown', e => {
      const mb = $$('#menubar .mb[data-i]'), cur = document.activeElement;
      if (e.key === 'Escape') { close(); cur && cur.blur && cur.blur(); return; }
      if (cur.classList.contains('mb') && cur.dataset.i != null) {
        const i = +cur.dataset.i;
        if (e.key === 'ArrowRight') { e.preventDefault(); const j = (i + 1) % mb.length; mb[j].focus(); if (openIdx >= 0) open(j); }
        else if (e.key === 'ArrowLeft') { e.preventDefault(); const j = (i + mb.length - 1) % mb.length; mb[j].focus(); if (openIdx >= 0) open(j); }
        else if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(i); const f = $$('#menubar .mdrop')[i].querySelector('button'); f && f.focus(); }
      } else if (cur.getAttribute('role') === 'menuitem') {
        const items = $$('button', cur.parentElement), k = items.indexOf(cur);
        if (e.key === 'ArrowDown') { e.preventDefault(); items[(k + 1) % items.length].focus(); } else if (e.key === 'ArrowUp') { e.preventDefault(); items[(k + items.length - 1) % items.length].focus(); }
        else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); const i = openIdx, j = (i + (e.key === 'ArrowRight' ? 1 : mb.length - 1)) % mb.length; open(j); $$('#menubar .mdrop')[j].querySelector('button').focus(); }
      }
    });
    document.addEventListener('mousedown', e => { if (openIdx >= 0 && !e.target.closest('#menubar')) close(); });
    document.addEventListener('keydown', e => { if (e.key === 'F10' || (e.key === 'm' && e.altKey)) { e.preventDefault(); const b = $('#menubar .mb'); b && b.focus(); } });
  }
  return { init, close };
})();

(() => {
  const { panel, kv, $, $$ } = APP;
  const esc = U.esc;

  // ================================================================= MENU
  APP.register('MENU', {
    title: 'Function directory', global: true,
    render(root) {
      const have = c => !!APP.SCREENS[c], title = c => APP.SCREENS[c] ? APP.SCREENS[c].title : c;
      root.innerHTML = `<div class="row mnrow"><input class="txt" id="mnQ" placeholder="Find a function: try 'ratio', 'oil', 'dividend', 'portfolio'…" aria-label="Find a function"><span class="muted small">Type the code in the command line, or press ✱ on a row. Security functions use the symbol shown in the header (e.g. <span class="key">MSFT FA</span>).</span></div>
        <div class="grid g3 mnwrap" id="mnGrid">${MENUS.map(([name, items]) => panel(name, `<table class="tbl"><tbody>${items.filter(it => have(it[0])).map(([c, t, d, sec]) => `<tr class="clk" data-open="${c}" data-q="${esc((c + ' ' + t + ' ' + d).toLowerCase())}"><td class="key">${c}</td><td><b>${esc(t)}</b>${sec ? ' <span class="pill" title="Works on the security in the header">SEC</span>' : ''}<div class="muted small wrap">${esc(d)}</div></td></tr>`).join('')}</tbody></table>`)).join('')}</div>
        ${panel('Workflows', `<div class="grid g2 mnflows">${FLOWS.map(([t, codes, d]) => `<div class="mnflow"><b>${esc(t)}</b><div class="row">${codes.filter(have).map((c, i) => `${i ? '<span class="muted">→</span>' : ''}<button class="btn ghost sm" data-open="${c}" title="${esc(title(c))}">${c}</button>`).join('')}</div><p class="muted small">${esc(d)}</p></div>`).join('')}</div>`)}
        <p class="hint">Bloomberg-style syntax works everywhere: <span class="key">AAPL US EQUITY FA</span>, <span class="key">NVDA RATIO</span>, <span class="key">GSIM</span>. This terminal runs on free market data (Yahoo Finance, World Bank, FRED) and is not a Bloomberg Terminal: there is no dealer pricing, no real-time depth for most markets and no proprietary analytics.</p>`;
      root.addEventListener('click', e => { const t = e.target.closest('[data-open]'); if (t) APP.open(t.dataset.open); });
      $('#mnQ').addEventListener('input', e => { const q = e.target.value.trim().toLowerCase(); $$('#mnGrid tr[data-q]').forEach(r => { r.hidden = q && !r.dataset.q.includes(q); }); });
      $('#mnQ').focus();
    },
  });

  // ================================================================= CALC
  const num = id => { const v = parseFloat(String($(id).value).replace(/,/g, '')); return isFinite(v) ? v : null; };
  const inp = (id, label, val, step = 'any', tip = '') => `<div class="field"><label for="${id}" title="${esc(tip)}">${label}</label><input class="num" id="${id}" type="text" inputmode="decimal" value="${val}"></div>`;
  const money = v => v == null || !isFinite(v) ? '—' : U.fmt(v, 2);

  function tvmSolve(t) {   // N, rate (annual %), PV, PMT, FV; m payments per year; type 0 = end, 1 = begin. Sign: money paid is negative.
    const { m, type } = t, i = t.rate == null ? null : t.rate / 100 / m;
    const fv = (n, i, pv, pmt) => i === 0 ? -(pv + pmt * n) : -(pv * Math.pow(1 + i, n) + pmt * (1 + i * type) * (Math.pow(1 + i, n) - 1) / i);
    if (t.solve === 'fv') return fv(t.n * m, i, t.pv, t.pmt);
    if (t.solve === 'pv') { const g = Math.pow(1 + i, t.n * m); return i === 0 ? -(t.fv + t.pmt * t.n * m) : -(t.fv + t.pmt * (1 + i * type) * (g - 1) / i) / g; }
    if (t.solve === 'pmt') { const g = Math.pow(1 + i, t.n * m); return i === 0 ? -(t.pv + t.fv) / (t.n * m) : -(t.fv + t.pv * g) * i / ((1 + i * type) * (g - 1)); }
    if (t.solve === 'n') { if (i === 0) return -(t.pv + t.fv) / t.pmt / m; const a = t.pmt * (1 + i * type) / i, num = a - t.fv, den = a + t.pv; if (num / den <= 0) return null; return Math.log(num / den) / Math.log(1 + i) / m; }
    if (t.solve === 'rate') {   // bisection on the annual rate
      let lo = -0.9, hi = 5; const f = r => fv(t.n * m, r / m, t.pv, t.pmt) - t.fv; if (f(lo) * f(hi) > 0) return null;
      for (let k = 0; k < 200; k++) { const mid = (lo + hi) / 2; (f(lo) * f(mid) <= 0) ? hi = mid : lo = mid; } return (lo + hi) / 2 * 100;
    }
    return null;
  }
  function amort(P, ratePct, years, m = 12) {
    const n = Math.round(years * m), i = ratePct / 100 / m, pay = i === 0 ? P / n : P * i / (1 - Math.pow(1 + i, -n)); let bal = P; const rows = []; let yi = 0, yp = 0;
    for (let k = 1; k <= n; k++) { const int = bal * i, pr = Math.min(bal, pay - int); bal -= pr; yi += int; yp += pr; if (k % m === 0 || k === n) { rows.push({ y: Math.ceil(k / m), pay: yi + yp, int: yi, pr: yp, bal: Math.max(0, bal) }); yi = 0; yp = 0; } }
    return { pay, total: pay * n, interest: pay * n - P, rows };
  }

  APP.register('CALC', {
    title: 'Financial calculators', global: true,
    render(root) {
      const sv = U.store.get('calc', {});
      root.innerHTML = `<div class="grid g2">
        ${panel('Time value of money', `<p class="note">Fill four boxes and leave the one to solve for empty-ish by choosing it below. Money you pay out is negative, money you receive is positive.</p>
          <div class="grid g2">${inp('tN', 'Years', sv.tN ?? 10)}${inp('tR', 'Annual rate, %', sv.tR ?? 6)}${inp('tPV', 'Present value', sv.tPV ?? -10000)}${inp('tPMT', 'Payment per period', sv.tPMT ?? -200)}${inp('tFV', 'Future value', sv.tFV ?? 0)}
          <div class="field"><label for="tM">Periods per year</label><select id="tM"><option value="1">1 (yearly)</option><option value="4">4</option><option value="12" selected>12 (monthly)</option><option value="52">52</option></select></div></div>
          <div class="row"><div class="seg" id="tSolve" role="group" aria-label="Solve for">${[['fv', 'Future value'], ['pv', 'Present value'], ['pmt', 'Payment'], ['n', 'Years'], ['rate', 'Rate']].map(([k, l]) => `<button data-k="${k}" class="${(sv.tS || 'fv') === k ? 'on' : ''}">${l}</button>`).join('')}</div><label class="muted small"><input type="checkbox" id="tB"> payments at start of period</label></div>
          <div class="calcout" id="tOut"></div>`)}
        ${panel('Loan or mortgage', `<div class="grid g2">${inp('lP', 'Amount', sv.lP ?? 250000)}${inp('lR', 'Annual rate, %', sv.lR ?? 7)}${inp('lY', 'Years', sv.lY ?? 20)}${inp('lX', 'Extra payment per month', sv.lX ?? 0, 'any', 'Paid on top of the scheduled payment')}</div><div class="calcout" id="lOut"></div><div class="cv sm"><canvas id="lCv"></canvas></div><div class="tblwrap short"><table class="tbl" id="lTbl"></table></div>`)}
        ${panel('Position size and risk', `<div class="grid g2">${inp('pA', 'Account size', sv.pA ?? 50000)}${inp('pR', 'Risk per trade, % of account', sv.pR ?? 1)}${inp('pE', 'Entry price', sv.pE ?? 100)}${inp('pS', 'Stop price', sv.pS ?? 95)}${inp('pT', 'Target price', sv.pT ?? 112)}${inp('pF', 'Fees round trip (per share)', sv.pF ?? 0)}</div><div class="calcout" id="pOut"></div>`)}
        ${panel('Returns, growth and bet size', `<div class="grid g2">${inp('rT', 'Total return, %', sv.rT ?? 80)}${inp('rY', 'Over years', sv.rY ?? 5)}${inp('rI', 'Inflation per year, %', sv.rI ?? 3)}${inp('rL', 'A loss of, %', sv.rL ?? 30)}${inp('kP', 'Win probability, %', sv.kP ?? 55)}${inp('kB', 'Win/loss payoff ratio', sv.kB ?? 1.5, 'any', 'Average win divided by average loss')}</div><div class="calcout" id="rOut"></div>`)}
      </div>`;
      let solve = sv.tS || 'fv';
      const save = () => U.store.set('calc', { tN: $('#tN').value, tR: $('#tR').value, tPV: $('#tPV').value, tPMT: $('#tPMT').value, tFV: $('#tFV').value, tS: solve, lP: $('#lP').value, lR: $('#lR').value, lY: $('#lY').value, lX: $('#lX').value, pA: $('#pA').value, pR: $('#pR').value, pE: $('#pE').value, pS: $('#pS').value, pT: $('#pT').value, pF: $('#pF').value, rT: $('#rT').value, rY: $('#rY').value, rI: $('#rI').value, rL: $('#rL').value, kP: $('#kP').value, kB: $('#kB').value });
      function tvm() {
        const t = { solve, m: +$('#tM').value, type: $('#tB').checked ? 1 : 0, n: num('#tN'), rate: num('#tR'), pv: num('#tPV') ?? 0, pmt: num('#tPMT') ?? 0, fv: num('#tFV') ?? 0 };
        ['tN', 'tR', 'tPV', 'tPMT', 'tFV'].forEach(id => { const k = { tN: 'n', tR: 'rate', tPV: 'pv', tPMT: 'pmt', tFV: 'fv' }[id]; $('#' + id).disabled = k === solve; $('#' + id).parentElement.style.opacity = k === solve ? 0.5 : 1; });
        const out = $('#tOut'); if ((solve !== 'n' && t.n == null) || (solve !== 'rate' && t.rate == null)) { out.innerHTML = '<span class="muted">Enter the other values.</span>'; return; }
        const r = tvmSolve(t); const lab = { fv: 'Future value', pv: 'Present value', pmt: 'Payment per period', n: 'Years', rate: 'Annual rate' }[solve];
        out.innerHTML = r == null || !isFinite(r) ? '<span class="down">No solution with these numbers (check the signs: money paid out and money received need opposite signs).</span>' : `<div class="calcbig"><span class="muted small">${lab}</span><b>${solve === 'rate' ? U.fmt(r, 3) + '%' : solve === 'n' ? U.fmt(r, 2) + ' years' : money(r)}</b></div>`;
      }
      function loan() {
        const P = num('#lP'), r = num('#lR'), y = num('#lY'), x = num('#lX') ?? 0, out = $('#lOut'); if (P == null || r == null || !y) { out.innerHTML = ''; return; }
        const a = amort(P, r, y); let bal = P, k = 0, ti = 0; const i = r / 1200;
        while (bal > 0.005 && k < 1200) { const int = bal * i, pr = Math.min(bal, a.pay + x - int); bal -= pr; ti += int; k++; }
        out.innerHTML = `<div class="grid g3"><div class="calcbig"><span class="muted small">Monthly payment</span><b>${money(a.pay)}</b></div><div class="calcbig"><span class="muted small">Total interest</span><b>${money(a.interest)}</b></div><div class="calcbig"><span class="muted small">Total paid</span><b>${money(a.total)}</b></div></div>
          ${x > 0 ? `<p class="interp small">With ${money(x)} extra each month the loan ends after <b>${(k / 12).toFixed(1)} years</b> instead of ${y}, and interest falls to ${money(ti)} (saving <b class="up">${money(a.interest - ti)}</b>).</p>` : ''}`;
        const col = CK.colors(); CK.xy($('#lCv'), { series: [{ name: 'Balance', data: [[0, P], ...a.rows.map(rw => [rw.y, rw.bal])], color: col.accent, fill: true }, { type: 'bar', name: 'Interest paid per year', data: a.rows.map(rw => [rw.y, rw.int]), color: col.down, barW: 0.5 }], xFmt: v => 'yr ' + Math.round(v), yFmt: v => U.fmtBig(v, 0), zeroY: true });
        $('#lTbl').innerHTML = `<thead><tr><th>Year</th><th class="r">Paid</th><th class="r">Interest</th><th class="r">Principal</th><th class="r">Balance</th></tr></thead><tbody>${a.rows.map(rw => `<tr><td>${rw.y}</td><td class="r">${money(rw.pay)}</td><td class="r">${money(rw.int)}</td><td class="r">${money(rw.pr)}</td><td class="r">${money(rw.bal)}</td></tr>`).join('')}</tbody>`;
      }
      function pos() {
        const A = num('#pA'), R = num('#pR'), E = num('#pE'), S = num('#pS'), T = num('#pT'), F = num('#pF') ?? 0, out = $('#pOut'); if ([A, R, E, S].some(v => v == null) || E === S) { out.innerHTML = '<span class="muted">Entry and stop must differ.</span>'; return; }
        const long = E > S, risk = Math.abs(E - S) + F, shares = Math.floor(A * R / 100 / risk), cost = shares * E, rr = T != null ? (long ? T - E : E - T) / Math.abs(E - S) : null;
        out.innerHTML = `<div class="grid g3"><div class="calcbig"><span class="muted small">${long ? 'Buy' : 'Short'} shares</span><b>${U.fmt(shares, 0)}</b></div><div class="calcbig"><span class="muted small">Position value</span><b>${money(cost)}</b></div><div class="calcbig"><span class="muted small">Money at risk</span><b class="down">${money(shares * risk)}</b></div></div>
          ${kv('Position as % of account', U.fmt(cost / A * 100, 1) + '%', cost > A ? 'down' : '')}${rr != null ? kv('Reward : risk to target', U.fmt(rr, 2) + ' : 1', rr >= 2 ? 'up' : rr < 1 ? 'down' : '') + kv('Win rate needed to break even', U.fmt(100 / (1 + rr), 0) + '%') + kv('Profit at target', money(shares * ((long ? T - E : E - T) - F)), 'up') : ''}
          ${cost > A ? '<p class="hint down">The position is larger than the account: the stop is tight relative to the risk budget, so this size needs leverage. Reduce the risk percentage or widen the stop.</p>' : ''}`;
      }
      function ret() {
        const T = num('#rT'), Y = num('#rY'), I = num('#rI') ?? 0, L = num('#rL'), P = num('#kP'), B = num('#kB'), out = $('#rOut'), rows = [];
        if (T != null && Y > 0 && T > -100) { const c = Math.pow(1 + T / 100, 1 / Y) - 1; rows.push(kv('Annualised return (CAGR)', U.fmt(c * 100, 2) + '%')); rows.push(kv('Real return after inflation', U.fmt(((1 + c) / (1 + I / 100) - 1) * 100, 2) + '% a year', U.cls(c - I / 100))); rows.push(kv('Years to double at this rate', c > 0 ? U.fmt(Math.log(2) / Math.log(1 + c), 1) : '—')); }
        if (L != null && L < 100) rows.push(kv(`Gain needed to recover a ${L}% loss`, '+' + U.fmt((1 / (1 - L / 100) - 1) * 100, 1) + '%', 'key'));
        if (P != null && B > 0) { const p = P / 100, f = p - (1 - p) / B; rows.push(kv('Kelly fraction of capital per bet', f > 0 ? U.fmt(f * 100, 1) + '%' : '0% (no edge)', f > 0 ? '' : 'down')); rows.push(kv('Half-Kelly (common practice)', f > 0 ? U.fmt(f * 50, 1) + '%' : '—')); rows.push(kv('Expected value per 1 risked', U.fmt(p * B - (1 - p), 3), U.cls(p * B - (1 - p)))); }
        out.innerHTML = rows.join('') + '<p class="hint">Kelly assumes you know the win rate and payoff exactly, which you never do: bet well below it. The Kelly bet maximises long-run growth but has painful drawdowns.</p>';
      }
      const all = () => { tvm(); loan(); pos(); ret(); save(); };
      root.addEventListener('input', all); root.addEventListener('change', all);
      $$('#tSolve button').forEach(b => b.addEventListener('click', () => { solve = b.dataset.k; $$('#tSolve button').forEach(x => x.classList.toggle('on', x === b)); all(); }));
      all();
    },
  });
})();
