// node --test bond.test.js — BMKT bond-market engine
const test = require('node:test'), assert = require('node:assert/strict');
const B = require('./bond_engine.js');

const daily = (n, f, start = Date.UTC(2020, 0, 1)) => Array.from({ length: n }, (_, i) => [new Date(start + i * 864e5).toISOString().slice(0, 10), f(i)]);

test('stats: changes, percentile and z-score', () => {
  const s = daily(800, i => 2 + i / 400);              // rising line: 2 → ~4
  const st = B.stats(s, 10);
  assert.ok(Math.abs(st.last - (2 + 799 / 400)) < 1e-12);
  assert.ok(Math.abs(st.d1m - 30 / 400) < 1e-9);
  assert.ok(Math.abs(st.d1y - 365 / 400) < 1e-9);
  assert.ok(st.pct > 99, 'last of a rising series is at the top');
  assert.ok(st.z > 1.5);
  assert.equal(B.stats([], 10), null);
  assert.ok(B.stats([['2024-01-01', 'x'], ['2024-01-02', 1]]).last === 1, 'bad points are dropped');
});

test('curve regime names the four classic moves', () => {
  assert.equal(B.curveRegime(-0.30, -0.10).name, 'Bull steepener');
  assert.equal(B.curveRegime(0.05, 0.30).name, 'Bear steepener');
  assert.equal(B.curveRegime(-0.05, -0.30).name, 'Bull flattener');
  assert.equal(B.curveRegime(0.30, 0.10).name, 'Bear flattener');
  assert.equal(B.curveRegime(0.20, 0.21).name, 'Parallel sell-off');
  assert.equal(B.curveRegime(0.01, 0.02).name, 'Unchanged');
  assert.equal(B.curveRegime(null, 0.1), null);
});

test('inversion watch: inverted, re-steepened and normal phases', () => {
  assert.equal(B.inversionWatch(daily(400, () => 1.2)).phase, 'Normal (upward sloping)');
  const inv = B.inversionWatch(daily(400, i => i < 100 ? 0.5 : -0.8));
  assert.equal(inv.phase, 'Inverted'); assert.ok(inv.months > 9 && inv.months < 11); assert.equal(inv.deepest, -0.8);
  const re = B.inversionWatch(daily(500, i => i < 100 ? 0.5 : i < 400 ? -0.6 : 0.3));
  assert.equal(re.phase, 'Re-steepened after inversion'); assert.ok(re.sinceEndMonths > 3 && re.sinceEndMonths < 3.6);
});

test('par duration and carry/roll on an upward-sloping curve', () => {
  assert.ok(Math.abs(B.parDuration(10, 0.04) - 8.18) < 0.02);
  assert.equal(B.parDuration(5, 0), 5);
  const curve = [[0.25, 0.03], [2, 0.035], [5, 0.04], [10, 0.045], [30, 0.05]];
  const cr = B.carryRoll(curve, 0.03, 0.25);
  assert.equal(cr.length, 4);
  cr.forEach(r => { assert.ok(r.carry > 0); assert.ok(r.roll >= 0); assert.ok(r.beBp > 0); });
  // flat curve, funding at the same rate: no carry, no roll
  B.carryRoll([[0.25, 0.04], [2, 0.04], [10, 0.04]], 0.04).forEach(r => { assert.ok(Math.abs(r.total) < 1e-12); });
});

test('curve trade is DV01-neutral and butterfly sign', () => {
  const s = { t: 2, y: 0.04, D: 1.9 }, l = { t: 10, y: 0.045, D: 8 };
  const tr = B.curveTrade(s, l, 10000, 'steepener');
  assert.ok(Math.abs(tr.shortNotional * s.D * 1e-4 + tr.longNotional * l.D * 1e-4) < 1e-6, 'parallel DV01 nets to zero');
  assert.ok(tr.shortNotional > 0 && tr.longNotional < 0);
  assert.ok(Math.abs(tr.spreadBp - 50) < 1e-9);
  const fl = B.curveTrade(s, l, 10000, 'flattener'); assert.ok(fl.shortNotional < 0 && fl.longNotional > 0);
  const fly = B.butterfly({ t: 2, y: 0.04, D: 1.9 }, { t: 5, y: 0.0445, D: 4.5 }, { t: 10, y: 0.045, D: 8 });
  assert.ok(Math.abs(fly.flyBp - 40) < 1e-9);
});

test('credit breakeven widening', () => {
  assert.ok(Math.abs(B.creditBreakeven(3.0, 3.5) - 300 / 3.5) < 1e-9);
  assert.ok(isNaN(B.creditBreakeven(3, 0)));
});

test('orientation: bullish inputs score long duration, wide spreads favour credit, missing inputs skipped', () => {
  const st = (last, pct, d3m = 0) => ({ last, pct, d3m });
  const o = B.orientation({ y10: st(4, 50, -0.4), t10y3m: st(1.2, 30), tp10: st(0.8, 80, 0), real10: st(2.2, 85), y2: st(3.5, 50), ff: 4.25, be10: st(2.2, 50, -0.2),
    hy: st(6, 85, -0.3), ccc: st(10, 50), bb: st(3, 50) });
  assert.equal(o.groups.duration.label, 'Long duration');
  assert.equal(o.groups.credit.label, 'Add credit risk');
  o.factors.forEach(f => { assert.ok(f.score >= -1 && f.score <= 1); assert.ok(f.ref && f.why); });
  const bear = B.orientation({ y10: st(5, 50, 0.6), t10y3m: st(-0.8, 5), tp10: st(-0.2, 10, 0), real10: st(0.5, 10), hy: st(2.8, 5, 0.9), ccc: st(14, 50), bb: st(2.5, 50) });
  assert.equal(bear.groups.duration.label, 'Short duration');
  assert.equal(bear.groups.credit.label, 'Reduce credit risk');
  const none = B.orientation({});
  assert.equal(none.factors.length, 0); assert.equal(none.groups.duration.label, 'No data');
});

test('duration timing backtest: no look-ahead, holds the fund with momentum', () => {
  const mk = (f) => { const out = []; let t = Date.UTC(2015, 0, 30); for (let i = 0; i < 400; i++) { out.push({ t, c: f(i) }); t += 7 * 864e5; } return out; };
  // long fund rallies for the first half, then falls; short fund drifts up slowly
  const L = mk(i => i < 200 ? 100 * Math.pow(1.004, i) : 100 * Math.pow(1.004, 200) * Math.pow(0.996, i - 200)), S = mk(i => 100 * Math.pow(1.0004, i));
  const r = B.durationTiming(L, S, 3, 0);
  assert.ok(r && r.strat && r.longBH);
  assert.ok(r.strat.mdd > r.longBH.mdd, 'timing cuts the drawdown of the falling long fund');
  assert.equal(r.now, 'short');
  assert.ok(r.switches >= 1 && r.timeInLong > 0.3 && r.timeInLong < 0.7);
  assert.equal(B.durationTiming(L.slice(0, 20), S.slice(0, 20)), null);
});

test('sovereign table: spreads to the US and to Bunds', () => {
  const m = { US: { name: 'United States', series: daily(60, () => 4.2) }, DE: { name: 'Germany', series: daily(60, () => 2.6) }, IT: { name: 'Italy', series: daily(60, () => 3.6) } };
  const rows = B.sovereigns(m);
  assert.equal(rows[0].code, 'US');
  const it = rows.find(r => r.code === 'IT');
  assert.ok(Math.abs(it.spreadBp - -60) < 1e-9 && Math.abs(it.vsBundBp - 100) < 1e-9);
});
