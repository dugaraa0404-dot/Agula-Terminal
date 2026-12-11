/* ============================================================================
   Agula Terminal — bond portfolio stress engine (BSTR)
   · Prices fixed-coupon bonds off a zero curve plus a spread (semiannual coupons)
   · Risk: market value, modified duration, convexity, DV01, key-rate DV01s (triangular bumps)
   · Scenarios: any curve change given as bp by tenor, fully repriced; duration and
     duration + convexity approximations for comparison
   · Historical curve changes between dates (named episodes, worst rolling windows)
   · Historical-simulation and factor Monte Carlo VaR / expected shortfall
   · Hedge ratios that neutralize level, slope and curvature (PCA) or key-rate DV01s
   No DOM, no network: loads in the browser (as BSE) and in Node for tests.
   ========================================================================== */
'use strict';

const BSE = (() => {
  const isNum = x => typeof x === 'number' && isFinite(x);
  const KEYS = [0.25, 0.5, 1, 2, 3, 5, 7, 10, 20, 30];
  const interp = (pts, t) => { if (!pts.length) return 0; if (t <= pts[0][0]) return pts[0][1]; if (t >= pts[pts.length - 1][0]) return pts[pts.length - 1][1];
    for (let i = 1; i < pts.length; i++) if (t <= pts[i][0]) { const [x0, y0] = pts[i - 1], [x1, y1] = pts[i]; return y0 + (y1 - y0) * (t - x0) / (x1 - x0); } return 0; };
  const quantile = (a, q) => { if (!a.length) return NaN; const b = Float64Array.from(a).sort(), i = (b.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i); return b[lo] + (b[hi] - b[lo]) * (i - lo); };

  /** Cash-flow times and amounts per 100 face. Coupon in %, maturity in years from today. */
  function flows(bond) {
    const T = bond.mat, c = bond.cpn / 2, out = [];
    for (let t = T; t > 1e-9; t -= 0.5) out.push([t, (Math.abs(t - T) < 1e-9 ? 100 : 0) + c]);
    return out.reverse();
  }

  /**
   * Dirty price per 100 face. zero: t → continuously compounded zero rate (decimal).
   * shift: [[tenor, bp]] curve change; spread in bp (bond.spr) added to every discount rate.
   */
  function price(bond, zero, shift = null, extraBp = 0) {
    const s = ((bond.spr || 0) + extraBp) / 1e4;
    return flows(bond).reduce((pv, [t, cf]) => pv + cf * Math.exp(-(zero(t) + (shift ? interp(shift, t) / 1e4 : 0) + s) * t), 0);
  }

  /** Risk of one position: value, DV01, duration, convexity, key-rate DV01s ($ per 1bp, positive = loses when yields rise). */
  function risk(pos, zero, keys = KEYS) {
    const P = price(pos, zero), up = price(pos, zero, null, 1), dn = price(pos, zero, null, -1), q = pos.face / 100;
    const mv = P * q, dv01 = (dn - up) / 2 * q, dur = (dn - up) / (2 * P * 1e-4), conv = (up + dn - 2 * P) / (P * 1e-8);
    const krd = keys.map((k, i) => { const tri = keys.map((x, j) => [x, j === i ? 1 : 0]); return (P - price(pos, zero, tri)) * q; });
    return { price: P, mv, dv01, dur, conv, krd };
  }

  /** Portfolio risk: positions summed, plus weighted duration and convexity. */
  function portfolio(positions, zero, keys = KEYS) {
    const rows = positions.filter(p => p.face && p.mat > 0).map(p => ({ ...p, ...risk(p, zero, keys) }));
    const mv = rows.reduce((s, r) => s + r.mv, 0), dv01 = rows.reduce((s, r) => s + r.dv01, 0);
    return { rows, mv, dv01, dur: mv ? rows.reduce((s, r) => s + r.dur * r.mv, 0) / mv : 0, conv: mv ? rows.reduce((s, r) => s + r.conv * r.mv, 0) / mv : 0,
      krd: keys.map((_, i) => rows.reduce((s, r) => s + r.krd[i], 0)), keys };
  }

  /** P&L of a curve change: full revaluation, plus duration-only and duration + convexity estimates (using the average shift). */
  function scenario(positions, zero, shift, spreadBp = 0) {
    let full = 0, base = 0;
    positions.filter(p => p.face && p.mat > 0).forEach(p => { const q = p.face / 100, P0 = price(p, zero); base += P0 * q; full += (price(p, zero, shift, spreadBp) - P0) * q; });
    return { pnl: full, pct: base ? full / base : 0 };
  }
  function approx(port, dyBp) { const dy = dyBp / 1e4; return { dur: -port.dur * dy * port.mv, durConv: (-port.dur * dy + 0.5 * port.conv * dy * dy) * port.mv }; }

  /** Fast P&L from key-rate DV01s and convexity for a shift at the key tenors (bp). */
  function krdPnl(port, shiftAtKeys) {
    const lin = -port.krd.reduce((s, k, i) => s + k * shiftAtKeys[i], 0);
    const avg = shiftAtKeys.reduce((s, x) => s + x, 0) / shiftAtKeys.length / 1e4;
    return lin + 0.5 * port.conv * avg * avg * port.mv;
  }

  /** Curve change (bp) at the key tenors between two dates of a curve matrix { tenors, dates, Y }. */
  function changeBetween(mat, d0, d1, keys = KEYS) {
    const i0 = mat.dates.findIndex(d => d >= d0), i1 = (() => { let k = -1; mat.dates.forEach((d, i) => { if (d <= d1) k = i; }); return k; })();
    if (i0 < 0 || i1 < 0 || i1 <= i0) return null;
    const pts = (row) => mat.tenors.map((t, j) => [t, row[j]]).filter(p => isNum(p[1]));
    const a = pts(mat.Y[i0]), b = pts(mat.Y[i1]); if (a.length < 3 || b.length < 3) return null;
    return { from: mat.dates[i0], to: mat.dates[i1], shift: keys.map(k => [k, (interp(b, k) - interp(a, k)) * 100]) };
  }

  /** All overlapping h-day curve changes (bp at the key tenors) from a curve matrix. */
  function historicalShifts(mat, h = 10, keys = KEYS) {
    const pts = row => mat.tenors.map((t, j) => [t, row[j]]).filter(p => isNum(p[1]));
    const out = [];
    for (let i = h; i < mat.Y.length; i++) {
      const a = pts(mat.Y[i - h]), b = pts(mat.Y[i]); if (a.length < 4 || b.length < 4) continue;
      out.push({ date: mat.dates[i], from: mat.dates[i - h], shift: keys.map(k => (interp(b, k) - interp(a, k)) * 100) });
    }
    return out;
  }

  /** Historical-simulation VaR and expected shortfall (losses positive) from P&L samples. */
  function varES(pnls, levels = [0.95, 0.99]) {
    return levels.map(l => { const q = quantile(pnls, 1 - l), tail = pnls.filter(x => x <= q); return { level: l, var: -q, es: tail.length ? -tail.reduce((s, x) => s + x, 0) / tail.length : -q }; });
  }

  // seeded normal RNG
  function rng(seed = 7) {
    let a = seed >>> 0;
    const u = () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
    return () => { let x = 0, y = 0; while (x === 0) x = u(); while (y === 0) y = u(); return Math.sqrt(-2 * Math.log(x)) * Math.cos(2 * Math.PI * y); };
  }

  /**
   * Factor Monte Carlo: shifts = Σ_f z_f · σ_f · √h · loading_f (PCA factors, bp per day), mapped to the
   * key tenors; P&L by key-rate DV01s + convexity. Optional fat tails via Student-t (df).
   */
  function factorMC(port, pca, { h = 10, n = 20000, seed = 3, df = 0, keys = KEYS } = {}) {
    const z = rng(seed), k = pca.loadings.length, maps = pca.loadings.map(l => keys.map(t => interp(pca.tenors.map((x, j) => [x, l[j]]), t)));
    const chi = df > 2 ? () => { let s = 0; for (let i = 0; i < df; i++) { const g = z(); s += g * g; } return Math.sqrt(s / df) * Math.sqrt(df / (df - 2)); } : null;
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const sc = chi ? 1 / chi() : 1, shift = keys.map(() => 0);
      for (let f = 0; f < k; f++) { const a = z() * sc * pca.volBp[f] * Math.sqrt(h); for (let j = 0; j < keys.length; j++) shift[j] += a * maps[f][j]; }
      out[i] = krdPnl(port, shift);
    }
    return Array.from(out);
  }

  /** Solve a small dense linear system A x = b (Gaussian elimination, partial pivoting). */
  function solve(A, b) {
    const n = b.length, M = A.map((r, i) => [...r, b[i]]);
    for (let c = 0; c < n; c++) { let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r; [M[c], M[p]] = [M[p], M[c]]; if (Math.abs(M[c][c]) < 1e-14) return null;
      for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let q = c; q <= n; q++) M[r][q] -= f * M[c][q]; } }
    return M.map((r, i) => r[n] / M[i][i]);
  }

  /**
   * Hedge with par bonds at the given tenors (face per instrument) so the portfolio's exposure to
   * each PCA factor is zero. Exposure to factor f = Σ_i KRD_i · loading_f(key_i).
   */
  function factorHedge(port, pca, zero, hedgeTenors = [2, 10, 30], keys = KEYS) {
    const k = Math.min(pca.loadings.length, hedgeTenors.length), maps = pca.loadings.slice(0, k).map(l => keys.map(t => interp(pca.tenors.map((x, j) => [x, l[j]]), t)));
    const expo = krd => maps.map(m => krd.reduce((s, x, i) => s + x * m[i], 0));
    const inst = hedgeTenors.slice(0, k).map(T => { const cpn = parYield(zero, T) * 100, b = { mat: T, cpn, face: 1e6 }; return { T, cpn, ...risk(b, zero, keys) }; });
    const A = maps.map((_, f) => inst.map(x => expo(x.krd)[f] / 1e6)), target = expo(port.krd).map(v => -v);
    const face = solve(A, target); if (!face) return null;
    const after = keys.map((_, i) => port.krd[i] + inst.reduce((s, x, j) => s + x.krd[i] / 1e6 * face[j], 0));
    return { inst: inst.map((x, j) => ({ T: x.T, cpn: x.cpn, face: face[j], dv01: x.dv01 / 1e6 * face[j] })), before: expo(port.krd), after: expo(after), krdAfter: after };
  }

  /** Semiannual par yield (decimal) implied by a zero curve. */
  function parYield(zero, T) {
    let ann = 0; for (let t = T; t > 1e-9; t -= 0.5) ann += 0.5 * Math.exp(-zero(t) * t);
    return (1 - Math.exp(-zero(T) * T)) / ann;
  }

  return { KEYS, interp, flows, price, risk, portfolio, scenario, approx, krdPnl, changeBetween, historicalShifts, varES, factorMC, factorHedge, parYield, quantile, solve };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = BSE;
