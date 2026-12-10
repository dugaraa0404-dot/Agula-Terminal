/* ============================================================================
   Agula Terminal — BMKT engine: bond-market analytics with no DOM and no network
   Series statistics (change, percentile, z-score) · curve regime (bull/bear steepener or
   flattener) · recession watch from the 10y–3m spread · carry and roll-down by tenor ·
   DV01-neutral curve trades and butterflies · credit breakeven widening · a transparent
   "orientation" score for duration, curve and credit, built from factors that published
   research has linked to future bond returns · a duration-timing backtest on ETF prices.
   Loads in the browser (as BONDE) and in Node for tests. It describes conditions; it does not
   predict prices and is not investment advice.
   ========================================================================== */
'use strict';

const BONDE = (() => {
  const DAY = 864e5;
  const isNum = x => typeof x === 'number' && isFinite(x);
  const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN;
  const sd = a => { if (a.length < 2) return NaN; const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };
  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
  const ts = d => typeof d === 'number' ? d : Date.parse(String(d).length === 10 ? d + 'T00:00:00Z' : d);

  /** Clean a [[date, value]] series: drop bad points, sort by date. */
  function clean(series) {
    return (series || []).filter(p => p && isNum(+p[1]) && isFinite(ts(p[0]))).map(p => [ts(p[0]), +p[1]]).sort((a, b) => a[0] - b[0]);
  }
  /** The value on or before `t` (last observation carried forward). */
  function asOf(s, t) {
    let lo = 0, hi = s.length - 1, best = null;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (s[m][0] <= t) { best = s[m]; lo = m + 1; } else hi = m - 1; }
    return best;
  }
  /** Percentile rank (0–100) of x within the values. */
  function pctRank(vals, x) {
    if (!vals.length) return NaN;
    let below = 0, eq = 0; vals.forEach(v => { if (v < x) below++; else if (v === x) eq++; });
    return (below + 0.5 * eq) / vals.length * 100;
  }

  /** Last value, changes over 1w / 1m / 3m / 1y, and where today sits in the window's history. */
  function stats(series, windowYears = 10) {
    const s = clean(series); if (!s.length) return null;
    const [tL, last] = s[s.length - 1], back = d => { const p = asOf(s, tL - d * DAY); return p && p[0] < tL ? last - p[1] : null; };
    const win = s.filter(p => p[0] >= tL - windowYears * 365.25 * DAY).map(p => p[1]);
    const m = mean(win), v = sd(win);
    return { last, date: new Date(tL).toISOString().slice(0, 10), d1w: back(7), d1m: back(30), d3m: back(91), d1y: back(365),
      pct: pctRank(win, last), z: isNum(v) && v > 0 ? (last - m) / v : NaN, min: Math.min(...win), max: Math.max(...win), mean: m,
      from: new Date(s.find(p => p[0] >= tL - windowYears * 365.25 * DAY)[0]).toISOString().slice(0, 10), n: win.length };
  }

  /**
   * Classify the curve move between two dates from the change in a short and a long yield (in %).
   * Bull = yields falling, bear = rising; steepener = long minus short widening.
   */
  function curveRegime(dShort, dLong, thresholdBp = 5) {
    if (!isNum(dShort) || !isNum(dLong)) return null;
    const dS = dShort * 100, dL = dLong * 100, slope = dL - dS;          // bp
    if (Math.abs(slope) < thresholdBp) {
      const lvl = (dS + dL) / 2;
      return { name: Math.abs(lvl) < thresholdBp ? 'Unchanged' : lvl < 0 ? 'Parallel rally' : 'Parallel sell-off', slopeBp: slope, levelBp: lvl,
        read: Math.abs(lvl) < thresholdBp ? 'No clear move in level or slope.' : lvl < 0 ? 'Yields fell about equally across the curve: a pure duration rally.' : 'Yields rose about equally across the curve: a pure duration sell-off.' };
    }
    const steep = slope > 0, lead = Math.abs(dS) > Math.abs(dL) ? 'short' : 'long';
    let name, read;
    if (steep && lead === 'short' && dS < 0) { name = 'Bull steepener'; read = 'Short yields fell most: markets are pricing rate cuts (often seen as growth slows or the Fed eases).'; }
    else if (steep && dL > 0) { name = 'Bear steepener'; read = 'Long yields rose most: term premium, inflation or supply worries are lifting the long end.'; }
    else if (!steep && dL < 0) { name = 'Bull flattener'; read = 'Long yields fell most: demand for duration, falling inflation expectations or a flight to safety.'; }
    else if (!steep && dS > 0) { name = 'Bear flattener'; read = 'Short yields rose most: markets are pricing a tighter Fed (typical of a hiking cycle).'; }
    else { name = steep ? 'Steepening twist' : 'Flattening twist'; read = 'Short and long yields moved in opposite directions.'; }
    return { name, slopeBp: slope, levelBp: (dS + dL) / 2, read };
  }

  /**
   * Recession watch from a term spread series (10y−3m, in %). Estrella & Mishkin (1996) found the
   * 10y−3m spread one of the best single predictors of US recessions 2–6 quarters ahead.
   */
  function inversionWatch(series) {
    const s = clean(series); if (s.length < 20) return null;
    const last = s[s.length - 1][1], inv = last < 0;
    let start = null, deepest = 0, lastInvEnd = null, runStart = null;
    s.forEach(([t, v]) => { if (v < 0) { if (runStart == null) runStart = t; deepest = Math.min(deepest, v); } else if (runStart != null) { lastInvEnd = t; start = runStart; runStart = null; } });
    if (runStart != null) start = runStart;
    const days = start != null ? ((inv ? s[s.length - 1][0] : lastInvEnd) - start) / DAY : 0;
    const sinceEnd = !inv && lastInvEnd ? (s[s.length - 1][0] - lastInvEnd) / DAY : null;
    let phase, read;
    if (inv) { phase = 'Inverted'; read = `The curve has been inverted for about ${Math.round(days / 30.4)} months. Historically US recessions followed inversions with a lag of roughly 6–24 months; the signal says the policy rate is restrictive, not when a downturn starts.`; }
    else if (sinceEnd != null && sinceEnd < 730) { phase = 'Re-steepened after inversion'; read = `The spread turned positive about ${Math.round(sinceEnd / 30.4)} months ago after an inversion of about ${Math.round(days / 30.4)} months. In past cycles recessions often began around or after the un-inversion, usually as the Fed cut; watch labour data.`; }
    else { phase = 'Normal (upward sloping)'; read = 'The curve slopes upward: no recession signal from the term spread.'; }
    return { last, inverted: inv, phase, read, deepest, months: days / 30.4, sinceEndMonths: sinceEnd != null ? sinceEnd / 30.4 : null };
  }

  /** Modified duration of a par bond (semi-annual) with maturity t years and yield y (decimal). */
  function parDuration(t, y) {
    if (t <= 0) return 0; if (Math.abs(y) < 1e-9) return t;
    const f = 2, n = t * f, v = Math.pow(1 + y / f, -n);
    return (1 - v) / y;
  }
  /** Linear interpolation on [[t, y]] sorted by t (flat beyond the ends). */
  function interp(curve, t) {
    const c = curve; if (!c.length) return NaN; if (t <= c[0][0]) return c[0][1]; if (t >= c[c.length - 1][0]) return c[c.length - 1][1];
    for (let i = 1; i < c.length; i++) if (t <= c[i][0]) { const [t0, y0] = c[i - 1], [t1, y1] = c[i]; return y0 + (y1 - y0) * (t - t0) / (t1 - t0); }
    return NaN;
  }

  /**
   * Carry and roll-down over `h` years for each tenor of a par curve (yields as decimals), financed at `funding`.
   * carry = (yield − funding)·h; roll = (y(t) − y(t−h))·D(t−h): the price gain if the curve's shape stays the same.
   * breakeven = how many bp yields can rise before carry + roll is lost (total ÷ duration).
   */
  function carryRoll(curve, funding, h = 0.25) {
    const c = [...curve].filter(p => isNum(p[0]) && isNum(p[1])).sort((a, b) => a[0] - b[0]);
    return c.filter(p => p[0] > h + 1e-9).map(([t, y]) => {
      const yRolled = interp(c, t - h), D = parDuration(t, y), Dh = parDuration(t - h, yRolled);
      const carry = (y - funding) * h, roll = (y - yRolled) * Dh, total = carry + roll;
      return { t, y, D, carry, roll, total, perDur: total / D, beBp: total / Dh * 1e4 };
    });
  }

  /**
   * DV01-neutral two-leg curve trade. Steepener: buy the short leg, sell the long leg, sized so a parallel
   * move nets to zero. `dv01Target` is the dollar DV01 of each leg. Flattener is the reverse.
   */
  function curveTrade(short, long, dv01Target = 10000, kind = 'steepener') {
    const dvS = short.D * 1e-4, dvL = long.D * 1e-4;            // per $1 notional
    const nS = dv01Target / dvS, nL = dv01Target / dvL, sign = kind === 'steepener' ? 1 : -1;
    const spreadBp = (long.y - short.y) * 1e4;
    return { kind, shortNotional: sign * nS, longNotional: -sign * nL, ratio: nS / nL, spreadBp, pnlPerBp: dv01Target,
      read: `${kind === 'steepener' ? 'Buy' : 'Sell'} ${fmtM(nS)} of the ${short.t}y and ${kind === 'steepener' ? 'sell' : 'buy'} ${fmtM(nL)} of the ${long.t}y. A parallel move nets to about zero; each 1bp ${kind === 'steepener' ? 'widening' : 'narrowing'} of the ${short.t}s${long.t}s spread (now ${spreadBp.toFixed(0)}bp) makes about $${Math.round(dv01Target).toLocaleString('en-US')}.` };
  }
  /** 50/50 DV01-weighted butterfly: long the wings, short the body (or the reverse). Fly = 2·body − wings, in bp. */
  function butterfly(w1, body, w2, dv01Body = 10000) {
    const fly = (2 * body.y - w1.y - w2.y) * 1e4;
    return { flyBp: fly, bodyNotional: -dv01Body / (body.D * 1e-4), w1Notional: dv01Body / 2 / (w1.D * 1e-4), w2Notional: dv01Body / 2 / (w2.D * 1e-4),
      read: `${w1.t}s${body.t}s${w2.t}s fly = ${fly.toFixed(0)}bp. ${fly > 0 ? 'The belly is cheap (yields more than the wings): receiving the belly / selling the wings profits if it richens.' : 'The belly is rich (yields less than the wings): paying the belly profits if it cheapens.'}` };
  }
  const fmtM = n => '$' + (Math.abs(n) / 1e6).toFixed(1) + 'm';

  /** How much a spread can widen (bp) over `h` years before the extra carry is wiped out. */
  function creditBreakeven(oasPct, duration, h = 1) {
    if (!isNum(oasPct) || !isNum(duration) || duration <= 0) return NaN;
    return oasPct * 100 * h / duration;
  }

  /**
   * Orientation: transparent factor scores in [−1, 1]. Each factor carries its value, contribution and
   * the research that motivates it. Missing inputs are skipped, never guessed.
   * inputs: { y10:stats, y2:stats, y3m:stats, real10:stats, be10:stats, tp10:stats, ff:number, hy:stats, ig:stats, ccc:stats, bb:stats, t10y3m:stats }
   */
  function orientation(x) {
    const F = (group, name, raw, score, why, ref) => ({ group, name, raw, score: clamp(score, -1, 1), why, ref });
    const out = [];
    const ok = s => s && isNum(s.last);
    // ---- duration (positive = favour longer duration)
    if (ok(x.y10) && isNum(x.y10.d3m)) out.push(F('duration', '10y yield trend (3 months)', `${x.y10.d3m >= 0 ? '+' : ''}${(x.y10.d3m * 100).toFixed(0)}bp`, -x.y10.d3m / 0.5,
      x.y10.d3m < 0 ? 'Yields are trending down: bond prices have positive momentum.' : 'Yields are trending up: bond prices have negative momentum.', 'Time-series momentum in bond futures (Moskowitz, Ooi & Pedersen 2012; Asness, Moskowitz & Pedersen 2013).'));
    if (ok(x.t10y3m)) out.push(F('duration', 'Term spread 10y − 3m', `${(x.t10y3m.last * 100).toFixed(0)}bp`, x.t10y3m.last / 1.5,
      x.t10y3m.last > 0 ? 'A steep curve has historically meant higher expected excess returns on long bonds.' : 'An inverted curve has historically meant low excess returns for extending duration (you give up carry).', 'Slope and forward rates predict bond excess returns (Fama & Bliss 1987; Campbell & Shiller 1991; Cochrane & Piazzesi 2005).'));
    if (ok(x.tp10)) out.push(F('duration', 'Term premium 10y (Kim–Wright)', `${(x.tp10.last * 100).toFixed(0)}bp · pct ${x.tp10.pct.toFixed(0)}`, (x.tp10.pct - 50) / 50,
      x.tp10.pct > 50 ? 'Investors are paid more than usual for holding duration risk.' : 'Investors are paid less than usual for duration risk: long bonds are expensive.', 'Term-premium models (Kim & Wright 2005; Adrian, Crump & Moench 2013).'));
    if (ok(x.real10)) out.push(F('duration', '10y real yield (TIPS)', `${x.real10.last.toFixed(2)}% · pct ${x.real10.pct.toFixed(0)}`, (x.real10.pct - 50) / 50,
      x.real10.pct > 50 ? 'Real yields are high versus their history: bonds look cheap on valuation.' : 'Real yields are low versus their history: bonds look expensive on valuation.', 'Value in fixed income: yields relative to history/inflation (Asness, Moskowitz & Pedersen 2013; Brooks & Moskowitz 2017).'));
    if (ok(x.y2) && isNum(x.ff)) { const gap = x.y2.last - x.ff; out.push(F('duration', '2y yield vs fed funds', `${gap >= 0 ? '+' : ''}${(gap * 100).toFixed(0)}bp`, -gap / 0.75,
      gap < 0 ? 'The 2-year sits below the policy rate: the market prices cuts, which has supported bond returns when it came true.' : 'The 2-year sits above the policy rate: the market prices hikes or no cuts.', 'Expectations hypothesis: the 2y ≈ expected average policy rate plus a small premium.')); }
    if (ok(x.be10) && isNum(x.be10.d3m)) out.push(F('duration', '10y breakeven inflation trend', `${x.be10.d3m >= 0 ? '+' : ''}${(x.be10.d3m * 100).toFixed(0)}bp (3m)`, -x.be10.d3m / 0.3,
      x.be10.d3m > 0 ? 'Inflation expectations are rising: a headwind for nominal bonds.' : 'Inflation expectations are falling: a tailwind for nominal bonds.', 'Breakevens = nominal − TIPS yield: market-implied inflation plus a risk premium.'));
    // ---- curve (positive = favour steepeners)
    if (ok(x.t10y3m)) out.push(F('curve', 'Curve slope vs history', `${(x.t10y3m.last * 100).toFixed(0)}bp · pct ${x.t10y3m.pct.toFixed(0)}`, (50 - x.t10y3m.pct) / 50,
      x.t10y3m.pct < 50 ? 'The curve is flatter than usual: slope has tended to mean-revert, favouring steepeners.' : 'The curve is steeper than usual: further steepening has less room.', 'Level, slope and curvature explain almost all curve moves; slope mean-reverts over cycles (Litterman & Scheinkman 1991).'));
    if (ok(x.y2) && isNum(x.ff)) { const gap = x.y2.last - x.ff; out.push(F('curve', 'Policy path priced in', `${(gap * 100).toFixed(0)}bp`, -gap / 0.75,
      gap < 0 ? 'Cuts priced: easing cycles have usually produced bull steepeners.' : 'Hikes / hold priced: tightening cycles have usually produced bear flatteners.', 'Fed cycles and the curve: easing steepens from the front end.')); }
    if (ok(x.tp10) && isNum(x.tp10.d3m)) out.push(F('curve', 'Term premium trend', `${x.tp10.d3m >= 0 ? '+' : ''}${(x.tp10.d3m * 100).toFixed(0)}bp (3m)`, x.tp10.d3m / 0.3,
      x.tp10.d3m > 0 ? 'A rising term premium lifts the long end most (bear steepening pressure).' : 'A falling term premium compresses the long end (flattening pressure).', 'Term premium drives most long-end moves not explained by policy expectations (Adrian, Crump & Moench 2013).'));
    // ---- credit (positive = favour taking credit risk)
    if (ok(x.hy)) out.push(F('credit', 'High-yield spread (value)', `${(x.hy.last * 100).toFixed(0)}bp · pct ${x.hy.pct.toFixed(0)}`, (x.hy.pct - 50) / 50,
      x.hy.pct > 50 ? 'Spreads are wider than usual: you are paid well for default risk.' : 'Spreads are tight versus history: little cushion if defaults rise.', 'Credit spreads mean-revert; wide spreads have preceded higher excess returns (e.g., Gilchrist & Zakrajšek 2012 on spreads and the cycle).'));
    if (ok(x.hy) && isNum(x.hy.d3m)) out.push(F('credit', 'High-yield spread trend (3 months)', `${x.hy.d3m >= 0 ? '+' : ''}${(x.hy.d3m * 100).toFixed(0)}bp`, -x.hy.d3m / 0.75,
      x.hy.d3m > 0 ? 'Spreads are widening: credit stress is building.' : 'Spreads are tightening: risk appetite is healthy.', 'Spread momentum and the excess bond premium lead activity (Gilchrist & Zakrajšek 2012).'));
    if (ok(x.ccc) && ok(x.bb) && x.bb.last > 0) { const r = x.ccc.last / x.bb.last; out.push(F('credit', 'CCC ÷ BB spread ratio (quality)', r.toFixed(2) + '×', (4 - r) / 2,
      r > 4 ? 'The weakest borrowers pay far more than solid high-yield names: markets are discriminating hard (late-cycle stress).' : 'The quality gap is moderate: no sign of a flight to quality inside high yield.', 'Quality decompression precedes default waves (rating-agency default studies; Moody\'s / S&P annual default reports).')); }
    if (ok(x.t10y3m)) out.push(F('credit', 'Recession signal (10y − 3m)', x.t10y3m.last < 0 ? 'inverted' : 'positive', x.t10y3m.last < 0 ? -0.6 : 0.2,
      x.t10y3m.last < 0 ? 'An inverted curve has preceded every US recession since the late 1960s: be selective with credit.' : 'No inversion: the term spread is not flashing a recession.', 'Estrella & Mishkin (1996); New York Fed recession-probability model.'));
    const groups = {};
    ['duration', 'curve', 'credit'].forEach(g => {
      const fs = out.filter(f => f.group === g), sc = fs.length ? mean(fs.map(f => f.score)) : NaN;
      const lab = !isNum(sc) ? 'No data' : g === 'duration' ? (sc > 0.25 ? 'Long duration' : sc < -0.25 ? 'Short duration' : 'Neutral duration') : g === 'curve' ? (sc > 0.25 ? 'Steepener bias' : sc < -0.25 ? 'Flattener bias' : 'Neutral curve') : (sc > 0.25 ? 'Add credit risk' : sc < -0.25 ? 'Reduce credit risk' : 'Neutral credit');
      groups[g] = { score: sc, label: lab, n: fs.length, agree: fs.length ? fs.filter(f => Math.sign(f.score) === Math.sign(sc)).length / fs.length : NaN };
    });
    return { factors: out, groups };
  }

  /** Monthly closes (last bar of each calendar month) from {t, c} bars. */
  function monthly(bars) {
    const out = []; (bars || []).forEach(b => { const d = new Date(b.t), k = d.getUTCFullYear() * 12 + d.getUTCMonth(); if (out.length && out[out.length - 1].k === k) out[out.length - 1] = { k, t: b.t, c: b.c }; else out.push({ k, t: b.t, c: b.c }); });
    return out;
  }
  /** Performance statistics of monthly returns. */
  function perf(rets) {
    if (!rets.length) return null;
    let eq = 1, peak = 1, mdd = 0; const curve = rets.map(r => { eq *= 1 + r; peak = Math.max(peak, eq); mdd = Math.min(mdd, eq / peak - 1); return eq; });
    const yrs = rets.length / 12, cagr = Math.pow(eq, 1 / yrs) - 1, vol = sd(rets) * Math.sqrt(12);
    return { cagr, vol, sharpe: vol > 0 ? (mean(rets) * 12) / vol : NaN, mdd, total: eq - 1, curve, hit: rets.filter(r => r > 0).length / rets.length };
  }
  /**
   * Duration-timing rule on monthly closes: hold the long-duration fund when its `lookback`-month return beats the
   * short fund's (time-series momentum in duration), otherwise hold the short fund. The signal uses month-end
   * closes and is applied to the following month: no look-ahead. `costBp` is charged on each switch.
   */
  function durationTiming(longBars, shortBars, lookback = 3, costBp = 5) {
    const L = monthly(longBars), S = monthly(shortBars), sm = new Map(S.map(x => [x.k, x]));
    const rows = L.filter(x => sm.has(x.k)).map(x => ({ k: x.k, t: x.t, l: x.c, s: sm.get(x.k).c }));
    if (rows.length < lookback + 13) return null;
    const strat = [], bh = [], sh = [], months = [], pos = [];
    let prev = null, switches = 0;
    for (let i = lookback; i < rows.length - 1; i++) {
      const momL = rows[i].l / rows[i - lookback].l - 1, momS = rows[i].s / rows[i - lookback].s - 1, hold = momL > momS ? 'long' : 'short';
      const rL = rows[i + 1].l / rows[i].l - 1, rS = rows[i + 1].s / rows[i].s - 1;
      let r = hold === 'long' ? rL : rS; if (prev && prev !== hold) { r -= costBp / 1e4; switches++; } prev = hold;
      strat.push(r); bh.push(rL); sh.push(rS); months.push(rows[i + 1].t); pos.push(hold);
    }
    const lastI = rows.length - 1, nowHold = rows[lastI].l / rows[lastI - lookback].l - 1 > rows[lastI].s / rows[lastI - lookback].s - 1 ? 'long' : 'short';
    return { strat: perf(strat), longBH: perf(bh), shortBH: perf(sh), months, pos, switches, now: nowHold, timeInLong: pos.filter(p => p === 'long').length / pos.length };
  }

  /** Sovereign table: latest yield, change over 1/12 months, spread to a benchmark country (bp). */
  function sovereigns(map, benchmark = 'US') {
    const bench = map[benchmark] ? clean(map[benchmark].series) : [];
    return Object.entries(map).map(([code, o]) => {
      const s = clean(o.series); if (!s.length) return null;
      const st = stats(o.series, 10), [t] = s[s.length - 1], b = asOf(bench, t);
      const de = map.DE ? asOf(clean(map.DE.series), t) : null;
      return { code, name: o.name, region: o.region, ...st, spreadBp: b ? (st.last - b[1]) * 100 : null, vsBundBp: de ? (st.last - de[1]) * 100 : null, spark: s.slice(-36).map(p => p[1]) };
    }).filter(Boolean).sort((a, b) => b.last - a.last);
  }

  return { clean, asOf, pctRank, stats, curveRegime, inversionWatch, parDuration, interp, carryRoll, curveTrade, butterfly, creditBreakeven, orientation, monthly, perf, durationTiming, sovereigns };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = BONDE;
