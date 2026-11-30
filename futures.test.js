// node --test tests/futures.test.js — term structure, scan, seasonality, COT
const test = require('node:test'), assert = require('node:assert/strict');
const F = require('../futures_engine.js');
const D = 864e5, t0 = Date.UTC(2026, 8, 1);
const hist = (base, n, drift = 0) => Array.from({ length: n }, (_, i) => [t0 + i * D, base * (1 + drift * i)]);

test('curve table: roll yield sign and convenience yield', () => {
  const cs = [{ mi: 0, price: 80 }, { mi: 1, price: 79 }, { mi: 2, price: 78.5 }];
  const t = F.curveTable(cs, 0.04, 0.03);
  assert.equal(t[0].roll, null); assert.ok(t[1].roll > 0, 'backwardation earns roll'); assert.ok(Math.abs(t[1].roll - Math.log(80 / 79) * 12) < 1e-12);
  assert.ok(Math.abs(t[1].cy - (0.04 + 0.03 + t[1].roll)) < 1e-12);
  const s = F.curveSummary(cs); assert.equal(s.shape, 'backwardation'); assert.ok(s.roll12 > 0);
  assert.equal(F.curveSummary([{ mi: 0, price: 10 }, { mi: 1, price: 11 }, { mi: 2, price: 12 }]).shape, 'contango');
});
test('snapshot matches by date and spreads join by date', () => {
  const a = { mi: 0, price: 0, hist: hist(100, 30, 0.01) }, b = { mi: 1, price: 0, hist: hist(90, 30, 0.01).filter((_, i) => i !== 25) };
  const s = F.snapshot([a, b], 5); assert.equal(s.t, a.hist[24][0]); assert.equal(s.prices[0], a.hist[24][1]); assert.equal(s.prices[1], b.hist.find(x => x[0] === a.hist[24][0])[1]);
  const s2 = F.snapshot([a, b], 4); assert.equal(s2.prices[1], b.hist.find(x => x[0] === a.hist[24][0])[1], 'missing day falls back to the last earlier close');
  const sp = F.spreadSeries(a, b); assert.equal(sp.length, 29); assert.ok(Math.abs(sp[0][1] - 10) < 1e-9);
});
test('trend: momentum, volatility and roll-gap flag', () => {
  let c = 100; const up = Array.from({ length: 260 }, (_, i) => [t0 + i * D, c *= 1.001 + 0.004 * Math.sin(i)]);
  const tr = F.trend(up); assert.ok(tr.r12_1 > 0 && tr.r3m > 0 && tr.full12); assert.ok(tr.vol > 0.02 && tr.vol < 0.2); assert.equal(tr.gaps, 0);
  const jumped = up.map(([t, v], i) => [t, i > 200 ? v * 1.3 : v]); assert.ok(F.trend(jumped).gaps >= 1);
  assert.equal(F.trend(up.slice(0, 10)), null);
});
test('scan: signals, agreement and risk-balanced weights', () => {
  const mk = (root, f, n, drift) => ({ root, name: root, front: { price: f }, next: { price: n }, months: 1, cont: Array.from({ length: 260 }, (_, i) => [t0 + i * D, 100 * Math.exp(drift * i + 0.01 * Math.sin(i * 1.3))]) });
  const s = F.scan([mk('CL', 80, 79, 0.001), mk('NG', 3, 3.2, -0.001), mk('GC', 2600, 2620, 0.0005)], { targetVol: 0.1, capital: 1e6 });
  const cl = s.rows.find(r => r.root === 'CL'), ng = s.rows.find(r => r.root === 'NG'), gc = s.rows.find(r => r.root === 'GC');
  assert.ok(cl.agree && cl.signal === 1 && cl.weight > 0); assert.ok(ng.agree && ng.signal === -1 && ng.weight < 0);
  assert.equal(gc.signal, 0, 'contango + uptrend disagree'); assert.equal(gc.weight, 0);
  assert.equal(s.rows[0].root, 'CL', 'best score first');
  assert.ok(Math.abs(cl.contractValue - 80000) < 1e-6 && Math.abs(cl.contracts - cl.weight * 1e6 / 80000) < 1e-9);
  assert.equal(F.contractValue('ZC', 450), 22500, 'grain quoted in cents');
});
test('seasonality: month stats exclude the month in progress', () => {
  const bars = []; let c = 100; for (let y = 2015; y <= 2026; y++) for (let m = 0; m < 12; m++) { if (y === 2026 && m > 10) break; c *= m === 0 ? 1.05 : m === 5 ? 0.97 : 1.001; bars.push({ t: Date.UTC(y, m, 1), c }); }
  const s = F.seasonality(bars, Date.UTC(2026, 10, 15));
  assert.ok(s.months[0].mean > 0.04 && s.months[0].hit === 1); assert.ok(s.months[5].mean < 0 && s.months[5].hit === 0);
  assert.ok(s.mtd && s.mtd.m === 10); assert.equal(s.months[10].n, 11, 'November 2026 is month-to-date, not a full month');
  assert.equal(s.grid.length, s.years.length);
});
test('cot: net positions, index and extremes', () => {
  const rows = Array.from({ length: 160 }, (_, i) => ({ date: '2023-01-' + i, oi: 1e6, ncLong: 300000 + i * 1000, ncShort: 200000, cLong: 400000, cShort: 500000 + i * 1000, nrLong: 1, nrShort: 1 }));
  const c = F.cot(rows); assert.ok(Math.abs(c.last.spec - (459000 - 200000)) < 1e-9); assert.ok(c.specIdx > 99 && c.extreme); assert.ok(c.commIdx < 1);
  assert.equal(c.specChg, 1000); assert.match(c.reading, /most long/);
  assert.equal(F.cot(rows.slice(0, 5)), null);
});
