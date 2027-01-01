/* ============================================================================
   Agula Terminal — sovereign research engine (SOVR)
   Pure functions on monthly series [['YYYY-MM', value]]:
   spreads, narrow statistics (moments, tails, Hill index, autocorrelation, AR(1) half-life,
   ADF / Engle–Granger, lead–lag cross-correlation), widening episodes, a two-state
   Markov-switching model (Hamilton filter + Kim smoother, EM), event windows,
   historical analog matching (nearest-neighbour paths) and sovereign short analytics
   (carry, breakevens, scenario P&L, rule-based backtests with filtered regime probabilities).
   ========================================================================== */
'use strict';

const SOVE = (() => {
  const isNum = x => typeof x === 'number' && isFinite(x);
  const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN;
  const sd = a => { if (a.length < 2) return NaN; const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };
  const quant = (a, p) => { const s = a.filter(isNum).slice().sort((x, y) => x - y); if (!s.length) return NaN; const k = (s.length - 1) * p, lo = Math.floor(k), hi = Math.ceil(k); return s[lo] + (s[hi] - s[lo]) * (k - lo); };
  const corr = (x, y) => { const n = Math.min(x.length, y.length); if (n < 3) return NaN; const mx = mean(x.slice(0, n)), my = mean(y.slice(0, n)); let sxy = 0, sxx = 0, syy = 0; for (let i = 0; i < n; i++) { const a = x[i] - mx, b = y[i] - my; sxy += a * b; sxx += a * a; syy += b * b; } return sxx && syy ? sxy / Math.sqrt(sxx * syy) : NaN; };
  const ols = (y, X) => {   // X: rows of regressors (include 1 for intercept). Returns {b, se, t, resid, s2}
    const n = y.length, k = X[0].length, XtX = Array.from({ length: k }, () => Array(k).fill(0)), Xty = Array(k).fill(0);
    for (let i = 0; i < n; i++) for (let a = 0; a < k; a++) { Xty[a] += X[i][a] * y[i]; for (let b = 0; b < k; b++) XtX[a][b] += X[i][a] * X[i][b]; }
    const inv = invert(XtX); if (!inv) return null;
    const b = inv.map(r => r.reduce((s, v, j) => s + v * Xty[j], 0));
    const resid = y.map((v, i) => v - X[i].reduce((s, x, j) => s + x * b[j], 0)), s2 = resid.reduce((s, e) => s + e * e, 0) / Math.max(1, n - k);
    const se = inv.map((r, i) => Math.sqrt(Math.max(0, r[i] * s2)));
    return { b, se, t: b.map((v, i) => se[i] ? v / se[i] : NaN), resid, s2 };
  };
  function invert(M) {
    const n = M.length, A = M.map((r, i) => [...r, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);
    for (let c = 0; c < n; c++) {
      let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
      if (Math.abs(A[p][c]) < 1e-12) return null; [A[c], A[p]] = [A[p], A[c]];
      const d = A[c][c]; for (let j = 0; j < 2 * n; j++) A[c][j] /= d;
      for (let r = 0; r < n; r++) if (r !== c) { const f = A[r][c]; if (f) for (let j = 0; j < 2 * n; j++) A[r][j] -= f * A[c][j]; }
    }
    return A.map(r => r.slice(n));
  }

  // ------------------------------------------------------------ months & series
  const mIdx = m => { const [y, mo] = m.split('-').map(Number); return y * 12 + (mo - 1); };
  const mStr = i => `${Math.floor(i / 12)}-${String(i % 12 + 1).padStart(2, '0')}`;
  const mTime = m => Date.UTC(+m.slice(0, 4), +m.slice(5, 7) - 1, 1);
  const clean = s => (s || []).filter(p => p && typeof p[0] === 'string' && isNum(p[1])).map(p => [p[0].slice(0, 7), p[1]]).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const toMap = s => { const m = new Map(); clean(s).forEach(([k, v]) => m.set(k, v)); return m; };
  const align = (a, b) => { const mb = toMap(b); return clean(a).filter(p => mb.has(p[0])).map(p => [p[0], p[1], mb.get(p[0])]); };
  const spread = (a, b) => align(a, b).map(([m, x, y]) => [m, (x - y) * 100]);        // % yields -> bp
  const diff = (s, k = 1) => { const c = clean(s), out = []; for (let i = k; i < c.length; i++) if (mIdx(c[i][0]) - mIdx(c[i - k][0]) === k) out.push([c[i][0], c[i][1] - c[i - k][1]]); return out; };
  const since = (s, m) => clean(s).filter(p => p[0] >= m);
  const valueAt = (s, m) => { const c = clean(s); let v = null; for (const p of c) { if (p[0] > m) break; v = p[1]; } return v; };
  const rolling = (s, win, fn) => { const c = clean(s), out = []; for (let i = win - 1; i < c.length; i++) { const w = c.slice(i - win + 1, i + 1).map(p => p[1]); out.push([c[i][0], fn(w, c[i][1])]); } return out; };
  const zscore = (s, win = 36) => rolling(s, win, (w, x) => { const v = sd(w); return v ? (x - mean(w)) / v : 0; });
  const pctRank = (s, x) => { const v = clean(s).map(p => p[1]); if (!v.length) return NaN; return 100 * v.filter(y => y <= x).length / v.length; };

  // ------------------------------------------------------------ narrow statistics
  function stats(a) {
    const x = a.filter(isNum), n = x.length; if (n < 3) return null;
    const m = mean(x), s = sd(x), m3 = x.reduce((t, v) => t + (v - m) ** 3, 0) / n, m4 = x.reduce((t, v) => t + (v - m) ** 4, 0) / n, s0 = Math.sqrt(x.reduce((t, v) => t + (v - m) ** 2, 0) / n);
    const skew = s0 ? m3 / s0 ** 3 : 0, kurt = s0 ? m4 / s0 ** 4 - 3 : 0;
    const jb = n / 6 * (skew ** 2 + kurt ** 2 / 4);   // Jarque–Bera, chi2(2): 5.99 at 5%
    return { n, mean: m, sd: s, skew, kurt, jb, min: Math.min(...x), max: Math.max(...x), q01: quant(x, 0.01), q05: quant(x, 0.05), q50: quant(x, 0.5), q95: quant(x, 0.95), q99: quant(x, 0.99),
      es95: mean(x.filter(v => v >= quant(x, 0.95))), es05: mean(x.filter(v => v <= quant(x, 0.05))) };
  }
  // Hill estimator of the right-tail index from the k largest observations (smaller alpha = fatter tail)
  function hill(a, k) {
    const x = a.filter(v => isNum(v) && v > 0).sort((p, q) => q - p); k = Math.min(k || Math.max(5, Math.floor(x.length * 0.1)), x.length - 1);
    if (k < 3) return null; const xk = x[k]; let s = 0; for (let i = 0; i < k; i++) s += Math.log(x[i] / xk);
    return s > 0 ? { alpha: k / s, k } : null;
  }
  const acf = (a, lags = 12) => { const x = a.filter(isNum), m = mean(x), d = x.reduce((s, v) => s + (v - m) ** 2, 0); return Array.from({ length: lags }, (_, L) => { let s = 0; for (let i = L + 1; i < x.length; i++) s += (x[i] - m) * (x[i - L - 1] - m); return d ? s / d : 0; }); };
  // Ljung–Box Q on the first h autocorrelations (chi2(h); 12 lags: 21.0 at 5%)
  const ljungBox = (a, h = 12) => { const n = a.filter(isNum).length, r = acf(a, h); return n * (n + 2) * r.reduce((s, v, i) => s + v * v / (n - i - 1), 0); };
  // AR(1) on levels: x_t = c + phi x_{t-1} + e ; half-life of a deviation in months
  function ar1(a) {
    const x = a.filter(isNum); if (x.length < 12) return null;
    const r = ols(x.slice(1), x.slice(0, -1).map(v => [1, v])); if (!r) return null;
    const phi = r.b[1], hl = phi > 0 && phi < 1 ? -Math.log(2) / Math.log(phi) : phi >= 1 ? Infinity : null;
    return { c: r.b[0], phi, halfLife: hl, longRun: phi < 1 ? r.b[0] / (1 - phi) : null, sigma: Math.sqrt(r.s2) };
  }
  // Augmented Dickey–Fuller with intercept and p lags: Δx_t = a + γ x_{t-1} + Σ φ_i Δx_{t-i}. t(γ) vs −2.86 (5%) / −3.43 (1%)
  function adf(a, p = 1) {
    const x = a.filter(isNum); if (x.length < 20 + p) return null;
    const dx = x.slice(1).map((v, i) => v - x[i]), y = [], X = [];
    for (let t = p; t < dx.length; t++) { y.push(dx[t]); X.push([1, x[t], ...Array.from({ length: p }, (_, i) => dx[t - i - 1])]); }
    const r = ols(y, X); if (!r) return null;
    return { gamma: r.b[1], t: r.t[1], crit5: -2.86, crit1: -3.43, stationary: r.t[1] < -2.86 };
  }
  // Engle–Granger: regress a on b, ADF on residuals (no intercept needed; 2-variable 5% critical value ≈ −3.34)
  function engleGranger(a, b) {
    const n = Math.min(a.length, b.length); if (n < 30) return null;
    const r = ols(a.slice(0, n), b.slice(0, n).map(v => [1, v])); if (!r) return null;
    const d = adf(r.resid, 1); if (!d) return null;
    return { alpha: r.b[0], beta: r.b[1], t: d.t, crit5: -3.34, cointegrated: d.t < -3.34, halfLife: (ar1(r.resid) || {}).halfLife };
  }
  // corr(x_t, y_{t+k}) for k = −L..L. A peak at k > 0 means x leads y by k months.
  const crossCorr = (x, y, L = 6) => { const out = []; for (let k = -L; k <= L; k++) { const a = [], b = []; for (let t = 0; t < x.length; t++) { const j = t + k; if (j >= 0 && j < y.length && isNum(x[t]) && isNum(y[j])) { a.push(x[t]); b.push(y[j]); } } out.push([k, corr(a, b)]); } return out; };
  const rollingCorr = (a, b, win = 24) => { const al = align(a, b), out = []; for (let i = win - 1; i < al.length; i++) { const w = al.slice(i - win + 1, i + 1); out.push([al[i][0], corr(w.map(p => p[1]), w.map(p => p[2]))]); } return out; };
  const rollingBeta = (a, b, win = 36) => { const al = align(a, b), out = []; for (let i = win - 1; i < al.length; i++) { const w = al.slice(i - win + 1, i + 1), x = w.map(p => p[2]), y = w.map(p => p[1]), mx = mean(x), my = mean(y); let c = 0, v = 0; x.forEach((xi, j) => { c += (xi - mx) * (y[j] - my); v += (xi - mx) ** 2; }); out.push([al[i][0], v ? c / v : NaN]); } return out; };

  // ------------------------------------------------------------ widening episodes (run-ups from a trough)
  // An episode starts at a running trough, peaks when the series has fallen back `rev` from its high (or data ends), and is kept when the rise ≥ thr.
  function episodes(s, thr = 100, rev = 0.5) {
    const c = clean(s), out = []; if (c.length < 3) return out;
    let lo = 0, hi = 0;
    const close = end => { const rise = c[hi][1] - c[lo][1]; if (rise >= thr) { const half = c[hi][1] - rise / 2; let back = null; for (let k = hi + 1; k < c.length; k++) if (c[k][1] <= half) { back = k; break; } out.push({ start: c[lo][0], peak: c[hi][0], from: c[lo][1], to: c[hi][1], rise, months: mIdx(c[hi][0]) - mIdx(c[lo][0]), halfBack: back == null ? null : mIdx(c[back][0]) - mIdx(c[hi][0]), open: end }); } };
    for (let i = 1; i < c.length; i++) {
      if (c[i][1] > c[hi][1]) hi = i;
      else if (hi === lo && c[i][1] === c[lo][1]) { lo = i; hi = i; continue; }
      const rise = c[hi][1] - c[lo][1];
      if (hi > lo && rise > 0 && c[hi][1] - c[i][1] >= Math.max(rev * rise, thr * 0.5)) { close(false); lo = i; hi = i; }
      else if (c[i][1] <= c[lo][1] && hi === lo) { lo = i; hi = i; }
      else if (c[i][1] < c[lo][1] && hi > lo && c[hi][1] - c[lo][1] < thr) { lo = i; hi = i; }
    }
    if (hi > lo) close(true);
    return out;
  }
  const maxDrawdown = eq => { let pk = -Infinity, dd = 0; eq.forEach(v => { pk = Math.max(pk, v); dd = Math.min(dd, v - pk); }); return dd; };

  // ------------------------------------------------------------ two-state Markov switching (Hamilton 1989), EM with Kim smoother
  // y_t | S_t=j ~ N(mu_j, sigma_j^2), P[i][j] = Pr(S_t=j | S_{t-1}=i). State 1 is the high-volatility ("stress") state.
  function markov2(y, opt = {}) {
    const x = y.filter(isNum), n = x.length; if (n < 24) return null;
    const iters = opt.iters || 200, sorted = x.slice().sort((a, b) => a - b);
    let mu = [mean(x), mean(x)], sg = [Math.max(1e-6, sd(sorted.slice(0, Math.floor(n * 0.8)))), Math.max(1e-6, sd(x) * 2)], P = [[0.95, 0.05], [0.1, 0.9]], p0 = [0.8, 0.2], ll = -Infinity;
    const dens = (v, m, s) => Math.exp(-0.5 * ((v - m) / s) ** 2) / (s * Math.sqrt(2 * Math.PI));
    let filt, pred, smooth;
    for (let it = 0; it < iters; it++) {
      filt = []; pred = []; let L = 0, prev = p0;
      for (let t = 0; t < n; t++) {
        const pr = t === 0 ? p0 : [prev[0] * P[0][0] + prev[1] * P[1][0], prev[0] * P[0][1] + prev[1] * P[1][1]];
        const f = [pr[0] * dens(x[t], mu[0], sg[0]), pr[1] * dens(x[t], mu[1], sg[1])], tot = f[0] + f[1] || 1e-300;
        L += Math.log(tot); pred.push(pr); prev = [f[0] / tot, f[1] / tot]; filt.push(prev);
      }
      smooth = Array(n); smooth[n - 1] = filt[n - 1];
      const xi = [[0, 0], [0, 0]];
      for (let t = n - 2; t >= 0; t--) {
        const s = [0, 0];
        for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) { const v = filt[t][i] * P[i][j] * smooth[t + 1][j] / (pred[t + 1][j] || 1e-300); s[i] += v; xi[i][j] += v; }
        smooth[t] = s;
      }
      for (let j = 0; j < 2; j++) {
        const w = smooth.map(s => s[j]), sw = w.reduce((a, b) => a + b, 0) || 1e-12;
        mu[j] = w.reduce((a, wi, t) => a + wi * x[t], 0) / sw;
        sg[j] = Math.max(1e-6 * (sd(x) || 1), Math.sqrt(w.reduce((a, wi, t) => a + wi * (x[t] - mu[j]) ** 2, 0) / sw));
      }
      for (let i = 0; i < 2; i++) { const r = xi[i][0] + xi[i][1] || 1e-12; P[i] = [Math.min(0.999, Math.max(0.001, xi[i][0] / r)), 0]; P[i][1] = 1 - P[i][0]; }
      p0 = smooth[0];
      if (Math.abs(L - ll) < 1e-8 * Math.abs(L)) { ll = L; break; }
      ll = L;
    }
    if (sg[0] > sg[1]) {   // relabel so state 1 = high volatility
      mu = [mu[1], mu[0]]; sg = [sg[1], sg[0]]; P = [[P[1][1], P[1][0]], [P[0][1], P[0][0]]];
      filt = filt.map(f => [f[1], f[0]]); smooth = smooth.map(f => [f[1], f[0]]);
    }
    return { mu, sigma: sg, P, loglik: ll, dur: [1 / (1 - P[0][0]), 1 / (1 - P[1][1])], ergodic: (1 - P[0][0]) / (2 - P[0][0] - P[1][1]),
      filtered: filt.map(f => f[1]), smoothed: smooth.map(f => f[1]) };
  }
  // Markov switching on a monthly series' changes; returns probabilities keyed by month
  function regimes(s, opt) {
    const d = diff(s); const m = markov2(d.map(p => p[1]), opt); if (!m) return null;
    return { ...m, months: d.map(p => p[0]), filt: d.map((p, i) => [p[0], m.filtered[i]]), smooth: d.map((p, i) => [p[0], m.smoothed[i]]) };
  }
  // Cross-market switching: classify each month by the sign of the core and periphery moves
  function quadrants(core, peri, thr = 0) {
    const a = align(diff(peri), diff(core)), lab = { ff: 'Flight to quality', ru: 'Joint sell-off', rr: 'Joint rally', cv: 'Convergence' };
    return a.map(([m, dp, dc]) => { const k = dp > thr && dc <= 0 ? 'ff' : dp > thr && dc > 0 ? 'ru' : dp <= thr && dc <= 0 ? 'rr' : 'cv'; return { m, k, label: lab[k], dp, dc }; });
  }

  // ------------------------------------------------------------ event windows & analogs
  // path of a series around an event month: k = −pre..post, value minus the value at k = −1 (the last month before the event)
  function window(s, month, pre = 6, post = 24) {
    const mp = toMap(s), e = mIdx(month), base = mp.get(mStr(e - 1)); if (!isNum(base)) return null;
    const out = []; for (let k = -pre; k <= post; k++) { const v = mp.get(mStr(e + k)); if (isNum(v)) out.push([k, v - base]); }
    return { base, path: out, peak: out.filter(p => p[0] >= 0).reduce((b, p) => (p[1] > b[1] ? p : b), [0, -Infinity]), trough: out.filter(p => p[0] >= 0).reduce((b, p) => (p[1] < b[1] ? p : b), [0, Infinity]) };
  }
  // the last L monthly values of s, as changes from the first of them
  const tail = (s, L) => { const c = clean(s); if (c.length < L) return null; const w = c.slice(-L); return { end: w[w.length - 1][0], path: w.map(p => p[1] - w[0][1]), level: w[w.length - 1][1] }; };
  function dist(a, b) { const n = Math.min(a.length, b.length); let s = 0; for (let i = 0; i < n; i++) s += (a[i] - b[i]) ** 2; return Math.sqrt(s / n); }
  // nearest-neighbour analogs: for each library series, every window of length L (ending at least `gap` months before the target's end
  // when it is the same series) is compared by RMSE on change paths; returns the best k non-overlapping matches and what followed (H months).
  function analogs(target, library, opt = {}) {
    const L = target.length, H = opt.horizon || 12, k = opt.k || 8, gap = opt.gap || 24, out = [];
    Object.entries(library).forEach(([key, s]) => {
      const c = clean(s); if (c.length < L + H) return; const v = c.map(p => p[1]);
      let best = [];
      for (let e = L - 1; e + H < c.length; e++) {
        if (opt.selfKey === key && opt.endMonth && mIdx(c[e][0]) > mIdx(opt.endMonth) - gap) continue;
        if (mIdx(c[e][0]) - mIdx(c[e - L + 1][0]) !== L - 1) continue;
        const path = v.slice(e - L + 1, e + 1).map(x => x - v[e - L + 1]), d = dist(path, target), r = corr(path, target);
        best.push({ key, end: c[e][0], d, r, path, next: v.slice(e + 1, e + 1 + H).map(x => x - v[e]), level: v[e] });
      }
      best.sort((a, b) => a.d - b.d);
      const kept = []; best.forEach(b => { if (kept.length < 3 && kept.every(q => Math.abs(mIdx(q.end) - mIdx(b.end)) >= L)) kept.push(b); });
      out.push(...kept);
    });
    out.sort((a, b) => a.d - b.d);
    const top = out.slice(0, k);
    const fan = Array.from({ length: H }, (_, h) => { const vals = top.map(t => t.next[h]).filter(isNum); return vals.length ? { h: h + 1, q10: quant(vals, 0.1), q50: quant(vals, 0.5), q90: quant(vals, 0.9), mean: mean(vals) } : null; }).filter(Boolean);
    return { top, fan };
  }

  // ------------------------------------------------------------ short-selling analytics
  // modified duration and convexity of a T-year par bond paying semiannual coupons, at yield y (%)
  function parRisk(yPct, T = 10) {
    const y = Math.max(yPct, 0.01) / 100, h = y / 2, n = Math.round(T * 2); let pv = 0, dur = 0, cx = 0;
    for (let i = 1; i <= n; i++) { const cf = (i === n ? 100 : 0) + 100 * h, df = Math.pow(1 + h, -i), t = i / 2; pv += cf * df; dur += t * cf * df; cx += t * (t + 0.5) * cf * df; }
    return { modDur: dur / pv / (1 + h), conv: cx / pv / (1 + h) ** 2 };
  }
  // carry of a short cash position per year in % of notional: receive repo on the cash, pay the bond's yield; roll-down costs dur × roll
  function shortCarry({ y, repo, T = 10, rollBp = 0 }) {
    const { modDur, conv } = parRisk(y, T), carry = repo - y, roll = -modDur * rollBp / 100, total = carry + roll;
    return { modDur, conv, carry, roll, total, breakevenBp: modDur ? -total * 100 / modDur : null };
  }
  // spread short: short country X, long the benchmark with matching DV01; carry ≈ −spread + (repo_x − repo_b)
  function spreadCarry({ yX, yB, repoSpecialBp = 0, T = 10 }) {
    const dX = parRisk(yX, T).modDur, dB = parRisk(yB, T).modDur, hedge = dX / dB, carry = -(yX - yB) + (-repoSpecialBp) / 100;
    return { dX, dB, hedge, carry, breakevenBp: dX ? -carry * 100 / dX : null };
  }
  // P&L of the short (% of notional) for a yield move dyBp after h years, including convexity (which hurts the short)
  const shortPnl = (modDur, conv, dyBp, carryPct, h) => { const dy = dyBp / 1e4; return (modDur * dy - 0.5 * conv * dy * dy) * 100 + carryPct * h; };
  // rule-based monthly backtest; signal observed at month t, position held over month t+1. Returns monthly P&L in % of notional.
  // mode 'spread': short X vs long benchmark (DV01-neutral); 'outright': short X funded at (yield − termSpread).
  function backtest(x, bench, opt = {}) {
    const mode = opt.mode || 'spread', rule = opt.rule || 'z', thr = opt.thr != null ? opt.thr : 1, zwin = opt.zwin || 36, mom = opt.mom || 3, term = opt.term != null ? opt.term : 1, tc = (opt.costBp || 2) / 100;
    const al = mode === 'spread' ? align(x, bench) : clean(x).map(p => [p[0], p[1], 0]);
    if (al.length < zwin + 6) return null;
    const spr = al.map(p => (mode === 'spread' ? (p[1] - p[2]) * 100 : p[1] * 100));
    const rg = rule === 'regime' || rule === 'combo' ? markov2(spr.slice(1).map((v, i) => v - spr[i])) : null;
    const prob = rg ? [null, ...rg.filtered] : null;
    const months = [], pnl = [], pos = [], trades = []; let cur = 0, open = null;
    for (let t = zwin; t < al.length - 1; t++) {
      const w = spr.slice(t - zwin + 1, t + 1), z = (spr[t] - mean(w)) / (sd(w) || 1), m = spr[t] - spr[t - mom];
      const sig = rule === 'z' ? z > thr : rule === 'mom' ? m > thr * 25 : rule === 'regime' ? prob[t] > 0.5 : rule === 'combo' ? prob[t] > 0.5 && m > 0 : rule === 'always' ? true : false;
      const next = sig ? -1 : 0, cost = Math.abs(next - cur) * tc;
      if (next !== cur) { if (next === -1) open = { start: al[t + 1][0], pnl: 0 }; else if (open) { open.end = al[t][0]; trades.push(open); open = null; } }
      cur = next;
      const [, yx0, yb0] = al[t], [, yx1, yb1] = al[t + 1];
      let r;
      if (mode === 'spread') { const dX = parRisk(yx0).modDur; r = -(((yx0 - yb0) / 12) - dX * ((yx1 - yx0) - (yb1 - yb0))); }
      else { const dX = parRisk(yx0).modDur; r = -((yx0 / 12 - dX * (yx1 - yx0)) - (yx0 - term) / 12); }
      const p = cur * -1 * r - cost;   // cur = −1 → short earns r
      months.push(al[t + 1][0]); pnl.push(p); pos.push(cur); if (open) open.pnl += p;
    }
    if (open) { open.end = months[months.length - 1]; open.open = true; trades.push(open); }
    const eq = []; pnl.reduce((s, v, i) => (eq[i] = s + v), 0);
    const inMkt = pnl.filter((_, i) => pos[i] !== 0), ann = mean(pnl) * 12, vol = sd(pnl) * Math.sqrt(12);
    return { months, pnl, pos, eq: months.map((m, i) => [m, eq[i]]), trades,
      stats: { total: eq.length ? eq[eq.length - 1] : 0, ann, vol, sharpe: vol ? ann / vol : NaN, maxDD: maxDrawdown(eq), hit: inMkt.length ? inMkt.filter(v => v > 0).length / inMkt.length : NaN, exposure: pnl.length ? inMkt.length / pnl.length : 0, worst: Math.min(...pnl), best: Math.max(...pnl), nTrades: trades.length } };
  }
  // vulnerability score 0–100 from macro figures (World Bank) and structural flags; higher = more exposed to a buyers' strike
  function vulnerability(m = {}, flags = {}) {
    const parts = [];
    const add = (name, v, lo, hi, w, fmt, inv) => { if (!isNum(v)) return; let s = (v - lo) / (hi - lo); if (inv) s = 1 - s; s = Math.max(0, Math.min(1, s)); parts.push({ name, v, score: s, w, fmt }); };
    add('Government debt, % of GDP', m.debt, 40, 150, 2, '%');
    add('Budget balance, % of GDP', m.deficit, -8, 1, 2, '%', true);
    add('Current account, % of GDP', m.ca, -6, 3, 1.5, '%', true);
    add('External debt, % of GNI', m.extDebt, 20, 120, 1, '%');
    add('Inflation', m.cpi, 2, 12, 1, '%');
    add('10-year yield', m.y10, 2, 10, 1, '%');
    add('Spread to benchmark (bp)', m.spread, 0, 400, 1.5, 'bp');
    if (flags.ccy) parts.push({ name: 'Currency', v: flags.ccy, score: flags.ccy === 'euro' ? 0.6 : flags.ccy === 'peg' ? 0.8 : flags.ccy === 'reserve' ? 0 : 0.35, w: 1.5, fmt: 'txt' });
    if (flags.backstop) parts.push({ name: 'Central-bank backstop', v: flags.backstop, score: flags.backstop === 'own CB' ? 0.1 : flags.backstop === 'ECB TPI' ? 0.4 : 0.8, w: 1.5, fmt: 'txt' });
    const W = parts.reduce((s, p) => s + p.w, 0);
    return { score: W ? 100 * parts.reduce((s, p) => s + p.w * p.score, 0) / W : null, parts };
  }

  return { isNum, mean, sd, quant, corr, ols, mIdx, mStr, mTime, clean, toMap, align, spread, diff, since, valueAt, rolling, zscore, pctRank,
    stats, hill, acf, ljungBox, ar1, adf, engleGranger, crossCorr, rollingCorr, rollingBeta, episodes, maxDrawdown, markov2, regimes, quadrants,
    window, tail, analogs, parRisk, shortCarry, spreadCarry, shortPnl, backtest, vulnerability };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = SOVE;
