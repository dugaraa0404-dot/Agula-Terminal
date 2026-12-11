/* ============================================================================
   Agula Terminal — world government curves engine (WCRV)
   · Latest curve per region from per-tenor daily series
   · Nelson–Siegel fit (λ by grid search, β by least squares): level, slope, curvature
     comparable across regions (Nelson & Siegel 1987; Diebold & Li 2006)
   · Cross-region spillovers: correlation and beta of daily 10-year changes to the US,
     rolling beta (in the spirit of Ehrmann, Fratzscher & Rigobon 2011)
   · Spreads (10y vs US, 2s10s, 5s30s), EU sovereign spreads to Bunds with percentiles
   · FX-hedged yields: foreign yield + (home short rate − foreign short rate), the covered
     interest parity cost of hedging with rolling short-dated forwards
   No DOM, no network: loads in the browser (as WCE) and in Node for tests.
   ========================================================================== */
'use strict';

const WCE = (() => {
  const DAY = 864e5;
  const isNum = x => typeof x === 'number' && isFinite(x);
  const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN;
  const sd = a => { if (a.length < 2) return NaN; const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };
  const toT = d => Date.parse(String(d).slice(0, 10).length === 7 ? d + '-01T00:00:00Z' : String(d).slice(0, 10) + 'T00:00:00Z');

  /** Sorted [[ms, v]] from [[date, v]]. */
  function clean(series) { const m = new Map(); (series || []).forEach(p => { const t = toT(p[0]), v = +p[1]; if (isFinite(t) && isNum(v)) m.set(t, v); }); return [...m.entries()].sort((a, b) => a[0] - b[0]); }

  /** Latest curve: for each tenor its last value, if within `staleDays` of the region's newest date. */
  function latestCurve(region, staleDays = 10, at = null) {
    const pts = []; let newest = -Infinity;
    const lasts = Object.entries(region.series).map(([lbl, s]) => {
      let c = clean(s); if (at != null) c = c.filter(p => p[0] <= at);
      const l = c[c.length - 1]; if (l) newest = Math.max(newest, l[0]); return [lbl, l];
    });
    lasts.forEach(([lbl, l]) => { const t = region.tenors[lbl]; if (l && isNum(t) && newest - l[0] <= staleDays * DAY) pts.push([t, l[1]]); });
    return { date: isFinite(newest) ? new Date(newest).toISOString().slice(0, 10) : null, pts: pts.sort((a, b) => a[0] - b[0]) };
  }

  /** Value of a tenor in a curve by linear interpolation (flat beyond the ends). */
  function at(pts, t) {
    if (!pts.length) return null; if (t <= pts[0][0]) return pts[0][1]; if (t >= pts[pts.length - 1][0]) return pts[pts.length - 1][1];
    for (let i = 1; i < pts.length; i++) if (t <= pts[i][0]) { const [x0, y0] = pts[i - 1], [x1, y1] = pts[i]; return y0 + (y1 - y0) * (t - x0) / (x1 - x0); }
    return null;
  }

  // 3×3 solve by Gaussian elimination with partial pivoting
  function solve3(A, b) {
    const M = A.map((r, i) => [...r, b[i]]), n = 3;
    for (let c = 0; c < n; c++) { let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r; [M[c], M[p]] = [M[p], M[c]]; if (Math.abs(M[c][c]) < 1e-14) return null;
      for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; } }
    return M.map((r, i) => r[n] / M[i][i]);
  }
  const nsLoad = (t, lam) => { const x = t / lam, e = Math.exp(-x), f1 = (1 - e) / x; return [1, f1, f1 - e]; };

  /**
   * Nelson–Siegel y(t) = β0 + β1·(1 − e^{−t/λ})/(t/λ) + β2·[(1 − e^{−t/λ})/(t/λ) − e^{−t/λ}].
   * β0 = long-run level, −β1 = slope (long minus short), β2 = curvature (hump in the belly).
   */
  function nsFit(pts, minPts = 5, minSpan = 9) {
    const P = pts.filter(p => isNum(p[0]) && p[0] > 0 && isNum(p[1]));
    // three parameters plus λ need enough points across short, middle and long maturities
    if (P.length < minPts || P[P.length - 1][0] - P[0][0] < minSpan) return null;
    let best = null;
    for (let lam = 0.3; lam <= 6; lam += 0.05) {
      const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], b = [0, 0, 0];
      P.forEach(([t, y]) => { const f = nsLoad(t, lam); for (let i = 0; i < 3; i++) { b[i] += f[i] * y; for (let j = 0; j < 3; j++) A[i][j] += f[i] * f[j]; } });
      // tiny ridge keeps the fit stable when a region has only 3–4 tenors
      for (let i = 0; i < 3; i++) A[i][i] += 1e-6;
      const beta = solve3(A, b); if (!beta) continue;
      const sse = P.reduce((s, [t, y]) => { const f = nsLoad(t, lam); return s + (y - f[0] * beta[0] - f[1] * beta[1] - f[2] * beta[2]) ** 2; }, 0);
      if (!best || sse < best.sse) best = { lam, beta, sse };
    }
    if (!best || best.beta.some(x => Math.abs(x) > 20)) return null;            // unstable fit
    const [b0, b1, b2] = best.beta, lam = best.lam;
    const y = t => { const f = nsLoad(Math.max(t, 1e-4), lam); return f[0] * b0 + f[1] * b1 + f[2] * b2; };
    return { b0, b1, b2, lam, level: b0, slope: -b1, curvature: b2, rmse: Math.sqrt(best.sse / P.length) * 100, y };
  }

  /** Join two daily series on common dates. */
  function join(a, b) { const B = new Map(clean(b)); return clean(a).filter(([t]) => B.has(t)).map(([t, v]) => [t, v, B.get(t)]); }

  /** Correlation, beta and R² of daily changes (bp) of y on x, over the last `days` calendar days. */
  function spill(y, x, days = 365) {
    const j = join(y, x); if (j.length < 30) return null;
    const tl = j[j.length - 1][0], w = j.filter(p => p[0] > tl - days * DAY);
    const dy = [], dx = []; for (let i = 1; i < w.length; i++) { if (w[i][0] - w[i - 1][0] > 7 * DAY) continue; dy.push((w[i][1] - w[i - 1][1]) * 100); dx.push((w[i][2] - w[i - 1][2]) * 100); }
    if (dy.length < 20) return null;
    const mx = mean(dx), my = mean(dy); let sxy = 0, sxx = 0, syy = 0;
    for (let i = 0; i < dx.length; i++) { sxy += (dx[i] - mx) * (dy[i] - my); sxx += (dx[i] - mx) ** 2; syy += (dy[i] - my) ** 2; }
    const corr = sxy / Math.sqrt(sxx * syy), beta = sxy / sxx;
    return { corr, beta, r2: corr * corr, n: dy.length, volY: sd(dy), volX: sd(dx) };
  }

  /** Rolling beta of daily changes of y on x, sampled every `step` observations. */
  function rollingBeta(y, x, win = 250, step = 5) {
    const j = join(y, x), out = [];
    const dy = [], dx = [], ts = []; for (let i = 1; i < j.length; i++) { if (j[i][0] - j[i - 1][0] > 7 * DAY) continue; dy.push(j[i][1] - j[i - 1][1]); dx.push(j[i][2] - j[i - 1][2]); ts.push(j[i][0]); }
    for (let i = win; i <= dy.length; i += step) {
      const a = dx.slice(i - win, i), b = dy.slice(i - win, i), ma = mean(a), mb = mean(b); let sab = 0, saa = 0;
      for (let k = 0; k < a.length; k++) { sab += (a[k] - ma) * (b[k] - mb); saa += (a[k] - ma) ** 2; }
      if (saa > 0) out.push([ts[i - 1], sab / saa]);
    }
    return out;
  }

  /** Spread series a − b in bp on common dates. */
  function spread(a, b) { return join(a, b).map(([t, x, y]) => [t, (x - y) * 100]); }

  /** Level statistics for a (possibly monthly) series: last, change over `back` observations, percentile over all. */
  function levelStats(series, back = 12) {
    const s = clean(series); if (!s.length) return null; const last = s[s.length - 1][1], vals = s.map(p => p[1]);
    return { date: new Date(s[s.length - 1][0]).toISOString().slice(0, 10), last,
      chg: s.length > back ? last - s[s.length - 1 - back][1] : null, pct: vals.filter(v => v < last).length / vals.length * 100, hi: Math.max(...vals), lo: Math.min(...vals) };
  }

  /**
   * FX-hedged yield for an investor whose home short rate is rHome, buying a bond yielding yF in a
   * currency whose short rate is rF: yF + (rHome − rF). Covered interest parity; ignores the
   * cross-currency basis, which typically adds or subtracts 10–40bp a year.
   */
  const hedged = (yF, rF, rHome) => (isNum(yF) && isNum(rF) && isNum(rHome) ? yF + rHome - rF : null);

  return { clean, latestCurve, at, nsFit, join, spill, rollingBeta, spread, levelStats, hedged, mean, sd };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = WCE;
