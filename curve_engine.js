/* ============================================================================
   Agula Terminal — curve factor & short-rate engine (CRVM)
   · Principal component analysis of daily yield-curve changes (Litterman & Scheinkman 1991):
     loadings, explained variance, level / slope / curvature factor histories, rich / cheap
     residuals of each tenor against the three-factor curve, PCA scenario shocks
   · Short-rate models fitted to history: Vasicek (1977) and Cox–Ingersoll–Ross (1985) by
     discretized regression, with closed-form zero-coupon prices and Monte Carlo paths
   · Hull–White one-factor model (1990) fitted exactly to today's curve, simulated with exact
     OU steps; analytical bond prices at the horizon give the distribution of future yields
   · Par-to-zero bootstrap of the Treasury par curve
   No DOM, no network: loads in the browser (as CRVE) and in Node for tests.
   ========================================================================== */
'use strict';

const CRVE = (() => {
  const isNum = x => typeof x === 'number' && isFinite(x);
  const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN;
  const sd = a => { if (a.length < 2) return NaN; const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };
  const quantile = (a, q) => { if (!a.length) return NaN; const b = Float64Array.from(a).sort(), i = (b.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i); return b[lo] + (b[hi] - b[lo]) * (i - lo); };

  // ------------------------------------------------------------------ linear algebra
  /** Symmetric eigen-decomposition by cyclic Jacobi rotations. Returns values (desc) and vectors (columns as arrays). */
  function eigSym(A0, tol = 1e-12, maxSweeps = 100) {
    const n = A0.length, A = A0.map(r => r.slice()), V = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)));
    for (let sweep = 0; sweep < maxSweeps; sweep++) {
      let off = 0; for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) off += A[i][j] ** 2;
      if (off < tol) break;
      for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) {
        if (Math.abs(A[p][q]) < 1e-300) continue;
        const th = (A[q][q] - A[p][p]) / (2 * A[p][q]), t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1)), c = 1 / Math.sqrt(t * t + 1), s = t * c;
        for (let k = 0; k < n; k++) { const akp = A[k][p], akq = A[k][q]; A[k][p] = c * akp - s * akq; A[k][q] = s * akp + c * akq; }
        for (let k = 0; k < n; k++) { const apk = A[p][k], aqk = A[q][k]; A[p][k] = c * apk - s * aqk; A[q][k] = s * apk + c * aqk; }
        for (let k = 0; k < n; k++) { const vkp = V[k][p], vkq = V[k][q]; V[k][p] = c * vkp - s * vkq; V[k][q] = s * vkp + c * vkq; }
      }
    }
    const idx = [...Array(n).keys()].sort((i, j) => A[j][j] - A[i][i]);
    return { values: idx.map(i => A[i][i]), vectors: idx.map(i => V.map(r => r[i])) };
  }

  /** Rows of a curve history that have every chosen tenor. hist = { tenors, dates, rows }; returns { tenors, dates, Y } in %. */
  function matrix(hist, tenors = null) {
    const all = hist.tenors, pick = (tenors || all).map(t => all.indexOf(t)).filter(i => i >= 0);
    const dates = [], Y = [];
    hist.rows.forEach((r, k) => { const v = pick.map(i => r[i]); if (v.every(isNum)) { dates.push(hist.dates[k]); Y.push(v); } });
    return { tenors: pick.map(i => all[i]), dates, Y };
  }

  /**
   * PCA of daily changes (bp). Returns loadings (unit vectors, sign-normalized so level is positive,
   * slope rises with maturity and curvature is positive in the belly), eigenvalues (bp² per day),
   * explained-variance shares, and factor-level histories (projection of demeaned yields).
   */
  function pca(mat, k = 3) {
    const { Y, tenors, dates } = mat, n = tenors.length; if (Y.length < 30 || n < 3) return null;
    const dY = []; for (let i = 1; i < Y.length; i++) dY.push(Y[i].map((v, j) => (v - Y[i - 1][j]) * 100));
    const mu = Array.from({ length: n }, (_, j) => mean(dY.map(r => r[j])));
    const C = Array.from({ length: n }, (_, a) => Array.from({ length: n }, (_, b) => dY.reduce((s, r) => s + (r[a] - mu[a]) * (r[b] - mu[b]), 0) / (dY.length - 1)));
    const { values, vectors } = eigSym(C);
    const total = values.reduce((s, v) => s + Math.max(v, 0), 0);
    const mid = Math.floor(n / 2);
    const L = vectors.slice(0, Math.min(k, n)).map((v, i) => {
      let flip = false;
      if (i === 0) flip = v.reduce((s, x) => s + x, 0) < 0;
      else if (i === 1) flip = v[n - 1] - v[0] < 0;
      else if (i === 2) flip = v[mid] < (v[0] + v[n - 1]) / 2;
      return flip ? v.map(x => -x) : v;
    });
    const lvlMean = Array.from({ length: n }, (_, j) => mean(Y.map(r => r[j])));
    const scores = Y.map(r => L.map(l => l.reduce((s, w, j) => s + w * (r[j] - lvlMean[j]), 0)));
    const resid = Y.map((r, i) => r.map((v, j) => (v - lvlMean[j] - L.reduce((s, l, f) => s + scores[i][f] * l[j], 0)) * 100));
    return { tenors, dates, loadings: L, eigen: values.slice(0, L.length), share: values.slice(0, L.length).map(v => v / total), allShares: values.map(v => Math.max(v, 0) / total),
      volBp: values.slice(0, L.length).map(v => Math.sqrt(Math.max(v, 0))), scores, resid, lvlMean, cov: C, nObs: dY.length };
  }

  /** Rich / cheap: today's residual of each tenor against the 3-factor curve, with its z-score over the window. */
  function richCheap(p, window = 252) {
    if (!p) return [];
    const R = p.resid.slice(-window);
    return p.tenors.map((t, j) => { const col = R.map(r => r[j]), last = col[col.length - 1], s = sd(col); return { t, resid: last, z: s > 0 ? (last - mean(col)) / s : 0, sd: s }; });
  }

  /** PCA scenario: shock each factor by `sig` standard deviations over `days` trading days. Returns bp change by tenor. */
  function pcaShock(p, f, sig = 2, days = 21) {
    const amp = sig * p.volBp[f] * Math.sqrt(days);
    return p.tenors.map((t, j) => ({ t, bp: amp * p.loadings[f][j] }));
  }

  // ------------------------------------------------------------------ curves
  const linInterp = (pts, t) => { if (t <= pts[0][0]) return pts[0][1]; for (let i = 1; i < pts.length; i++) if (t <= pts[i][0]) { const [x0, y0] = pts[i - 1], [x1, y1] = pts[i]; return y0 + (y1 - y0) * (t - x0) / (x1 - x0); } return pts[pts.length - 1][1]; };

  /**
   * Bootstrap semiannual par yields (%, bond-equivalent) into continuously compounded zero rates.
   * Bills (≤ 1y) are treated as zero-coupon money-market yields. Returns a function t → zero rate (decimal).
   */
  function bootstrap(par) {
    const P = par.filter(p => isNum(p[1])).sort((a, b) => a[0] - b[0]); if (P.length < 3) return null;
    const grid = [], dfs = [];
    const parAt = t => linInterp(P, t) / 100;
    for (const t of P.filter(p => p[0] < 0.5).map(p => p[0])) { grid.push(t); dfs.push(1 / (1 + parAt(t) * t)); }
    for (let k = 1; k <= Math.round(P[P.length - 1][0] * 2); k++) {
      const t = k / 2, c = parAt(t) / 2;
      if (t <= 0.5 + 1e-9 && t <= 1) { grid.push(t); dfs.push(1 / (1 + parAt(t) * t)); continue; }
      let sumPrev = 0; for (let i = 1; i < k; i++) sumPrev += dfAt(i / 2);
      grid.push(t); dfs.push((1 - c * sumPrev) / (1 + c));
    }
    function dfAt(t) { // log-linear in discount factors
      if (t <= 0) return 1; const pts = grid.map((g, i) => [g, Math.log(dfs[i])]); pts.unshift([0, 0]);
      return Math.exp(linInterp(pts, t));
    }
    const zero = t => t <= 0 ? -Math.log(dfAt(1e-4)) / 1e-4 : -Math.log(dfAt(t)) / t;
    return { zero, df: dfAt, grid, dfs };
  }

  // ------------------------------------------------------------------ short-rate fits (r in decimal, dt in years)
  /** Vasicek dr = κ(θ − r)dt + σdW by exact AR(1): r' = θ(1 − e^{−κΔ}) + e^{−κΔ} r + ε. */
  function fitVasicek(r, dt = 1 / 252) {
    if (r.length < 60) return null;
    const x = r.slice(0, -1), y = r.slice(1), mx = mean(x), my = mean(y);
    let sxy = 0, sxx = 0; for (let i = 0; i < x.length; i++) { sxy += (x[i] - mx) * (y[i] - my); sxx += (x[i] - mx) ** 2; }
    const b = Math.min(Math.max(sxy / sxx, 1e-6), 0.999999), a = my - b * mx, e = y.map((v, i) => v - a - b * x[i]), se = sd(e);
    const kappa = -Math.log(b) / dt, theta = a / (1 - b), sigma = se * Math.sqrt(2 * kappa / (1 - b * b));
    return { kappa, theta, sigma, r0: r[r.length - 1], n: r.length };
  }

  /** CIR dr = κ(θ − r)dt + σ√r dW by OLS on (Δr)/√r = κθΔ/√r − κΔ√r + σ√Δ ε. Needs positive rates. */
  function fitCIR(r, dt = 1 / 252) {
    const ok = r.filter(v => v > 1e-4); if (ok.length < 60) return null;
    const ys = [], x1 = [], x2 = [];
    for (let i = 1; i < r.length; i++) { const p = r[i - 1]; if (!(p > 1e-4) || !(r[i] > 0)) continue; const sq = Math.sqrt(p); ys.push((r[i] - p) / sq); x1.push(dt / sq); x2.push(dt * sq); }
    // two-regressor OLS without intercept
    let a11 = 0, a12 = 0, a22 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < ys.length; i++) { a11 += x1[i] * x1[i]; a12 += x1[i] * x2[i]; a22 += x2[i] * x2[i]; b1 += x1[i] * ys[i]; b2 += x2[i] * ys[i]; }
    const det = a11 * a22 - a12 * a12; if (!(Math.abs(det) > 0)) return null;
    const c1 = (b1 * a22 - b2 * a12) / det, c2 = (a11 * b2 - a12 * b1) / det; // c1 = κθ, c2 = −κ
    let kappa = -c2; if (!(kappa > 1e-3)) kappa = 1e-3;
    const theta = c1 / kappa, res = ys.map((v, i) => v - c1 * x1[i] - c2 * x2[i]), sigma = sd(res) / Math.sqrt(dt);
    return { kappa, theta, sigma, r0: r[r.length - 1], feller: 2 * kappa * theta > sigma * sigma, n: ys.length };
  }

  /** Closed-form zero-coupon price P(t, t+τ) given r. */
  function vasicekP(m, r, tau) {
    const { kappa: k, theta: th, sigma: s } = m, B = (1 - Math.exp(-k * tau)) / k;
    const lnA = (th - s * s / (2 * k * k)) * (B - tau) - s * s * B * B / (4 * k);
    return Math.exp(lnA - B * r);
  }
  function cirP(m, r, tau) {
    const { kappa: k, theta: th, sigma: s } = m, h = Math.sqrt(k * k + 2 * s * s), e = Math.exp(h * tau) - 1, den = 2 * h + (k + h) * e;
    const B = 2 * e / den, A = Math.pow(2 * h * Math.exp((k + h) * tau / 2) / den, 2 * k * th / (s * s));
    return A * Math.exp(-B * r);
  }
  const yieldFromP = (P, tau) => -Math.log(P) / tau;

  // seeded RNG (mulberry32 + Box–Muller)
  function rng(seed = 7) {
    let a = seed >>> 0;
    const u = () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
    return () => { let x = 0, y = 0; while (x === 0) x = u(); while (y === 0) y = u(); return Math.sqrt(-2 * Math.log(x)) * Math.cos(2 * Math.PI * y); };
  }

  /**
   * Monte Carlo of a short-rate model. kind: 'vasicek' | 'cir' | 'hw'. Steps are `dt` years for
   * `T` years. Returns percentile fan of r(t), distributions of r(T) and of the zero yields at
   * `tenors` observed at T (analytical bond prices), and the pathwise discount factor (for checks).
   */
  function simulate(kind, m, { T = 1, dt = 1 / 52, n = 4000, seed = 7, tenors = [2, 10], curve = null } = {}) {
    const z = rng(seed), steps = Math.round(T / dt), fanQ = [0.05, 0.25, 0.5, 0.75, 0.95];
    const cols = Array.from({ length: steps + 1 }, () => new Float64Array(n));
    const rT = new Float64Array(n), disc = new Float64Array(n), yT = tenors.map(() => new Float64Array(n));
    let hw = null;
    if (kind === 'hw') {
      // Hull–White: r(t) = x(t) + φ(t), x OU with x(0) = 0, φ(t) = f(0,t) + σ²/(2a²)(1 − e^{−at})²
      const { a, sigma: s } = m, fwd = t => { const h = 1e-3; return (curve.zero(t + h) * (t + h) - curve.zero(Math.max(t - h, 1e-4)) * Math.max(t - h, 1e-4)) / (t + h - Math.max(t - h, 1e-4)); };
      const phi = t => fwd(t) + s * s / (2 * a * a) * (1 - Math.exp(-a * t)) ** 2;
      hw = { fwd, phi, a, s };
    }
    for (let k = 0; k < n; k++) {
      let r = kind === 'hw' ? hw.phi(0) : m.r0, x = 0, intg = 0;
      cols[0][k] = r;
      for (let i = 1; i <= steps; i++) {
        const t = i * dt, rPrev = r;
        if (kind === 'vasicek') { const e = Math.exp(-m.kappa * dt); r = m.theta + (r - m.theta) * e + m.sigma * Math.sqrt((1 - e * e) / (2 * m.kappa)) * z(); }
        else if (kind === 'cir') { const rp = Math.max(r, 0); r = r + m.kappa * (m.theta - rp) * dt + m.sigma * Math.sqrt(rp * dt) * z(); }   // full-truncation Euler
        else { const e = Math.exp(-hw.a * dt); x = x * e + hw.s * Math.sqrt((1 - e * e) / (2 * hw.a)) * z(); r = x + hw.phi(t); }
        intg += 0.5 * (rPrev + (kind === 'cir' ? Math.max(r, 0) : r)) * dt;
        cols[i][k] = r;
      }
      rT[k] = r; disc[k] = Math.exp(-intg);
      tenors.forEach((tau, j) => { yT[j][k] = yieldFromP(bondAt(kind, m, hw, curve, T, tau, r), tau); });
    }
    const fan = cols.map((c, i) => [i * dt, ...fanQ.map(q => quantile(c, q))]);
    const dist = arr => ({ mean: mean(Array.from(arr)), sd: sd(Array.from(arr)), q05: quantile(arr, 0.05), q25: quantile(arr, 0.25), q50: quantile(arr, 0.5), q75: quantile(arr, 0.75), q95: quantile(arr, 0.95), samples: arr });
    return { fan, rT: dist(rT), yields: tenors.map((tau, j) => ({ tau, ...dist(yT[j]) })), dfMean: mean(Array.from(disc)), pNeg: Array.from(rT).filter(v => v < 0).length / n };
  }

  /** Zero-coupon price P(T, T+τ) at the horizon under each model given the short rate there. */
  function bondAt(kind, m, hw, curve, T, tau, r) {
    if (kind === 'vasicek') return vasicekP(m, r, tau);
    if (kind === 'cir') return cirP(m, Math.max(r, 0), tau);
    const { a, s } = hw, B = (1 - Math.exp(-a * tau)) / a, P0 = t => curve.df(t);
    return P0(T + tau) / P0(T) * Math.exp(B * hw.fwd(T) - s * s / (4 * a) * (1 - Math.exp(-2 * a * T)) * B * B - B * r);
  }

  /** Model-implied zero curve today (decimal) for Vasicek / CIR, for comparison with the market. */
  function modelCurve(kind, m, taus) { return taus.map(t => [t, yieldFromP(kind === 'cir' ? cirP(m, m.r0, t) : vasicekP(m, m.r0, t), t)]); }

  return { eigSym, matrix, pca, richCheap, pcaShock, bootstrap, fitVasicek, fitCIR, vasicekP, cirP, simulate, modelCurve, linInterp, quantile, mean, sd };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = CRVE;
