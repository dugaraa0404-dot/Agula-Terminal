// node --test wcurve.test.js — WCRV world government curves engine
const test = require('node:test'), assert = require('node:assert/strict');
const W = require('./wcurve_engine.js');
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} vs ${b} (tol ${tol})`);
const iso = t => new Date(t).toISOString().slice(0, 10);
const bdays = (n, f, start = Date.UTC(2024, 0, 1)) => { const out = []; for (let t = start, i = 0; out.length < n; t += 864e5) { const w = new Date(t).getUTCDay(); if (w && w !== 6) out.push([iso(t), f(i++, t)]); } return out; };

test('latestCurve picks the last value per tenor and drops stale tenors', () => {
  const r = { series: { '2Y': [['2026-12-01', 3.1], ['2026-12-10', 3.2]], '10Y': [['2026-12-10', 4.0]], '30Y': [['2026-10-01', 4.5]] }, tenors: { '2Y': 2, '10Y': 10, '30Y': 30 } };
  const c = W.latestCurve(r);
  assert.equal(c.date, '2026-12-10'); assert.deepEqual(c.pts, [[2, 3.2], [10, 4.0]]);
  near(W.at(c.pts, 6), 3.6, 1e-12);
});

test('Nelson–Siegel recovers its own parameters', () => {
  const b0 = 4.5, b1 = -1.5, b2 = 1.0, lam = 2, ts = [0.25, 0.5, 1, 2, 3, 5, 7, 10, 20, 30];
  const pts = ts.map(t => { const x = t / lam, e = Math.exp(-x), f = (1 - e) / x; return [t, b0 + b1 * f + b2 * (f - e)]; });
  const f = W.nsFit(pts);
  near(f.b0, b0, 0.02); near(f.b1, b1, 0.02); near(f.b2, b2, 0.05); near(f.lam, lam, 0.06); assert.ok(f.rmse < 0.1);
  near(f.slope, 1.5, 0.02, 'slope = −β1');
  assert.equal(W.nsFit([[1, 2]]), null);
  assert.equal(W.nsFit([[2, 3], [5, 3.2], [10, 3.5]]), null, 'too few points for a stable fit');
});

test('spill: a region moving 0.5× the US with noise has beta ≈ 0.5', () => {
  let s = 1; const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647 - 0.5; };
  let us = 4, eu = 2.5; const U = [], E = [];
  bdays(600, () => 0).forEach(([d]) => { const dx = rnd() * 0.1; us += dx; eu += 0.5 * dx + rnd() * 0.02; U.push([d, us]); E.push([d, eu]); });
  const r = W.spill(E, U, 365 * 3);
  near(r.beta, 0.5, 0.05); assert.ok(r.corr > 0.8);
  const rb = W.rollingBeta(E, U, 250, 10); assert.ok(rb.length > 10); rb.forEach(p => near(p[1], 0.5, 0.1));
});

test('spread and levelStats on monthly data', () => {
  const it = [['2025-01', 3.6], ['2025-02', 3.5], ['2026-02', 3.4]], de = [['2025-01', 2.4], ['2025-02', 2.5], ['2026-02', 2.7]];
  const sp = W.spread(it, de); near(sp[sp.length - 1][1], 70, 1e-9);
  const st = W.levelStats(sp.map(p => [iso(p[0]), p[1]]), 1); near(st.chg, -30, 1e-9); near(st.pct, 0, 1e-9);
});

test('hedged yield follows covered interest parity', () => {
  // USD investor buying a JGB: 1.5% + (3.6% − 0.5%) = 4.6%
  near(W.hedged(1.5, 0.5, 3.6), 4.6, 1e-12);
  assert.equal(W.hedged(null, 0.5, 3.6), null);
});
