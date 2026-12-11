// node --test stress.test.js — BSTR bond portfolio stress engine
const test = require('node:test'), assert = require('node:assert/strict');
const B = require('./stress_engine.js');
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} vs ${b} (tol ${tol})`);
const flat = r => () => r;

test('a par bond prices at par on a flat curve with matching yield', () => {
  const z = flat(2 * Math.log(1.02));              // 4% semiannual = 2·ln(1.02) continuous
  near(B.price({ mat: 10, cpn: 4 }, z), 100, 1e-9);
  near(B.parYield(z, 10), 0.04, 1e-12);
});

test('risk: DV01, duration and convexity of a 10y par bond', () => {
  const z = flat(2 * Math.log(1.02)), r = B.risk({ mat: 10, cpn: 4, face: 1e6 }, z);
  near(r.mv, 1e6, 1e-3); near(r.dur, 8.2, 0.2, 'duration under continuous shifts'); assert.ok(r.conv > 50 && r.conv < 90);
  near(r.dv01, r.dur * r.mv * 1e-4, 2, 'DV01 = D × MV × 1bp');
  near(r.krd.reduce((s, x) => s + x, 0), r.dv01, r.dv01 * 0.01, 'key-rate DV01s add up to DV01');
});

test('scenario: full repricing vs duration and convexity approximations', () => {
  const z = flat(0.04), pos = [{ mat: 30, cpn: 4.5, face: 1e6 }], port = B.portfolio(pos, z);
  const full = B.scenario(pos, z, [[0, 200], [30, 200]]).pnl, ap = B.approx(port, 200);
  assert.ok(full < 0); assert.ok(Math.abs(full - ap.durConv) < Math.abs(full - ap.dur), 'convexity improves the estimate');
  assert.ok(ap.dur < full, 'duration alone overstates the loss for a long bond');
});

test('krdPnl matches full repricing for a small twist', () => {
  const z = t => 0.03 + 0.002 * Math.log(1 + t), pos = [{ mat: 5, cpn: 3.5, face: 1e6 }, { mat: 20, cpn: 4, face: 5e5 }], port = B.portfolio(pos, z);
  const sh = B.KEYS.map(k => (k < 5 ? -10 : 10));
  near(B.krdPnl(port, sh), B.scenario(pos, z, B.KEYS.map((k, i) => [k, sh[i]])).pnl, 120, 'within about 1%');
});

test('changeBetween and historicalShifts read curve moves', () => {
  const mat = { tenors: [1, 2, 10, 30], dates: ['2024-01-02', '2024-01-03', '2024-01-04'], Y: [[4, 4, 4, 4], [4.1, 4.1, 4.2, 4.3], [4.2, 4.2, 4.4, 4.6]] };
  const c = B.changeBetween(mat, '2024-01-01', '2024-01-04');
  near(c.shift.find(s => s[0] === 10)[1], 40, 1e-9); assert.equal(c.from, '2024-01-02');
  const h = B.historicalShifts(mat, 1); assert.equal(h.length, 2); near(h[0].shift[B.KEYS.indexOf(30)], 30, 1e-9);
});

test('varES on a known sample', () => {
  const p = Array.from({ length: 1000 }, (_, i) => i - 500);   // −500 … 499
  const [v95] = B.varES(p, [0.95]); near(v95.var, 450, 1.5); assert.ok(v95.es > v95.var);
});

test('factor hedge neutralizes level, slope and curvature exposure', () => {
  const z = t => 0.035 + 0.004 * (1 - Math.exp(-t / 3));
  const tenors = [0.25, 1, 2, 5, 10, 30], lvl = tenors.map(() => 1 / Math.sqrt(6));
  const sl = tenors.map(t => Math.log(t) - 1), n2 = Math.hypot(...sl), slope = sl.map(x => x / n2);
  const cu = tenors.map(t => -((Math.log(t) - 1) ** 2) + 2), n3 = Math.hypot(...cu), curv = cu.map(x => x / n3);
  const pca = { tenors, loadings: [lvl, slope, curv], volBp: [6, 3, 1.5] };
  const port = B.portfolio([{ mat: 7, cpn: 4, face: 1e7 }, { mat: 25, cpn: 4.5, face: 4e6 }], z);
  const h = B.factorHedge(port, pca, z, [2, 10, 30]);
  h.after.forEach(x => near(x, 0, 1e-3, 'factor exposure after hedge'));
  assert.ok(h.inst.every(x => x.face < 0), 'long portfolio is hedged by selling bonds');
  const mc = B.factorMC(port, pca, { h: 10, n: 5000 }); assert.ok(B.varES(mc)[0].var > 0);
});
