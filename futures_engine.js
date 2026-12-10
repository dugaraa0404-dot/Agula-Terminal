/* ============================================================================
   Agula Terminal — FUTURES engine: term-structure analytics, a carry + trend scan across markets,
   seasonality and CFTC positioning. Plain functions: no DOM, no network; also loads in Node for tests.
   Carry and trend are the two best-documented sources of return in futures (Koijen, Moskowitz, Pedersen &
   Vrugt 2018 on carry; Moskowitz, Ooi & Pedersen 2012 on time-series momentum). Documented does not mean
   guaranteed: both have long losing spells, and everything here describes the past.
   ========================================================================== */
'use strict';

const FUTE = (() => {
  const isNum = x => typeof x === 'number' && isFinite(x);
  const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN;
  const std = a => { if (a.length < 2) return NaN; const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };
  const median = a => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y), k = (s.length - 1) / 2; return (s[Math.floor(k)] + s[Math.ceil(k)]) / 2; };
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const DAY = 864e5, dayKey = t => Math.floor(t / DAY);

  // contract size in dollars per 1.0 of the quoted price (grains are quoted in cents, so ÷100)
  const MULT = { CL: 1000, BZ: 1000, NG: 10000, RB: 42000, HO: 42000, GC: 100, SI: 5000, HG: 25000, PL: 50, ZC: 50, ZW: 50, ZS: 50, ES: 50, NQ: 20, ZN: 1000, ZT: 2000, ZF: 1000, ZB: 1000, UB: 1000, ZQ: 4167, '6E': 125000, BTC: 5, ETH: 50 };
  const SECTOR = { CL: 'Energy', BZ: 'Energy', NG: 'Energy', RB: 'Energy', HO: 'Energy', GC: 'Metals', SI: 'Metals', HG: 'Metals', PL: 'Metals', ZC: 'Grains', ZW: 'Grains', ZS: 'Grains', ES: 'Equity index', NQ: 'Equity index', ZN: 'Rates', ZT: 'Rates', ZF: 'Rates', ZB: 'Rates', UB: 'Rates', ZQ: 'Rates', '6E': 'FX', BTC: 'Crypto', ETH: 'Crypto' };
  const contractValue = (root, price) => isNum(price) && MULT[root] ? price * MULT[root] : null;

  // ------------------------------------------------------------- term structure
  const rollYield = (F1, F2, months) => isNum(F1) && isNum(F2) && F1 > 0 && F2 > 0 && months > 0 ? Math.log(F1 / F2) * 12 / months : null;   // + = backwardation
  // one row per contract: change vs the front and vs the previous contract, roll yield and implied convenience yield between neighbours
  function curveTable(cs, rf = 0.04, storage = 0) {
    return cs.map((c, i) => {
      const p = cs[i - 1], m = p ? c.mi - p.mi : null, roll = p ? rollYield(p.price, c.price, m) : null, carry = roll == null ? null : -roll;
      return { ...c, vsFront: i ? c.price / cs[0].price - 1 : null, vsPrev: p ? c.price / p.price - 1 : null, roll, cy: carry == null ? null : rf + storage - carry, monthsOut: c.mi - cs[0].mi };
    });
  }
  // one-number summary: annualised roll yield from the front to the contract about 12 months out (or the furthest one)
  function curveSummary(cs) {
    if (!cs || cs.length < 2) return null;
    const f = cs[0], t = cs.reduce((b, c) => Math.abs(c.mi - f.mi - 12) < Math.abs(b.mi - f.mi - 12) ? c : b, cs[1]);
    const ups = cs.slice(1).filter((c, i) => c.price > cs[i].price).length, n = cs.length - 1;
    const shape = ups === n ? 'contango' : ups === 0 ? 'backwardation' : ups > n / 2 ? 'mostly contango' : ups < n / 2 ? 'mostly backwardation' : 'mixed';
    // a kink: the front spread points one way and the rest of the curve the other (tight now, loose later or the reverse)
    const frontUp = cs[1].price > cs[0].price, restUp = cs.length > 3 ? cs[cs.length - 1].price > cs[1].price : frontUp;
    return { shape, front: f, ref: t, months: t.mi - f.mi, roll12: rollYield(f.price, t.price, t.mi - f.mi), frontSpread: cs[1].price - cs[0].price, frontSpreadPct: cs[1].price / cs[0].price - 1, kink: frontUp !== restUp };
  }
  // the curve as it was `back` trading days ago, from each contract's own history (matched by date, not by position)
  function snapshot(cs, back) {
    const ref = cs.find(c => c.hist && c.hist.length > back); if (!ref) return null;
    const target = ref.hist[ref.hist.length - 1 - back][0], key = dayKey(target);
    const prices = cs.map(c => { if (!c.hist) return null; let best = null; for (const [t, v] of c.hist) { if (dayKey(t) <= key) best = v; else break; } return isNum(best) && c.hist[0][0] <= target ? best : null; });
    return { t: target, prices };
  }
  // calendar spread between two contracts, by date: [t, near − far, (near / far − 1)]
  function spreadSeries(a, b) {
    if (!a || !b || !a.hist || !b.hist) return [];
    const m = new Map(b.hist.map(([t, v]) => [dayKey(t), v]));
    return a.hist.filter(([t]) => m.has(dayKey(t))).map(([t, v]) => { const w = m.get(dayKey(t)); return [t, v - w, v / w - 1]; });
  }
  function zLast(series) { const v = series.map(x => x[1]); if (v.length < 10) return null; const s = std(v); return s > 0 ? (v[v.length - 1] - mean(v)) / s : null; }

  // ------------------------------------------------------------- trend and volatility on a continuous series [[t, close]]
  function trend(cont) {
    const c = (cont || []).map(x => x[1]).filter(x => isNum(x) && x > 0), n = c.length; if (n < 30) return null;
    const ret = (a, b) => n > a ? c[n - 1 - b] / c[n - 1 - a] - 1 : null;
    const lr = []; for (let i = Math.max(1, n - 63); i < n; i++) lr.push(Math.log(c[i] / c[i - 1]));
    const lrAll = []; for (let i = 1; i < n; i++) lrAll.push(Math.log(c[i] / c[i - 1]));
    const hi = Math.max(...c), sma = k => n >= k ? mean(c.slice(-k)) : null, s200 = sma(200), s50 = sma(50);
    // a roll can show up as a one-day jump in a continuous contract; flag days above 6 standard deviations
    const sd = std(lrAll), gaps = lrAll.filter(x => sd > 0 && Math.abs(x) > 6 * sd).length;
    return { last: c[n - 1], r1m: ret(21, 0), r3m: ret(63, 0), r6m: ret(126, 0), r12_1: n > 240 ? c[n - 22] / c[0] - 1 : ret(Math.min(n - 1, 126), 21), full12: n > 240, vol: std(lr) * Math.sqrt(252), volLong: sd * Math.sqrt(252), dd: c[n - 1] / hi - 1, above200: s200 ? c[n - 1] > s200 : null, above50: s50 ? c[n - 1] > s50 : null, gaps };
  }

  // ------------------------------------------------------------- carry + trend scan
  // markets: [{root, name, front:{price}, next:{price}, months, cont:[[t,c]]}]. Returns rows with signals and a risk-balanced weight.
  // weight = average of the two signs × (target vol / √N) ÷ the market's own volatility: each market gets an equal share of risk,
  // ignoring correlations (energy contracts move together, so the real portfolio is riskier than the target).
  function scan(markets, { targetVol = 0.10, capital = 1e6 } = {}) {
    const rows = markets.map(m => {
      const tr = trend(m.cont), carry = m.front && m.next ? rollYield(m.front.price, m.next.price, m.months) : null;
      return { root: m.root, name: m.name, sector: SECTOR[m.root] || '', front: m.front, next: m.next, months: m.months, carry, trend: tr, mom: tr ? tr.r12_1 : null, vol: tr ? tr.vol : null };
    });
    const zs = key => { const v = rows.map(r => r[key]).filter(isNum), m = mean(v), s = std(v); rows.forEach(r => { r['z_' + key] = isNum(r[key]) && s > 0 ? clamp((r[key] - m) / s, -2.5, 2.5) : null; }); };
    zs('carry'); zs('mom');
    const live = rows.filter(r => isNum(r.vol) && r.vol > 0).length || 1;
    rows.forEach(r => {
      const zc = r.z_carry, zm = r.z_mom, parts = [zc, zm].filter(isNum);
      r.score = parts.length ? parts.reduce((s, x) => s + x, 0) / parts.length : null;
      const sc = isNum(r.carry) ? Math.sign(r.carry) : 0, sm = isNum(r.mom) ? Math.sign(r.mom) : 0, n = (isNum(r.carry) ? 1 : 0) + (isNum(r.mom) ? 1 : 0);
      r.signal = n ? (sc + sm) / n : 0;       // +1 both long, −1 both short, 0 disagree or no data
      r.agree = n === 2 && sc === sm && sc !== 0;
      r.weight = isNum(r.vol) && r.vol > 0 ? r.signal * (targetVol / Math.sqrt(live)) / r.vol : null;
      const cv = r.front ? contractValue(r.root, r.front.price) : (r.trend ? contractValue(r.root, r.trend.last) : null);
      r.contractValue = cv; r.contracts = isNum(r.weight) && cv ? r.weight * capital / cv : null;
    });
    rows.sort((a, b) => (isNum(b.score) ? b.score : -9) - (isNum(a.score) ? a.score : -9));
    const gross = rows.reduce((s, r) => s + (isNum(r.weight) ? Math.abs(r.weight) : 0), 0), net = rows.reduce((s, r) => s + (isNum(r.weight) ? r.weight : 0), 0);
    return { rows, gross, net, targetVol, live };
  }

  // ------------------------------------------------------------- seasonality from monthly bars [{t, c}]
  // the last bar is usually the month in progress: it is shown as month-to-date and kept out of the statistics
  function seasonality(bars, now = Date.now()) {
    const b = (bars || []).filter(x => isNum(x.c) && x.c > 0); if (b.length < 25) return null;
    const curKey = new Date(now).getUTCFullYear() * 12 + new Date(now).getUTCMonth();
    const rets = [];
    for (let i = 1; i < b.length; i++) { const d = new Date(b[i].t); rets.push({ y: d.getUTCFullYear(), m: d.getUTCMonth(), r: b[i].c / b[i - 1].c - 1, key: d.getUTCFullYear() * 12 + d.getUTCMonth() }); }
    const done = rets.filter(x => x.key < curKey), mtd = rets.find(x => x.key === curKey) || null;
    const months = Array.from({ length: 12 }, (_, m) => {
      const v = done.filter(x => x.m === m).map(x => x.r), s = std(v);
      return { m, n: v.length, mean: v.length ? mean(v) : null, median: v.length ? median(v) : null, hit: v.length ? v.filter(x => x > 0).length / v.length : null, t: v.length > 2 && s > 0 ? mean(v) / (s / Math.sqrt(v.length)) : null, best: v.length ? Math.max(...v) : null, worst: v.length ? Math.min(...v) : null };
    });
    const years = [...new Set(done.map(x => x.y))].sort((a, c) => a - c), grid = years.map(y => Array.from({ length: 12 }, (_, m) => { const f = done.find(x => x.y === y && x.m === m); return f ? f.r : null; }));
    const all = done.map(x => x.r), allMean = mean(all);
    return { months, years, grid, mtd, n: done.length, allMean, allHit: all.filter(x => x > 0).length / all.length, from: years[0], to: years[years.length - 1] };
  }

  // ------------------------------------------------------------- CFTC positioning
  // rows: [{date, oi, ncLong, ncShort, cLong, cShort, nrLong, nrShort}] oldest first. lookback in weeks (156 = 3 years).
  // COT index = where the latest net position sits between the lowest and highest of the lookback (0..100).
  function cot(rows, lookback = 156) {
    const r = (rows || []).filter(x => isNum(x.oi) && x.oi > 0).map(x => ({ ...x, spec: x.ncLong - x.ncShort, comm: isNum(x.cLong) && isNum(x.cShort) ? x.cLong - x.cShort : null, small: isNum(x.nrLong) && isNum(x.nrShort) ? x.nrLong - x.nrShort : null }));
    if (r.length < 8) return null;
    r.forEach(x => { x.specPct = x.spec / x.oi; x.commPct = isNum(x.comm) ? x.comm / x.oi : null; });
    const w = r.slice(-lookback), last = r[r.length - 1], prev = r[r.length - 2];
    const idx = (key) => { const v = w.map(x => x[key]).filter(isNum), lo = Math.min(...v), hi = Math.max(...v); return hi > lo && isNum(last[key]) ? (last[key] - lo) / (hi - lo) * 100 : null; };
    const z = (key) => { const v = w.map(x => x[key]).filter(isNum), s = std(v); return s > 0 && isNum(last[key]) ? (last[key] - mean(v)) / s : null; };
    const oiChg = r.length > 4 ? last.oi / r[r.length - 5].oi - 1 : null;
    const specIdx = idx('specPct'), commIdx = idx('commPct');
    const reading = specIdx == null ? 'n/a' : specIdx >= 90 ? 'speculators near their most long of the lookback' : specIdx <= 10 ? 'speculators near their most short of the lookback' : specIdx >= 70 ? 'speculators leaning long' : specIdx <= 30 ? 'speculators leaning short' : 'speculator positioning in its normal range';
    return { rows: r, last, prev, weeks: w.length, specIdx, commIdx, specZ: z('specPct'), commZ: z('commPct'), specChg: last.spec - prev.spec, commChg: isNum(last.comm) && isNum(prev.comm) ? last.comm - prev.comm : null, oiChg4w: oiChg, reading, extreme: specIdx != null && (specIdx >= 90 || specIdx <= 10) };
  }

  return { MULT, SECTOR, contractValue, rollYield, curveTable, curveSummary, snapshot, spreadSeries, zLast, trend, scan, seasonality, cot, mean, std, median };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = FUTE;
