// node --test curve.test.js — CRVM curve factors & short-rate models
const test = require('node:test'), assert = require('node:assert/strict');
const C = require('./curve_engine.js');
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} vs ${b} (tol ${tol})`);

let seed = 42; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const gauss = () => Math.sqrt(-2 * Math.log(rnd() || 1e-12)) * Math.cos(2 * Math.PI * rnd());

test('eigSym diagonalizes a symmetric matrix', () => {
  const A = [[4, 1, 0], [1, 3, 1], [0, 1, 2]], { values, vectors } = C.eigSym(A);
  vectors.forEach((v, k) => { const Av = A.map(r => r.reduce((s, x, j) => s + x * v[j], 0)); Av.forEach((x, i) => near(x, values[k] * v[i], 1e-9)); });
  assert.ok(values[0] >= values[1] && values[1] >= values[2]);
  near(values.reduce((s, x) => s + x, 0), 9, 1e-9, 'trace');
});

test('PCA recovers level, slope and curvature from a synthetic 3-factor curve', () => {
  const tenors = [0.25, 1, 2, 5, 10, 30], lvl = tenors.map(() => 1), slp = tenors.map(t => Math.log(t / 2.7)), cur = tenors.map(t => -((Math.log(t) - Math.log(2.7)) ** 2) + 2);
  const dates = [], rows = []; let L = 4, S = 0, K = 0;
  for (let i = 0; i < 1500; i++) {
    L += 0.06 * gauss(); S += 0.03 * gauss(); K += 0.01 * gauss();
    dates.push('d' + i); rows.push(tenors.map((_, j) => L * lvl[j] + S * slp[j] * 0.3 + K * cur[j] * 0.3 + 0.0005 * gauss()));
  }
  const p = C.pca(C.matrix({ tenors, dates, rows }));
  assert.ok(p.share[0] > 0.85, 'level dominates'); assert.ok(p.share[0] + p.share[1] + p.share[2] > 0.99);
  assert.ok(p.loadings[0].every(x => x > 0), 'level loads positively everywhere');
  assert.ok(p.loadings[1][5] > p.loadings[1][0], 'slope rises with maturity');
  const rc = C.richCheap(p); assert.equal(rc.length, 6); rc.forEach(r => assert.ok(Math.abs(r.resid) < 2, 'small residuals'));
  const sh = C.pcaShock(p, 0, 2, 21); assert.ok(sh.every(s => s.bp > 0));
});

test('matrix drops dates with a missing tenor', () => {
  const m = C.matrix({ tenors: [1, 2], dates: ['a', 'b', 'c'], rows: [[1, 2], [null, 2], [1.1, 2.1]] });
  assert.deepEqual(m.dates, ['a', 'c']);
});

test('bootstrap: a flat par curve gives a flat zero curve', () => {
  const par = [[0.25, 4], [0.5, 4], [1, 4], [2, 4], [5, 4], [10, 4], [30, 4]];
  const b = C.bootstrap(par);
  // 4% semiannual par ≈ 2·ln(1.02) continuously compounded beyond 1y
  near(b.zero(10), 2 * Math.log(1.02), 2e-4); near(b.zero(30), 2 * Math.log(1.02), 2e-4);
  // the 5-year par bond prices at par off the bootstrapped discount factors
  let pv = 0; for (let k = 1; k <= 10; k++) pv += 2 * b.df(k / 2); pv += 100 * b.df(5);
  near(pv, 100, 1e-6);
});

test('Vasicek fit recovers simulated parameters; closed form matches Monte Carlo', () => {
  const m0 = { kappa: 0.5, theta: 0.04, sigma: 0.01 }, dt = 1 / 252; let r = 0.03; const s = [r];
  for (let i = 0; i < 252 * 40; i++) { const e = Math.exp(-m0.kappa * dt); r = m0.theta + (r - m0.theta) * e + m0.sigma * Math.sqrt((1 - e * e) / (2 * m0.kappa)) * gauss(); s.push(r); }
  const f = C.fitVasicek(s, dt);
  near(f.theta, 0.04, 0.006, 'theta'); near(f.sigma, 0.01, 0.0005, 'sigma'); near(f.kappa, 0.5, 0.25, 'kappa');
  const m = { ...m0, r0: 0.03 }, sim = C.simulate('vasicek', m, { T: 5, dt: 1 / 52, n: 6000, seed: 3 });
  near(sim.dfMean, C.vasicekP(m, 0.03, 5), 0.003, 'E[exp(−∫r)] = P(0,5)');
});

test('CIR fit and closed-form price agree with Monte Carlo', () => {
  const m0 = { kappa: 0.8, theta: 0.04, sigma: 0.06 }, dt = 1 / 252; let r = 0.04; const s = [r];
  for (let i = 0; i < 252 * 40; i++) { const rp = Math.max(r, 0); r = r + m0.kappa * (m0.theta - rp) * dt + m0.sigma * Math.sqrt(rp * dt) * gauss(); s.push(r); }
  const f = C.fitCIR(s, dt);
  near(f.theta, 0.04, 0.006, 'theta'); near(f.sigma, 0.06, 0.004, 'sigma'); assert.ok(f.feller);
  const m = { ...m0, r0: 0.035 }, sim = C.simulate('cir', m, { T: 3, dt: 1 / 104, n: 6000, seed: 5 });
  near(sim.dfMean, C.cirP(m, 0.035, 3), 0.003, 'E[exp(−∫r)] = P(0,3)');
  assert.equal(sim.pNeg, 0);
});

test('Hull–White reprices today\'s curve and keeps forward bond prices consistent', () => {
  const par = [[0.25, 4.3], [0.5, 4.2], [1, 4.0], [2, 3.8], [5, 3.9], [10, 4.2], [30, 4.6]];
  const curve = C.bootstrap(par), m = { a: 0.1, sigma: 0.01 };
  const sim = C.simulate('hw', m, { T: 2, dt: 1 / 104, n: 8000, seed: 9, tenors: [2, 10], curve });
  near(sim.dfMean, curve.df(2), 0.002, 'MC discount factor matches the market curve');
  // E[P(T,T+τ) · D(0,T)] = P(0,T+τ) holds under the model; check the yield distribution is centred near the forward
  const fwd2 = (curve.zero(4) * 4 - curve.zero(2) * 2) / 2;
  near(sim.yields[0].mean, fwd2, 0.004, '2y yield in 2y ≈ forward (plus small convexity)');
});

test('model curves are increasing toward theta for Vasicek when r0 < theta', () => {
  const c = C.modelCurve('vasicek', { kappa: 0.3, theta: 0.05, sigma: 0.005, r0: 0.02 }, [1, 5, 10]);
  assert.ok(c[0][1] < c[1][1] && c[1][1] < c[2][1]);
});
