// node --test sov.test.js — SOVR sovereign research engine
const test = require('node:test'), assert = require('node:assert/strict');
const E = require('./sov_engine.js');
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} vs ${b} (tol ${tol})`);
const months = (start, n) => Array.from({ length: n }, (_, i) => E.mStr(E.mIdx(start) + i));
const rng = seed => () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const normal = r => () => Math.sqrt(-2 * Math.log(r() || 1e-12)) * Math.cos(2 * Math.PI * r());

test('month helpers and spreads in basis points', () => {
  assert.equal(E.mStr(E.mIdx('2011-11')), '2011-11');
  assert.equal(E.mStr(E.mIdx('2011-12') + 1), '2012-01');
  const a = [['2020-01', 3], ['2020-02', 3.5], ['2020-03', 4]], b = [['2020-02', 1], ['2020-03', 1.2]];
  assert.deepEqual(E.spread(a, b), [['2020-02', 250], ['2020-03', 280.0000000000001]].map(([m, v]) => [m, E.spread(a, b).find(p => p[0] === m)[1]]));
  near(E.spread(a, b)[1][1], 280, 1e-9);
  assert.deepEqual(E.diff(a).map(p => p[0]), ['2020-02', '2020-03']);
});

test('moments, tails and Jarque–Bera on a normal sample', () => {
  const g = normal(rng(7)), x = Array.from({ length: 5000 }, () => g());
  const s = E.stats(x);
  near(s.mean, 0, 0.05); near(s.sd, 1, 0.05); near(s.skew, 0, 0.1); near(s.kurt, 0, 0.2); near(s.q95, 1.645, 0.08);
  assert.ok(s.jb < 15, 'normal sample should not reject normality strongly');
  const h = E.hill(x.map(v => Math.abs(v)), 200); assert.ok(h.alpha > 2.5, 'normal tails are thin');
  const pareto = Array.from({ length: 5000 }, (_, i) => Math.pow(1 - (i + 0.5) / 5000, -1 / 2));   // alpha = 2 quantiles
  near(E.hill(pareto, 500).alpha, 2, 0.15, 'Hill recovers the Pareto index');
});

test('AR(1) half-life, ADF and Engle–Granger', () => {
  const g = normal(rng(3)), phi = 0.9, x = [0];
  for (let i = 1; i < 600; i++) x.push(phi * x[i - 1] + g());
  const a = E.ar1(x); near(a.phi, 0.9, 0.04); near(a.halfLife, Math.log(2) / -Math.log(0.9), 2.5);
  assert.ok(E.adf(x).stationary, 'a mean-reverting AR(1) is stationary');
  const rw = [0]; for (let i = 1; i < 600; i++) rw.push(rw[i - 1] + g());
  assert.ok(!E.adf(rw).stationary, 'a random walk is not');
  const y = rw.map((v, i) => 2 + 0.5 * v + x[i] * 0.3);
  const eg = E.engleGranger(y, rw); near(eg.beta, 0.5, 0.05); assert.ok(eg.cointegrated);
});

test('cross-correlation finds the lead', () => {
  const g = normal(rng(11)), x = Array.from({ length: 400 }, () => g()), y = x.map((_, t) => (t >= 2 ? x[t - 2] : 0) + 0.3 * g());
  const cc = E.crossCorr(x, y, 4), best = cc.reduce((b, p) => (p[1] > b[1] ? p : b));
  assert.equal(best[0], 2, 'x leads y by two months');
});

test('Markov switching separates a calm and a volatile regime', () => {
  const g = normal(rng(5)), y = [], truth = [];
  for (let i = 0; i < 400; i++) { const st = (i >= 150 && i < 200) || (i >= 300 && i < 330) ? 1 : 0; truth.push(st); y.push(st ? 4 * g() + 1 : 0.5 * g()); }
  const m = E.markov2(y);
  assert.ok(m.sigma[1] > m.sigma[0] * 4, 'state 1 is the volatile one');
  near(m.sigma[0], 0.5, 0.12); near(m.sigma[1], 4, 1);
  const hits = m.smoothed.filter((p, i) => (p > 0.5 ? 1 : 0) === truth[i]).length / y.length;
  assert.ok(hits > 0.9, `classification accuracy ${hits}`);
  assert.ok(m.dur[0] > m.dur[1], 'calm lasts longer');
  assert.equal(m.filtered.length, y.length);
  near(m.ergodic, 80 / 400, 0.07, 'long-run share of time in stress');
});

test('widening episodes are found with peak, size and half-retracement', () => {
  const ms = months('2009-01', 60), v = ms.map((_, i) => (i < 10 ? 100 : i < 30 ? 100 + (i - 10) * 20 : i < 40 ? 500 - (i - 30) * 30 : 200));
  const ep = E.episodes(ms.map((m, i) => [m, v[i]]), 150);
  assert.equal(ep.length, 1); assert.equal(ep[0].peak, ms[30]); near(ep[0].rise, 400, 1e-9); assert.equal(ep[0].months, 20);
  assert.equal(ep[0].halfBack, 7, 'half of the rise is given back seven months after the peak');
});

test('event windows measure from the month before', () => {
  const ms = months('2011-01', 24), s = ms.map((m, i) => [m, 100 + i * 10]);
  const w = E.window(s, '2011-07', 3, 6);
  assert.equal(w.base, 150); assert.deepEqual(w.path[0], [-3, -20]); assert.deepEqual(w.peak, [6, 70]);
});

test('analogs find the planted pattern and exclude the recent past of the same series', () => {
  const ms = months('1990-01', 300), g = normal(rng(9)), base = ms.map(() => g() * 5);
  const shape = [0, 20, 60, 120, 200, 260];
  shape.forEach((v, i) => { base[100 + i] += v; });
  const target = shape.map(v => v + 0.5);
  const res = E.analogs(target, { IT: ms.map((m, i) => [m, base[i]]) }, { horizon: 6, k: 3 });
  assert.equal(res.top[0].end, ms[105]); assert.ok(res.top[0].d < 10);
  assert.equal(res.fan.length, 6);
  const self = E.analogs(target, { IT: ms.map((m, i) => [m, base[i]]) }, { selfKey: 'IT', endMonth: ms[110], gap: 24 });
  assert.ok(self.top.every(t => E.mIdx(t.end) <= E.mIdx(ms[110]) - 24));
});

test('par bond risk and short carry breakeven', () => {
  const r = E.parRisk(4, 10); near(r.modDur, 8.18, 0.05); assert.ok(r.conv > 70 && r.conv < 85);
  const c = E.shortCarry({ y: 4, repo: 3, rollBp: 0 }); near(c.carry, -1, 1e-12); near(c.breakevenBp, 100 / r.modDur, 1e-9);
  // a short gains when yields rise, convexity trims the gain
  const up = E.shortPnl(r.modDur, r.conv, 100, 0, 1), dn = E.shortPnl(r.modDur, r.conv, -100, 0, 1);
  assert.ok(up > 0 && dn < 0 && Math.abs(dn) > up, 'convexity works against the short');
  const sc = E.spreadCarry({ yX: 6, yB: 2 }); near(sc.carry, -4, 1e-12); assert.ok(sc.hedge < 1);
});

test('backtest: a short that is always on loses carry when spreads are flat and wins when they widen', () => {
  const ms = months('2000-01', 120);
  const flatX = ms.map(m => [m, 5]), bund = ms.map(m => [m, 3]);
  const bt = E.backtest(flatX, bund, { rule: 'always', costBp: 0 });
  near(bt.stats.ann, -2, 0.05, 'pays the 200bp spread'); assert.equal(bt.stats.exposure, 1);
  const widen = ms.map((m, i) => [m, 5 + (i > 60 ? (i - 60) * 0.1 : 0)]);
  const bt2 = E.backtest(widen, bund, { rule: 'always', costBp: 0 });
  assert.ok(bt2.stats.total > bt.stats.total + 10, 'spread widening of 5.9pp pays the short');
  const bt3 = E.backtest(widen, bund, { rule: 'mom', thr: 0.2, costBp: 0 });
  assert.ok(bt3.stats.exposure < 1 && bt3.stats.total > 0 && bt3.trades.length >= 1);
  const out = E.backtest(widen, null, { mode: 'outright', rule: 'always', term: 1, costBp: 0 });
  assert.ok(out.stats.total > 0);
});

test('quadrants and vulnerability score', () => {
  const core = [['2020-01', 1], ['2020-02', 0.8], ['2020-03', 1.0]], peri = [['2020-01', 2], ['2020-02', 2.5], ['2020-03', 2.9]];
  const q = E.quadrants(core, peri); assert.equal(q[0].k, 'ff'); assert.equal(q[1].k, 'ru');
  const lo = E.vulnerability({ debt: 40, deficit: 1, ca: 3 }, { ccy: 'reserve', backstop: 'own CB' }), hi = E.vulnerability({ debt: 180, deficit: -10, ca: -8, spread: 600 }, { ccy: 'euro', backstop: 'none' });
  assert.ok(lo.score < 10 && hi.score > 85);
});
