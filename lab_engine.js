/* ============================================================================
   Agula Terminal — LAB engine: a strategy research bench on daily bars.
   Position rules → honest returns (next-open fills, costs on every change of position) →
   walk-forward re-optimisation, bootstrap confidence ranges, parameter maps, regime splits,
   and a haircut for how many things you tried. No DOM, no network: also loads in Node.
   Nothing here predicts; it measures how rules WOULD have behaved and how much of that is luck.
   ========================================================================== */
'use strict';

const LABE = (() => {
  const DV = typeof DERIV !== 'undefined' ? DERIV : require('./deriv_engine.js');
  const isNum = x => typeof x === 'number' && isFinite(x);
  const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN;
  const std = a => { if (a.length < 2) return NaN; const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) * (x - m), 0) / (a.length - 1)); };
  const quantile = (a, p) => { if (!a.length) return NaN; const s = a.slice().sort((x, y) => x - y), i = (s.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i); return s[lo] + (s[hi] - s[lo]) * (i - lo); };
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

  // ------------------------------------------------------------- indicators (arrays aligned to bars; null until warmed up)
  function sma(v, n) { const o = new Array(v.length).fill(null); let s = 0; for (let i = 0; i < v.length; i++) { s += v[i]; if (i >= n) s -= v[i - n]; if (i >= n - 1) o[i] = s / n; } return o; }
  function ema(v, n) { const o = new Array(v.length).fill(null); if (v.length < n) return o; const k = 2 / (n + 1); let e = mean(v.slice(0, n)); o[n - 1] = e; for (let i = n; i < v.length; i++) { e = v[i] * k + e * (1 - k); o[i] = e; } return o; }
  function rsi(c, n) {
    const o = new Array(c.length).fill(null); if (c.length <= n) return o; let g = 0, l = 0;
    for (let i = 1; i <= n; i++) { const d = c[i] - c[i - 1]; if (d > 0) g += d; else l -= d; } g /= n; l /= n; o[n] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
    for (let i = n + 1; i < c.length; i++) { const d = c[i] - c[i - 1]; g = (g * (n - 1) + Math.max(d, 0)) / n; l = (l * (n - 1) + Math.max(-d, 0)) / n; o[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l); }
    return o;
  }
  function rollStd(v, n) { const o = new Array(v.length).fill(null); for (let i = n - 1; i < v.length; i++) { let s = 0, s2 = 0; for (let k = i - n + 1; k <= i; k++) { s += v[k]; s2 += v[k] * v[k]; } const m = s / n; o[i] = Math.sqrt(Math.max(s2 / n - m * m, 0) * n / (n - 1)); } return o; }
  function rollVol(c, n) { const r = c.map((x, i) => i ? Math.log(x / c[i - 1]) : 0); const o = new Array(c.length).fill(null); for (let i = n; i < c.length; i++) { const w = r.slice(i - n + 1, i + 1); o[i] = std(w); } return o; }
  const highest = (h, i, n) => { let m = -Infinity; for (let k = Math.max(0, i - n); k < i; k++) m = Math.max(m, h[k]); return m; };
  const lowest = (l, i, n) => { let m = Infinity; for (let k = Math.max(0, i - n); k < i; k++) m = Math.min(m, l[k]); return m; };

  // ------------------------------------------------------------- strategies
  // pos(bars, p) -> array: the position wanted AFTER the close of bar i (-1..1.5). Uses only data up to and including bar i.
  const S = {
    BH: { label: 'Buy and hold', desc: 'Always fully invested. The yardstick everything else must beat.', params: {}, grid: {}, pos: b => b.map(() => 1) },
    SMA: { label: 'Trend: close above its average', desc: 'Long while the close is above its n-day average, otherwise in cash.', params: { n: 100 }, grid: { n: [30, 50, 75, 100, 150, 200, 250] },
      pos(b, p) { const a = sma(b.map(x => x.c), p.n); return b.map((x, i) => a[i] == null ? 0 : x.c > a[i] ? 1 : 0); } },
    CROSS: { label: 'Trend: fast / slow average cross', desc: 'Long while the fast average is above the slow one.', params: { fast: 20, slow: 100 }, grid: { fast: [10, 20, 30, 50], slow: [75, 100, 150, 200] },
      pos(b, p) { const c = b.map(x => x.c), f = sma(c, p.fast), s = sma(c, p.slow); return b.map((_, i) => f[i] == null || s[i] == null || p.fast >= p.slow ? 0 : f[i] > s[i] ? 1 : 0); } },
    MOMO: { label: 'Time-series momentum', desc: 'Long while the return over the last n days is positive, otherwise in cash.', params: { n: 126 }, grid: { n: [21, 42, 63, 126, 189, 252] },
      pos(b, p) { return b.map((x, i) => i < p.n ? 0 : x.c > b[i - p.n].c ? 1 : 0); } },
    LSMOMO: { label: 'Long/short momentum', desc: 'Long when the n-day return is positive, short when it is negative.', params: { n: 126 }, grid: { n: [21, 42, 63, 126, 189, 252] },
      pos(b, p) { return b.map((x, i) => i < p.n ? 0 : x.c > b[i - p.n].c ? 1 : -1); } },
    DONCH: { label: 'Channel breakout (Donchian)', desc: 'Buy a close above the highest high of the last n days; sell a close below the lowest low of the last x days.', params: { n: 55, x: 20 }, grid: { n: [20, 40, 55, 80, 120], x: [10, 20, 30] },
      pos(b, p) { const h = b.map(x => x.h), l = b.map(x => x.l); let on = 0; return b.map((x, i) => { if (i < p.n + 1) return 0; if (!on && x.c > highest(h, i, p.n)) on = 1; else if (on && x.c < lowest(l, i, p.x)) on = 0; return on; }); } },
    RSI: { label: 'Mean reversion: RSI dip', desc: 'Buy when RSI(n) falls below the low level, but only while the close is above its 200-day average; sell when RSI passes 55.', params: { n: 5, lo: 25 }, grid: { n: [2, 3, 5, 7, 10], lo: [10, 15, 20, 25, 30] },
      pos(b, p) { const c = b.map(x => x.c), r = rsi(c, p.n), t = sma(c, 200); let on = 0; return b.map((x, i) => { if (r[i] == null) return 0; if (!on && r[i] < p.lo && (t[i] == null || x.c > t[i])) on = 1; else if (on && r[i] > 55) on = 0; return on; }); } },
    BOLL: { label: 'Mean reversion: Bollinger dip', desc: 'Buy when the close drops k standard deviations below its n-day average; sell when it returns to the average.', params: { n: 20, k: 2 }, grid: { n: [10, 20, 30, 50], k: [1.5, 2, 2.5, 3] },
      pos(b, p) { const c = b.map(x => x.c), m = sma(c, p.n), s = rollStd(c, p.n); let on = 0; return b.map((x, i) => { if (m[i] == null) return 0; if (!on && x.c < m[i] - p.k * s[i]) on = 1; else if (on && x.c >= m[i]) on = 0; return on; }); } },
    MACD: { label: 'MACD histogram', desc: 'Long while the MACD histogram (12, 26, 9) is positive.', params: {}, grid: {},
      pos(b) { const c = b.map(x => x.c), f = ema(c, 12), s = ema(c, 26), line = c.map((_, i) => f[i] != null && s[i] != null ? f[i] - s[i] : null), first = line.findIndex(x => x != null); if (first < 0) return b.map(() => 0); const sig = ema(line.slice(first), 9), o = new Array(c.length).fill(0); sig.forEach((x, j) => { if (x != null) o[first + j] = line[first + j] - x > 0 ? 1 : 0; }); return o; } },
    VTREND: { label: 'Trend with volatility targeting', desc: 'Long above the n-day average, sized so the position runs at the target volatility (capped at 1.5×): smaller when markets are wild.', params: { n: 100, tv: 15 }, grid: { n: [50, 100, 150, 200], tv: [10, 15, 20] },
      pos(b, p, ppy = 252) { const c = b.map(x => x.c), a = sma(c, p.n), v = rollVol(c, 21); return b.map((x, i) => a[i] == null || v[i] == null || !(v[i] > 0) ? 0 : x.c > a[i] ? clamp((p.tv / 100) / (v[i] * Math.sqrt(ppy)), 0, 1.5) : 0); } },
    DUAL: { label: 'Dual filter: momentum and trend', desc: 'Long only when the 12-month return is positive AND the close is above its 200-day average.', params: {}, grid: {},
      pos(b) { const c = b.map(x => x.c), a = sma(c, 200); return b.map((x, i) => i < 252 || a[i] == null ? 0 : x.c > b[i - 252].c && x.c > a[i] ? 1 : 0); } },
  };
  const keys = () => Object.keys(S);

  // ------------------------------------------------------------- backtest
  // fill: 'open' (default): a position decided at the close of bar i is bought at the OPEN of bar i+1 and held to the open of bar i+2;
  //       'close': traded at the same close the rule saw (optimistic, shown for comparison).
  // cost: basis points of the traded amount, per side (commission + slippage). Result arrays are aligned to bars; bar 0 and the unusable last bar are 0.
  function run(bars, want, o = {}) {
    const n = bars.length, fill = o.fill || 'open', cost = (o.costBps ?? 5) / 1e4, held = new Array(n).fill(0), ret = new Array(n).fill(0), turn = new Array(n).fill(0);
    for (let k = 1; k < n; k++) held[k] = want[k - 1] || 0;
    for (let k = 1; k < n; k++) {
      let r;
      if (fill === 'close') r = bars[k].c / bars[k - 1].c - 1;
      else r = k + 1 < n ? bars[k + 1].o / bars[k].o - 1 : 0;
      const t = Math.abs(held[k] - held[k - 1]); turn[k] = t;
      ret[k] = held[k] * r - t * cost;
    }
    return { held, ret, turn, usable: fill === 'close' ? n : n - 1 };
  }
  function equity(ret) { const e = new Array(ret.length); let v = 1; for (let i = 0; i < ret.length; i++) { v *= 1 + ret[i]; e[i] = v; } return e; }
  function maxDD(eq) { let pk = -Infinity, m = 0; for (const v of eq) { if (v > pk) pk = v; m = Math.min(m, v / pk - 1); } return m; }
  function trades(bars, held, ret) {
    const out = []; let cur = null;
    for (let k = 1; k < held.length; k++) {
      const s = Math.sign(held[k]);
      if (cur && s !== cur.dir) { cur.exit = k; out.push(cur); cur = null; }
      if (s !== 0 && !cur) cur = { dir: s, entry: k, growth: 1, exit: null };
      if (cur) cur.growth *= 1 + ret[k];
    }
    if (cur) { cur.exit = held.length - 1; cur.open = true; out.push(cur); }
    return out.map(t => ({ ...t, ret: t.growth - 1, bars: t.exit - t.entry, entryT: bars[t.entry].t, exitT: bars[Math.min(t.exit, bars.length - 1)].t }));
  }
  function metrics(ret, ppy = 252, held = null, from = 1, to = ret.length) {
    const r = ret.slice(from, to), n = r.length; if (n < 20) return null;
    const eq = equity(r), g = eq[n - 1], years = n / ppy, sd = std(r), dn = Math.sqrt(mean(r.map(x => Math.min(x, 0) ** 2)));
    const pos = r.filter(x => x > 0).reduce((s, x) => s + x, 0), neg = -r.filter(x => x < 0).reduce((s, x) => s + x, 0), dd = maxDD(eq);
    const h = held ? held.slice(from, to) : null;
    const cagr = g > 0 ? Math.pow(g, 1 / years) - 1 : -1;
    return { n, years, total: g - 1, cagr, vol: sd * Math.sqrt(ppy), sharpe: sd > 0 ? mean(r) / sd * Math.sqrt(ppy) : 0, sortino: dn > 0 ? mean(r) / dn * Math.sqrt(ppy) : 0, maxDD: dd, calmar: dd < 0 ? cagr / -dd : NaN,
      profitFactor: neg > 0 ? pos / neg : (pos > 0 ? Infinity : NaN), hit: (() => { const ex = h ? r.filter((_, i) => Math.abs(h[i]) > 0) : r; return ex.length ? ex.filter(x => x > 0).length / ex.length : NaN; })(),
      exposure: h ? h.filter(x => Math.abs(x) > 0).length / n : 1, turnover: h ? h.reduce((s, x, i) => s + (i ? Math.abs(x - h[i - 1]) : 0), 0) / years : NaN };
  }
  // one strategy, default or given params, over the whole history
  function backtest(bars, key, params, o = {}) {
    const st = S[key], p = { ...st.params, ...(params || {}) }, ppy = o.ppy || 252;
    const want = st.pos(bars, p, ppy), r = run(bars, want, o), tr = trades(bars, r.held, r.ret);
    return { key, params: p, want, held: r.held, ret: r.ret, eq: equity(r.ret), trades: tr, m: metrics(r.ret, ppy, r.held, 1, r.usable), usable: r.usable };
  }

  // ------------------------------------------------------------- grids
  function gridCombos(key) {
    const g = S[key].grid, names = Object.keys(g); if (!names.length) return [{}];
    let out = [{}]; for (const nm of names) out = out.flatMap(o => g[nm].map(v => ({ ...o, [nm]: v })));
    return out.filter(p => !('fast' in p && 'slow' in p) || p.fast < p.slow);
  }
  // Sharpe for every parameter combination over a slice [from, to); results cached on the combo key
  function sweep(bars, key, o = {}) {
    const ppy = o.ppy || 252, combos = gridCombos(key), rows = [];
    for (const p of combos) { const b = backtest(bars, key, p, o); rows.push({ p, ret: b.ret, held: b.held, usable: b.usable }); }
    return rows;
  }
  // 2-parameter map of Sharpe (or CAGR / maxDD) over the full sample: a plateau is trustworthy, a lone peak is not
  function heatmap(bars, key, o = {}) {
    const g = S[key].grid, names = Object.keys(g); if (names.length < 1) return null;
    const a = names[0], b = names[1] || null, ppy = o.ppy || 252, metric = o.metric || 'sharpe', xs = g[a], ys = b ? g[b] : [null], z = [];
    for (const y of ys) { const row = []; for (const x of xs) { const p = { [a]: x, ...(b ? { [b]: y } : {}) }; if ('fast' in p && 'slow' in p && p.fast >= p.slow) { row.push(null); continue; } const r = backtest(bars, key, { ...S[key].params, ...p }, o); row.push(r.m ? r.m[metric] : null); } z.push(row); }
    const flat = z.flat().filter(isNum), best = Math.max(...flat), mid = quantile(flat, 0.5);
    // neighbour test: how many cells within 80% of the best? (a plateau has many)
    const near = flat.filter(v => v >= best - 0.2 * Math.abs(best)).length;
    return { xName: a, yName: b, xs, ys, z, best, median: mid, plateau: near / flat.length };
  }

  // ------------------------------------------------------------- walk-forward
  // Re-optimise on the last `train` bars, trade the next `test` bars with the winning parameters, roll forward. Every test bar was unseen when its parameters were chosen.
  function walkForward(bars, key, o = {}) {
    const ppy = o.ppy || 252, train = o.train || Math.round(ppy * 3), test = o.test || Math.round(ppy * 0.5), n = bars.length;
    const rows = sweep(bars, key, o), oos = new Array(n).fill(0), heldO = new Array(n).fill(0), picks = []; let first = null;
    if (n < train + test) return { ok: false, reason: `Needs at least ${train + test} bars (${((train + test) / ppy).toFixed(1)} years); this series has ${n}.` };
    for (let s = 0; s + train + test <= n; s += test) {
      const a = Math.max(1, s), b = s + train, c = b + test;
      let best = null;
      for (const r of rows) { const m = metrics(r.ret, ppy, r.held, a, b); if (!m) continue; const nt = trades(bars.slice(a, b), r.held.slice(a, b), r.ret.slice(a, b)).length; if (nt < (o.minTrades ?? 2) && key !== 'BH') continue; if (!best || m.sharpe > best.sharpe) best = { r, sharpe: m.sharpe, p: r.p }; }
      if (!best) continue;
      for (let k = b; k < c; k++) { oos[k] = best.r.ret[k]; heldO[k] = best.r.held[k]; }
      if (first == null) first = b;
      const mt = metrics(best.r.ret, ppy, best.r.held, b, c);
      picks.push({ from: b, to: c, fromT: bars[b].t, toT: bars[c - 1].t, p: best.p, trainSharpe: best.sharpe, testSharpe: mt ? mt.sharpe : NaN, testRet: mt ? mt.total : NaN });
    }
    if (!picks.length) return { ok: false, reason: 'No parameter set produced enough trades in the training windows.' };
    const last = picks[picks.length - 1].to, m = metrics(oos, ppy, heldO, first, last), isAvg = mean(picks.map(p => p.trainSharpe));
    const bh = backtest(bars, 'BH', null, o), mBH = metrics(bh.ret, ppy, bh.held, first, last);
    return { ok: true, picks, oos, held: heldO, from: first, to: last, m, bh: mBH, isSharpe: isAvg, efficiency: isAvg > 0 ? m.sharpe / isAvg : NaN, trials: rows.length,
      stability: (() => { const names = Object.keys(S[key].grid); if (!names.length) return null; return names.map(nm => { const v = picks.map(p => p.p[nm]); return { name: nm, min: Math.min(...v), max: Math.max(...v), distinct: new Set(v).size }; }); })() };
  }

  // ------------------------------------------------------------- bootstrap
  function rng(seed) { let a = seed >>> 0; return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
  // stationary block bootstrap of a return series: keeps short-range dependence. Returns percentile bands for CAGR, Sharpe and max drawdown.
  function bootstrap(ret, ppy = 252, o = {}) {
    const r = ret.slice(1), n = r.length, sims = o.sims || 500, block = o.block || 10, rand = rng(o.seed || 1), cg = [], sh = [], dd = [];
    if (n < 60) return null;
    for (let s = 0; s < sims; s++) {
      const x = new Array(n); let i = Math.floor(rand() * n);
      for (let k = 0; k < n; k++) { if (k > 0 && rand() < 1 / block) i = Math.floor(rand() * n); x[k] = r[i]; i = (i + 1) % n; }
      const eq = equity(x), g = eq[n - 1], sd = std(x);
      cg.push(g > 0 ? Math.pow(g, ppy / n) - 1 : -1); sh.push(sd > 0 ? mean(x) / sd * Math.sqrt(ppy) : 0); dd.push(maxDD(eq));
    }
    const band = a => ({ p5: quantile(a, 0.05), p25: quantile(a, 0.25), p50: quantile(a, 0.5), p75: quantile(a, 0.75), p95: quantile(a, 0.95) });
    return { cagr: band(cg), sharpe: band(sh), maxDD: band(dd), pSharpePos: sh.filter(x => x > 0).length / sims, pCagrPos: cg.filter(x => x > 0).length / sims, sims, block };
  }
  // Probabilistic Sharpe vs the best Sharpe expected from `trials` random strategies (Bailey & Lopez de Prado). Higher trials → higher bar.
  function haircut(srAnn, nObs, trials, ppy = 252) {
    const sr = srAnn / Math.sqrt(ppy), v = (1 + 0.5 * sr * sr) / Math.max(nObs - 1, 1), g = 0.5772156649;
    const e = trials > 1 ? Math.sqrt(v) * ((1 - g) * DV.icdf(1 - 1 / trials) + g * DV.icdf(1 - 1 / (trials * Math.E))) : 0;
    return { benchAnn: e * Math.sqrt(ppy), psr: DV.cdf((sr - e) / Math.sqrt(v)), trials };
  }

  // ------------------------------------------------------------- comparison, ensemble, regimes
  // every strategy with default parameters; in-sample = first `split` of the history, out-of-sample = the rest (the parameters were NOT tuned on either)
  function compare(bars, o = {}) {
    const ppy = o.ppy || 252, split = o.split || 0.6, n = bars.length, cut = Math.floor(n * split), rows = [];
    for (const key of keys()) {
      const b = backtest(bars, key, null, o); if (!b.m) continue;
      rows.push({ key, label: S[key].label, params: b.params, m: b.m, isM: metrics(b.ret, ppy, b.held, 1, cut), oosM: metrics(b.ret, ppy, b.held, cut, b.usable), trades: b.trades.length, eq: b.eq, ret: b.ret, held: b.held });
    }
    return rows.sort((a, b) => (b.oosM ? b.oosM.sharpe : -9) - (a.oosM ? a.oosM.sharpe : -9));
  }
  // average the wanted positions of several strategies (equal weight by default)
  function ensemble(bars, picks, o = {}) {
    const ppy = o.ppy || 252, wants = picks.map(p => S[p.key].pos(bars, { ...S[p.key].params, ...(p.params || {}) }, ppy)), w = picks.map(p => p.w ?? 1), sw = w.reduce((s, x) => s + x, 0);
    const want = bars.map((_, i) => wants.reduce((s, a, j) => s + a[i] * w[j], 0) / sw), r = run(bars, want, o);
    return { want, held: r.held, ret: r.ret, eq: equity(r.ret), m: metrics(r.ret, ppy, r.held, 1, r.usable), trades: trades(bars, r.held, r.ret) };
  }
  // performance split by market state: trend (close vs 200-day average) and volatility terciles (21-day)
  function regimes(bars, ret, held, ppy = 252) {
    const c = bars.map(b => b.c), t = sma(c, 200), v = rollVol(c, 21), vv = v.filter(isNum), q1 = quantile(vv, 1 / 3), q2 = quantile(vv, 2 / 3);
    const groups = { 'Uptrend (above 200-day)': [], 'Downtrend (below 200-day)': [], 'Calm (lowest third of volatility)': [], 'Normal volatility': [], 'Stormy (highest third)': [] };
    for (let k = 201; k < bars.length - 1; k++) {
      (c[k - 1] > t[k - 1] ? groups['Uptrend (above 200-day)'] : groups['Downtrend (below 200-day)']).push(k);
      const vk = v[k - 1]; (vk <= q1 ? groups['Calm (lowest third of volatility)'] : vk <= q2 ? groups['Normal volatility'] : groups['Stormy (highest third)']).push(k);
    }
    return Object.entries(groups).map(([name, idx]) => { const r = idx.map(k => ret[k]), b = idx.map(k => bars[k + 1].o / bars[k].o - 1); return { name, n: idx.length, ann: mean(r) * ppy, sharpe: std(r) > 0 ? mean(r) / std(r) * Math.sqrt(ppy) : 0, bhAnn: mean(b) * ppy, expo: idx.filter(k => Math.abs(held[k]) > 0).length / Math.max(idx.length, 1) }; });
  }
  // what a strategy's last signal says right now
  const latest = (bars, key, params, ppy) => { const st = S[key], w = st.pos(bars, { ...st.params, ...(params || {}) }, ppy || 252); return { want: w[w.length - 1], prev: w[w.length - 2] }; };

  return { STRATS: S, keys, sma, ema, rsi, run, equity, maxDD, trades, metrics, backtest, gridCombos, sweep, heatmap, walkForward, bootstrap, haircut, compare, ensemble, regimes, latest, rng };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = LABE;
