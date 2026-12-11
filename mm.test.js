// node --test mm.test.js — MMKT money-market engine
const test = require('node:test'), assert = require('node:assert/strict');
const M = require('./mm_engine.js');

const DAY = 864e5;
const iso = t => new Date(t).toISOString().slice(0, 10);
// business days only (Mon–Fri), like published overnight fixings
const bdays = (n, f, start = Date.UTC(2024, 0, 1)) => { const out = []; for (let t = start, i = 0; out.length < n; t += DAY) { const w = new Date(t).getUTCDay(); if (w && w !== 6) out.push([iso(t), f(i++, t)]); } return out; };
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} vs ${b} (tol ${tol})`);

test('clean sorts, drops bad points and keeps the last duplicate', () => {
  const c = M.clean([['2024-01-03', 2], ['2024-01-01', 'x'], ['2024-01-02', 1], ['2024-01-02', 1.5], null]);
  assert.deepEqual(c.map(p => p[1]), [1.5, 2]);
});

test('stepAt and spreadBp against a step policy series', () => {
  const pol = [['2024-01-01', 5.0], ['2024-03-01', 4.75]];
  const r = [['2024-02-15', 5.05], ['2024-03-04', 4.80]];
  const s = M.spreadBp(r, pol);
  near(s[0][1], 5, 1e-9); near(s[1][1], 5, 1e-9);
  assert.equal(M.stepAt(M.clean(pol), Date.UTC(2023, 11, 1)), null);
});

test('fed corridor: IORB = top − 10bp, ON RRP at the floor after Dec 2024', () => {
  const c = M.fedCorridor([['2024-06-03', 5.25], ['2025-01-02', 4.25]], [['2024-06-03', 5.5], ['2025-01-02', 4.5]]);
  near(c[0].iorb, 5.4, 1e-9); near(c[0].rrp, 5.30, 1e-9);
  near(c[1].iorb, 4.4, 1e-9); near(c[1].rrp, 4.25, 1e-9);
});

test('stats: last, changes in bp, percentile', () => {
  const s = bdays(400, i => 5 - i * 0.001);
  const st = M.stats(s);
  near(st.last, 5 - 399 * 0.001, 1e-12);
  assert.ok(st.d1y < 0 && st.pct < 5, 'falling series sits near the bottom of its year');
  assert.equal(M.stats([]), null);
});

test('compounded: a flat rate compounds to just above itself, weekends included', () => {
  const s = bdays(200, () => 5);
  const c = M.compounded(s, 90, 360);
  // weekends accrue simple interest at Friday's rate (1 + r·3/360), so the result sits between
  // the simple average and daily compounding of every calendar day
  assert.ok(c.rate > 5 && c.rate < ((1 + 0.05 / 360) ** 90 - 1) * 360 / 90 * 100, 'between simple and full daily compounding');
  near(c.days, 90, 1e-9);
  near(c.simple, 5, 1e-12);
  assert.equal(M.compounded(bdays(10, () => 5), 90), null, 'too little history');
});

test('compounded: Friday rate carries over the weekend (3-day weight)', () => {
  // Mon–Fri at 1%, except Friday at 10%: Fri weight should be 3 days of 7
  const s = [['2024-01-01', 1], ['2024-01-02', 1], ['2024-01-03', 1], ['2024-01-04', 1], ['2024-01-05', 10], ['2024-01-08', 1]];
  const c = M.compounded(s, 7, 360, Date.UTC(2024, 0, 8));
  near(c.simple, (4 * 1 + 3 * 10) / 7, 1e-12);
});

test('compoundIndex grows like the SOFR Index', () => {
  const idx = M.compoundIndex(bdays(6, () => 3.6));
  assert.equal(idx[0][1], 1);
  // Mon..Fri then Mon: 7 calendar days at 3.6% ACT/360, Friday counts 3
  near(idx[5][1], (1 + 0.036 / 360) ** 4 * (1 + 0.036 * 3 / 360), 1e-12);
});

test('OU fit recovers the mean-reversion of a simulated AR(1)', () => {
  // x' = 2 + 0.8x + e  → θ = 10bp, half-life = ln2/−ln0.8 ≈ 3.1 business days
  let x = 10, seed = 1; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
  const s = bdays(3000, () => { x = 2 + 0.8 * x + rnd(); return x; });
  const f = M.ouFit(s);
  near(f.b, 0.8, 0.03, 'b'); near(f.theta, 10, 0.3, 'theta'); near(f.halfLife, Math.log(2) / -Math.log(0.8), 0.5, 'half-life');
  assert.equal(M.ouFit(bdays(10, () => 1)), null);
});

test('calendar effects find a quarter-end spike', () => {
  const s = bdays(500, (i, t) => {
    const d = new Date(t), nx = new Date(t + (d.getUTCDay() === 5 ? 3 : 1) * DAY);
    return nx.getUTCMonth() !== d.getUTCMonth() && d.getUTCMonth() % 3 === 2 ? 20 : 1;
  });
  const ce = M.calendarEffects(s), q = ce.find(g => g.name === 'Quarter-end'), o = ce.find(g => g.name === 'Other days');
  assert.ok(q.n >= 4, 'several quarter-ends'); near(q.mean, 20, 1e-9); near(o.mean, 1, 1e-9); assert.ok(q.vsOther > 18);
});

test('spikes: flags a jump far above the trailing median', () => {
  const s = bdays(120, i => (i === 100 ? 50 : 1 + (i % 3) * 0.5));
  const sp = M.spikes(s, 60, 4);
  assert.equal(sp.length, 1); assert.equal(sp[0].v, 50);
});

test('stress index averages standardized gauges and flips signs', () => {
  const up = bdays(300, i => i), down = bdays(300, i => -i);
  const r = M.stressIndex([{ name: 'a', series: up }, { name: 'b', series: down, sign: -1 }]);
  assert.ok(r.last > 1, 'both gauges point to stress at the end');
  near(r.parts[0].z, r.parts[1].z, 1e-9);
});

test('simulateCompounded: no spread noise + certain cut = deterministic answer', () => {
  const ou = { a: 0, b: 0, sdEps: 0, last: 0 };
  const r = M.simulateCompounded({ policy0: 4, path: [[30, 3.75]], ou, spread0: 0, days: 90, basis: 360, n: 50 });
  // 30 days at 4%, 60 days at 3.75%
  const f = (1 + 0.04 / 360) ** 30 * (1 + 0.0375 / 360) ** 60;
  near(r.q50, (f - 1) * 360 / 90 * 100, 1e-9); near(r.sd, 0, 1e-12);
});

test('simulateCompounded: a 50% cut shows up in about half the paths', () => {
  const ou = { a: 0, b: 0, sdEps: 0, last: 0 };
  const r = M.simulateCompounded({ policy0: 4, path: [[10, 3.5, 0.5]], ou, spread0: 0, days: 60, n: 2000 });
  const lowFrac = r.samples.filter(v => v < 3.9).length / r.samples.length;
  near(lowFrac, 0.5, 0.06, 'share of paths with the cut');
});

test('simulateCompounded: OU noise widens the distribution around the policy rate', () => {
  const ou = { a: 0.5, b: 0.9, sdEps: 2, last: 5 };
  const r = M.simulateCompounded({ policy0: 4, ou, days: 90, n: 1500, seed: 3 });
  assert.ok(r.q95 > r.q05); near(r.mean, 4.05, 0.05, 'mean ≈ policy + θ (5bp)');
});

test('passThrough measures the move after each policy change', () => {
  const pol = [['2024-01-01', 5.0], ['2024-03-01', 4.5]];
  const r = bdays(100, (i, t) => (t >= Date.UTC(2024, 2, 1) ? 4.53 : 5.03));
  const p = M.passThrough(r, pol, 3);
  assert.equal(p.length, 1); near(p[0].dPolicy, -50, 1e-9); near(p[0].ratio, 1, 1e-9);
});
