/* ============================================================================
   Agula Terminal — company financials
   FA    full income statement, balance sheet and cash flow, annual / quarterly / trailing 12 months,
         common-size and growth views, any line charted
   RATIO ratio analysis: profitability, liquidity, leverage, efficiency, cash quality, growth, valuation,
         DuPont, Altman Z-score, Piotroski F-score, side-by-side comparison with other companies
   HDS   holders and insider transactions        DVD  dividends and splits
   Source: Yahoo Finance (company filings). Statements exist for operating companies, not indices or most funds.
   ========================================================================== */
'use strict';

(() => {
  const { panel, kv, $, $$ } = APP;
  const esc = U.esc, isN = U.isNum;
  const errBox = e => `<div class="empty err">${esc(e.message || e)}</div>`;
  const CLR = () => CK.colors();

  // ---------------------------------------------------------------- shared: statements -> lookups
  const STM = new Map();
  async function load(sym, freq) {
    const k = sym + '|' + freq; if (STM.has(k)) return STM.get(k);
    const p = HUB.statements(sym, freq).then(j => j, e => { STM.delete(k); throw e; }); STM.set(k, p); return p;
  }
  // line(j,'rev') -> array aligned to j.periods (null where missing); also .ttm
  function line(j, key) {
    for (const st of ['income', 'balance', 'cashflow']) { const r = (j.statements[st] || []).find(x => x.key === key); if (r) return r.values; }
    return j.periods.map(() => null);
  }
  const div = (a, b) => isN(a) && isN(b) && b !== 0 ? a / b : null;
  const sub = (a, b) => isN(a) && isN(b) ? a - b : null;
  const avg2 = (arr, i) => isN(arr[i]) && isN(arr[i - 1]) ? (arr[i] + arr[i - 1]) / 2 : isN(arr[i]) ? arr[i] : null;
  const cagr = (a, b, n) => isN(a) && isN(b) && a > 0 && b > 0 && n > 0 ? Math.pow(b / a, 1 / n) - 1 : null;
  const pctF = (v, d = 1) => isN(v) ? (v * 100).toFixed(d) + '%' : '—';
  const xF = (v, d = 2) => isN(v) ? v.toFixed(d) + '×' : '—';
  const dayF = v => isN(v) ? v.toFixed(0) + ' d' : '—';
  const per = (p, freq) => freq === 'quarterly' ? p.slice(0, 7) : p.slice(0, 4);
  const svgSpark = (vals, up = true) => {
    const a = vals.filter(isN); if (a.length < 2) return '';
    const lo = Math.min(...a), hi = Math.max(...a), W = 64, H = 16;
    const pts = vals.map((v, i) => isN(v) ? [i / (vals.length - 1) * W, H - 2 - (v - lo) / (hi - lo || 1) * (H - 4)] : null).filter(Boolean);
    return `<svg class="sprk" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" aria-hidden="true"><polyline fill="none" stroke="${up ? 'var(--up)' : 'var(--down)'}" stroke-width="1.3" points="${pts.map(p => p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' ')}"/></svg>`;
  };
  const shell = (root, id, extra = '') => { root.innerHTML = `<div class="grid ${id}"><div id="${id}Top"></div>${extra}</div>`; };
  const NODATA = (sym, e) => `<div class="empty">${esc(e.message || e)}<p class="hint">Financial statements exist for operating companies (try AAPL, MSFT, KO, JPM, 7203.T). Indices, currencies, commodities and most funds have none.</p></div>`;

  // ================================================================= FA
  const FA = { freq: 'annual', stmt: 'income', view: 'values', line: null, data: null };
  function faHTML(j) {
    const rows = j.statements[FA.stmt] || [], P = j.periods, n = P.length, ttm = FA.freq === 'quarterly' && j.ttm;
    const order = [...P.keys()].reverse(), cols = order.map(i => ({ i, label: per(P[i], FA.freq) }));
    const revRow = (j.statements.income || []).find(r => r.key === 'rev'), rev = revRow ? revRow.values : null;
    const stepBack = FA.freq === 'quarterly' ? 4 : 1;   // growth: versus the same quarter a year ago
    const fmtCell = (r, v, i) => {
      if (!isN(v)) return '<td class="r muted">—</td>';
      if (FA.view === 'common') { const d = div(v, rev ? rev[i] : null); return r.kind === 'ps' || r.kind === 'sh' || d == null ? `<td class="r muted">${r.kind === 'ps' ? U.fmt(v, 2) : r.kind === 'sh' ? U.fmtBig(v, 2) : '—'}</td>` : `<td class="r">${(d * 100).toFixed(1)}%</td>`; }
      if (FA.view === 'growth') { const p = i - stepBack >= 0 ? r.values[i - stepBack] : null; const g = isN(p) && p > 0 ? v / p - 1 : null; return g == null ? '<td class="r muted">—</td>' : `<td class="r ${U.cls(g)}">${U.fmtPct(g, 1)}</td>`; }
      return `<td class="r ${v < 0 ? 'down' : ''}">${r.kind === 'ps' ? U.fmt(v, 2) : U.fmtBig(v, 2)}</td>`;
    };
    const bold = new Set(['rev', 'gp', 'op', 'ni', 'ta', 'tl', 'eq', 'ocf', 'fcf', 'ebitda']);
    return `<div class="tblwrap"><table class="tbl fa"><thead><tr><th>${esc(j.currency)}${FA.view === 'values' ? ' (millions/billions)' : ''}</th>${ttm && FA.stmt !== 'balance' ? '<th class="r key">TTM</th>' : ''}${cols.map(c => `<th class="r">${c.label}</th>`).join('')}<th>Trend</th></tr></thead><tbody>
      ${rows.map(r => `<tr class="clk ${bold.has(r.key) ? 'b' : ''} ${FA.line === r.key ? 'self' : ''}" data-line="${r.key}"><td>${esc(r.label)}</td>${ttm && FA.stmt !== 'balance' ? `<td class="r key">${isN(j.ttm[r.key]) ? (r.kind === 'ps' ? U.fmt(j.ttm[r.key], 2) : U.fmtBig(j.ttm[r.key], 2)) : '—'}</td>` : ''}${cols.map(c => fmtCell(r, r.values[c.i], c.i)).join('')}<td>${svgSpark(r.values, (r.values.filter(isN).pop() || 0) >= (r.values.find(isN) || 0))}</td></tr>`).join('') || `<tr><td colspan="${n + 3}" class="muted">This statement is not available for ${esc(j.name)}.</td></tr>`}</tbody></table></div>`;
  }
  function faChart(j) {
    const box = $('#faChart'); if (!box) return; const rows = j.statements[FA.stmt] || [], r = rows.find(x => x.key === FA.line) || rows[0]; if (!r) { box.innerHTML = ''; return; }
    FA.line = r.key; const t = j.periods.map(p => Date.parse(p + 'T12:00:00Z'));
    $('#faChartP h3').textContent = `${r.label} · ${FA.freq}`;
    CK.xy($('#faCv'), { series: [{ type: 'bar', name: r.label, data: j.periods.map((p, i) => isN(r.values[i]) ? [t[i], r.values[i]] : null).filter(Boolean), signColor: true }], xTicks: t, xFmt: v => per(new Date(v).toISOString(), FA.freq), yFmt: v => r.kind === 'ps' ? U.fmt(v, 2) : U.fmtBig(v, 1), legend: false, zeroY: true, barW: 86400e3 * (FA.freq === 'quarterly' ? 40 : 130) });
  }
  async function faDraw(root, sym) {
    const top = $('#faTop'); top.innerHTML = '<div class="empty"><span class="spin"></span> Loading statements…</div>';
    let j; try { j = await load(sym, FA.freq); if (!j || !j.statements || !j.periods) throw new Error('No financial statements came back for ' + sym + '.'); } catch (e) { top.innerHTML = NODATA(sym, e); return; }
    if (APP.state.screen !== 'FA' || APP.state.sym !== sym) return; FA.data = j;
    top.innerHTML = `<div class="row fatool"><div class="seg" id="faFreq"><button data-v="annual" class="${FA.freq === 'annual' ? 'on' : ''}">Annual</button><button data-v="quarterly" class="${FA.freq === 'quarterly' ? 'on' : ''}">Quarterly + TTM</button></div>
      <div class="seg" id="faStmt"><button data-v="income" class="${FA.stmt === 'income' ? 'on' : ''}">Income statement</button><button data-v="balance" class="${FA.stmt === 'balance' ? 'on' : ''}">Balance sheet</button><button data-v="cashflow" class="${FA.stmt === 'cashflow' ? 'on' : ''}">Cash flow</button></div>
      <div class="seg" id="faView"><button data-v="values" class="${FA.view === 'values' ? 'on' : ''}">Values</button><button data-v="common" class="${FA.view === 'common' ? 'on' : ''}" title="Every line as a share of revenue">% of revenue</button><button data-v="growth" class="${FA.view === 'growth' ? 'on' : ''}" title="Change versus the previous period (quarterly: versus the same quarter a year earlier)">Growth</button></div>
      <span style="flex:1"></span><button class="btn ghost sm" id="faCsv">Export CSV</button></div>
      ${panel(`${esc(j.name)} · ${esc(j.symbol)}`, `<div id="faTbl">${faHTML(j)}</div><p class="hint">${esc(j.source)} · currency ${esc(j.currency)} · click a line to chart it. Lines that a company does not report are left out; banks and insurers use different statement layouts, so some lines will be missing for them.</p>`, { badge: FA.freq.toUpperCase() })}
      ${panel('Chart', '<div class="cv"><canvas id="faCv"></canvas></div>', { id: 'faChartP' })}<div id="faChart" hidden></div>`;
    const redo = () => faDraw(root, sym);
    $$('#faFreq button').forEach(b => b.addEventListener('click', () => { FA.freq = b.dataset.v; redo(); }));
    $$('#faStmt button').forEach(b => b.addEventListener('click', () => { FA.stmt = b.dataset.v; FA.line = null; redo(); }));
    $$('#faView button').forEach(b => b.addEventListener('click', () => { FA.view = b.dataset.v; $('#faTbl').innerHTML = faHTML(j); $$('#faView button').forEach(x => x.classList.toggle('on', x === b)); }));
    $('#faTbl').addEventListener('click', e => { const tr = e.target.closest('tr[data-line]'); if (tr) { FA.line = tr.dataset.line; $$('#faTbl tr').forEach(x => x.classList.toggle('self', x === tr)); faChart(j); } });
    $('#faCsv').addEventListener('click', () => { const rows = j.statements[FA.stmt] || []; APP.saveFile(`${sym}-${FA.stmt}-${FA.freq}.csv`, ['line,' + j.periods.join(','), ...rows.map(r => '"' + r.label + '",' + r.values.map(v => v == null ? '' : v).join(','))].join('\n')); });
    faChart(j);
  }
  // shared with DESK's fundamental analyst (and its point-in-time test): statements loader and ratio engine
  globalThis.FINCALC = { load, ratios, line };

  APP.register('FA', { title: 'Financial statements', render(root, { sym }) { shell(root, 'fa'); return faDraw(root, sym); }, onSym() { APP.open('FA'); } });

  // ================================================================= ratio engine
  // returns {periods, series:{key:[...]}, latest:{...}, scores:{altman, piotroski}}
  function ratios(j, info) {
    const P = j.periods, n = P.length, L = k => line(j, k), g = {};
    ['rev', 'cogs', 'gp', 'op', 'ni', 'ebitda', 'ebit', 'da', 'tax', 'pretax', 'intexp', 'epsd', 'shd', 'cash', 'cashsti', 'ar', 'inv', 'tca', 'ta', 'ap', 'tcl', 'tdebt', 'netdebt', 'tl', 're', 'eq', 'wc', 'shs', 'ocf', 'capex', 'fcf', 'buyback', 'div', 'dacf', 'sbc'].forEach(k => { g[k] = L(k); });
    const R = {}, set = (k, f) => { R[k] = P.map((_, i) => { try { const v = f(i); return isN(v) && isFinite(v) ? v : null; } catch (e) { return null; } }); };
    const op = i => isN(g.op[i]) ? g.op[i] : g.ebit[i];
    const sharesAt = i => isN(g.shs[i]) ? g.shs[i] : g.shd[i];
    set('gm', i => div(isN(g.gp[i]) ? g.gp[i] : sub(g.rev[i], g.cogs[i]), g.rev[i]));
    set('om', i => div(op(i), g.rev[i])); set('ebitdam', i => div(g.ebitda[i], g.rev[i])); set('nm', i => div(g.ni[i], g.rev[i]));
    set('roe', i => div(g.ni[i], avg2(g.eq, i))); set('roa', i => div(g.ni[i], avg2(g.ta, i)));
    set('roic', i => { const tr = div(g.tax[i], g.pretax[i]), t = isN(tr) ? U.clamp(tr, 0, 0.5) : 0.21, ic = sub(isN(g.tdebt[i]) ? g.tdebt[i] + (g.eq[i] || 0) : null, isN(g.cashsti[i]) ? g.cashsti[i] : g.cash[i]); return div(op(i) * (1 - t), ic); });
    set('cur', i => div(g.tca[i], g.tcl[i])); set('quick', i => div(isN(g.cashsti[i]) ? g.cashsti[i] + (g.ar[i] || 0) : (g.cash[i] || 0) + (g.ar[i] || 0), g.tcl[i])); set('cashr', i => div(isN(g.cashsti[i]) ? g.cashsti[i] : g.cash[i], g.tcl[i]));
    set('de', i => div(g.tdebt[i], g.eq[i])); set('lta', i => div(g.tl[i], g.ta[i])); set('nde', i => div(g.netdebt[i], g.ebitda[i])); set('icov', i => div(isN(g.ebit[i]) ? g.ebit[i] : op(i), isN(g.intexp[i]) ? Math.abs(g.intexp[i]) : null)); set('eqm', i => div(avg2(g.ta, i), avg2(g.eq, i)));
    set('at', i => div(g.rev[i], avg2(g.ta, i))); set('invt', i => div(g.cogs[i], avg2(g.inv, i)));
    const d365 = x => isN(x) ? x * 365 : null;
    set('dso', i => d365(div(g.ar[i], g.rev[i]))); set('dio', i => d365(div(g.inv[i], g.cogs[i]))); set('dpo', i => d365(div(g.ap[i], g.cogs[i]))); set('ccc', i => isN(R.dso[i]) ? R.dso[i] + (R.dio[i] || 0) - (R.dpo[i] || 0) : null);
    set('fcfm', i => div(g.fcf[i], g.rev[i])); set('ocfni', i => div(g.ocf[i], g.ni[i])); set('capexr', i => div(g.capex[i] == null ? null : Math.abs(g.capex[i]), g.rev[i])); set('accr', i => div(sub(g.ni[i], g.ocf[i]), avg2(g.ta, i)));
    set('payout', i => div(isN(g.div[i]) ? Math.abs(g.div[i]) : null, g.ni[i])); set('shret', i => div((isN(g.buyback[i]) ? Math.abs(g.buyback[i]) : 0) + (isN(g.div[i]) ? Math.abs(g.div[i]) : 0), g.fcf[i]));
    set('revg', i => i ? div(sub(g.rev[i], g.rev[i - 1]), Math.abs(g.rev[i - 1])) : null); set('nig', i => i && g.ni[i - 1] > 0 ? g.ni[i] / g.ni[i - 1] - 1 : null); set('epsg', i => i && g.epsd[i - 1] > 0 ? g.epsd[i] / g.epsd[i - 1] - 1 : null);
    const last = k => { const a = R[k]; for (let i = a.length - 1; i >= 0; i--) if (isN(a[i])) return a[i]; return null; };
    // ---- DuPont (3-step)
    const dup = P.map((_, i) => ({ nm: R.nm[i], at: R.at[i], eqm: R.eqm[i], roe: R.roe[i] }));
    // ---- Altman Z (public manufacturers) and Z'' (non-manufacturers / emerging markets)
    const i = n - 1, mcap = info && isN(info.marketCap) ? info.marketCap : null, TA = g.ta[i], TL = g.tl[i];
    const x1 = div(g.wc[i] != null ? g.wc[i] : sub(g.tca[i], g.tcl[i]), TA), x2 = div(g.re[i], TA), x3 = div(op(i), TA), x4m = div(mcap, TL), x4b = div(g.eq[i], TL), x5 = div(g.rev[i], TA);
    const z = [x1, x2, x3, x4m, x5].every(isN) ? 1.2 * x1 + 1.4 * x2 + 3.3 * x3 + 0.6 * x4m + 1.0 * x5 : null, z2 = [x1, x2, x3, x4b].every(isN) ? 6.56 * x1 + 3.26 * x2 + 6.72 * x3 + 1.05 * x4b : null;
    const fin = info && /financial|insurance|bank/i.test((info.sector || '') + ' ' + (info.industry || ''));
    // ---- Piotroski F-score (needs two years)
    let f = null;
    if (n >= 2) {
      const a = n - 1, b = n - 2, tests = [
        ['Return on assets is positive', isN(R.roa[a]) ? R.roa[a] > 0 : null],
        ['Operating cash flow is positive', isN(g.ocf[a]) ? g.ocf[a] > 0 : null],
        ['Return on assets improved', isN(R.roa[a]) && isN(R.roa[b]) ? R.roa[a] > R.roa[b] : null],
        ['Cash flow exceeds net income (earnings backed by cash)', isN(g.ocf[a]) && isN(g.ni[a]) ? g.ocf[a] > g.ni[a] : null],
        ['Debt-to-assets fell', (() => { const x = div(g.tdebt[a], g.ta[a]), y = div(g.tdebt[b], g.ta[b]); return isN(x) && isN(y) ? x < y : null; })()],
        ['Current ratio improved', isN(R.cur[a]) && isN(R.cur[b]) ? R.cur[a] > R.cur[b] : null],
        ['No new shares issued', isN(sharesAt(a)) && isN(sharesAt(b)) ? sharesAt(a) <= sharesAt(b) * 1.005 : null],
        ['Gross margin improved', isN(R.gm[a]) && isN(R.gm[b]) ? R.gm[a] > R.gm[b] : null],
        ['Asset turnover improved', isN(R.at[a]) && isN(R.at[b]) ? R.at[a] > R.at[b] : null]];
      f = { tests, score: tests.filter(t => t[1] === true).length, known: tests.filter(t => t[1] !== null).length };
    }
    return { P, R, last, dup, g, altman: { z, z2, fin, x: { x1, x2, x3, x4m, x5 } }, piotroski: f };
  }
  const RDEF = [
    ['Profitability', [['gm', 'Gross margin', pctF, 'Share of sales left after the direct cost of the product.', 1], ['om', 'Operating margin', pctF, 'Operating profit as a share of sales: what the business earns before interest and tax.', 1], ['ebitdam', 'EBITDA margin', pctF, 'Operating profit before depreciation and amortisation, as a share of sales.', 1], ['nm', 'Net margin', pctF, 'Final profit as a share of sales.', 1], ['roe', 'Return on equity', pctF, 'Net income divided by average shareholders\' equity. High values can come from debt as much as from skill: see DuPont.', 1], ['roa', 'Return on assets', pctF, 'Net income divided by average total assets.', 1], ['roic', 'Return on invested capital', pctF, 'After-tax operating profit divided by debt plus equity less cash. Compare with the company\'s cost of capital (about 8–10% for most large firms).', 1]]],
    ['Liquidity', [['cur', 'Current ratio', xF, 'Current assets divided by current liabilities. Below 1 means short-term bills exceed short-term assets.', 1], ['quick', 'Quick ratio', xF, 'Cash and receivables divided by current liabilities (excludes inventory).', 1], ['cashr', 'Cash ratio', xF, 'Cash and short-term investments divided by current liabilities.', 1]]],
    ['Leverage', [['de', 'Debt / equity', xF, 'Total debt divided by shareholders\' equity.', -1], ['lta', 'Liabilities / assets', pctF, 'Share of assets financed by anyone other than shareholders.', -1], ['nde', 'Net debt / EBITDA', xF, 'Years of operating earnings needed to repay net debt. Above 3–4 is generally seen as heavy outside utilities and infrastructure.', -1], ['icov', 'Interest cover', xF, 'EBIT divided by interest expense. Below 2 is thin.', 1]]],
    ['Efficiency', [['at', 'Asset turnover', xF, 'Sales per unit of average assets.', 1], ['invt', 'Inventory turnover', xF, 'Cost of sales divided by average inventory: how many times stock is sold per year.', 1], ['dso', 'Days sales outstanding', dayF, 'Days of sales still owed by customers.', -1], ['dio', 'Days inventory', dayF, 'Days of cost of sales held as stock.', -1], ['dpo', 'Days payables', dayF, 'Days of cost of sales still owed to suppliers.', 0], ['ccc', 'Cash conversion cycle', dayF, 'Days from paying suppliers to collecting from customers (days inventory + days sales outstanding − days payables). Lower is better; negative means customers fund the business.', -1]]],
    ['Cash flow quality', [['fcfm', 'Free-cash-flow margin', pctF, 'Operating cash flow minus capital spending, as a share of sales.', 1], ['ocfni', 'Operating cash flow / net income', xF, 'Persistently below 1 means profits are not turning into cash.', 1], ['capexr', 'Capex / revenue', pctF, 'Capital spending as a share of sales.', 0], ['accr', 'Accruals / assets', pctF, '(Net income − operating cash flow) over assets. High positive values often precede earnings disappointments.', -1], ['payout', 'Dividend payout', pctF, 'Dividends paid divided by net income.', 0], ['shret', 'Shareholder return / FCF', pctF, 'Dividends plus buybacks divided by free cash flow.', 0]]],
    ['Growth', [['revg', 'Revenue growth', pctF, 'Change in sales versus the previous year.', 1], ['nig', 'Net income growth', pctF, 'Change in net income versus the previous year (shown when the previous year was positive).', 1], ['epsg', 'Diluted EPS growth', pctF, 'Change in diluted earnings per share.', 1]]],
  ];
  const RMETA = Object.fromEntries(RDEF.flatMap(([, rows]) => rows.map(r => [r[0], r])));

  async function ratioDraw(root, sym) {
    const top = $('#raTop'); top.innerHTML = '<div class="empty"><span class="spin"></span> Loading statements…</div>';
    let j, info = null;
    try { [j, info] = await Promise.all([load(sym, 'annual'), HUB.profile(sym).catch(() => null)]); } catch (e) { top.innerHTML = NODATA(sym, e); return; }
    if (APP.state.screen !== 'RATIO' || APP.state.sym !== sym) return;
    const M = ratios(j, info), cols = M.P.map(p => p.slice(0, 4));
    const valRows = info ? [['P/E (trailing)', info.trailingPE, xF], ['P/E (forward)', info.forwardPE, xF], ['PEG', info.pegRatio, xF], ['Price / sales', info.priceToSalesTrailing12Months, xF], ['Price / book', info.priceToBook, xF], ['EV / EBITDA', info.enterpriseToEbitda, xF], ['EV / sales', info.enterpriseToRevenue, xF], ['Dividend yield', info.trailingAnnualDividendYield, pctF], ['Beta', info.beta, v => U.fmt(v, 2)]] : [];
    const fcfY = info && isN(info.freeCashflow) && isN(info.marketCap) ? info.freeCashflow / info.marketCap : null;
    // ----- DuPont
    const dl = M.dup[M.dup.length - 1], dp = M.dup[M.dup.length - 2];
    let dupTxt = '';
    if (dl && dp && [dl.nm, dl.at, dl.eqm, dp.nm, dp.at, dp.eqm].every(isN) && dl.nm > 0 && dp.nm > 0) {
      const lg = (a, b) => Math.log(a / b), tot = lg(dl.roe, dp.roe), parts = [['profit margin', lg(dl.nm, dp.nm)], ['asset turnover', lg(dl.at, dp.at)], ['leverage', lg(dl.eqm, dp.eqm)]];
      dupTxt = `Return on equity went from ${pctF(dp.roe)} to ${pctF(dl.roe)}. ${parts.map(([n, v]) => `${n}: <b class="${U.cls(v)}">${v >= 0 ? '+' : '−'}${Math.abs(v / (tot || 1) * 100).toFixed(0)}%</b> of the change`).join(', ')}. ${Math.abs(parts[2][1]) > Math.abs(tot) * 0.5 ? 'Mostly leverage: the return rose by using more borrowed money, which is riskier than a better business.' : 'Mostly operating: the change comes from margins or asset use rather than from borrowing.'}`;
    } else dupTxt = 'Not enough positive, comparable years to split the change in return on equity.';
    const az = M.altman, zZone = z => z == null ? ['n/a', 'muted'] : z > 2.99 ? ['Safe zone', 'up'] : z >= 1.81 ? ['Grey zone', 'key'] : ['Distress zone', 'down'], z2Zone = z => z == null ? ['n/a', 'muted'] : z > 2.6 ? ['Safe zone', 'up'] : z >= 1.1 ? ['Grey zone', 'key'] : ['Distress zone', 'down'];
    const zz = zZone(az.z), zz2 = z2Zone(az.z2), pf = M.piotroski;
    top.innerHTML = `<div class="row fatool"><span class="muted small">Annual statements, ${cols[0]}–${U.last(cols)}. All ratios are computed in the browser from the statements; hover a name for its meaning.</span><span style="flex:1"></span><input class="txt" id="raCmp" placeholder="Compare with: MSFT, GOOGL…" aria-label="Companies to compare with" style="max-width:240px"><button class="btn sm" id="raCmpBtn">Compare</button></div>
      <div class="grid g3 rasum">
        ${panel('Valuation (live)', valRows.length ? valRows.map(([l, v, f]) => kv(l, isN(v) ? f(v) : '—')).join('') + kv('FCF yield', pctF(fcfY)) : '<div class="empty small">No valuation data.</div>', { badge: 'YAHOO' })}
        ${panel('Altman Z-score', `<div class="rabig ${zz[1]}">${isN(az.z) && !az.fin ? az.z.toFixed(2) : '—'}</div><div class="${zz[1]} small">${az.fin ? 'Not meaningful for banks and insurers' : zz[0]}</div>
          ${kv('Z′′ (non-manufacturer)', isN(az.z2) && !az.fin ? `<span class="${zz2[1]}">${az.z2.toFixed(2)} · ${zz2[0]}</span>` : '—')}
          ${isN(az.x.x1) ? `<div class="subh">Inputs (${cols[cols.length - 1]})</div>${kv('Working capital / assets', U.fmt(az.x.x1, 3))}${kv('Retained earnings / assets', U.fmt(az.x.x2, 3))}${kv('EBIT / assets', U.fmt(az.x.x3, 3))}${kv('Market value / liabilities', U.fmt(az.x.x4m, 3))}${kv('Sales / assets', U.fmt(az.x.x5, 3))}` : ''}
          <p class="hint">A 1968 formula for the chance of bankruptcy within two years: above 2.99 safe, 1.81–2.99 grey, below 1.81 distress. Built on US manufacturers; treat as a screen, not a verdict.</p>`)}
        ${panel('Piotroski F-score', pf ? `<div class="rabig ${pf.score >= 7 ? 'up' : pf.score <= 3 ? 'down' : 'key'}">${pf.score}<span class="muted small"> / ${pf.known === 9 ? 9 : pf.known + ' known'}</span></div><div class="small muted">${pf.score >= 7 ? 'Strong financial trend' : pf.score >= 4 ? 'Middling' : 'Weak financial trend'}</div>${pf.tests.map(t => `<div class="rapf"><span class="${t[1] === true ? 'up' : t[1] === false ? 'down' : 'muted'}">${t[1] === true ? '✓' : t[1] === false ? '✗' : '–'}</span> ${esc(t[0])}</div>`).join('')}<p class="hint">Nine yes/no tests of profitability, balance sheet and efficiency (2000). 8–9 is strong, 0–2 weak. A dash means the data were missing.</p>` : '<div class="empty small">Needs two years of statements.</div>')}
      </div>
      ${panel('Ratio history', `<div class="tblwrap"><table class="tbl rat"><thead><tr><th>Ratio</th>${cols.slice().reverse().map(c => `<th class="r">${c}</th>`).join('')}<th>Trend</th></tr></thead><tbody>
        ${RDEF.map(([grp, rows]) => `<tr class="sep"><td colspan="${cols.length + 2}"><span class="subh" style="margin:6px 0 0">${grp}</span></td></tr>${rows.map(([k, lab, f, tip, dir]) => { const a = M.R[k]; if (!a.some(isN)) return ''; const fst = a.find(isN), lst = M.last(k), good = dir === 0 || fst == null || lst == null ? null : (lst - fst) * dir > 0;
          return `<tr class="clk" data-r="${k}" title="${esc(tip)}"><td>${lab}</td>${a.slice().reverse().map(v => `<td class="r">${isN(v) ? f(v) : '—'}</td>`).join('')}<td>${svgSpark(a, good !== false)}</td></tr>`; }).join('')}`).join('')}</tbody></table></div>
        <p class="hint">Click a row to chart it. Arrows of improvement are judged by the usual direction for that ratio; some, such as payout and capex, have no universal "better".</p>`, { id: 'raHist' })}
      <div class="grid g2">
        ${panel('Selected ratio', '<div class="cv"><canvas id="raCv"></canvas></div>', { id: 'raChartP' })}
        ${panel('DuPont: where does return on equity come from?', `<div class="tblwrap"><table class="tbl"><thead><tr><th>Year</th><th class="r" title="Net income / sales">Net margin</th><th class="r" title="Sales / average assets">× Asset turnover</th><th class="r" title="Average assets / average equity">× Leverage</th><th class="r">= ROE</th></tr></thead><tbody>${M.dup.map((d, i) => ({ d, y: cols[i] })).reverse().map(({ d, y }) => `<tr><td>${y}</td><td class="r">${pctF(d.nm)}</td><td class="r">${xF(d.at)}</td><td class="r">${xF(d.eqm)}</td><td class="r"><b>${pctF(d.roe)}</b></td></tr>`).join('')}</tbody></table></div><p class="interp small">${dupTxt}</p>`)}
      </div>
      <div id="raCmpOut"></div>`;
    $$('#raHist tr[data-r]').forEach(tr => tr.addEventListener('click', () => { $$('#raHist tr').forEach(x => x.classList.toggle('self', x === tr)); drawRatioChart(M, tr.dataset.r, j); }));
    drawRatioChart(M, 'roe', j);
    const cmp = async () => {
      const list = [...new Set($('#raCmp').value.toUpperCase().split(/[\s,;]+/).map(x => x.trim()).filter(Boolean).map(x => HUB.resolve(x)).filter(Boolean))].filter(x => x !== sym).slice(0, 4), out = $('#raCmpOut');
      if (!list.length) { out.innerHTML = ''; return; } out.innerHTML = '<div class="muted small"><span class="spin"></span> Loading…</div>';
      const all = await Promise.all([sym, ...list].map(async s => { try { const [jj, ii] = await Promise.all([s === sym ? j : load(s, 'annual'), s === sym ? info : HUB.profile(s).catch(() => null)]); return { s, M: ratios(jj, ii), ii }; } catch (e) { return { s, err: e.message }; } }));
      const keys = RDEF.flatMap(([, r]) => r.map(x => x[0]));
      out.innerHTML = panel('Side by side (latest year)', `<div class="tblwrap"><table class="tbl"><thead><tr><th>Ratio</th>${all.map(a => `<th class="r">${esc(a.s)}</th>`).join('')}</tr></thead><tbody>
        ${RDEF.map(([grp, rows]) => `<tr class="sep"><td colspan="${all.length + 1}"><span class="subh" style="margin:6px 0 0">${grp}</span></td></tr>${rows.map(([k, lab, f, tip]) => `<tr title="${esc(tip)}"><td>${lab}</td>${all.map(a => `<td class="r">${a.err ? '—' : f(a.M.last(k)) }</td>`).join('')}</tr>`).join('')}`).join('')}
        <tr class="sep"><td colspan="${all.length + 1}"><span class="subh" style="margin:6px 0 0">Scores and valuation</span></td></tr>
        <tr><td>Altman Z</td>${all.map(a => `<td class="r">${a.err || a.M.altman.fin || !isN(a.M.altman.z) ? '—' : a.M.altman.z.toFixed(2)}</td>`).join('')}</tr><tr><td>Piotroski F</td>${all.map(a => `<td class="r">${a.err || !a.M.piotroski ? '—' : a.M.piotroski.score + '/' + a.M.piotroski.known}</td>`).join('')}</tr>
        <tr><td>P/E</td>${all.map(a => `<td class="r">${a.ii && isN(a.ii.trailingPE) ? xF(a.ii.trailingPE, 1) : '—'}</td>`).join('')}</tr><tr><td>EV/EBITDA</td>${all.map(a => `<td class="r">${a.ii && isN(a.ii.enterpriseToEbitda) ? xF(a.ii.enterpriseToEbitda, 1) : '—'}</td>`).join('')}</tr></tbody></table></div>${all.some(a => a.err) ? `<p class="hint down">${all.filter(a => a.err).map(a => esc(a.s) + ': ' + esc(a.err)).join(' · ')}</p>` : ''}`);
    };
    $('#raCmpBtn').addEventListener('click', cmp); $('#raCmp').addEventListener('keydown', e => { if (e.key === 'Enter') cmp(); });
  }
  function drawRatioChart(M, k, j) {
    const el = $('#raCv'); if (!el) return; const m = RMETA[k]; if (!m) return; const a = M.R[k], t = M.P.map(p => Date.parse(p + 'T12:00:00Z'));
    $('#raChartP h3').textContent = m[1];
    const pts = a.map((v, i) => isN(v) ? [t[i], v] : null).filter(Boolean);
    if (pts.length < 2) { el.parentElement.innerHTML = '<div class="empty small">Not enough years.</div>'; return; }
    CK.xy(el, { series: [{ name: m[1], data: pts, color: CLR().accent, points: true, width: 2 }], xTicks: t, xFmt: v => new Date(v).getUTCFullYear(), yFmt: v => m[2] === pctF ? (v * 100).toFixed(0) + '%' : m[2] === dayF ? v.toFixed(0) : v.toFixed(1), legend: false, hlines: m[2] === pctF ? [{ y: 0 }] : [] });
  }
  APP.register('RATIO', { title: 'Ratio analysis', render(root, { sym }) { shell(root, 'ra'); return ratioDraw(root, sym); }, onSym() { APP.open('RATIO'); } });

  // ================================================================= HDS
  const num = v => isN(v) ? v : null;
  async function hdsDraw(root, sym) {
    const top = $('#hdTop'); top.innerHTML = '<div class="empty"><span class="spin"></span> Loading holders…</div>';
    let j; try { j = await HUB.holders(sym); } catch (e) { top.innerHTML = `<div class="empty">${esc(e.message)}<p class="hint">Holder data is reported for listed companies, mainly in the US (13F and Form 4 filings).</p></div>`; return; }
    if (APP.state.screen !== 'HDS' || APP.state.sym !== sym) return;
    const pctCell = v => isN(v) ? (v * 100).toFixed(2) + '%' : '—';
    const holdersTbl = (rows, title) => rows.length ? `<div class="tblwrap short"><table class="tbl"><thead><tr><th>${title}</th><th class="r">Shares</th><th class="r">% of shares</th><th class="r">Value</th><th class="r" title="Change in position at the last report">Change</th><th>Reported</th></tr></thead><tbody>${rows.map(r => `<tr><td>${esc(r.holder || '—')}</td><td class="r">${isN(r.shares) ? U.fmtBig(r.shares, 2) : '—'}</td><td class="r">${pctCell(r.pct)}</td><td class="r">${isN(r.value) ? U.fmtBig(r.value, 2) : '—'}</td><td class="r ${U.cls(r.change)}">${isN(r.change) ? U.fmtPct(r.change, 1) : '—'}</td><td class="muted">${esc(r.date || '')}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty small">No data.</div>';
    const kind = t => { const s = (t || '').toLowerCase(); return /sale|sold|dispos/.test(s) ? 'sell' : /purchase|buy|acqui/.test(s) && !/award|grant/.test(s) ? 'buy' : /gift/.test(s) ? 'gift' : /award|grant|exercise|conver|option/.test(s) ? 'award' : 'other'; };
    const tx = j.transactions.map(t => ({ ...t, k: kind(t.text) })), buy = tx.filter(t => t.k === 'buy').reduce((s, t) => s + (num(t.value) || 0), 0), sell = tx.filter(t => t.k === 'sell').reduce((s, t) => s + (num(t.value) || 0), 0);
    const nb = tx.filter(t => t.k === 'buy').length, ns = tx.filter(t => t.k === 'sell').length;
    top.innerHTML = `<div class="grid g3">
      ${panel('Ownership', (j.major || []).map(m => kv(esc(m.label), isN(m.value) ? (m.pct ? (m.value * 100).toFixed(2) + '%' : U.fmtBig(m.value, 0)) : '—')).join('') || '<div class="empty small">No summary available.</div>', { badge: 'FILINGS' })}
      ${panel('Insider activity', `${kv('Open-market purchases', `${nb}${buy ? ' · ' + U.fmtBig(buy, 2) : ''}`, 'up')}${kv('Sales', `${ns}${sell ? ' · ' + U.fmtBig(sell, 2) : ''}`, 'down')}${kv('Net', buy || sell ? `<span class="${U.cls(buy - sell)}">${buy - sell >= 0 ? '+' : '−'}${U.fmtBig(Math.abs(buy - sell), 2)}</span>` : '—')}<p class="hint">From the recent transactions listed below. Insider sales are routine (diversification, taxes, pre-planned programs); open-market purchases carry more information, and clusters of buying by several executives are the strongest signal.</p>`)}
      ${panel('Largest institutions', '<div class="cv sm"><canvas id="hdCv"></canvas></div>')}</div>
      ${panel('Institutional holders', holdersTbl(j.institutions, 'Institution'))}
      ${j.funds.length ? panel('Mutual funds', holdersTbl(j.funds, 'Fund')) : ''}
      ${panel('Insider transactions', tx.length ? `<div class="tblwrap short"><table class="tbl"><thead><tr><th>Date</th><th>Insider</th><th>Position</th><th>Type</th><th class="r">Shares</th><th class="r">Value</th></tr></thead><tbody>${tx.map(t => `<tr><td class="mono">${esc(t.date || '')}</td><td>${esc(t.insider || '—')}</td><td class="muted">${esc(t.position || '')}</td><td class="${t.k === 'buy' ? 'up' : t.k === 'sell' ? 'down' : 'muted'}">${esc(t.text || t.k)}</td><td class="r">${isN(t.shares) ? U.fmtBig(t.shares, 2) : '—'}</td><td class="r">${isN(t.value) ? U.fmtBig(t.value, 2) : '—'}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty small">No transactions reported.</div>')}
      ${j.roster.length ? panel('Insider roster', `<div class="tblwrap short"><table class="tbl"><thead><tr><th>Name</th><th>Position</th><th>Last transaction</th><th class="r">Shares owned directly</th></tr></thead><tbody>${j.roster.map(r => `<tr><td>${esc(r.name || '')}</td><td class="muted">${esc(r.position || '')}</td><td class="muted">${esc(r.last || '')} ${esc(r.date || '')}</td><td class="r">${isN(r.shares) ? U.fmtBig(r.shares, 2) : '—'}</td></tr>`).join('')}</tbody></table></div>`) : ''}
      <p class="hint">${esc(j.source)}. Institutional positions are filed quarterly with a delay of up to 45 days, so they show where owners stood weeks ago.</p>`;
    const top8 = j.institutions.filter(r => isN(r.pct)).slice(0, 8);
    if (top8.length && $('#hdCv')) CK.bars($('#hdCv'), { horizontal: true, labels: top8.map(r => (r.holder || '').slice(0, 20)), values: top8.map(r => r.pct * 100), fmt: v => v.toFixed(1) + '%', colors: top8.map(() => CLR().accent), padL: 130 });
  }
  APP.register('HDS', { title: 'Holders and insiders', render(root, { sym }) { shell(root, 'hd'); return hdsDraw(root, sym); }, onSym() { APP.open('HDS'); } });

  // ================================================================= DVD
  async function dvdDraw(root, sym) {
    const top = $('#dvTop'); top.innerHTML = '<div class="empty"><span class="spin"></span> Loading dividends…</div>';
    let j; try { j = await HUB.dividends(sym); } catch (e) { top.innerHTML = errBox(e); return; }
    if (APP.state.screen !== 'DVD' || APP.state.sym !== sym) return;
    const d = j.dividends || [], sp = j.splits || [], info = j.info || {};
    if (!d.length && !sp.length) { top.innerHTML = `<div class="empty">${esc(sym)} has paid no dividends and made no splits in the data provider's history.</div>`; return; }
    const byYear = {}; d.forEach(([t, v]) => { const y = new Date(t).getUTCFullYear(); byYear[y] = (byYear[y] || 0) + v; });
    const thisY = new Date().getUTCFullYear(), years = Object.keys(byYear).map(Number).sort((a, b) => a - b), full = years.filter(y => y < thisY);
    let streak = 0; for (let i = full.length - 1; i > 0; i--) { if (byYear[full[i]] >= byYear[full[i - 1]] * 0.999) streak++; else break; }
    const last = full.length ? byYear[U.last(full)] : null, g = n => full.length > n ? cagr(byYear[full[full.length - 1 - n]], last, n) : null;
    const px = info.currentPrice ?? info.regularMarketPrice, ttm = d.filter(x => x[0] > Date.now() - 365 * 864e5).reduce((s, x) => s + x[1], 0);
    const freq = d.length > 4 ? (() => { const gaps = d.slice(-6).map((x, i, a) => i ? (x[0] - a[i - 1][0]) / 864e5 : null).filter(Boolean).sort((a, b) => a - b), m = gaps[Math.floor(gaps.length / 2)]; return m < 45 ? 'monthly' : m < 120 ? 'quarterly' : m < 220 ? 'semi-annual' : 'annual'; })() : '—';
    top.innerHTML = `<div class="grid g3">
      ${panel('Summary', `${kv('Last 12 months paid', ttm ? U.fmt(ttm, 3) + ' ' + esc(info.currency || '') : '—')}${kv('Yield on current price', px && ttm ? pctF(ttm / px, 2) : '—')}${kv('Indicated annual rate', isN(info.dividendRate) ? U.fmt(info.dividendRate, 3) : '—')}${kv('Payout ratio (earnings)', isN(info.payoutRatio) ? pctF(info.payoutRatio, 0) : '—')}${kv('Payment frequency', freq)}${kv('Last payment', d.length ? new Date(U.last(d)[0]).toISOString().slice(0, 10) + ' · ' + U.fmt(U.last(d)[1], 4) : '—')}`)}
      ${panel('Growth', `${kv('Years of non-decreasing dividends', streak ? streak + ' yr' : '0', streak >= 10 ? 'up' : '')}${kv('1-year growth', pctF(g(1)))}${kv('3-year CAGR', pctF(g(3)))}${kv('5-year CAGR', pctF(g(5)))}${kv('10-year CAGR', pctF(g(10)))}<p class="hint">Annual totals of the dividends actually paid, so special dividends distort single years.</p>`)}
      ${panel('Splits', sp.length ? `<table class="tbl"><tbody>${sp.slice().reverse().slice(0, 10).map(([t, v]) => `<tr><td class="mono">${new Date(t).toISOString().slice(0, 10)}</td><td class="r">${v >= 1 ? v + ' for 1' : '1 for ' + U.fmt(1 / v, 0) + ' (reverse)'}</td></tr>`).join('')}</tbody></table>` : '<div class="empty small">No splits.</div>')}</div>
      ${panel('Dividends per year', '<div class="cv"><canvas id="dvYear"></canvas></div>')}
      ${panel('Every payment', '<div class="cv"><canvas id="dvAll"></canvas></div>')}
      <p class="hint">${esc(j.source || 'Yahoo Finance')}. Per-share amounts are adjusted for splits by the data provider.</p>`;
    const col = CLR();
    if (years.length) CK.xy($('#dvYear'), { series: [{ type: 'bar', name: 'per share', data: years.map(y => [Date.UTC(y, 6, 1), byYear[y]]), color: col.accent, barW: 86400e3 * 200 }], xTicks: years.filter((y, i) => years.length < 14 || i % 2 === 0).map(y => Date.UTC(y, 6, 1)), xFmt: v => new Date(v).getUTCFullYear(), yFmt: v => U.fmt(v, 2), legend: false, zeroY: true });
    if (d.length) CK.xy($('#dvAll'), { series: [{ type: 'bar', name: 'dividend', data: d.map(([t, v]) => [t, v]), color: col.key, barW: 86400e3 * 20 }], xFmt: v => new Date(v).getUTCFullYear(), yFmt: v => U.fmt(v, 3), legend: false });
  }
  APP.register('DVD', { title: 'Dividends and splits', render(root, { sym }) { shell(root, 'dv'); return dvdDraw(root, sym); }, onSym() { APP.open('DVD'); } });
})();
