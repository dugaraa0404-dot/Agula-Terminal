/* ============================================================================
   Agula Terminal — rates engine: Fed meeting odds, Treasury futures basis, models, bond alerts
   · Fed meeting odds from 30-day fed funds futures (the CME FedWatch method: each contract
     settles on the month's average effective fed funds rate, so a meeting month splits into
     days before and after the decision)
   · Treasury futures: CME conversion factors, gross / net basis, carry, implied repo,
     cheapest-to-deliver, futures DV01
   · Models: normal yield cone (MOVE or realized vol), Vasicek short-rate model, NY Fed
     recession probit, Diebold–Li dynamic Nelson–Siegel curve forecast, carry-based 12-month
     return distributions, risk-neutral default probabilities
   · Bond alerts on levels, percentiles and inversions
   No DOM, no network: loads in the browser (as RATESE) and in Node for tests.
   ========================================================================== */
'use strict';

const RATESE = (() => {
  const DAY = 864e5;
  const isNum = x => typeof x === 'number' && isFinite(x);
  const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN;
  const sd = a => { if (a.length < 2) return NaN; const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };
  const utc = d => d instanceof Date ? d : new Date(String(d).length === 10 ? d + 'T00:00:00Z' : d);
  const mi = d => d.getUTCFullYear() * 12 + d.getUTCMonth();
  const daysIn = (y, m) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();

  // ------------------------------------------------------------------ normal distribution
  function normCdf(x) {   // Abramowitz–Stegun 7.1.26 via erf, |error| < 1.5e-7
    const s = x < 0 ? -1 : 1, z = Math.abs(x) / Math.SQRT2, t = 1 / (1 + 0.3275911 * z);
    const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z);
    return 0.5 * (1 + s * y);
  }
  function normInv(p) {   // Acklam's rational approximation
    if (p <= 0) return -Infinity; if (p >= 1) return Infinity;
    const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.3577518672690, -30.66479806614716, 2.506628277459239],
      b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572],
      c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783],
      d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416], pl = 0.02425;
    if (p < pl) { const q = Math.sqrt(-2 * Math.log(p)); return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
    if (p > 1 - pl) { const q = Math.sqrt(-2 * Math.log(1 - p)); return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
    const q = p - 0.5, r = q * q;
    return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  }

  // ------------------------------------------------------------------ Fed meeting odds
  /**
   * contracts: [{mi | label, price}] 30-day fed funds futures (price = 100 − average EFFR for the month).
   * decisions: ISO dates of FOMC decision days (past ones too: they tell which months contain a meeting).
   * effr: today's effective fed funds rate (%); target: {lo, hi} current target range (%). today: Date.
   * Returns one row per upcoming meeting covered by the contracts.
   */
  function fedOdds({ contracts, decisions, effr, target, today = new Date(), step = 0.25 }) {
    const avg = new Map(); (contracts || []).forEach(c => { if (isNum(c.mi) && isNum(c.price)) avg.set(c.mi, 100 - c.price); });
    const all = (decisions || []).map(utc).sort((a, b) => a - b), meetMonths = new Set(all.map(mi));
    const upcoming = all.filter(d => d > today && avg.has(mi(d)));
    const spread = effr - target.lo;                                 // where EFFR trades inside the range
    let prevEnd = effr, prevMi = null, dist = new Map([[round4(target.lo), 1]]);
    const rows = [];
    for (const d of upcoming) {
      const M = mi(d), N = daysIn(d.getUTCFullYear(), d.getUTCMonth()), day = d.getUTCDate();
      let start;
      if (rows.length === 0) start = !meetMonths.has(M - 1) && avg.has(M - 1) ? avg.get(M - 1) : effr;
      else start = prevMi !== M - 1 && !meetMonths.has(M - 1) && avg.has(M - 1) ? avg.get(M - 1) : prevEnd;
      const useNext = !meetMonths.has(M + 1) && avg.has(M + 1);
      if (!useNext && 1 - day / N < 0.25) break;                       // too few post-meeting days in the month: the estimate would amplify noise
      const end = useNext ? avg.get(M + 1) : (avg.get(M) - start * day / N) / (1 - day / N);
      const delta = end - prevEnd, x = delta / step, n = Math.floor(x + 1e-9), p = x - n;
      // this meeting alone: two adjacent outcomes n·step and (n+1)·step with probabilities 1−p and p
      const out = [[n * step, 1 - p], [(n + 1) * step, p]].filter(o => o[1] > 1e-6);
      const pCut = out.filter(o => o[0] < -1e-9).reduce((s, o) => s + o[1], 0), pHike = out.filter(o => o[0] > 1e-9).reduce((s, o) => s + o[1], 0);
      const nd = new Map(); dist.forEach((q, lo) => out.forEach(([ch, w]) => { const k = round4(lo + ch); nd.set(k, (nd.get(k) || 0) + q * w); })); dist = nd;
      const bins = [...dist.entries()].map(([lo, q]) => ({ lo, hi: round4(lo + (target.hi - target.lo)), p: q })).filter(b => b.p > 0.0005).sort((a, b) => a.lo - b.lo);
      const top = bins.reduce((m, b) => b.p > m.p ? b : m, bins[0]);
      rows.push({ date: d.toISOString().slice(0, 10), implied: end, chgBp: delta * 100, cumBp: (end - effr) * 100, impliedLo: end - spread,
        pCut, pHold: 1 - pCut - pHike, pHike, bins, mostLikely: top, cuts: -(end - effr) / step });
      prevEnd = end; prevMi = M;
    }
    return rows;
  }
  const round4 = x => Math.round(x * 1e4) / 1e4;

  // ------------------------------------------------------------------ Treasury bonds & futures
  const addMonths = (d, k) => { const y = d.getUTCFullYear(), m = d.getUTCMonth() + k, day = d.getUTCDate(), dim = daysIn(y + Math.floor(m / 12), ((m % 12) + 12) % 12); return new Date(Date.UTC(y, m, Math.min(day, dim))); };
  /** Semi-annual coupon dates around `settle` for a bond maturing on `mat` (end-of-month aware via day clamp). */
  function couponPeriod(mat, settle) {
    let n = 0, d = mat; while (d > settle) { n++; d = addMonths(mat, -6 * n); }
    return { prev: d, next: addMonths(mat, -6 * (n - 1)), left: n };
  }
  function accrued(cpn, mat, settle) { const { prev, next } = couponPeriod(mat, settle); return cpn * 100 / 2 * (settle - prev) / (next - prev); }
  /** Coupons paid strictly after a and up to b (per 100 face). */
  function couponsBetween(cpn, mat, a, b) { let s = 0, k = 0, d = mat; while (d > a) { if (d <= b) s += cpn * 100 / 2; k++; d = addMonths(mat, -6 * k); } return s; }
  /** Clean price per 100 at street yield y (semi-annual). */
  function priceAt(cpn, mat, settle, y) {
    const { prev, next, left } = couponPeriod(mat, settle), w = (settle - prev) / (next - prev), c = cpn * 100 / 2;
    let pv = 0; for (let i = 1; i <= left; i++) pv += (c + (i === left ? 100 : 0)) / Math.pow(1 + y / 2, i - w);
    return pv - c * w;
  }
  function yieldOf(cpn, mat, settle, clean) {
    let lo = -0.05, hi = 0.5; for (let i = 0; i < 100; i++) { const m = (lo + hi) / 2; if (priceAt(cpn, mat, settle, m) > clean) lo = m; else hi = m; } return (lo + hi) / 2;
  }
  function modDur(cpn, mat, settle, y) { const h = 1e-4, p = priceAt(cpn, mat, settle, y), a = accrued(cpn, mat, settle); return (priceAt(cpn, mat, settle, y - h) - priceAt(cpn, mat, settle, y + h)) / (2 * h * (p + a)); }

  // CME contract specs: deliverable remaining-maturity window (years, from the first day of the delivery month)
  const FUT_SPEC = {
    ZT: { name: '2-year note', min: 1 + 9 / 12, max: 2, quarterly: false, face: 200000, eom: true },
    ZF: { name: '5-year note', min: 4 + 2 / 12, max: 5 + 3 / 12, quarterly: false, face: 100000, eom: true },
    ZN: { name: '10-year note', min: 6.5, max: 8, quarterly: true, face: 100000, eom: false },
    ZB: { name: 'Treasury bond', min: 15, max: 25 - 1 / 365, quarterly: true, face: 100000, eom: false },
    UB: { name: 'Ultra bond', min: 25, max: 30, quarterly: true, face: 100000, eom: false },
  };
  /** CME conversion factor: price per 1 of a bond at a 6% yield, on the first day of the delivery month. */
  function convFactor(cpn, mat, delivFirst, root) {
    const quarterly = (FUT_SPEC[root] || {}).quarterly ?? true;
    const total = (mat.getUTCFullYear() - delivFirst.getUTCFullYear()) * 12 + (mat.getUTCMonth() - delivFirst.getUTCMonth());
    const n = Math.floor(total / 12); let z = total - 12 * n; if (quarterly) z = Math.floor(z / 3) * 3;
    const v = z < 7 ? z : (quarterly ? 3 : z - 6);
    const a = 1 / Math.pow(1.03, v / 6), b = (cpn / 2) * (6 - v) / 6, c = z < 7 ? 1 / Math.pow(1.03, 2 * n) : 1 / Math.pow(1.03, 2 * n + 1), d = cpn / 0.06 * (1 - c);
    return Math.round((a * (cpn / 2 + c + d) - b) * 1e4) / 1e4;
  }
  function lastBusinessDay(y, m) { const d = new Date(Date.UTC(y, m + 1, 0)); while ([0, 6].includes(d.getUTCDay())) d.setUTCDate(d.getUTCDate() - 1); return d; }
  /** An illustrative deliverable basket: par-coupon bonds maturing across the window, priced off `yieldAt(years)` (decimal). */
  function modelBasket(root, delivFirst, settle, yieldAt) {
    const sp = FUT_SPEC[root], out = [];
    for (let k = Math.floor(sp.min * 12); k <= Math.ceil(sp.max * 12); k++) {
      let mat = sp.eom ? new Date(Date.UTC(delivFirst.getUTCFullYear(), delivFirst.getUTCMonth() + k + 1, 0)) : new Date(Date.UTC(delivFirst.getUTCFullYear(), delivFirst.getUTCMonth() + k, 15));
      if (!sp.eom && ![1, 4, 7, 10].includes(mat.getUTCMonth())) continue;          // bonds and 10-years mature Feb/May/Aug/Nov 15
      const T = (mat - delivFirst) / DAY / 365.25; if (T < sp.min || T > sp.max) continue;
      const y = yieldAt((mat - settle) / DAY / 365.25), cpn = Math.max(0.125, Math.round(y * 800) / 8) / 100;
      out.push({ cpn, mat, price: priceAt(cpn, mat, settle, y), model: true });
    }
    return out;
  }
  /**
   * Basis analytics for each deliverable bond. F = futures price, repo = financing rate (decimal, ACT/360),
   * delivery = assumed delivery date (last business day of the delivery month by default).
   */
  function basisTable({ root, bonds, F, repo, settle, delivFirst, delivery }) {
    delivery = delivery || lastBusinessDay(delivFirst.getUTCFullYear(), delivFirst.getUTCMonth());
    const days = Math.max(1, Math.round((delivery - settle) / DAY));
    const rows = bonds.map(b => {
      const cf = convFactor(b.cpn, b.mat, delivFirst, root), ai0 = accrued(b.cpn, b.mat, settle), aiD = accrued(b.cpn, b.mat, delivery);
      const cpns = couponsBetween(b.cpn, b.mat, settle, delivery), dirty = b.price + ai0;
      const gross = b.price - F * cf, income = aiD - ai0 + cpns, financing = dirty * repo * days / 360, carry = income - financing, net = gross - carry;
      const irr = (F * cf + aiD + cpns - dirty) / dirty * 360 / days;
      const y = yieldOf(b.cpn, b.mat, settle, b.price), D = modDur(b.cpn, b.mat, settle, y), dv01 = D * dirty * 1e-4;
      return { ...b, cf, ai0, aiD, gross, gross32: gross * 32, carry, net, net32: net * 32, irr, y, D, dv01 };
    }).sort((a, b) => b.irr - a.irr);
    const ctd = rows[0];
    return { rows, ctd, days, delivery, futDv01: ctd ? ctd.dv01 / ctd.cf : NaN, futYield: ctd ? yieldOf(ctd.cpn, ctd.mat, delivery, F * ctd.cf) : NaN };
  }

  // ------------------------------------------------------------------ models
  const clean = s => (s || []).filter(p => p && isNum(+p[1])).map(p => [typeof p[0] === 'number' ? p[0] : Date.parse(p[0] + (String(p[0]).length === 10 ? 'T00:00:00Z' : '')), +p[1]]).sort((a, b) => a[0] - b[0]);
  const asOf = (s, t) => { let lo = 0, hi = s.length - 1, best = null; while (lo <= hi) { const m = (lo + hi) >> 1; if (s[m][0] <= t) { best = s[m]; lo = m + 1; } else hi = m - 1; } return best; };
  /** Regular grid of values every `stepDays` over the last `years`. */
  function grid(series, stepDays, years) {
    const s = clean(series); if (!s.length) return [];
    const end = s[s.length - 1][0], start = Math.max(s[0][0], end - years * 365.25 * DAY), out = [];
    for (let t = start; t <= end + 1; t += stepDays * DAY) { const p = asOf(s, t); if (p) out.push([t, p[1]]); }
    return out;
  }
  /** Annualized volatility of daily changes in bp, from the last `n` daily observations (series in %). */
  function realizedVolBp(series, n = 250) {
    const s = clean(series).filter((p, i, a) => i === 0 || p[0] - a[i - 1][0] < 4.5 * DAY).slice(-n - 1);
    const d = []; for (let i = 1; i < s.length; i++) if (s[i][0] - s[i - 1][0] < 4.5 * DAY) d.push((s[i][1] - s[i - 1][1]) * 100);
    return d.length > 20 ? sd(d) * Math.sqrt(252) : NaN;
  }
  /** Normal (Bachelier) yield distribution: percentiles and P(above level) at each horizon. */
  function yieldCone(y0, volBp, driftBpYr = 0, months = [1, 3, 6, 12], pcts = [0.05, 0.25, 0.5, 0.75, 0.95]) {
    return months.map(m => { const h = m / 12, mu = y0 + driftBpYr * h / 100, s = volBp * Math.sqrt(h) / 100;
      return { m, mu, sd: s, q: pcts.map(p => mu + s * normInv(p)), pAbove: lvl => 1 - normCdf((lvl - mu) / s) }; });
  }
  /** Vasicek dr = a(b − r)dt + σ dW fitted by OLS on an AR(1) of a regularly sampled rate (decimal). */
  function vasicekFit(series, stepDays = 7, years = 10) {
    const g = grid(series, stepDays, years).map(p => p[1] / 100); if (g.length < 60) return null;
    const x = g.slice(0, -1), y = g.slice(1), mx = mean(x), my = mean(y);
    let sxy = 0, sxx = 0; x.forEach((v, i) => { sxy += (v - mx) * (y[i] - my); sxx += (v - mx) ** 2; });
    let beta = sxy / sxx; const alpha = my - beta * mx, res = y.map((v, i) => v - alpha - beta * x[i]), dt = stepDays / 365.25;
    beta = Math.min(Math.max(beta, 1e-6), 0.9999);
    const a = -Math.log(beta) / dt, b = alpha / (1 - beta), s = sd(res) * Math.sqrt(2 * a / (1 - beta * beta));
    return { a, b, sigma: s, halfLife: Math.log(2) / a, r0: g[g.length - 1], n: g.length };
  }
  function vasicekPath(f, r0, years) { return years.map(t => { const e = f.b + (r0 - f.b) * Math.exp(-f.a * t), v = f.sigma * f.sigma / (2 * f.a) * (1 - Math.exp(-2 * f.a * t)); return { t, mean: e, sd: Math.sqrt(v), lo: e - 1.645 * Math.sqrt(v), hi: e + 1.645 * Math.sqrt(v) }; }); }
  /** Vasicek zero yields with no risk premium (λ = 0): what the curve would be under pure expectations + convexity. */
  function vasicekCurve(f, r0, taus) {
    const Rinf = f.b - f.sigma * f.sigma / (2 * f.a * f.a);
    return taus.map(t => { const B = (1 - Math.exp(-f.a * t)) / f.a; return [t, Rinf - (Rinf - r0) * B / t + f.sigma * f.sigma * B * B / (4 * f.a * t)]; });
  }
  /** NY Fed probit (Estrella & Trubin 2006): P(recession in 12 months) from the 10y − 3m spread (percentage points). */
  const recessionProb = spreadPct => normCdf(-0.5333 - 0.6330 * spreadPct);
  /** Diebold & Li (2006): Nelson–Siegel factors with fixed λ, AR(1) per factor, h-month-ahead curve forecast. */
  function dieboldLi(seriesByTenor, h = 12, lambda = 0.0609 * 12) {
    const tenors = Object.keys(seriesByTenor).map(Number).sort((a, b) => a - b), gs = tenors.map(t => clean(seriesByTenor[t]));
    if (tenors.length < 3 || gs.some(g => g.length < 50)) return null;
    const L = t => { const x = lambda * t, e = Math.exp(-x), s = (1 - e) / x; return [1, s, s - e]; };
    const X = tenors.map(L), end = Math.min(...gs.map(g => g[g.length - 1][0])), start = Math.max(...gs.map(g => g[0][0]));
    const fac = [];
    for (let k = 0; ; k++) {
      const t = new Date(end); t.setUTCMonth(t.getUTCMonth() - k); if (t.getTime() < start) break;
      const y = gs.map(g => (asOf(g, t.getTime()) || [])[1]); if (y.some(v => !isNum(v))) break;
      fac.unshift(ols3(X, y));
    }
    if (fac.length < 36) return null;
    const ar = [0, 1, 2].map(j => { const v = fac.map(f => f[j]), x = v.slice(0, -1), y = v.slice(1), mx = mean(x), my = mean(y);
      let sxy = 0, sxx = 0; x.forEach((q, i) => { sxy += (q - mx) * (y[i] - my); sxx += (q - mx) ** 2; }); const phi = Math.min(0.999, sxy / sxx), c = my - phi * mx; return { phi, mu: c / (1 - phi) }; });
    const now = fac[fac.length - 1], fc = now.map((f, j) => ar[j].mu + Math.pow(ar[j].phi, h) * (f - ar[j].mu));
    const curve = f => t => L(t).reduce((s, l, j) => s + l * f[j], 0);
    return { factors: now, forecast: fc, ar, months: fac.length, h, now: curve(now), fc: curve(fc), tenors };
  }
  function ols3(X, y) {   // (X'X)^-1 X'y for 3 regressors
    const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], v = [0, 0, 0];
    X.forEach((r, i) => { for (let a = 0; a < 3; a++) { v[a] += r[a] * y[i]; for (let b = 0; b < 3; b++) A[a][b] += r[a] * r[b]; } });
    return solve3(A, v);
  }
  function solve3(A, v) {
    const M = A.map((r, i) => [...r, v[i]]);
    for (let c = 0; c < 3; c++) { let p = c; for (let r = c + 1; r < 3; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r; [M[c], M[p]] = [M[p], M[c]];
      for (let r = 0; r < 3; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let k = c; k < 4; k++) M[r][k] -= f * M[c][k]; } }
    return M.map((r, i) => r[3] / r[i]);
  }
  /** 12-month return distribution per tenor: mean = carry + roll-down (curve unchanged), sd = duration × yield vol. */
  function returnOdds(rows, volBpAt) {
    return rows.map(r => { const s = r.D * volBpAt(r.t) / 1e4; return { ...r, sd: s, pLoss: normCdf(-r.total / s), p5: r.total + s * normInv(0.05), p95: r.total + s * normInv(0.95) }; });
  }
  /** Risk-neutral annual default probability from a spread (decimal), with recovery R: λ ≈ s / (1 − R). */
  const impliedPD = (spread, R = 0.4) => spread / (1 - R);

  // ------------------------------------------------------------------ bond alerts
  /**
   * alerts: [{id, key, kind: 'level'|'pct', op: '>'|'<', value, last?: boolean}]; values: key -> {last, pct}.
   * Fires when a condition turns true (edge-triggered); returns the alerts with updated state and the ones that fired.
   */
  function evalAlerts(alerts, values) {
    const fired = [];
    const next = (alerts || []).map(a => {
      const v = values[a.key]; if (!v) return a;
      const x = a.kind === 'pct' ? v.pct : v.last; if (!isNum(x)) return a;
      const on = a.op === '>' ? x > a.value : x < a.value;
      if (on && !a.state) fired.push({ ...a, x });
      return { ...a, state: on, x, checked: Date.now() };
    });
    return { alerts: next, fired };
  }

  return { normCdf, normInv, fedOdds, couponPeriod, accrued, couponsBetween, priceAt, yieldOf, modDur, FUT_SPEC, convFactor, lastBusinessDay, modelBasket, basisTable,
    grid, realizedVolBp, yieldCone, vasicekFit, vasicekPath, vasicekCurve, recessionProb, dieboldLi, returnOdds, impliedPD, evalAlerts };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = RATESE;
