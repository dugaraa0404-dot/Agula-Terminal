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

  // ------------------------------------------------------------- fundamental
  // fin: the result of FINCALC.ratios(statements, info) or null; info: profile fields
  function fundamental(fin, info) {
    if (!fin) return na('fund', 'Fundamental analyst', 'No company statements for this symbol (indices, FX, crypto and futures have none).');
    const L = fin.last, ev = [], add = (t, w) => ev.push({ t, w }), P = x => isNum(x) ? (x * 100).toFixed(0) + '%' : '';
    const roe = L('roe'), roic = L('roic'), nm = L('nm'), g = L('revg'), fcfm = L('fcfm'), de = L('de'), ic = L('icov'), z = fin.altman.fin ? fin.altman.z2 : (fin.altman.z ?? fin.altman.z2), pf = fin.piotroski;
    if (isNum(roic)) { if (roic > 0.12) add(`Return on invested capital ${P(roic)}: earns well above a normal cost of capital`, 8); else if (roic < 0.04) add(`Return on invested capital only ${P(roic)}`, -6); }
    if (isNum(roe) && roe > 0.15) add(`Return on equity ${P(roe)}`, 5);
    if (isNum(nm)) { if (nm > 0.15) add(`Net margin ${P(nm)}`, 6); else if (nm < 0) add(`Loss-making: net margin ${P(nm)}`, -10); }
    if (isNum(fcfm)) { if (fcfm > 0.1) add(`Free-cash-flow margin ${P(fcfm)}`, 6); else if (fcfm < 0) add('Burning cash: negative free cash flow', -8); }
    if (isNum(g)) { if (g > 0.1) add(`Revenue growing ${P(g)} a year`, 8); else if (g < 0) add(`Revenue shrinking ${P(g)}`, -8); }
    if (isNum(de) && de > 2) add(`Debt is ${de.toFixed(1)}× equity`, -6);
    if (isNum(ic) && ic < 3) add(`Interest covered only ${ic.toFixed(1)}× by operating profit`, -8);
    if (isNum(z)) { const hi = fin.altman.fin || fin.altman.z == null ? 2.6 : 2.99, lo = fin.altman.fin || fin.altman.z == null ? 1.1 : 1.81; if (z > hi) add(`Altman Z ${z.toFixed(1)}: financially safe zone`, 6); else if (z < lo) add(`Altman Z ${z.toFixed(1)}: distress zone`, -10); }
    if (pf && pf.known >= 6) { if (pf.score >= 7) add(`Piotroski score ${pf.score}/9: improving fundamentals`, 8); else if (pf.score <= 3) add(`Piotroski score ${pf.score}/9: deteriorating fundamentals`, -8); }
    const mc = info && isNum(info.marketCap) ? info.marketCap : null, fcfArr = fin.g && fin.g.fcf ? fin.g.fcf.filter(isNum) : [], fcf = fcfArr.length ? fcfArr[fcfArr.length - 1] : null;
    if (mc && isNum(fcf)) { const y = fcf / mc; if (y > 0.05) add(`Free-cash-flow yield ${(y * 100).toFixed(1)}% at the current price`, 6); else if (y < 0.01 && y > -1) add(`Free-cash-flow yield only ${(y * 100).toFixed(1)}%: the price assumes a lot of growth`, -4); }
    const pe = info && info.trailingPE, fpe = info && info.forwardPE;
    if (isNum(pe) && pe > 0) { if (pe < 15) add(`Trailing P/E ${pe.toFixed(1)}: cheap against the market's long-run average (~16–20)`, 6); else if (pe > 35) add(`Trailing P/E ${pe.toFixed(1)}: expensive`, -8); if (isNum(fpe) && fpe > 0 && fpe < pe * 0.8) add(`Forward P/E ${fpe.toFixed(1)} is well below trailing: earnings are expected to grow`, 3); }
    const tp = info && info.targetMeanPrice, px = info && (info.currentPrice || info.regularMarketPrice);
    if (isNum(tp) && isNum(px) && px > 0) { const up = tp / px - 1; if (up > 0.15) add(`Analysts' mean target is ${pc(up, 0)} above the price`, 3); else if (up < -0.05) add(`Analysts' mean target is ${pc(up, 0)} below the price`, -3); }
    if (!ev.length) return na('fund', 'Fundamental analyst', 'Statements loaded, but none of the quality, growth or valuation tests had data.');
    return mk('fund', 'Fundamental analyst', sum(ev), clamp(0.35 + ev.length * 0.07, 0.35, 0.75), ev, { meta: { roic, roe, nm, g, fcfm, de, ic, z, pe } });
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
  function evaluate(entries, barsBy, now = Date.now()) {
    const H = [1, 5, 21], rows = [];
    for (const e of entries) {
      const bars = barsBy[e.sym]; if (!bars || !bars.length) { rows.push({ ...e, fwd: {}, pending: true }); continue; }
      // measure from the close the call was based on (e.bar), so the call is graded on what it could have known; older entries fall back to the call time
      let i0 = -1; if (isNum(e.bar)) i0 = bars.findIndex(b => Math.abs(b.t - e.bar) < DAY / 2);
      if (i0 < 0) for (let i = bars.length - 1; i >= 0; i--) if (bars[i].t <= e.t) { i0 = i; break; }
      const fwd = {}; if (i0 >= 0) H.forEach(h => { const j = i0 + h; if (j < bars.length && now - bars[j].t >= 0) fwd[h] = bars[j].c / bars[i0].c - 1; });
      rows.push({ ...e, fwd, base: i0 >= 0 ? bars[i0].c : null });
    }
    const hitStats = (pick, thr, h) => { const s = rows.filter(r => isNum(r.fwd[h]) && pick(r) != null && Math.abs(pick(r)) >= thr); const hits = s.filter(r => Math.sign(pick(r)) * r.fwd[h] > 0); return { n: s.length, hit: s.length ? hits.length / s.length : null, avg: s.length ? mean(s.map(r => Math.sign(pick(r)) * r.fwd[h])) : null }; };
    const ids = ['tech', 'fund', 'sent', 'macro', 'deriv', 'crypto'], byAnalyst = {}, track = {};
    for (const id of ids) {
      byAnalyst[id] = { 5: hitStats(r => r.analysts && isNum(r.analysts[id]) ? r.analysts[id] : null, 10, 5), 21: hitStats(r => r.analysts && isNum(r.analysts[id]) ? r.analysts[id] : null, 10, 21) };
      const s = byAnalyst[id][5]; if (s.n >= 10 && s.hit != null) track[id] = { n: s.n, hit: s.hit, mult: clamp(0.5 + s.hit, 0.6, 1.4) };
    }
    const overall = { 1: hitStats(r => r.score, 20, 1), 5: hitStats(r => r.score, 20, 5), 21: hitStats(r => r.score, 20, 21) };
    const buckets = [[20, 40], [40, 60], [60, 101]].map(([a, b]) => ({ a, b, 5: hitStats(r => Math.abs(r.score) >= a && Math.abs(r.score) < b ? r.score : null, 0.0001, 5), 21: hitStats(r => Math.abs(r.score) >= a && Math.abs(r.score) < b ? r.score : null, 0.0001, 21) }));
    return { rows, overall, byAnalyst, buckets, track };
  }

  return { technical, fundamental, sentiment, macro, derivatives, crypto, risk, aggregate, debate, desks, review, evaluate, labelOf, WEIGHTS, DESKS };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = AGENTS;
