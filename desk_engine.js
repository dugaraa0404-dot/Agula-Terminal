/* ============================================================================
   Agula Terminal — DESK engine: the trading committee, as plain functions
   No DOM, no network. Bars in, a verdict and a sized plan out. Also loads in Node for tests.
   Roles: Analyst proposes a plan · Backtester tests that exact plan on past bars ·
   Bull / Bear / Risk Officer / Portfolio Manager argue it · Judge says GO / GO SMALLER / NO-GO ·
   plain code then caps the loss. Everything is rule-based: no AI model is called.
   ========================================================================== */
'use strict';

const DeskEngine = (() => {
  const isNum = x => typeof x === 'number' && isFinite(x);
  const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN;
  const std = a => { if (a.length < 2) return NaN; const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) * (x - m), 0) / (a.length - 1)); };
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

  // ------------------------------------------------------------- indicators (arrays aligned to bars; null until warmed up)
  function sma(v, n) { const out = new Array(v.length).fill(null); let s = 0; for (let i = 0; i < v.length; i++) { s += v[i]; if (i >= n) s -= v[i - n]; if (i >= n - 1) out[i] = s / n; } return out; }
  function rsi(c, n = 14) {
    const out = new Array(c.length).fill(null); if (c.length <= n) return out;
    let g = 0, l = 0; for (let i = 1; i <= n; i++) { const d = c[i] - c[i - 1]; if (d > 0) g += d; else l -= d; }
    g /= n; l /= n; out[n] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
    for (let i = n + 1; i < c.length; i++) { const d = c[i] - c[i - 1]; g = (g * (n - 1) + Math.max(d, 0)) / n; l = (l * (n - 1) + Math.max(-d, 0)) / n; out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l); }
    return out;
  }
  function atr(b, n = 14) {
    const out = new Array(b.length).fill(null); if (b.length <= n) return out;
    const tr = i => Math.max(b[i].h - b[i].l, Math.abs(b[i].h - b[i - 1].c), Math.abs(b[i].l - b[i - 1].c));
    let a = 0; for (let i = 1; i <= n; i++) a += tr(i); a /= n; out[n] = a;
    for (let i = n + 1; i < b.length; i++) { a = (a * (n - 1) + tr(i)) / n; out[i] = a; }
    return out;
  }
  function ema(v, n) { const out = new Array(v.length).fill(null); if (v.length < n) return out; const k = 2 / (n + 1); let e = mean(v.slice(0, n)); out[n - 1] = e; for (let i = n; i < v.length; i++) { e = v[i] * k + e * (1 - k); out[i] = e; } return out; }
  function macdHist(c) {
    const f = ema(c, 12), s = ema(c, 26), line = c.map((_, i) => f[i] != null && s[i] != null ? f[i] - s[i] : null);
    const first = line.findIndex(x => x != null), out = new Array(c.length).fill(null); if (first < 0) return out;
    const sig = ema(line.slice(first), 9); sig.forEach((x, j) => { if (x != null) out[first + j] = line[first + j] - x; }); return out;
  }
  // highest high / lowest low of the n bars BEFORE bar i (so a breakout is a close beyond a level known at the time)
  const priorHigh = (b, i, n) => { let m = -Infinity; for (let j = Math.max(0, i - n); j < i; j++) m = Math.max(m, b[j].h); return m; };
  const priorLow = (b, i, n) => { let m = Infinity; for (let j = Math.max(0, i - n); j < i; j++) m = Math.min(m, b[j].l); return m; };

  function indicators(bars) {
    const c = bars.map(b => b.c);
    return { c, sma10: sma(c, 10), sma20: sma(c, 20), sma50: sma(c, 50), sma200: sma(c, 200), rsi: rsi(c, 14), atr: atr(bars, 14), macd: macdHist(c) };
  }

  // ------------------------------------------------------------- setups the Analyst can propose
  // Each returns +1 (long), -1 (short) or 0 using only information up to and including bar i.
  const SETUPS = {
    BREAKOUT: {
      label: 'Trend breakout', desc: 'In an uptrend (price above the 50-day average, 50-day above 200-day), the close breaks above the highest high of the previous 20 days. Shorts mirror it.',
      signal(b, ind, i, shorts) {
        const c = ind.c[i], s50 = ind.sma50[i], s200 = ind.sma200[i] ?? ind.sma50[i]; if (s50 == null || i < 21) return 0;
        if (c > s50 && s50 >= s200 && c > priorHigh(b, i, 20)) return 1;
        if (shorts && c < s50 && s50 <= s200 && c < priorLow(b, i, 20)) return -1;
        return 0;
      },
    },
    PULLBACK: {
      label: 'Trend pullback', desc: 'In an uptrend, RSI(14) dipped below 45 recently and the close turns back above its 10-day average. Shorts mirror it.',
      signal(b, ind, i, shorts) {
        const c = ind.c[i], s50 = ind.sma50[i], s200 = ind.sma200[i] ?? ind.sma50[i], s10 = ind.sma10[i]; if (s50 == null || s10 == null || i < 6) return 0;
        let lo = 100, hi = 0; for (let j = i - 5; j < i; j++) { if (ind.rsi[j] != null) { lo = Math.min(lo, ind.rsi[j]); hi = Math.max(hi, ind.rsi[j]); } }
        if (c > s50 && s50 >= s200 && lo < 45 && c > s10 && ind.c[i - 1] <= (ind.sma10[i - 1] ?? Infinity)) return 1;
        if (shorts && c < s50 && s50 <= s200 && hi > 55 && c < s10 && ind.c[i - 1] >= (ind.sma10[i - 1] ?? -Infinity)) return -1;
        return 0;
      },
    },
  };

  // ------------------------------------------------------------- the plan, and how one trade of that plan plays out
  const DEFAULTS = { stopAtr: 2, t1R: 1.5, t2R: 3, maxBars: 40, costBps: 3, shorts: false };

  function planAt(b, ind, i, dir, cfg, entryPx) {
    const a = ind.atr[i]; if (!isNum(a) || a <= 0) return null;
    const entry = isNum(entryPx) ? entryPx : b[i].c, risk = cfg.stopAtr * a;
    return { dir, entry, stop: entry - dir * risk, t1: entry + dir * cfg.t1R * risk, t2: entry + dir * cfg.t2R * risk, risk, atr: a, rr: cfg.t2R };
  }
  // Fill at the NEXT bar's open (the signal bar has already closed). Conservative: if a bar touches both stop and target, the stop counts first.
  // Half off at T1, then the stop moves to entry; the other half runs to T2, the stop, or the time limit. Result in R (1R = initial risk), after costs.
  function simulate(b, ind, i, dir, cfg) {
    if (i + 1 >= b.length) return null;
    const e = b[i + 1].o, p = planAt(b, ind, i, dir, cfg, e); if (!p) return null;
    let stop = p.stop, took1 = false, exitI = i + 1;
    const last = Math.min(b.length - 1, i + cfg.maxBars);
    // a stop fills at the stop price, or at the open if the bar gapped through it
    const stopFill = (bar, s) => dir > 0 ? Math.min(s, bar.o) : Math.max(s, bar.o);
    const rOf = px => (px - e) * dir / p.risk;
    for (let j = i + 1; j <= last; j++) {
      const bar = b[j], hitStop = dir > 0 ? bar.l <= stop : bar.h >= stop, hitT1 = dir > 0 ? bar.h >= p.t1 : bar.l <= p.t1, hitT2 = dir > 0 ? bar.h >= p.t2 : bar.l <= p.t2;
      if (!took1) {
        if (hitStop) return finish(p, false, 0, rOf(stopFill(bar, stop)), i, j, 'stop', cfg);
        if (hitT1) { took1 = true; stop = e; if (hitT2) return finish(p, true, cfg.t1R, cfg.t2R, i, j, 'target', cfg); }
      } else {
        if (hitStop) return finish(p, true, cfg.t1R, rOf(stopFill(bar, stop)), i, j, 'breakeven', cfg);
        if (hitT2) return finish(p, true, cfg.t1R, cfg.t2R, i, j, 'target', cfg);
      }
      exitI = j;
    }
    return finish(p, took1, took1 ? cfg.t1R : 0, rOf(b[exitI].c), i, exitI, 'time', cfg);
  }
  function finish(p, took1, r1, r2, i, exitI, why, cfg) {
    const gross = took1 ? 0.5 * r1 + 0.5 * r2 : r2, costR = (2 * cfg.costBps / 1e4 * p.entry) / p.risk;
    return { i, exitI, dir: p.dir, r: gross - costR, gross, why, bars: exitI - i };
  }

  // ------------------------------------------------------------- walk-forward test of ONE setup on the past
  function walkForward(b, ind, setupKey, cfg, folds = 4) {
    const S = SETUPS[setupKey], warm = Math.min(200, Math.max(60, Math.floor(b.length * 0.25))), trades = [];
    let i = warm;
    while (i < b.length - 2) {
      const d = S.signal(b, ind, i, cfg.shorts);
      if (d !== 0) { const t = simulate(b, ind, i, d, cfg); if (t) { trades.push(t); i = Math.max(i + 1, t.exitI); continue; } }
      i++;
    }
    const span = b.length - warm, foldOf = t => Math.min(folds - 1, Math.floor((t.i - warm) / span * folds));
    const stat = ts => {
      const n = ts.length, rs = ts.map(t => t.r), wins = rs.filter(r => r > 0), losses = rs.filter(r => r <= 0);
      const gp = wins.reduce((s, x) => s + x, 0), gl = -losses.reduce((s, x) => s + x, 0);
      let streak = 0, worstStreak = 0; rs.forEach(r => { if (r <= 0) { streak++; worstStreak = Math.max(worstStreak, streak); } else streak = 0; });
      const sd = n > 1 ? std(rs) : NaN, tstat = n > 1 && sd > 0 ? mean(rs) / (sd / Math.sqrt(n)) : (n > 1 && mean(rs) > 0 ? Infinity : NaN);
      return { n, tstat, expectancy: n ? mean(rs) : NaN, winRate: n ? wins.length / n : NaN, profitFactor: gl > 0 ? gp / gl : (gp > 0 ? Infinity : NaN), worst: n ? Math.min(...rs) : NaN, worstStreak, total: rs.reduce((s, x) => s + x, 0) };
    };
    const byFold = Array.from({ length: folds }, (_, f) => ({ fold: f + 1, from: warm + Math.round(span * f / folds), to: warm + Math.round(span * (f + 1) / folds) - 1, ...stat(trades.filter(t => foldOf(t) === f)) }));
    const half = Math.floor(folds / 2), isTr = trades.filter(t => foldOf(t) < half), oosTr = trades.filter(t => foldOf(t) >= half);
    return { setup: setupKey, trades, byFold, all: stat(trades), insample: stat(isTr), outsample: stat(oosTr), warm, splitIndex: warm + Math.round(span * half / folds), foldsProfitable: byFold.filter(f => f.n >= 2 && f.expectancy > 0).length, foldsWithTrades: byFold.filter(f => f.n >= 2).length };
  }

  // ------------------------------------------------------------- volatility forecast (a simple stand-in for a forecasting model)
  function volForecast(c) {
    const r = []; for (let i = 1; i < c.length; i++) if (c[i] > 0 && c[i - 1] > 0) r.push(Math.log(c[i] / c[i - 1]));
    if (r.length < 40) return { ok: false };
    const lam = 0.94; let v = std(r.slice(0, 20)) ** 2; for (const x of r) v = lam * v + (1 - lam) * x * x;
    const fc = Math.sqrt(v), lr = std(r.slice(-250)), ratio = lr > 0 ? fc / lr : 1;
    return { ok: true, forecast: fc, longRun: lr, ratio, mult: clamp(1.15 / ratio, 0.4, 1), annual: fc * Math.sqrt(252) };
  }

  // ------------------------------------------------------------- position sizing: plain arithmetic, the last word
  function sizePosition({ account, riskPct, maxRiskPct = 2, maxPosPct = 25, entry, stop, verdictMult, volMult, lot = 'whole' }) {
    const riskP = clamp(riskPct, 0.05, maxRiskPct), stopDist = Math.abs(entry - stop);
    const out = { riskPct: riskP, steps: [], qty: 0, notional: 0, maxLoss: 0, maxLossPct: 0, capped: false };
    if (!(account > 0) || !(stopDist > 0) || !(entry > 0)) { out.steps.push(['Inputs', 'Account, entry and stop must all be valid, so no position is sized.']); return out; }
    const budget = account * riskP / 100; out.steps.push(['Risk budget', `${riskP}% of $${Math.round(account).toLocaleString('en-US')} = $${budget.toFixed(2)}`]);
    out.steps.push(['Verdict multiplier', `× ${verdictMult} (GO = 1, GO SMALLER = 0.5, NO-GO = 0)`]);
    out.steps.push(['Volatility multiplier', `× ${volMult.toFixed(2)} (lower when forecast volatility runs above its long-run level)`]);
    const adj = budget * verdictMult * volMult;
    let q = adj / stopDist; out.steps.push(['Size from stop distance', `$${adj.toFixed(2)} ÷ $${stopDist.toFixed(entry < 10 ? 4 : 2)} per unit = ${q.toFixed(4)} units`]);
    const maxQ = account * maxPosPct / 100 / entry;
    if (q > maxQ) { q = maxQ; out.capped = true; out.steps.push(['Position cap', `Capped to ${maxPosPct}% of the account ($${(account * maxPosPct / 100).toFixed(0)}), no leverage: ${q.toFixed(4)} units`]); }
    q = lot === 'whole' ? Math.floor(q) : lot === 'crypto' ? Math.floor(q * 1e4) / 1e4 : Math.floor(q * 100) / 100;
    out.qty = q; out.notional = q * entry; out.maxLoss = q * stopDist; out.maxLossPct = out.maxLoss / account * 100;
    out.steps.push(['Final size', `${q} units = $${out.notional.toFixed(2)}; loss if stopped at the stop price = $${out.maxLoss.toFixed(2)} (${out.maxLossPct.toFixed(2)}% of the account)`]);
    return out;
  }

  // ------------------------------------------------------------- committee
  const pts = (arr, text, w = 1) => arr.push({ text, w });
  function committee({ b, ind, plan, wf, vol, cls }) {
    const i = b.length - 1, c = ind.c[i], dir = plan.dir, oos = wf.outsample, all = wf.all, pct = x => (x * 100).toFixed(1) + '%';
    const bull = [], bear = [], risk = [];
    // Bull: reasons the plan should work
    const s50 = ind.sma50[i], s200 = ind.sma200[i], r = ind.rsi[i], mh = ind.macd[i];
    if (mh != null && dir * mh > 0) pts(bull, 'MACD histogram points the same way as the trade: momentum agrees.');
    if (r != null && (dir > 0 ? r > 50 && r < 70 : r < 50 && r > 30)) pts(bull, `RSI ${r.toFixed(0)} shows momentum without being stretched.`);
    if (isNum(oos.expectancy) && oos.n >= 8 && oos.expectancy > 0.1 && oos.tstat >= 1) pts(bull, `Out-of-sample, this exact plan averaged ${oos.expectancy.toFixed(2)}R per trade over ${oos.n} trades (win rate ${pct(oos.winRate)}, t-stat ${oos.tstat.toFixed(1)}).`, 2);
    if (wf.foldsWithTrades >= 3 && wf.foldsProfitable >= wf.foldsWithTrades - 1) pts(bull, `It made money in ${wf.foldsProfitable} of ${wf.foldsWithTrades} time slices, so it is not one lucky period.`);
    if (isNum(all.profitFactor) && all.profitFactor >= 1.3 && all.n >= 15) pts(bull, `Profit factor ${all.profitFactor === Infinity ? '∞' : all.profitFactor.toFixed(2)} across ${all.n} past trades.`);
    // Bear: reasons it may fail
    const a20 = ind.sma20[i];
    if (r != null && (dir > 0 ? r >= 75 : r <= 25)) pts(bear, `RSI ${r.toFixed(0)} is extreme: the move may already be exhausted.`, 2);
    if (a20 != null && Math.abs(c - a20) > 3 * plan.atr) pts(bear, `Price is ${(Math.abs(c - a20) / plan.atr).toFixed(1)} ATR from its 20-day average: stretched, a snap-back is common.`);
    if (!isNum(oos.expectancy) || oos.n < 8) pts(bear, `Only ${oos.n} out-of-sample trades: too few to trust.`, 2);
    else if (oos.expectancy <= 0) pts(bear, `Out-of-sample the plan lost money (${oos.expectancy.toFixed(2)}R per trade over ${oos.n} trades).`, 3);
    if (all.n < 12) pts(bear, `Only ${all.n} past trades in total: thin evidence.`, 2);
    if (wf.foldsWithTrades >= 3 && wf.foldsProfitable <= 1) pts(bear, `Profitable in only ${wf.foldsProfitable} of ${wf.foldsWithTrades} time slices: it worked in one stretch, not consistently.`, 2);
    if (all.worstStreak >= 6) pts(bear, `The past record includes ${all.worstStreak} losing trades in a row.`);
    if (vol.ok && vol.ratio > 1.4) pts(bear, `Forecast volatility is ${vol.ratio.toFixed(2)}× its long-run level: conditions are choppier than the history that was tested.`, 2);
    if (s50 != null && dir * (c - s50) <= 0) pts(bear, 'Price is on the wrong side of its 50-day average.', 2);
    // Risk officer: can we survive being wrong? (may veto or halve)
    let veto = false, halve = false; const stopPct = plan.risk / plan.entry;
    if (stopPct > 0.12) { veto = true; pts(risk, `The stop would be ${(stopPct * 100).toFixed(1)}% away: too wide to size sensibly.`, 3); }
    else if (stopPct > 0.07) { halve = true; pts(risk, `The stop is ${(stopPct * 100).toFixed(1)}% away: wide, so size is halved.`, 2); }
    else pts(risk, `The stop is ${(stopPct * 100).toFixed(1)}% from entry (${(plan.risk / plan.atr).toFixed(1)} ATR): reasonable.`, 0);
    let gap = 0; for (let j = Math.max(1, b.length - 60); j < b.length; j++) gap = Math.max(gap, Math.abs(b[j].o - b[j - 1].c));
    if (gap > 0.8 * plan.risk) { halve = true; pts(risk, `The biggest overnight gap in 60 days was $${gap.toFixed(2)}, close to the whole stop distance ($${plan.risk.toFixed(2)}): the stop could be jumped.`, 2); }
    if (vol.ok && vol.ratio > 1.4) { halve = true; pts(risk, 'Volatility is running hot: sizing is scaled down further.', 1); }
    if (cls === 'EQ' || cls === 'ETF') { const dv = mean(b.slice(-20).map(x => x.c * (x.v || 0))); if (dv > 0 && dv < 5e6) { veto = true; pts(risk, `Average daily trading value is only $${(dv / 1e6).toFixed(1)}M: too thin to exit quickly.`, 3); } }
    if (plan.rr < 1.5) { veto = true; pts(risk, 'Reward-to-risk is below 1.5.', 3); }
    const bullPts = bull.reduce((s, x) => s + x.w, 0), bearPts = bear.reduce((s, x) => s + x.w, 0), net = bullPts - bearPts;
    // Portfolio manager: net conviction
    const pmStance = veto ? 'NO-GO' : net >= 3 ? 'GO' : net >= 1 ? 'GO SMALLER' : 'NO-GO';
    const pm = [{ text: `Bull ${bullPts} points, bear ${bearPts} points: net ${net >= 0 ? '+' : ''}${net}.`, w: 0 }];
    if (veto) pm.push({ text: 'The risk officer vetoed the trade.', w: 0 });
    return { bull, bear, risk, bullPts, bearPts, net, veto, halve, pm, pmStance };
  }

  // Judge: the final word. Hard rules first, then the committee's net conviction.
  function judge({ com, wf, vol }) {
    const oos = wf.outsample, why = [];
    let verdict = com.pmStance;
    if (isNum(oos.expectancy) && oos.n >= 5 && oos.expectancy <= 0) { verdict = 'NO-GO'; why.push('Hard rule: the plan lost money on data it was not chosen on.'); }
    if (verdict === 'GO' && !(oos.n >= 8 && oos.expectancy > 0.1 && oos.tstat >= 1)) { verdict = 'GO SMALLER'; why.push('Hard rule: full size needs at least 8 out-of-sample trades averaging over +0.1R with a t-stat of 1 or better.'); }
    if (wf.all.n < 12 && verdict === 'GO') { verdict = 'GO SMALLER'; why.push('Hard rule: fewer than 12 past trades, so full size is not allowed.'); }
    if (com.halve && verdict === 'GO') { verdict = 'GO SMALLER'; why.push('The risk officer asked for half size.'); }
    if (com.veto) { verdict = 'NO-GO'; why.push('The risk officer vetoed.'); }
    const conf = clamp(0.5 + com.net * 0.06 + (isNum(oos.expectancy) ? clamp(oos.expectancy, -0.5, 0.5) * 0.3 : 0) - (com.veto ? 0.3 : 0), 0.05, 0.95);
    if (!why.length) why.push(verdict === 'GO' ? 'Evidence for the plan clearly outweighs the evidence against, and the risk officer is satisfied.' : verdict === 'GO SMALLER' ? 'The case is positive but not strong enough for full size.' : 'The evidence against the plan outweighs the evidence for it.');
    return { verdict, confidence: conf, mult: verdict === 'GO' ? 1 : verdict === 'GO SMALLER' ? 0.5 : 0, why };
  }

  // ------------------------------------------------------------- the whole desk, from bars to verdict
  function analyse(bars, opt = {}) {
    const cfg = { ...DEFAULTS, ...(opt.cfg || {}) }, cls = opt.cls || 'EQ';
    if (!Array.isArray(bars) || bars.length < 120) return { ok: false, reason: `Only ${bars ? bars.length : 0} daily bars: the desk needs at least 120 to test a plan.` };
    const b = bars.filter(x => isNum(x.c) && isNum(x.h) && isNum(x.l) && isNum(x.o)), ind = indicators(b), i = b.length - 1, vol = volForecast(ind.c);
    if (!isNum(ind.atr[i])) return { ok: false, reason: 'Not enough price history to measure volatility (ATR).' };
    // Analyst: which setups fire on the latest closed bar?
    const live = [];
    Object.keys(SETUPS).forEach(k => { const d = SETUPS[k].signal(b, ind, i, cfg.shorts); if (d !== 0) live.push({ key: k, dir: d }); });
    const tests = {}; Object.keys(SETUPS).forEach(k => { tests[k] = walkForward(b, ind, k, cfg); });
    if (!live.length) {
      return { ok: true, noSetup: true, cfg, bars: b, ind, vol, tests, last: b[i], note: `No setup is active on the latest bar${cfg.shorts ? '' : ' (long-only: turn on shorts to look for short setups)'}.`, verdict: { verdict: 'NO-GO', confidence: 0.9, mult: 0, why: ['No setup is active, so there is nothing to trade today. Check again after the next close.'] } };
    }
    // If more than one fires, take the one with the better in-sample (first half) record; the second half stays untouched for the verdict.
    live.sort((x, y) => (tests[y.key].insample.expectancy || -9) - (tests[x.key].insample.expectancy || -9));
    const pick = live[0], wf = tests[pick.key], plan = planAt(b, ind, i, pick.dir, cfg, b[i].c);
    plan.setup = pick.key; plan.setupLabel = SETUPS[pick.key].label;
    const com = committee({ b, ind, plan, wf, vol, cls }), jd = judge({ com, wf, vol });
    return { ok: true, noSetup: false, cfg, bars: b, ind, vol, tests, wf, plan, committee: com, verdict: jd, last: b[i], alsoLive: live.slice(1).map(x => x.key) };
  }

  // ------------------------------------------------------------- Pine Script v5: draws the plan on a TradingView chart
  function pine({ symbol, plan, verdict, asof }) {
    const q = s => String(s).replace(/[^\w .:+\-/]/g, ''), f = x => (+x).toFixed(Math.abs(x) < 10 ? 5 : 2);
    const title = `Agula Desk ${q(symbol)} ${q(verdict)} ${q(asof)}`;
    return `//@version=5
// Generated by Agula Terminal DESK on ${q(asof)}. A research plan, not advice. Paper-trade it first.
indicator("${title}", overlay=true)
hline(${f(plan.entry)}, "Entry", color=color.new(color.blue, 0), linestyle=hline.style_dashed, linewidth=2)
hline(${f(plan.stop)}, "Stop", color=color.new(color.red, 0), linestyle=hline.style_dashed, linewidth=2)
hline(${f(plan.t1)}, "Target 1", color=color.new(color.green, 0), linestyle=hline.style_dotted, linewidth=1)
hline(${f(plan.t2)}, "Target 2", color=color.new(color.green, 0), linestyle=hline.style_dotted, linewidth=2)
if barstate.islast
    label.new(bar_index, ${f(plan.entry)}, "${plan.dir > 0 ? 'LONG' : 'SHORT'} ${q(verdict)}  entry ${f(plan.entry)}", style=label.style_label_left, color=color.new(color.blue, 15), textcolor=color.white)
    label.new(bar_index, ${f(plan.stop)}, "stop ${f(plan.stop)}", style=label.style_label_left, color=color.new(color.red, 15), textcolor=color.white)
    label.new(bar_index, ${f(plan.t1)}, "T1 ${f(plan.t1)}  (sell half, stop to entry)", style=label.style_label_left, color=color.new(color.green, 15), textcolor=color.white)
    label.new(bar_index, ${f(plan.t2)}, "T2 ${f(plan.t2)}", style=label.style_label_left, color=color.new(color.green, 15), textcolor=color.white)
`;
  }

  const api = { SETUPS, DEFAULTS, indicators, simulate, walkForward, volForecast, sizePosition, committee, judge, analyse, pine, planAt };
  return api;
})();
if (typeof module !== 'undefined' && module.exports) module.exports = DeskEngine;
