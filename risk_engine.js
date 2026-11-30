/* ============================================================================
   Agula Terminal — RISK engine: beta (plain and outlier-robust), rolling beta, VaR / CVaR,
   drawdowns, capture ratios, tail statistics, and crypto cycle measures.
   No DOM, no network: also loads in Node for tests.
   Returns are joined on calendar DATE, never on array position, so an asset that trades on
   different days from its benchmark (crypto vs stocks, holidays) cannot be silently misaligned.
   ========================================================================== */
'use strict';

const RISKE = (() => {
  const isNum = x => typeof x === 'number' && isFinite(x);
  const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN;
  const variance = a => { if (a.length < 2) return NaN; const m = mean(a); return a.reduce((s, x) => s + (x - m) * (x - m), 0) / (a.length - 1); };
  const std = a => Math.sqrt(variance(a));
  const quantile = (a, p) => { if (!a.length) return NaN; const s = a.slice().sort((x, y) => x - y), i = (s.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i); return s[lo] + (s[hi] - s[lo]) * (i - lo); };
  const day = t => new Date(t).toISOString().slice(0, 10);

  // ------------------------------------------------------------- returns
  // simple daily returns keyed by the day of the CLOSE; bars: [{t, c}]
  function dailyReturns(bars) {
    const out = [];
    for (let i = 1; i < bars.length; i++) if (bars[i - 1].c > 0 && bars[i].c > 0) out.push({ d: day(bars[i].t), t: bars[i].t, r: bars[i].c / bars[i - 1].c - 1 });
    return out;
  }
  // inner join on date; returns { d: [dates], a: [..], b: [..] }
  function align(ra, rb) {
    const m = new Map(rb.map(x => [x.d, x.r])), d = [], a = [], b = [];
    for (const x of ra) if (m.has(x.d)) { d.push(x.d); a.push(x.r); b.push(m.get(x.d)); }
    return { d, a, b };
  }
  const winsorize = (a, p = 0.01) => { const lo = quantile(a, p), hi = quantile(a, 1 - p); return a.map(x => Math.min(Math.max(x, lo), hi)); };

  // ------------------------------------------------------------- regression
  function ols(x, y) {
    const n = x.length; if (n < 3) return null;
    const mx = mean(x), my = mean(y); let sxx = 0, sxy = 0, syy = 0;
    for (let i = 0; i < n; i++) { sxx += (x[i] - mx) ** 2; sxy += (x[i] - mx) * (y[i] - my); syy += (y[i] - my) ** 2; }
    if (sxx <= 0) return null;
    const beta = sxy / sxx, alpha = my - beta * mx, sse = syy - beta * sxy, r2 = syy > 0 ? 1 - sse / syy : 0, se = Math.sqrt(Math.max(sse, 0) / Math.max(n - 2, 1) / sxx);
    return { alpha, beta, r2, corr: syy > 0 ? sxy / Math.sqrt(sxx * syy) : 0, se, n, resid: x.map((xi, i) => y[i] - alpha - beta * xi) };
  }
  // Beta three ways. A single bad print (a split, a stale price, a misaligned date) can move plain OLS a lot.
  //  plain: all points.  robust: both series winsorised at 1% / 99%.  clean: points whose residual is beyond 4 robust sigmas removed.
  function betaSet(ra, rb) {
    const j = align(ra, rb); if (j.d.length < 30) return null;
    const plain = ols(j.b, j.a); if (!plain) return null;
    const rw = ols(winsorize(j.b), winsorize(j.a));
    const mad = quantile(plain.resid.map(Math.abs), 0.5) / 0.6745 || std(plain.resid), out = [];
    plain.resid.forEach((e, i) => { if (Math.abs(e) > 4 * mad) out.push({ d: j.d[i], x: j.b[i], y: j.a[i], z: e / mad }); });
    const keep = j.d.map((_, i) => !out.some(o => o.d === j.d[i]));
    const clean = out.length ? ols(j.b.filter((_, i) => keep[i]), j.a.filter((_, i) => keep[i])) : plain;
    return { j, plain, robust: rw, clean, outliers: out.sort((p, q) => Math.abs(q.z) - Math.abs(p.z)).slice(0, 8) };
  }
  // beta over a moving window of aligned returns
  function rollingBeta(j, win = 63) {
    const out = [];
    for (let i = win; i <= j.d.length; i++) { const f = ols(j.b.slice(i - win, i), j.a.slice(i - win, i)); if (f) out.push({ d: j.d[i - 1], beta: f.beta, corr: f.corr }); }
    return out;
  }
  // Dimson beta: adds a lagged market term to catch stale or non-synchronous prices (common for illiquid names and far time zones). Returns the sum of slopes.
  function dimsonBeta(j) {
    const n = j.d.length; if (n < 40) return null;
    const x0 = j.b.slice(1), xl = j.b.slice(0, -1), y = j.a.slice(1);
    // two-regressor OLS by normal equations
    const m0 = mean(x0), m1 = mean(xl), my = mean(y); let s00 = 0, s11 = 0, s01 = 0, s0y = 0, s1y = 0;
    for (let i = 0; i < y.length; i++) { const a = x0[i] - m0, b = xl[i] - m1, c = y[i] - my; s00 += a * a; s11 += b * b; s01 += a * b; s0y += a * c; s1y += b * c; }
    const det = s00 * s11 - s01 * s01; if (Math.abs(det) < 1e-18) return null;
    const b0 = (s0y * s11 - s1y * s01) / det, b1 = (s1y * s00 - s0y * s01) / det; return { sum: b0 + b1, now: b0, lag: b1 };
  }

  // ------------------------------------------------------------- performance & tail
  const annualise = (r, ppy) => ({ ret: Math.pow(1 + mean(r), ppy) - 1, vol: std(r) * Math.sqrt(ppy) });
  function ratios(ra, rb, ppy = 252, rf = 0) {
    const f = ols(rb, ra), tail = ra.map((x, i) => x - rb[i]), rfd = rf / ppy;
    const ex = ra.map(x => x - rfd), dn = ra.map(x => Math.min(x - rfd, 0)), dd = Math.sqrt(mean(dn.map(x => x * x)));
    const te = std(tail) * Math.sqrt(ppy);
    return { alpha: f ? f.alpha * ppy : NaN, beta: f ? f.beta : NaN, r2: f ? f.r2 : NaN, sharpe: mean(ex) / std(ra) * Math.sqrt(ppy), sortino: dd > 0 ? mean(ex) / dd * Math.sqrt(ppy) : NaN,
      treynor: f && f.beta ? (annualise(ra, ppy).ret - rf) / f.beta : NaN, te, info: te > 0 ? (annualise(ra, ppy).ret - annualise(rb, ppy).ret) / te : NaN, active: annualise(ra, ppy).ret - annualise(rb, ppy).ret };
  }
  function capture(ra, rb) {
    const up = rb.map((x, i) => x > 0 ? i : -1).filter(i => i >= 0), dn = rb.map((x, i) => x < 0 ? i : -1).filter(i => i >= 0);
    const g = idx => { const a = Math.pow(idx.reduce((p, i) => p * (1 + ra[i]), 1), 1 / idx.length) - 1, b = Math.pow(idx.reduce((p, i) => p * (1 + rb[i]), 1), 1 / idx.length) - 1; return b !== 0 ? a / b : NaN; };
    return { up: up.length ? g(up) : NaN, down: dn.length ? g(dn) : NaN };
  }
  // historical, parametric and Cornish-Fisher VaR/CVaR as POSITIVE loss fractions per period
  function varSet(r, cl = 0.95) {
    const a = 1 - cl, q = quantile(r, a), tail = r.filter(x => x <= q), m = mean(r), s = std(r);
    const z = icdfN(a), sk = skew(r), ku = exKurt(r), zcf = z + (z * z - 1) * sk / 6 + (z ** 3 - 3 * z) * ku / 24 - (2 * z ** 3 - 5 * z) * sk * sk / 36;
    return { hist: -q, cvar: -mean(tail), param: -(m + z * s), cf: -(m + zcf * s), cl, n: r.length };
  }
  function icdfN(p) { return (typeof DERIV !== 'undefined' ? DERIV.icdf : icdfLocal)(p); }
  function icdfLocal(p) {                                              // Beasley-Springer-Moro style rational approximation (|err| < 4.5e-4 inside, enough for VaR)
    const t = Math.sqrt(-2 * Math.log(p < 0.5 ? p : 1 - p)), x = t - (2.515517 + 0.802853 * t + 0.010328 * t * t) / (1 + 1.432788 * t + 0.189269 * t * t + 0.001308 * t ** 3);
    return p < 0.5 ? -x : x;
  }
  function skew(r) { const m = mean(r), s = std(r), n = r.length; return n > 2 && s > 0 ? r.reduce((p, x) => p + ((x - m) / s) ** 3, 0) * n / ((n - 1) * (n - 2)) : NaN; }
  function exKurt(r) { const m = mean(r), s = std(r), n = r.length; if (n < 4 || !(s > 0)) return NaN; const k = r.reduce((p, x) => p + ((x - m) / s) ** 4, 0) * n * (n + 1) / ((n - 1) * (n - 2) * (n - 3)); return k - 3 * (n - 1) ** 2 / ((n - 2) * (n - 3)); }
  const jarqueBera = r => { const n = r.length, s = skew(r), k = exKurt(r); return n * (s * s / 6 + k * k / 24); };     // > 5.99 rejects normality at 5%
  // drawdowns from a price series
  function drawdowns(c) {
    const dd = [], peak = []; let pk = -Infinity, maxDD = 0, maxI = 0, pkI = 0, longest = 0, curLen = 0;
    for (let i = 0; i < c.length; i++) {
      if (c[i] > pk) { pk = c[i]; pkI = i; curLen = 0; } else curLen++;
      const d = c[i] / pk - 1; dd.push(d); peak.push(pk); if (d < maxDD) { maxDD = d; maxI = i; } longest = Math.max(longest, curLen);
    }
    return { dd, maxDD, maxI, current: dd[dd.length - 1], longest, athIdx: pkI };
  }
  const realizedVol = (c, n, ppy = 252) => { if (c.length < n + 1) return NaN; const r = []; for (let i = c.length - n; i < c.length; i++) r.push(Math.log(c[i] / c[i - 1])); return std(r) * Math.sqrt(ppy); };
  // percentile of the latest n-day realised vol within its own history (0 calm .. 1 stressed)
  function volPercentile(c, n = 21, ppy = 252) {
    const v = []; for (let i = n; i < c.length; i++) { const r = []; for (let k = i - n + 1; k <= i; k++) r.push(Math.log(c[k] / c[k - 1])); v.push(std(r) * Math.sqrt(ppy)); }
    if (v.length < 30) return null; const last = v[v.length - 1]; return { now: last, pct: v.filter(x => x <= last).length / v.length, median: quantile(v, 0.5), hi: quantile(v, 0.95), lo: quantile(v, 0.05) };
  }
  // volatility cone: for each window n, the distribution of n-day realised volatility over the whole history, and today's value
  function volCone(c, windows, ppy = 252) {
    const lr = []; for (let i = 1; i < c.length; i++) lr.push(Math.log(c[i] / c[i - 1]));
    return windows.filter(n => n >= 2 && lr.length > n + 10).map(n => {
      const v = []; let s = 0, s2 = 0;
      for (let i = 0; i < lr.length; i++) { s += lr[i]; s2 += lr[i] * lr[i]; if (i >= n) { s -= lr[i - n]; s2 -= lr[i - n] * lr[i - n]; } if (i >= n - 1) { const m = s / n; v.push(Math.sqrt(Math.max(0, (s2 - n * m * m) / (n - 1)) * ppy)); } }
      const now = v[v.length - 1];
      return { n, now, p5: quantile(v, 0.05), p25: quantile(v, 0.25), p50: quantile(v, 0.5), p75: quantile(v, 0.75), p95: quantile(v, 0.95), min: Math.min(...v), max: Math.max(...v), pct: v.filter(x => x <= now).length / v.length };
    });
  }
  function corrMatrix(map) {
    const keys = Object.keys(map), m = keys.map(() => keys.map(() => NaN));
    keys.forEach((a, i) => keys.forEach((b, j) => { if (j < i) { m[i][j] = m[j][i]; return; } if (i === j) { m[i][j] = 1; return; } const al = align(map[a], map[b]); m[i][j] = al.d.length >= 30 ? ols(al.b, al.a).corr : NaN; }));
    return { keys, m };
  }
  // equal-risk-contribution-lite: inverse-vol weights, plus the portfolio vol they imply from the sample covariance
  function inverseVol(map) {
    const keys = Object.keys(map), vol = keys.map(k => std(map[k].map(x => x.r))), inv = vol.map(v => 1 / v), s = inv.reduce((p, x) => p + x, 0); return keys.map((k, i) => ({ k, w: inv[i] / s, vol: vol[i] }));
  }

  // ------------------------------------------------------------- crypto cycle and carry measures
  const sma = (c, n) => c.length >= n ? mean(c.slice(-n)) : NaN;
  const mayer = c => c.length >= 200 ? c[c.length - 1] / sma(c, 200) : NaN;        // price / 200-day average; long-run median is a little over 1.2
  // distance from the 200-day average in standard deviations of that distance (a z-score of stretch)
  function stretchZ(c, n = 200) {
    if (c.length < n + 60) return NaN; const d = []; for (let i = n; i <= c.length; i++) d.push(Math.log(c[i - 1] / mean(c.slice(i - n, i))));
    const s = std(d); return s > 0 ? (d[d.length - 1] - mean(d)) / s : NaN;
  }
  // known Bitcoin halving dates (block rewards halve about every 210,000 blocks); the next one is an estimate
  const HALVINGS = ['2012-11-28', '2016-07-09', '2020-05-11', '2024-04-20'];
  function halvingPhase(nowMs = Date.now()) {
    const last = new Date(HALVINGS[HALVINGS.length - 1]).getTime(), days = Math.floor((nowMs - last) / 864e5), nextEst = last + 1458 * 864e5;
    return { daysSince: days, nextEstimate: new Date(nextEst).toISOString().slice(0, 10), daysToNext: Math.round((nextEst - nowMs) / 864e5), pctThrough: days / 1458 };
  }
  // how stretched is funding: an 8h rate series → annualised mean, share of positive prints, and a z-score of the latest
  function fundingStats(rates8h) {
    const a = rates8h.filter(isNum); if (a.length < 5) return null; const last = a[a.length - 1], m = mean(a), s = std(a);
    return { last: last * 3 * 365, mean: m * 3 * 365, z: s > 0 ? (last - m) / s : 0, pos: a.filter(x => x > 0).length / a.length, n: a.length };
  }

  return { mean, std, quantile, dailyReturns, align, winsorize, ols, betaSet, rollingBeta, dimsonBeta, annualise, ratios, capture, varSet, skew, exKurt, jarqueBera, drawdowns, realizedVol, volPercentile, volCone, corrMatrix, inverseVol, mayer, stretchZ, halvingPhase, fundingStats, sma, day };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = RISKE;
