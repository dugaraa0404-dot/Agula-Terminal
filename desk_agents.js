/* ============================================================================
   Agula Terminal — DESK agents: the committee's analysts as plain functions
   Technical · Fundamental · News sentiment · Macro and geopolitics · Derivatives · Crypto · Risk officer.
   Each analyst returns a score from -100 (bearish) to +100 (bullish), a confidence, and the evidence behind
   the score as signed points, so the Bull and the Bear can argue from facts rather than from adjectives.
   A weighted vote, three risk desks, a self-review and a journal that grades past calls close the loop.
   Rule-based: no AI model is called. No DOM, no network: also loads in Node for tests.
   ========================================================================== */
'use strict';

const AGENTS = (() => {
  const isNum = x => typeof x === 'number' && isFinite(x);
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN;
  const pc = (v, d = 0) => (v >= 0 ? '+' : '−') + (Math.abs(v) * 100).toFixed(d) + '%';
  const mk = (id, name, score, conf, ev, meta = {}) => ({ id, name, score: score == null ? null : clamp(Math.round(score), -100, 100), conf, ev, ...meta });
  const na = (id, name, why) => ({ id, name, score: null, conf: 0, ev: [], na: why });
  const sum = ev => ev.reduce((s, e) => s + e.w, 0);
  const R = () => (typeof RISKE !== 'undefined' ? RISKE : require('./risk_engine.js'));
  const NE = () => (typeof NEWSE !== 'undefined' ? NEWSE : require('./news_engine.js'));
  const DE = () => (typeof DeskEngine !== 'undefined' ? DeskEngine : require('./desk_engine.js'));

  // ------------------------------------------------------------- technical
  function technical(bars) {
    const n = bars.length; if (n < 60) return na('tech', 'Technical analyst', `Only ${n} daily bars; at least 60 are needed.`);
    const ind = DE().indicators(bars), i = n - 1, c = ind.c[i], s50 = ind.sma50[i], s200 = ind.sma200[i], ev = [], add = (t, w) => ev.push({ t, w });
    if (s200 != null) add(c > s200 ? `Price is above its 200-day average (${pc(c / s200 - 1, 1)})` : `Price is below its 200-day average (${pc(c / s200 - 1, 1)})`, c > s200 ? 20 : -20);
    if (s50 != null) add(c > s50 ? 'Price is above its 50-day average' : 'Price is below its 50-day average', c > s50 ? 15 : -15);
    if (s50 != null && s200 != null) add(s50 > s200 ? '50-day average is above the 200-day (uptrend structure)' : '50-day average is below the 200-day (downtrend structure)', s50 > s200 ? 10 : -10);
    const r12 = n > 252 ? ind.c[i - 21] / ind.c[i - 252] - 1 : null, r3 = n > 63 ? c / ind.c[i - 63] - 1 : null;
    if (r12 != null) add(`12-month return skipping the last month: ${pc(r12, 0)}`, Math.tanh(r12 / 0.3) * 20);
    if (r3 != null) add(`3-month return: ${pc(r3, 0)}`, Math.tanh(r3 / 0.15) * 10);
    const rs = ind.rsi[i]; if (rs != null) { if (rs > 75) add(`RSI ${rs.toFixed(0)}: stretched upward, a pullback is likelier`, -10); else if (rs < 30) add(`RSI ${rs.toFixed(0)}: oversold, a bounce is likelier`, 10); }
    const mh = ind.macd[i]; if (mh != null) add(mh > 0 ? 'MACD histogram is positive' : 'MACD histogram is negative', mh > 0 ? 8 : -8);
    const hi = Math.max(...ind.c.slice(-252)), lo = Math.min(...ind.c.slice(-252)), dh = c / hi - 1;
    if (dh > -0.03) add(`Within ${(-dh * 100).toFixed(1)}% of the 52-week high`, 6); else if (dh < -0.3) add(`${(-dh * 100).toFixed(0)}% below the 52-week high`, -6);
    return mk('tech', 'Technical analyst', sum(ev), n >= 250 ? 0.8 : 0.5, ev, { meta: { c, s50, s200, r12, r3, rsi: rs, atr: ind.atr[i], atrPct: ind.atr[i] != null ? ind.atr[i] / c : null, hi, lo, dh } });
  }

  // ------------------------------------------------------------- fundamental, judged against the company's own sector
  // A 20% net margin is ordinary for software and extraordinary for a grocer; a P/E of 12 is cheap for software and normal
  // for a bank. So every test compares the company with a benchmark for its business:
  //   1. Damodaran's industry averages (NYU Stern, ~95 US industries) when they could be loaded: ROIC against the industry's
  //      cost of capital, net margin, ROE and revenue growth;
  //   2. otherwise, and for P/E, free-cash-flow margin and leverage, approximate medians of US large caps by Yahoo sector.
  // The approximate table is a starting point written into the code, not live data; the evidence says which one was used.
  const SECTOR_BENCH = {   // roic, roe, nm (net margin), fcfm, revg (revenue growth), de (book debt / equity), pe (trailing), wacc
    'Technology': { roic: 0.14, roe: 0.18, nm: 0.12, fcfm: 0.15, revg: 0.08, de: 0.4, pe: 30, wacc: 0.095 },
    'Communication Services': { roic: 0.09, roe: 0.12, nm: 0.10, fcfm: 0.12, revg: 0.05, de: 0.8, pe: 20, wacc: 0.085 },
    'Consumer Cyclical': { roic: 0.10, roe: 0.16, nm: 0.06, fcfm: 0.06, revg: 0.06, de: 0.8, pe: 20, wacc: 0.09 },
    'Consumer Defensive': { roic: 0.11, roe: 0.18, nm: 0.06, fcfm: 0.06, revg: 0.04, de: 0.8, pe: 21, wacc: 0.07 },
    'Healthcare': { roic: 0.09, roe: 0.14, nm: 0.08, fcfm: 0.10, revg: 0.06, de: 0.6, pe: 24, wacc: 0.085 },
    'Financial Services': { roic: null, roe: 0.11, nm: 0.18, fcfm: null, revg: 0.05, de: null, pe: 14, wacc: 0.085 },
    'Industrials': { roic: 0.11, roe: 0.17, nm: 0.08, fcfm: 0.08, revg: 0.05, de: 0.7, pe: 22, wacc: 0.085 },
    'Energy': { roic: 0.10, roe: 0.14, nm: 0.09, fcfm: 0.09, revg: 0.03, de: 0.4, pe: 12, wacc: 0.09 },
    'Utilities': { roic: 0.05, roe: 0.09, nm: 0.11, fcfm: null, revg: 0.04, de: 1.4, pe: 18, wacc: 0.065 },
    'Real Estate': { roic: 0.04, roe: 0.06, nm: 0.18, fcfm: null, revg: 0.05, de: 1.0, pe: 30, wacc: 0.075 },
    'Basic Materials': { roic: 0.08, roe: 0.11, nm: 0.07, fcfm: 0.06, revg: 0.03, de: 0.5, pe: 17, wacc: 0.09 },
  };
  const MARKET_BENCH = { roic: 0.10, roe: 0.14, nm: 0.09, fcfm: 0.09, revg: 0.05, de: 0.7, pe: 20, wacc: 0.085 };
  // dam: the matched Damodaran industry row ({ roc, roe, netMargin, revGrowthHist, wacc, ... }) or null
  function benchmark(sector, dam, industryName) {
    const base = SECTOR_BENCH[sector] || MARKET_BENCH, b = { ...base }, src = {}, secLbl = SECTOR_BENCH[sector] ? `${sector} sector (approx.)` : 'US market (approx.)';
    for (const k of Object.keys(b)) src[k] = secLbl;
    if (dam) {
      const use = (k, v) => { if (isNum(v) && Math.abs(v) < 5) { b[k] = v; src[k] = `${industryName || 'industry'} (Damodaran)`; } };
      use('roic', dam.roc); use('roe', dam.roe); use('nm', dam.netMargin); use('revg', dam.revGrowthHist); use('wacc', dam.wacc);
    }
    return { b, src, fin: sector === 'Financial Services', sector: sector || null };
  }
  // points for one metric against its benchmark: weight × tanh(gap ÷ scale), so a gap worth one 'scale' gives ~3/4 of the weight
  function rel(ev, label, x, bm, scale, w, fmt, srcName, lowerBetter = false) {
    if (!isNum(x) || !isNum(bm)) return;
    const gap = (lowerBetter ? bm - x : x - bm) / scale, pts = w * Math.tanh(gap), v = fmt(x), b = fmt(bm);
    const word = Math.abs(gap) < 0.25 ? 'in line with' : (lowerBetter ? (x < bm ? 'better than' : 'worse than') : (x > bm ? 'above' : 'below'));
    ev.push({ t: `${label} ${v}: ${word} ${srcName} ${b}`, w: Math.round(pts * 10) / 10, rel: { label, x, bm, src: srcName } });
  }
  function fundamental(fin, info, dam) {
    if (!fin) return na('fund', 'Fundamental analyst', 'No company statements for this symbol (indices, FX, crypto and futures have none).');
    const L = fin.last, ev = [], add = (t, w) => ev.push({ t, w }), P = x => isNum(x) ? (x * 100).toFixed(0) + '%' : '—', X = x => isNum(x) ? x.toFixed(1) + '×' : '—';
    const roe = L('roe'), roic = L('roic'), nm = L('nm'), g = L('revg'), fcfm = L('fcfm'), de = L('de'), ic = L('icov'), z = fin.altman.fin ? fin.altman.z2 : (fin.altman.z ?? fin.altman.z2), pf = fin.piotroski;
    const sector = info && info.sector, B = benchmark(sector, dam && dam.row, dam && dam.name), b = B.b, S = B.src;
    // quality: returns on capital, margins, cash conversion — against the business's own norm
    if (!B.fin && isNum(roic) && isNum(b.wacc)) rel(ev, 'ROIC less cost of capital', roic - b.wacc, 0, 0.06, 9, P, `zero (cost of capital ${P(b.wacc)} for ${S.wacc})`);
    if (!B.fin) rel(ev, 'Return on invested capital', roic, b.roic, Math.max(0.5 * Math.abs(b.roic || 0), 0.04), 5, P, S.roic);
    rel(ev, 'Return on equity', roe, b.roe, Math.max(0.5 * Math.abs(b.roe || 0), 0.05), B.fin ? 9 : 4, P, S.roe);
    if (isNum(nm) && nm < 0) add(`Loss-making: net margin ${P(nm)}`, -10); else rel(ev, 'Net margin', nm, b.nm, Math.max(0.5 * Math.abs(b.nm || 0), 0.03), 6, P, S.nm);
    if (!B.fin && isNum(fcfm) && fcfm < 0) add('Burning cash: negative free cash flow', -8); else if (!B.fin && b.fcfm != null) rel(ev, 'Free-cash-flow margin', fcfm, b.fcfm, Math.max(0.5 * Math.abs(b.fcfm), 0.03), 5, P, S.fcfm);
    // growth
    if (isNum(g) && g < 0) rel(ev, 'Revenue growth', g, b.revg, 0.08, 8, P, S.revg); else rel(ev, 'Revenue growth', g, b.revg, 0.08, 7, P, S.revg);
    // balance sheet: leverage relative to the sector (banks and REITs run on debt by design), plus absolute distress tests
    if (!B.fin && b.de != null && isNum(de) && de >= 0) rel(ev, 'Debt / equity', de, b.de, Math.max(b.de, 0.3), 5, X, S.de, true);
    if (!B.fin && isNum(ic) && ic < 3) add(`Interest covered only ${ic.toFixed(1)}× by operating profit`, -8);
    if (isNum(z)) { const hi = fin.altman.fin || fin.altman.z == null ? 2.6 : 2.99, lo = fin.altman.fin || fin.altman.z == null ? 1.1 : 1.81; if (z > hi) add(`Altman Z ${z.toFixed(1)}: financially safe zone`, 5); else if (z < lo) add(`Altman Z ${z.toFixed(1)}: distress zone`, -10); }
    if (pf && pf.known >= 6) { if (pf.score >= 7) add(`Piotroski score ${pf.score}/9: improving fundamentals`, 8); else if (pf.score <= 3) add(`Piotroski score ${pf.score}/9: deteriorating fundamentals`, -8); }
    // valuation: P/E against the sector's usual P/E (log ratio, so 2× the sector counts as much as half of it)
    const pe = info && info.trailingPE, fpe = info && info.forwardPE;
    if (isNum(pe) && pe > 0 && isNum(b.pe)) {
      const lr = Math.log(pe / b.pe), pts = -8 * Math.tanh(lr / 0.4);
      ev.push({ t: `Trailing P/E ${pe.toFixed(1)}: ${Math.abs(lr) < 0.15 ? 'in line with' : pe < b.pe ? 'cheaper than' : 'dearer than'} the ${sector || 'market'} norm ~${b.pe} (${S.pe})`, w: Math.round(pts * 10) / 10, rel: { label: 'P/E', x: pe, bm: b.pe, src: S.pe } });
      if (isNum(fpe) && fpe > 0 && fpe < pe * 0.8) add(`Forward P/E ${fpe.toFixed(1)} is well below trailing: earnings are expected to grow`, 3);
    }
    const mc = info && isNum(info.marketCap) ? info.marketCap : null, fcfArr = fin.g && fin.g.fcf ? fin.g.fcf.filter(isNum) : [], fcf = fcfArr.length ? fcfArr[fcfArr.length - 1] : null;
    if (!B.fin && mc && isNum(fcf) && isNum(b.pe)) { const y = fcf / mc, norm = 0.8 / b.pe; rel(ev, 'Free-cash-flow yield', y, norm, Math.max(norm * 0.6, 0.01), 4, v => (v * 100).toFixed(1) + '%', `the sector-implied ~`); }
    const tp = info && info.targetMeanPrice, px = info && (info.currentPrice || info.regularMarketPrice);
    if (isNum(tp) && isNum(px) && px > 0) { const up = tp / px - 1; if (up > 0.15) add(`Analysts' mean target is ${pc(up, 0)} above the price`, 3); else if (up < -0.05) add(`Analysts' mean target is ${pc(up, 0)} below the price`, -3); }
    if (!ev.length) return na('fund', 'Fundamental analyst', 'Statements loaded, but none of the quality, growth or valuation tests had data.');
    const used = dam && dam.row ? `Damodaran industry "${dam.name}" for returns, margins and growth; sector table for the rest` : `${sector ? sector + ' sector' : 'US market'} medians (approximate, built in)`;
    ev.unshift({ t: `Benchmarks: ${used}${B.fin ? '. Financial company: ROIC, cash-flow and leverage tests skipped (debt is its raw material)' : ''}`, w: 0 });
    return mk('fund', 'Fundamental analyst', sum(ev), clamp(0.35 + ev.length * 0.05 + (dam && dam.row ? 0.05 : 0), 0.35, 0.8), ev, { meta: { roic, roe, nm, g, fcfm, de, ic, z, pe, sector, bench: b, benchSrc: S, damodaran: dam && dam.name } });
  }

  // ------------------------------------------------------------- the fundamental analyst, tested on its own past
  // Like the trader's setup is replayed on past bars, the fundamental score is recomputed at every past annual report using
  // ONLY what was public then: statements up to that year, published `lagDays` after the year end (10-Ks arrive within
  // 60–90 days), and the P/E and market value at that day's price. Each score is then graded on the stock's return over the
  // next 3, 6 and 12 months MINUS the benchmark's (S&P 500): a fundamental view is a view on relative value, not on next week.
  // Analyst targets and forward P/E are left out (only today's values exist). The sector benchmarks are today's.
  // stm: /api/statements result (periods oldest → newest); ratiosFn: FINCALC.ratios; bars / bench: daily bars.
  function fundBacktest({ stm, ratiosFn, info = {}, bars, bench, lagDays = 75, horizons = [63, 126, 252], minAbs = 10 }) {
    const P = stm.periods || [], rows = [], lineOf = (k, i) => { for (const st of Object.values(stm.statements || {})) { const r = (st || []).find(x => x.key === k); if (r) return r.values[i]; } return null; };
    const bmap = new Map((bench || []).map(b => [new Date(b.t).toISOString().slice(0, 10), b.c])), bdays = [...bmap.keys()].sort();
    const benchAt = t => { const d = new Date(t).toISOString().slice(0, 10); let lo = 0, hi = bdays.length - 1, f = null; while (lo <= hi) { const m = (lo + hi) >> 1; if (bdays[m] <= d) { f = bdays[m]; lo = m + 1; } else hi = m - 1; } return f ? bmap.get(f) : null; };
    for (let k = 1; k < P.length; k++) {
      const tEff = Date.parse(P[k] + 'T00:00:00Z') + lagDays * DAY, i0 = bars.findIndex(b => b.t >= tEff); if (i0 < 0) continue;
      const px = bars[i0].c, eps = lineOf('epsd', k), sh = lineOf('shd', k) ?? lineOf('shs', k);
      const sub = { ...stm, periods: P.slice(0, k + 1), ttm: {}, statements: Object.fromEntries(Object.entries(stm.statements || {}).map(([st, rs]) => [st, (rs || []).map(r => ({ ...r, values: r.values.slice(0, k + 1) }))])) };
      const infoK = { sector: info.sector, industry: info.industry, marketCap: isNum(sh) ? px * sh : null, trailingPE: isNum(eps) && eps > 0 ? px / eps : null };
      let a; try { a = fundamental(ratiosFn(sub, infoK), infoK, null); } catch (e) { continue; }
      if (a.score == null) continue;
      const fwd = {}, ex = {}, b0 = benchAt(bars[i0].t);
      for (const h of horizons) { const j = i0 + h; if (j >= bars.length) continue; fwd[h] = bars[j].c / px - 1; const b1 = benchAt(bars[j].t); if (isNum(b0) && isNum(b1)) ex[h] = fwd[h] - (b1 / b0 - 1); }
      rows.push({ period: P[k], date: new Date(bars[i0].t).toISOString().slice(0, 10), t: bars[i0].t, score: a.score, pe: infoK.trailingPE, px, fwd, ex, top: a.ev.filter(e => e.w).sort((x, y) => Math.abs(y.w) - Math.abs(x.w)).slice(0, 3).map(e => e.t) });
    }
    return { rows, summary: gradeFund(rows, horizons, minAbs) };
  }
  // hit rate (score's sign vs the excess return's sign), average signed excess return and rank correlation, per horizon
  function spearman(x, y) {
    const n = x.length; if (n < 3) return NaN; const rk = a => { const o = a.map((v, i) => [v, i]).sort((p, q) => p[0] - q[0]), r = new Array(n); let i = 0; while (i < n) { let j = i; while (j + 1 < n && o[j + 1][0] === o[i][0]) j++; for (let k = i; k <= j; k++) r[o[k][1]] = (i + j) / 2; i = j + 1; } return r; };
    const a = rk(x), b = rk(y), ma = mean(a), mb = mean(b); let sab = 0, saa = 0, sbb = 0; for (let i = 0; i < n; i++) { sab += (a[i] - ma) * (b[i] - mb); saa += (a[i] - ma) ** 2; sbb += (b[i] - mb) ** 2; }
    return saa && sbb ? sab / Math.sqrt(saa * sbb) : NaN;
  }
  function gradeFund(rows, horizons = [63, 126, 252], minAbs = 10) {
    const out = {};
    for (const h of horizons) {
      const all = rows.filter(r => isNum(r.ex[h])), s = all.filter(r => Math.abs(r.score) >= minAbs), hits = s.filter(r => Math.sign(r.score) * r.ex[h] > 0);
      out[h] = { n: s.length, hit: s.length ? hits.length / s.length : null, avg: s.length ? mean(s.map(r => Math.sign(r.score) * r.ex[h])) : null, ic: spearman(all.map(r => r.score), all.map(r => r.ex[h])), nAll: all.length };
    }
    return out;
  }

  // ------------------------------------------------------------- sentiment
  function sentiment(items, now = Date.now()) {
    const s = NE().sentiment(items, now, 48); if (!s.n) return na('sent', 'News analyst', 'No headlines found for this symbol.');
    const ev = s.rows.filter(r => r.hits).slice(0, 5).map(r => ({ t: `${r.score > 0 ? 'Positive' : 'Negative'}: ${r.title}`, w: Math.round(r.score * 15), url: r.url }));
    const score = s.score * 100;
    if (!s.nScored) return mk('sent', 'News analyst', 0, 0.1, [{ t: `${s.n} headlines, none with clear positive or negative wording`, w: 0 }], { meta: s });
    ev.unshift({ t: `${s.n} headlines: ${s.pos} positive, ${s.neg} negative (recent ones weigh more)`, w: 0 });
    return mk('sent', 'News analyst', score, s.conf, ev, { meta: s });
  }

  // ------------------------------------------------------------- macro and geopolitics
  // ctx: { cls, sym, beta, spx:{above200, ret3m}, vix:{last, chg20}, y10:{chg20}(percentage points), dxy:{chg20}(fraction), geo:[{id, name, heat, tone, effect}] }
  function macro(ctx) {
    const ev = [], add = (t, w) => ev.push({ t, w }), cls = ctx.cls, gold = /^(GC=F|GLD|IAU|SI=F|SLV)$/.test(ctx.sym);
    const vx = ctx.vix && ctx.vix.last, dv = ctx.vix && ctx.vix.chg20, d10 = ctx.y10 && ctx.y10.chg20, dd = ctx.dxy && ctx.dxy.chg20;
    if (cls === 'EQ' || cls === 'ETF' || cls === 'IDX') {
      if (ctx.spx) add(ctx.spx.above200 ? 'The S&P 500 is above its 200-day average: risk-on backdrop' : 'The S&P 500 is below its 200-day average: risk-off backdrop', ctx.spx.above200 ? 10 : -10);
      if (isNum(vx)) { if (vx < 16) add(`VIX ${vx.toFixed(0)}: calm markets`, 8); else if (vx > 35) add(`VIX ${vx.toFixed(0)}: panic (rebounds are violent, but trend usually breaks first)`, -14); else if (vx > 25) add(`VIX ${vx.toFixed(0)}: stressed markets`, -8); }
      if (isNum(dv) && dv > 5) add(`VIX rose ${dv.toFixed(0)} points in a month`, -6); else if (isNum(dv) && dv < -5) add(`VIX fell ${(-dv).toFixed(0)} points in a month`, 4);
      if (isNum(d10) && d10 > 0.3) add(`10-year yield up ${(d10 * 100).toFixed(0)}bp in a month: tighter conditions`, -6); else if (isNum(d10) && d10 < -0.3) add(`10-year yield down ${(-d10 * 100).toFixed(0)}bp in a month`, 4);
      if (isNum(dd) && dd > 0.02) add(`Dollar up ${pc(dd, 1)} in a month: a headwind for multinational earnings`, -4); else if (isNum(dd) && dd < -0.02) add(`Dollar down ${pc(dd, 1)} in a month`, 3);
    } else if (cls === 'CRYPTO') {
      if (ctx.spx) add(ctx.spx.above200 ? 'Stocks are in an uptrend: supportive for crypto' : 'Stocks are below their 200-day average: crypto usually suffers too', ctx.spx.above200 ? 8 : -8);
      if (isNum(vx)) { if (vx < 18) add(`VIX ${vx.toFixed(0)}: risk appetite is healthy`, 6); else if (vx > 28) add(`VIX ${vx.toFixed(0)}: risk appetite is poor`, -8); }
      if (isNum(dd) && dd > 0.02) add(`Dollar up ${pc(dd, 1)} in a month: tighter global liquidity`, -8); else if (isNum(dd) && dd < -0.02) add(`Dollar down ${pc(dd, 1)} in a month: looser liquidity`, 6);
      if (isNum(d10) && d10 > 0.3) add(`10-year yield up ${(d10 * 100).toFixed(0)}bp in a month`, -4);
    } else if (cls === 'CMDTY' || cls === 'FX') {
      if (gold) {
        if (isNum(dd) && dd > 0.02) add(`Dollar up ${pc(dd, 1)} in a month: a headwind for gold`, -6); else if (isNum(dd) && dd < -0.02) add(`Dollar down ${pc(dd, 1)} in a month: a tailwind for gold`, 6);
        if (isNum(d10) && d10 > 0.3) add(`10-year yield up ${(d10 * 100).toFixed(0)}bp: higher real yields weigh on gold`, -6); else if (isNum(d10) && d10 < -0.3) add(`10-year yield down ${(-d10 * 100).toFixed(0)}bp`, 6);
        if (isNum(vx) && vx > 25) add(`VIX ${vx.toFixed(0)}: safe-haven demand`, 6);
      } else {
        if (ctx.spx) add(ctx.spx.above200 ? 'Stocks in an uptrend: growth-sensitive demand is supported' : 'Stocks below their 200-day average: demand worries', ctx.spx.above200 ? 4 : -4);
        if (isNum(dd) && dd > 0.02) add(`Dollar up ${pc(dd, 1)}: dollar-priced assets feel pressure`, -6); else if (isNum(dd) && dd < -0.02) add(`Dollar down ${pc(dd, 1)}`, 5);
      }
    }
    let geoW = 0; const hot = (ctx.geo || []).filter(g => g.heat >= 25 && isNum(g.effect)).sort((a, b) => b.heat - a.heat).slice(0, 3);
    for (const g of hot) { const w = clamp((g.heat / 100) * (g.effect / 10) * 25, -15, 15) * 0.5; geoW += w; ev.push({ t: `Geopolitics: "${g.name}" is in the news (heat ${g.heat}/100); the model puts a full-strength version at ${g.effect >= 0 ? '+' : '−'}${Math.abs(g.effect).toFixed(1)}% on this asset over a month`, w: Math.round(w) }); }
    if (!ev.length) return na('macro', 'Macro and geopolitics analyst', 'No macro series loaded.');
    return mk('macro', 'Macro and geopolitics analyst', sum(ev), hot.length ? 0.5 : 0.55, ev, { meta: { hot, geoW } });
  }

  // ------------------------------------------------------------- derivatives (options)
  // ctx: { iv, fc (forecast vol), ivPct (0..1 percentile within realised-vol history), skew (iv90 − iv110, decimal), pcr, term (back iv − front iv, decimal) }
  function derivatives(ctx) {
    if (!ctx || !isNum(ctx.iv)) return na('deriv', 'Derivatives analyst', 'No option chain available for this symbol.');
    const ev = [], add = (t, w) => ev.push({ t, w }), prem = isNum(ctx.fc) ? ctx.iv - ctx.fc : null;
    let edge = 'neutral';
    if (prem != null) { if (prem > 0.03) { edge = 'sell premium'; add(`Implied volatility ${(ctx.iv * 100).toFixed(0)}% is ${(prem * 100).toFixed(0)} points above the recent-volatility forecast: options are expensive`, 0); } else if (prem < -0.03) { edge = 'buy premium'; add(`Implied volatility ${(ctx.iv * 100).toFixed(0)}% is ${(-prem * 100).toFixed(0)} points below the forecast: options are cheap`, 0); } }
    if (isNum(ctx.skew) && ctx.skew > 0.08) add(`Put skew is steep (${(ctx.skew * 100).toFixed(0)} points): heavy demand for downside protection`, -4);
    if (isNum(ctx.term) && ctx.term < -0.05) add(`Term structure is inverted (front month ${(-ctx.term * 100).toFixed(0)} points above later months): near-term stress is priced`, -8);
    if (isNum(ctx.ivPct) && ctx.ivPct > 0.9) add(`Implied volatility is in the top decile of this asset's history`, -5); else if (isNum(ctx.ivPct) && ctx.ivPct < 0.15) add('Implied volatility is near its lows: little fear is priced', 3);
    if (isNum(ctx.pcr) && ctx.pcr > 1.3) add(`Put/call open interest ${ctx.pcr.toFixed(2)}: hedging is heavy`, -3);
    if (!ev.length) add('Options pricing is unremarkable', 0);
    return mk('deriv', 'Derivatives analyst', sum(ev), 0.4, ev, { meta: { edge, prem } });
  }

  // ------------------------------------------------------------- crypto
  // ctx: { fundAnnual, fundZ, oiChg7, basisAnn, ls, mayer, stretchZ, dd, isBtc }
  function crypto(ctx) {
    if (!ctx) return na('crypto', 'Crypto analyst', 'Not a crypto pair.');
    const ev = [], add = (t, w) => ev.push({ t, w });
    if (isNum(ctx.fundAnnual)) {
      const f = ctx.fundAnnual * 100;
      if (f > 30) add(`Perpetual funding ${f.toFixed(0)}% a year: longs are crowded and paying heavily`, -15); else if (f > 10) add(`Funding ${f.toFixed(0)}% a year: positioning leans long`, -5);
      else if (f < -20) add(`Funding ${f.toFixed(0)}% a year: shorts are crowded (squeeze fuel)`, 15); else if (f < -5) add(`Funding ${f.toFixed(0)}% a year: shorts are paying`, 8);
    }
    if (isNum(ctx.oiChg7) && ctx.oiChg7 > 0.2 && isNum(ctx.fundAnnual) && ctx.fundAnnual > 0.1) add(`Open interest up ${pc(ctx.oiChg7, 0)} in a week with positive funding: leverage is building`, -5);
    if (isNum(ctx.basisAnn) && ctx.basisAnn > 0.15) add(`Dated futures trade ${(ctx.basisAnn * 100).toFixed(0)}% a year above spot: strong leveraged demand`, -4);
    if (isNum(ctx.mayer)) { if (ctx.mayer > 2.4) add(`Mayer multiple ${ctx.mayer.toFixed(2)}: very extended above the 200-day average`, -12); else if (ctx.mayer > 1.8) add(`Mayer multiple ${ctx.mayer.toFixed(2)}: extended`, -5); else if (ctx.mayer < 0.7) add(`Mayer multiple ${ctx.mayer.toFixed(2)}: deeply below trend (cheap, but the trend is broken)`, 8); }
    if (isNum(ctx.stretchZ)) { if (ctx.stretchZ > 2) add(`Trend stretch +${ctx.stretchZ.toFixed(1)}σ against its own history`, -6); else if (ctx.stretchZ < -2) add(`Trend stretch ${ctx.stretchZ.toFixed(1)}σ against its own history`, 6); }
    if (isNum(ctx.dd) && ctx.dd < -0.5) add(`${(-ctx.dd * 100).toFixed(0)}% below the high: capitulation zone historically, with a weak trend`, 3);
    if (!ev.length) add('Crypto positioning and cycle measures are unremarkable', 0);
    return mk('crypto', 'Crypto analyst', sum(ev), ctx.isBtc ? 0.55 : 0.4, ev, { meta: ctx });
  }

  // ------------------------------------------------------------- risk officer
  function risk(bars, cls) {
    const c = bars.map(b => b.c); if (c.length < 60) return na('risk', 'Risk officer', 'Not enough history.');
    const ppy = cls === 'CRYPTO' ? 365 : 252, rk = R(), vp = rk.volPercentile(c, 21, ppy), dd = rk.drawdowns(c.slice(-504)), r = c.slice(1).map((x, i) => x / c[i] - 1).slice(-504), v95 = rk.varSet(r, 0.95), v99 = rk.varSet(r, 0.99);
    const gaps = bars.slice(-504).map((b, i, a) => i ? Math.abs(b.o / a[i - 1].c - 1) : 0).slice(1), gap99 = rk.quantile(gaps, 0.99), ev = [], add = t => ev.push({ t, w: 0 });
    let mult = 1;
    if (vp) { if (vp.pct > 0.9) { mult *= 0.5; add(`Volatility is in the top 10% of its history (${(vp.now * 100).toFixed(0)}% annualised): size halved`); } else if (vp.pct > 0.75) { mult *= 0.75; add(`Volatility is elevated (${(vp.pct * 100).toFixed(0)}th percentile): size cut by a quarter`); } else if (vp.pct < 0.25) { mult *= 1.1; add(`Volatility is low (${(vp.pct * 100).toFixed(0)}th percentile): a small size bonus, with a warning that calm can end fast`); } }
    if (dd.current < -0.25) { mult *= 0.8; add(`Price is ${(-dd.current * 100).toFixed(0)}% below its 2-year high: broken-asset risk, size cut`); }
    if (gap99 > 0.05) add(`1% of overnight gaps exceed ${(gap99 * 100).toFixed(1)}%: a stop can fill far below its level`);
    if (cls === 'CRYPTO') add('Crypto trades around the clock: stops work at weekends, and so do liquidations');
    add(`Daily 95% VaR ${(v95.hist * 100).toFixed(1)}%, 99% VaR ${(v99.hist * 100).toFixed(1)}%, average loss beyond 95% VaR ${(v95.cvar * 100).toFixed(1)}%`);
    return { id: 'risk', name: 'Risk officer', score: null, conf: 1, ev, meta: { sizeMult: clamp(mult, 0.3, 1.2), volPct: vp ? vp.pct : null, volNow: vp ? vp.now : null, maxDD: dd.maxDD, curDD: dd.current, var95: v95.hist, var99: v99.hist, cvar95: v95.cvar, gap99 } };
  }

  // ------------------------------------------------------------- the vote
  const WEIGHTS = {
    EQ: { tech: 0.30, fund: 0.25, sent: 0.12, macro: 0.15, deriv: 0.08, crypto: 0 }, ETF: { tech: 0.38, fund: 0.10, sent: 0.12, macro: 0.25, deriv: 0.10, crypto: 0 }, IDX: { tech: 0.40, fund: 0, sent: 0.10, macro: 0.30, deriv: 0.12, crypto: 0 },
    CRYPTO: { tech: 0.35, fund: 0, sent: 0.12, macro: 0.18, deriv: 0, crypto: 0.28 }, CMDTY: { tech: 0.50, fund: 0, sent: 0.12, macro: 0.30, deriv: 0, crypto: 0 }, FX: { tech: 0.50, fund: 0, sent: 0.10, macro: 0.30, deriv: 0, crypto: 0 },
  };
  const LABELS = [[45, 'STRONG BUY'], [20, 'BUY'], [-20, 'HOLD'], [-45, 'SELL'], [-Infinity, 'STRONG SELL']];
  const labelOf = s => LABELS.find(([t]) => s >= t)[1];
  // track: { id: { mult } } from the journal; multipliers shrink or grow an analyst's weight once it has a record of its own
  function aggregate(list, cls, track = {}) {
    const W = WEIGHTS[cls] || WEIGHTS.EQ; let num = 0, den = 0; const used = [];
    for (const a of list) {
      if (a.score == null || !(W[a.id] > 0)) continue;
      const mult = track[a.id] && isNum(track[a.id].mult) ? track[a.id].mult : 1, w = W[a.id] * a.conf * mult; num += w * a.score; den += w; used.push({ id: a.id, name: a.name, score: a.score, w });
    }
    if (!den) return { score: 0, label: 'HOLD', agreement: 0, used, n: 0, dispersion: 0, thin: true };
    const score = num / den, active = used.filter(u => Math.abs(u.score) >= 10), same = active.filter(u => Math.sign(u.score) === Math.sign(score)), wAll = active.reduce((s, u) => s + u.w, 0);
    const agreement = wAll ? same.reduce((s, u) => s + u.w, 0) / wAll : 0, m = mean(used.map(u => u.score)), disp = Math.sqrt(mean(used.map(u => (u.score - m) ** 2)));
    used.forEach(u => { u.share = u.w / den; u.contrib = u.share * u.score; });
    return { score: Math.round(score), label: labelOf(score), agreement, used, n: used.length, dispersion: disp, thin: used.length < 2 };
  }
  // the Bull and the Bear each make their case from the strongest signed evidence
  function debate(list, top = 5) {
    const all = list.filter(a => a.score != null || a.ev.length).flatMap(a => a.ev.filter(e => e.w !== 0).map(e => ({ ...e, who: a.name, id: a.id })));
    return { bull: all.filter(e => e.w > 0).sort((a, b) => b.w - a.w).slice(0, top), bear: all.filter(e => e.w < 0).sort((a, b) => a.w - b.w).slice(0, top), bullPts: all.filter(e => e.w > 0).reduce((s, e) => s + e.w, 0), bearPts: -all.filter(e => e.w < 0).reduce((s, e) => s + e.w, 0) };
  }
  // three risk desks read the same vote with different appetites (the TradingAgents idea, with plain rules)
  const DESKS = [
    { id: 'aggressive', name: 'Aggressive desk', minScore: 20, minAgree: 0.5, riskPct: 1.5, maxPos: 35, stopAtr: 2.5 },
    { id: 'neutral', name: 'Neutral desk', minScore: 30, minAgree: 0.6, riskPct: 1.0, maxPos: 25, stopAtr: 2.0 },
    { id: 'conservative', name: 'Conservative desk', minScore: 45, minAgree: 0.7, riskPct: 0.5, maxPos: 15, stopAtr: 1.5 },
  ];
  function desks(agg, riskMult) {
    return DESKS.map(d => {
      const dir = Math.sign(agg.score), strong = Math.abs(agg.score) >= d.minScore, agree = agg.agreement >= d.minAgree, act = dir !== 0 && strong && agree && !agg.thin;
      const why = !strong ? `conviction ${Math.abs(agg.score)} is below this desk's ${d.minScore}` : !agree ? `only ${(agg.agreement * 100).toFixed(0)}% of the weight agrees; this desk needs ${(d.minAgree * 100).toFixed(0)}%` : agg.thin ? 'too few analysts had data' : `conviction ${Math.abs(agg.score)} and agreement ${(agg.agreement * 100).toFixed(0)}% clear this desk's bar`;
      return { ...d, dir, act, why, riskPct: +(d.riskPct * clamp(riskMult, 0.3, 1.2)).toFixed(2) };
    });
  }
  // the committee's own critique, and what would change its mind
  function review(ctx) {
    const notes = [], mind = [], { agg, list, bt, price, plan, hot, cls } = ctx, add = (t, k = 'warn') => notes.push({ t, k });
    const missing = list.filter(a => a.na).map(a => a.name.replace(' analyst', ''));
    if (missing.length) add(`No input from: ${missing.join(', ')}. The vote is built from fewer voices.`, 'info');
    if (agg.agreement < 0.5 && !agg.thin) add(`The analysts disagree: only ${(agg.agreement * 100).toFixed(0)}% of the weight points the same way. A split committee deserves a smaller position, or none.`);
    if (agg.dispersion > 25) add(`Scores are far apart (spread ${agg.dispersion.toFixed(0)} points): check which analyst is the outlier and why.`);
    const sent = list.find(a => a.id === 'sent'); if (sent && sent.meta && sent.meta.nScored < 4) add('News sentiment rests on fewer than 4 opinionated headlines: close to noise.', 'info');
    if (bt && bt.insample && bt.outsample) { if (bt.outsample.n < 10) add(`The setup has only ${bt.outsample.n} out-of-sample trades: the backtest says little.`); else if (bt.insample.expectancy > 0 && bt.outsample.expectancy <= 0) add('The setup worked in the first half of history and not in the second: a sign of fading or curve-fitting.'); }
    const rk = list.find(a => a.id === 'risk'); if (rk && rk.meta && rk.meta.volPct > 0.85) add(`Volatility is in its ${(rk.meta.volPct * 100).toFixed(0)}th percentile: moves are bigger than usual, so stops and sizes from calmer times are too tight.`);
    if (cls !== 'CRYPTO' && ctx.earningsDays != null && ctx.earningsDays >= 0 && ctx.earningsDays <= 14) add(`Earnings are due in ${ctx.earningsDays} days: a gap can jump any stop. Consider waiting or sizing for the gap.`);
    if (hot && hot.length && hot[0].heat >= 50) add(`"${hot[0].name}" is running hot in the news (heat ${hot[0].heat}/100). The desk's price rules do not know about it.`);
    add('Every analyst here reads numbers and word counts. None of them has met the management, read the filing footnotes or seen the order book.', 'info');
    const d = Math.sign(agg.score);
    if (d !== 0) {
      const tech = list.find(a => a.id === 'tech');
      if (plan) mind.push(d > 0 ? `A daily close below ${price(plan.stop)} (the stop) ends the long case.` : `A daily close above ${price(plan.stop)} (the stop) ends the short case.`);
      if (tech && tech.meta && tech.meta.s200) mind.push(d > 0 ? `A close below the 200-day average (${price(tech.meta.s200)}) turns the technical analyst bearish.` : `A close above the 200-day average (${price(tech.meta.s200)}) turns the technical analyst bullish.`);
      mind.push(d > 0 ? 'The VIX closing above 30 would turn the macro analyst defensive.' : 'The VIX falling below 16 with stocks rising would turn the macro analyst constructive.');
      if (cls === 'CRYPTO') mind.push(d > 0 ? 'Funding above 30% a year with open interest still rising would flag a crowded long.' : 'Funding turning sharply negative would flag a squeeze risk for shorts.');
      if (hot && hot.length) mind.push(`A ceasefire, deal or reopening in the "${hot[0].name}" story would cool the geopolitical tilt.`);
    }
    return { notes, mind };
  }

  // ------------------------------------------------------------- journal: grade past calls
  const DAY = 864e5;
  // entries: [{ t, sym, price, score, label, analysts: {id: score}, dir }]; barsBy: { sym: bars }. Forward return from the close on or before the call's day.
  // How each analyst is graded: price-based analysts on the next week's move; the fundamental analyst on the next 3 months'
  // return in excess of the benchmark (barsBy[benchSym], the S&P 500), because quality and value play out over quarters and
  // a cheap stock in a falling market is still a good relative call. LEARN weights each analyst on its own horizon.
  const GRADE = { tech: { h: 5, ex: false }, fund: { h: 63, ex: true }, sent: { h: 5, ex: false }, macro: { h: 21, ex: false }, deriv: { h: 5, ex: false }, crypto: { h: 5, ex: false } };
  function evaluate(entries, barsBy, now = Date.now(), benchSym = '^GSPC') {
    const H = [1, 5, 21, 63, 126], rows = [], bench = barsBy[benchSym];
    const bmap = bench ? new Map(bench.map(b => [Math.floor(b.t / DAY), b.c])) : null, bAt = t => { if (!bmap) return null; for (let d = Math.floor(t / DAY), k = 0; k < 6; k++, d--) if (bmap.has(d)) return bmap.get(d); return null; };
    for (const e of entries) {
      const bars = barsBy[e.sym]; if (!bars || !bars.length) { rows.push({ ...e, fwd: {}, ex: {}, pending: true }); continue; }
      // measure from the close the call was based on (e.bar), so the call is graded on what it could have known; older entries fall back to the call time
      let i0 = -1; if (isNum(e.bar)) i0 = bars.findIndex(b => Math.abs(b.t - e.bar) < DAY / 2);
      if (i0 < 0) for (let i = bars.length - 1; i >= 0; i--) if (bars[i].t <= e.t) { i0 = i; break; }
      const fwd = {}, ex = {};
      if (i0 >= 0) H.forEach(h => { const j = i0 + h; if (j < bars.length && now - bars[j].t >= 0) { fwd[h] = bars[j].c / bars[i0].c - 1; const b0 = bAt(bars[i0].t), b1 = bAt(bars[j].t); if (isNum(b0) && isNum(b1)) ex[h] = fwd[h] - (b1 / b0 - 1); } });
      rows.push({ ...e, fwd, ex, base: i0 >= 0 ? bars[i0].c : null });
    }
    const hitStats = (pick, thr, h, key = 'fwd') => { const s = rows.filter(r => isNum(r[key][h]) && pick(r) != null && Math.abs(pick(r)) >= thr); const hits = s.filter(r => Math.sign(pick(r)) * r[key][h] > 0); return { n: s.length, hit: s.length ? hits.length / s.length : null, avg: s.length ? mean(s.map(r => Math.sign(pick(r)) * r[key][h])) : null }; };
    const ids = Object.keys(GRADE), byAnalyst = {}, track = {};
    for (const id of ids) {
      const pick = r => r.analysts && isNum(r.analysts[id]) ? r.analysts[id] : null, g = GRADE[id];
      byAnalyst[id] = { 5: hitStats(pick, 10, 5), 21: hitStats(pick, 10, 21), own: { ...hitStats(pick, 10, g.h, g.ex ? 'ex' : 'fwd'), h: g.h, ex: g.ex } };
      if (id === 'fund') byAnalyst[id][126] = hitStats(pick, 10, 126, 'ex');
      const s = byAnalyst[id].own; if (s.n >= 10 && s.hit != null) track[id] = { n: s.n, hit: s.hit, h: g.h, mult: clamp(0.5 + s.hit, 0.6, 1.4) };
    }
    const overall = { 1: hitStats(r => r.score, 20, 1), 5: hitStats(r => r.score, 20, 5), 21: hitStats(r => r.score, 20, 21) };
    const buckets = [[20, 40], [40, 60], [60, 101]].map(([a, b]) => ({ a, b, 5: hitStats(r => Math.abs(r.score) >= a && Math.abs(r.score) < b ? r.score : null, 0.0001, 5), 21: hitStats(r => Math.abs(r.score) >= a && Math.abs(r.score) < b ? r.score : null, 0.0001, 21) }));
    return { rows, overall, byAnalyst, buckets, track };
  }

  return { technical, fundamental, benchmark, SECTOR_BENCH, fundBacktest, gradeFund, spearman, GRADE, sentiment, macro, derivatives, crypto, risk, aggregate, debate, desks, review, evaluate, labelOf, WEIGHTS, DESKS };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = AGENTS;
