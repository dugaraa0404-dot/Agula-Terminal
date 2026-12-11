// node --test rates.test.js — Fed odds, Treasury futures basis, rate models, bond alerts
const test = require('node:test'), assert = require('node:assert/strict');
const R = require('./rates_engine.js');
const D = s => new Date(s + 'T00:00:00Z'), mi = (y, m) => y * 12 + m - 1;

test('normal cdf / inverse', () => {
  assert.ok(Math.abs(R.normCdf(0) - 0.5) < 1e-7);
  assert.ok(Math.abs(R.normCdf(1.96) - 0.975) < 1e-4);
  [0.01, 0.2, 0.5, 0.9, 0.999].forEach(p => assert.ok(Math.abs(R.normCdf(R.normInv(p)) - p) < 1e-6));
});

test('fed odds: a fully priced cut, a half-priced cut and no change', () => {
  const decisions = ['2026-12-09', '2027-01-27', '2027-03-17', '2027-04-28'];
  const effr = 3.63, target = { lo: 3.5, hi: 3.75 };
  // Jan meeting late in month: Feb contract shows the post-meeting rate. 25bp cut fully priced in Feb.
  // March meeting (17th of 31): half a cut priced → average for March blends.
  const febRate = effr - 0.25, marPost = febRate - 0.125, marAvg = febRate * 17 / 31 + marPost * 14 / 31;
  const contracts = [[mi(2027, 1), 100 - (effr * 27 + febRate * 4) / 31], [mi(2027, 2), 100 - febRate], [mi(2027, 3), 100 - marAvg], [mi(2027, 4), 100 - marPost], [mi(2027, 5), 100 - marPost]]
    .map(([m, p]) => ({ mi: m, price: p }));
  const rows = R.fedOdds({ contracts, decisions, effr, target, today: D('2026-12-10') });
  assert.equal(rows.length, 3);
  assert.equal(rows[0].date, '2027-01-27');
  assert.ok(Math.abs(rows[0].pCut - 1) < 1e-6 && Math.abs(rows[0].chgBp + 25) < 1e-6);
  assert.ok(Math.abs(rows[1].pCut - 0.5) < 1e-6, 'half a cut priced in March');
  assert.ok(Math.abs(rows[2].pHold - 1) < 1e-6, 'nothing more priced for April');
  // cumulative distribution after March: 3.25 (50%) or 3.00 (50%) lower bound
  const b = rows[1].bins; assert.equal(b.length, 2); assert.ok(Math.abs(b[0].p - 0.5) < 1e-6 && b[0].lo === 3.0 && b[1].lo === 3.25);
  assert.ok(Math.abs(rows[2].cumBp + 37.5) < 1e-6);
});

test('fed odds: hikes and missing contracts', () => {
  const rows = R.fedOdds({ contracts: [{ mi: mi(2027, 2), price: 100 - 3.73 }], decisions: ['2027-01-27'], effr: 3.63, target: { lo: 3.5, hi: 3.75 }, today: D('2026-12-10') });
  assert.equal(rows.length, 0, 'no Jan contract → meeting skipped');
  const r2 = R.fedOdds({ contracts: [{ mi: mi(2027, 1), price: 100 - 3.63 }, { mi: mi(2027, 2), price: 100 - 3.73 }], decisions: ['2027-01-27'], effr: 3.63, target: { lo: 3.5, hi: 3.75 }, today: D('2026-12-10') });
  assert.ok(Math.abs(r2[0].pHike - 0.4) < 1e-6);
});

test('conversion factor: 6% coupon ≈ 1, lower coupons < 1, longer bonds lower', () => {
  const dl = D('2027-03-01');
  assert.equal(R.convFactor(0.06, D('2034-03-15'), dl, 'ZN'), 1);
  const a = R.convFactor(0.04, D('2033-11-15'), dl, 'ZN'), b = R.convFactor(0.04, D('2034-11-15'), dl, 'ZN');
  assert.ok(a < 1 && b < a);
  assert.ok(R.convFactor(0.07, D('2034-11-15'), dl, 'ZN') > 1);
  // 2-year uses whole months
  const t = R.convFactor(0.035, D('2028-12-31'), dl, 'ZT'); assert.ok(t > 0.95 && t < 0.97);
});

test('bond pricing round trip and accrued interest', () => {
  const s = D('2026-12-11'), m = D('2034-02-15');
  const p = R.priceAt(0.04, m, s, 0.042); assert.ok(p < 100 && p > 97);
  assert.ok(Math.abs(R.yieldOf(0.04, m, s, p) - 0.042) < 1e-8);
  const ai = R.accrued(0.04, m, s); assert.ok(ai > 1.2 && ai < 1.4, 'about 4 months of a 2% half coupon');
  assert.equal(R.couponsBetween(0.04, m, s, D('2027-03-31')), 2);
});

