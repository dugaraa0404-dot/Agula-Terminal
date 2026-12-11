/* ============================================================================
   Agula Terminal — money-market engine (MMKT)
   · Policy corridors: Fed target range, IORB and ON RRP rate by date; ECB deposit rate,
     Bank Rate, BoJ policy rate as step series
   · Spreads to policy, changes, percentiles and z-scores
   · Backward-looking compounded averages in arrears (the way SOFR / €STR / SONIA / TONA
     term rates and loan coupons are set): ACT/360 for USD and EUR, ACT/365 for GBP and JPY
   · Ornstein–Uhlenbeck (Vasicek) fit of the spread to policy: how tightly each central bank
     holds its overnight rate (mean-reversion speed, half-life, long-run gap, volatility)
   · Calendar effects (month-end, quarter-end, year-end) and spike detection (robust z-score)
   · A composite US funding-stress index from standardized gauges
   · Monte Carlo of a compounded overnight rate over a future period: policy path + OU spread
   No DOM, no network: loads in the browser (as MME) and in Node for tests.
   ========================================================================== */
'use strict';

const MME = (() => {
  const DAY = 864e5;
  const isNum = x => typeof x === 'number' && isFinite(x);
  const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN;
  const sd = a => { if (a.length < 2) return NaN; const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };
  const median = a => { if (!a.length) return NaN; const b = [...a].sort((x, y) => x - y), m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };
  const quantile = (a, q) => { if (!a.length) return NaN; const b = [...a].sort((x, y) => x - y), i = (b.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i); return b[lo] + (b[hi] - b[lo]) * (i - lo); };
  const toT = d => typeof d === 'number' ? d : Date.parse(String(d).slice(0, 10) + 'T00:00:00Z');
  const iso = t => new Date(t).toISOString().slice(0, 10);

  /** Clean [[date, value]] into [[ms, value]] sorted by date, dropping bad points and duplicates (last wins). */
  function clean(series) {
    const m = new Map();
    (series || []).forEach(p => { if (!p) return; const t = toT(p[0]), v = +p[1]; if (isFinite(t) && isNum(v)) m.set(t, v); });
    return [...m.entries()].sort((a, b) => a[0] - b[0]);
  }

  /** Value of a step series at time t (last observation on or before t). steps = [[ms, v]] sorted. */
  function stepAt(steps, t) {
    let lo = 0, hi = steps.length - 1, ans = null;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (steps[mid][0] <= t) { ans = steps[mid][1]; lo = mid + 1; } else hi = mid - 1; }
    return ans;
  }

  /** Map series a onto the dates of series b's steps: [[t, a(t) − b(t)]] in basis points. */
  function spreadBp(a, b, step = true) {
    const A = clean(a), Bs = clean(b); if (!A.length || !Bs.length) return [];
    if (step) return A.map(([t, v]) => { const w = stepAt(Bs, t); return w == null ? null : [t, (v - w) * 100]; }).filter(Boolean);
    const m = new Map(Bs); return A.filter(([t]) => m.has(t)).map(([t, v]) => [t, (v - m.get(t)) * 100]);
  }

  // Fed corridor. IORB = top of the target range − 10bp since 29 Jul 2021 (−15bp from Jun 2021,
  // otherwise −15bp/−10bp earlier; we use −10bp throughout the window shown). ON RRP offering
  // rate = bottom of the range since 19 Dec 2024, bottom + 5bp before.
  const RRP_AT_FLOOR = Date.UTC(2024, 11, 19);
  function fedCorridor(lo, hi) {
    const L = clean(lo), H = new Map(clean(hi));
    return L.filter(([t]) => H.has(t)).map(([t, l]) => ({ t, lo: l, hi: H.get(t), iorb: H.get(t) - 0.10, rrp: t >= RRP_AT_FLOOR ? l : l + 0.05 }));
  }

  /** Level statistics: last, changes over 1d / 1m / 3m / 1y (in bp), 1-year percentile and z-score. */
  function stats(series) {
    const s = clean(series); if (!s.length) return null;
    const [tl, last] = s[s.length - 1];
    const back = days => { const t = tl - days * DAY; let v = null; for (let i = s.length - 1; i >= 0; i--) if (s[i][0] <= t) { v = s[i][1]; break; } return v == null ? null : (last - v) * 100; };
    const yr = s.filter(p => p[0] > tl - 365 * DAY).map(p => p[1]);
    const below = yr.filter(v => v < last).length, eq = yr.filter(v => v === last).length;
    const m = mean(yr), d = sd(yr);
    return { t: tl, date: iso(tl), last, d1: s.length > 1 ? (last - s[s.length - 2][1]) * 100 : null, d1m: back(30), d3m: back(91), d1y: back(365),
      pct: yr.length ? (below + eq / 2) / yr.length * 100 : null, z: d > 0 ? (last - m) / d : null, hi: yr.length ? Math.max(...yr) : null, lo: yr.length ? Math.min(...yr) : null };
  }

  /**
   * Compounded average in arrears over the `days` calendar days ending at the last observation.
   * Each published rate applies from its date until the next publication (weekends and
   * holidays carry the previous rate), as in the NY Fed's SOFR Averages and ISDA's
   * compounding-in-arrears convention. Returns the annualized rate in % and the simple average.
   */
  function compounded(series, days, basis = 360, endT = null) {
    const s = clean(series); if (s.length < 2) return null;
    const end = endT == null ? s[s.length - 1][0] + DAY : endT, start = end - days * DAY;
    let i = s.findIndex(p => p[0] > start) - 1; if (i < 0) i = s[0][0] <= start ? 0 : -1;
    if (i < 0) return null;                                  // not enough history for the window
    let f = 1, cover = 0, simple = 0;
    for (; i < s.length; i++) {
      const a = Math.max(s[i][0], start), b = Math.min(i + 1 < s.length ? s[i + 1][0] : end, end);
      if (b <= a) continue;
      const n = (b - a) / DAY; f *= 1 + s[i][1] / 100 * n / basis; cover += n; simple += s[i][1] * n;
    }
    if (cover < days * 0.98) return null;
    return { rate: (f - 1) * basis / cover * 100, simple: simple / cover, factor: f, days: cover };
  }

  /** Index level the way the SOFR Index works: starts at 1 on the first date and compounds daily. */
  function compoundIndex(series, basis = 360) {
    const s = clean(series); if (!s.length) return [];
    const out = [[s[0][0], 1]]; let f = 1;
    for (let i = 1; i < s.length; i++) { const n = (s[i][0] - s[i - 1][0]) / DAY; f *= 1 + s[i - 1][1] / 100 * n / basis; out.push([s[i][0], f]); }
    return out;
  }

  /**
   * Ornstein–Uhlenbeck fit by AR(1) regression on business-day observations:
   * x(t+1) = a + b·x(t) + ε  →  κ = −ln(b)·252 per year, θ = a / (1 − b), σ = sd(ε)·√(2κ / (1 − b²)) annualized,
   * half-life = ln 2 / −ln(b) business days. x is a spread in basis points.
   */
  function ouFit(series, minObs = 60) {
    const s = clean(series).map(p => p[1]); if (s.length < minObs) return null;
    const x = s.slice(0, -1), y = s.slice(1), mx = mean(x), my = mean(y);
    let sxy = 0, sxx = 0; for (let i = 0; i < x.length; i++) { sxy += (x[i] - mx) * (y[i] - my); sxx += (x[i] - mx) ** 2; }
    if (!(sxx > 0)) return { b: 0, kappa: Infinity, theta: my, halfLife: 0, sigma: 0, sdEps: 0, n: s.length, last: s[s.length - 1] };
    let b = sxy / sxx; const a = my - b * mx;
    const eps = y.map((v, i) => v - a - b * x[i]), se = sd(eps);
    const bb = Math.min(Math.max(b, 1e-6), 0.999999);
    const kappa = -Math.log(bb) * 252, theta = a / (1 - bb);
    return { a, b, kappa, theta, halfLife: Math.log(2) / -Math.log(bb), sigma: se * Math.sqrt(2 * kappa / (1 - bb * bb)), sdEps: se, n: s.length, last: s[s.length - 1],
      statSd: se / Math.sqrt(1 - bb * bb) };
  }

  /** Average spread on the last business day of the month / quarter / year versus other days. */
  function calendarEffects(series) {
    const s = clean(series); if (s.length < 40) return null;
    const groups = { 'Year-end': [], 'Quarter-end': [], 'Month-end': [], 'Month start (first 2 days)': [], 'Other days': [] };
    for (let i = 0; i < s.length; i++) {
      const d = new Date(s[i][0]), nx = i + 1 < s.length ? new Date(s[i + 1][0]) : null, pv = i > 0 ? new Date(s[i - 1][0]) : null;
      const monthEnd = nx && nx.getUTCMonth() !== d.getUTCMonth();
      const m = d.getUTCMonth(), v = s[i][1];
      const monthStart = pv && (pv.getUTCMonth() !== m || (i > 1 && new Date(s[i - 2][0]).getUTCMonth() !== m && new Date(s[i - 1][0]).getUTCMonth() === m));
      if (monthEnd && m === 11) groups['Year-end'].push(v);
      else if (monthEnd && m % 3 === 2) groups['Quarter-end'].push(v);
      else if (monthEnd) groups['Month-end'].push(v);
      else if (monthStart) groups['Month start (first 2 days)'].push(v);
      else groups['Other days'].push(v);
    }
    const base = groups['Other days'], mb = mean(base), sb = sd(base);
    return Object.entries(groups).map(([name, v]) => ({ name, n: v.length, mean: v.length ? mean(v) : null, vsOther: v.length && name !== 'Other days' ? mean(v) - mb : null,
      t: v.length > 1 && name !== 'Other days' && sb > 0 ? (mean(v) - mb) / Math.sqrt(sd(v) ** 2 / v.length + sb ** 2 / base.length || 1e-12) : null, max: v.length ? Math.max(...v) : null }));
  }

  /** Spikes: days whose value is more than `k` robust z-scores (median / MAD over the trailing window) above normal. */
  function spikes(series, win = 60, k = 4) {
    const s = clean(series), out = [];
    for (let i = win; i < s.length; i++) {
      const w = s.slice(i - win, i).map(p => p[1]), m = median(w), mad = median(w.map(v => Math.abs(v - m))) * 1.4826 || 0.5;
      const z = (s[i][1] - m) / mad; if (z > k) out.push({ t: s[i][0], date: iso(s[i][0]), v: s[i][1], normal: m, z });
    }
    return out;
  }

  /** z-score of the last value against the trailing `days` window. */
  function zLast(series, days = 365) {
    const s = clean(series); if (s.length < 20) return null;
    const tl = s[s.length - 1][0], w = s.filter(p => p[0] > tl - days * DAY).map(p => p[1]), d = sd(w);
    return d > 0 ? (s[s.length - 1][1] - mean(w)) / d : 0;
  }

  /** Rolling z-score series (trailing window), for charting a composite index through time. */
  function rollingZ(series, days = 365, minObs = 40) {
    const s = clean(series), out = []; let j = 0;
    for (let i = 0; i < s.length; i++) {
      while (s[j][0] <= s[i][0] - days * DAY) j++;
      const w = s.slice(j, i + 1).map(p => p[1]); if (w.length < minObs) continue;
      const d = sd(w); out.push([s[i][0], d > 0 ? (s[i][1] - mean(w)) / d : 0]);
    }
    return out;
  }

  /**
   * Composite funding-stress index: average of the rolling z-scores of each gauge on the dates
   * where at least half of them are available. Gauges: [{ name, series, sign }] — sign −1 flips
   * a gauge whose low values mean stress (e.g. a draining ON RRP buffer).
   */
  function stressIndex(gauges, days = 365) {
    const zs = gauges.map(g => ({ ...g, z: rollingZ(g.series, days) })).filter(g => g.z.length);
    if (!zs.length) return { series: [], parts: [] };
    const all = new Map();
    zs.forEach(g => g.z.forEach(([t, z]) => { const a = all.get(t) || []; a.push(z * (g.sign || 1)); all.set(t, a); }));
    const need = Math.max(1, Math.ceil(zs.length / 2));
    const series = [...all.entries()].filter(([, a]) => a.length >= need).sort((a, b) => a[0] - b[0]).map(([t, a]) => [t, mean(a)]);
    const parts = zs.map(g => { const l = g.z[g.z.length - 1]; return { name: g.name, z: l[1] * (g.sign || 1), date: iso(l[0]) }; });
    return { series, parts, last: series.length ? series[series.length - 1][1] : null };
  }

  // seeded normal RNG (mulberry32 + Box–Muller) so simulations are reproducible
  function rng(seed = 7) {
    let a = seed >>> 0;
    const u = () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
    return () => { let x = 0, y = 0; while (x === 0) x = u(); while (y === 0) y = u(); return Math.sqrt(-2 * Math.log(x)) * Math.cos(2 * Math.PI * y); };
  }

  /**
   * Monte Carlo of the compounded overnight rate over the next `days` calendar days.
   * Overnight rate = policy(t) + spread(t); policy follows `path` ([[day offset, new policy %]]),
   * optionally with a probability per change; spread follows the fitted OU process in bp
   * (business days only; weekends carry Friday's rate). Returns the distribution of the
   * compounded rate (%), percentiles and sample paths.
   */
  function simulateCompounded({ policy0, path = [], ou, spread0 = null, days = 90, basis = 360, n = 2000, seed = 7, start = Date.UTC(2026, 0, 5), keepPaths = 40 }) {
    const z = rng(seed), out = [], paths = [];
    const b = ou ? Math.min(Math.max(ou.b, 0), 0.999999) : 0, a = ou ? ou.a : 0, se = ou ? ou.sdEps : 0;
    const x0 = spread0 != null ? spread0 : ou ? ou.last : 0;
    for (let k = 0; k < n; k++) {
      // draw which policy changes happen on this path
      const sorted = path.filter(([d, , p = 1]) => p >= 1 || uniformFrom(k, d) < p).sort((p, q) => p[0] - q[0]);
      let pol = policy0, x = x0, f = 1, mi = 0; const pts = k < keepPaths ? [] : null;
      for (let d = 0; d < days; d++) {
        while (mi < sorted.length && sorted[mi][0] <= d) pol = sorted[mi++][1];
        const wd = new Date(start + d * DAY).getUTCDay();
        if (d > 0 && wd !== 0 && wd !== 6) x = a + b * x + se * z();
        const r = pol + x / 100;
        f *= 1 + r / 100 / basis;
        if (pts) pts.push(r);
      }
      out.push((f - 1) * basis / days * 100);
      if (pts) paths.push(pts);
    }
    const q = p => quantile(out, p);
    return { mean: mean(out), sd: sd(out), q05: q(0.05), q25: q(0.25), q50: q(0.5), q75: q(0.75), q95: q(0.95), samples: out, paths };
  }
  // deterministic uniform per (path, change) so a probability-weighted change hits ~p of paths
  function uniformFrom(k, d) { let h = (k * 2654435761 ^ (d + 1) * 40503) >>> 0; h ^= h >>> 16; h = Math.imul(h, 0x45d9f3b) >>> 0; h = (h ^ h >>> 16) >>> 0; return h / 4294967296; }

  /** Pass-through: how much of a policy-rate change showed up in the overnight rate within `lagDays`. */
  function passThrough(rate, policy, lagDays = 5) {
    const R = clean(rate), P = clean(policy), out = [];
    for (let i = 1; i < P.length; i++) {
      const dp = P[i][1] - P[i - 1][1]; if (Math.abs(dp) < 1e-9) continue;
      const t = P[i][0], before = R.filter(p => p[0] < t).slice(-3).map(p => p[1]), after = R.filter(p => p[0] >= t + lagDays * DAY).slice(0, 3).map(p => p[1]);
      if (!before.length || !after.length) continue;
      out.push({ date: iso(t), dPolicy: dp * 100, dRate: (mean(after) - mean(before)) * 100, ratio: (mean(after) - mean(before)) / dp });
    }
    return out;
  }

  /** Turn a list of [effective ISO date, rate] changes into a daily-usable step series [[ms, v]]. */
  const steps = list => clean(list);

  return { clean, stepAt, spreadBp, fedCorridor, stats, compounded, compoundIndex, ouFit, calendarEffects, spikes, zLast, rollingZ, stressIndex, simulateCompounded, passThrough, steps,
    mean, sd, median, quantile, iso, toT };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = MME;