test('basis table: CTD has the highest implied repo; net basis ≈ 0 at fair futures price', () => {
  const settle = D('2026-12-11'), delivFirst = D('2027-03-01'), yieldAt = t => 0.035 + 0.002 * t;
  const bonds = R.modelBasket('ZN', delivFirst, settle, yieldAt);
  assert.ok(bonds.length >= 4);
  bonds.forEach(b => { const T = (b.mat - delivFirst) / 864e5 / 365.25; assert.ok(T >= 6.5 && T <= 8); });
  const repo = 0.036, tmp = R.basisTable({ root: 'ZN', bonds, F: 110, repo, settle, delivFirst });
  // price the futures so the first bond has zero net basis, then that bond's implied repo ≈ repo
  const c = tmp.rows[0], F = (c.price - c.carry) / c.cf;
  const t = R.basisTable({ root: 'ZN', bonds, F, repo, settle, delivFirst });
  assert.ok(t.rows.every((r, i) => i === 0 || r.irr <= t.rows[i - 1].irr));
  const same = t.rows.find(r => r.mat.getTime() === c.mat.getTime());
  assert.ok(Math.abs(same.net) < 1e-9 && Math.abs(same.irr - repo) < 2e-3);
  assert.ok(t.futDv01 > 0 && isFinite(t.futYield));
});

test('models: cone, Vasicek, recession probit, Diebold–Li, return odds, implied PD', () => {
  const cone = R.yieldCone(4, 100, 0, [12]);
  assert.ok(Math.abs(cone[0].q[2] - 4) < 1e-9 && Math.abs(cone[0].q[4] - (4 + 1.645)) < 1e-3);
  assert.ok(Math.abs(cone[0].pAbove(4) - 0.5) < 1e-7);
  // simulate an OU process and recover its mean reversion roughly
  let s = 11, r = 0.02; const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; }, g = () => Math.sqrt(-2 * Math.log(rnd() || 1e-9)) * Math.cos(2 * Math.PI * rnd());
  const ser = []; const t0 = Date.UTC(2016, 0, 1);
  for (let i = 0; i < 3650; i++) { r += 0.5 * (0.04 - r) / 365 + 0.01 * Math.sqrt(1 / 365) * g(); ser.push([t0 + i * 864e5, r * 100]); }
  const f = R.vasicekFit(ser, 7, 10); assert.ok(f && f.b > 0.025 && f.b < 0.055 && f.sigma > 0.006 && f.sigma < 0.014);
  const path = R.vasicekPath(f, 0.02, [0, 1, 100]); assert.ok(Math.abs(path[0].mean - 0.02) < 1e-12 && Math.abs(path[2].mean - f.b) < 1e-6);
  const vc = R.vasicekCurve(f, 0.03, [0.25, 10]); assert.ok(vc.every(p => isFinite(p[1])));
  assert.ok(Math.abs(R.recessionProb(0) - R.normCdf(-0.5333)) < 1e-12);
  assert.ok(R.recessionProb(-1) > R.recessionProb(1));
  const mk = (lvl) => Array.from({ length: 2000 }, (_, i) => [t0 + i * 2 * 864e5, lvl + Math.sin(i / 100)]);
  const dl = R.dieboldLi({ 0.25: mk(3), 2: mk(3.3), 10: mk(4), 30: mk(4.4) }, 12);
  assert.ok(dl && dl.months >= 36 && isFinite(dl.fc(10)) && Math.abs(dl.now(10) - (4 + Math.sin(1999 / 100))) < 0.3);
  const ro = R.returnOdds([{ t: 10, total: 0.04, D: 8 }], () => 100);
  assert.ok(Math.abs(ro[0].pLoss - R.normCdf(-0.5)) < 1e-9);
  assert.ok(Math.abs(R.impliedPD(0.03) - 0.05) < 1e-12);
  assert.ok(R.realizedVolBp(Array.from({ length: 300 }, (_, i) => [t0 + i * 864e5, 4 + (i % 2) * 0.05])) > 50);
});

test('alerts fire once on the edge', () => {
  let a = [{ id: 1, key: 'T10Y3M', kind: 'level', op: '<', value: 0 }, { id: 2, key: 'HY', kind: 'pct', op: '>', value: 90 }];
  let r = R.evalAlerts(a, { T10Y3M: { last: 0.1, pct: 50 }, HY: { last: 5, pct: 95 } });
  assert.deepEqual(r.fired.map(x => x.id), [2]);
  r = R.evalAlerts(r.alerts, { T10Y3M: { last: -0.05, pct: 10 }, HY: { last: 5, pct: 96 } });
  assert.deepEqual(r.fired.map(x => x.id), [1], 'HY does not fire again while still true');
  r = R.evalAlerts(r.alerts, { T10Y3M: { last: 0.2 }, HY: { pct: 50 } });
  r = R.evalAlerts(r.alerts, { T10Y3M: { last: -0.2 }, HY: { pct: 50 } });
  assert.deepEqual(r.fired.map(x => x.id), [1], 're-arms after turning false');
});

test('fed odds skips a late-month meeting with no next-month contract', () => {
  const rows = R.fedOdds({ contracts: [{ mi: mi(2028, 1), price: 96.5 }], decisions: ['2028-01-26'], effr: 3.5, target: { lo: 3.25, hi: 3.5 }, today: D('2027-12-01') });
  assert.equal(rows.length, 0);
});
