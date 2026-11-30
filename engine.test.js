// Run with:  node --test tests/
const test = require('node:test'), assert = require('node:assert/strict');
const C = require('../causal_engine.js');

test('graph is well formed', () => {
  assert.ok(C.NODES.length > 40 && C.EDGES.length > 120);
  const ids = new Set(C.NODES.map(n => n.id)); assert.equal(ids.size, C.NODES.length, 'unique node ids');
  C.EDGES.forEach(e => { assert.ok(ids.has(e.a) && ids.has(e.b), `${e.a}->${e.b}`); assert.ok(e.conf > 0 && e.conf <= 1); assert.ok(Number.isInteger(e.lag) && e.lag >= 0); assert.ok(e.w !== 0 && isFinite(e.w)); assert.ok(e.note.length > 10); });
  C.NODES.filter(n => n.kind === 'ch').forEach(n => assert.equal(C.EDGES.filter(e => e.b === n.id).length, 0, 'channels have no inputs'));
  C.SCENARIOS.forEach(s => { Object.keys(s.ch).forEach(k => assert.ok(ids.has(k) && C.node(k).kind === 'ch', `${s.id}.${k}`)); Object.keys(s.direct || {}).forEach(k => assert.ok(ids.has(k))); });
  C.SCENARIOS.forEach(s => (s.analogs || []).forEach(a => assert.equal(typeof a, 'string')));
});

test('no shock, no response; deterministic', () => {
  const r = C.run({ ch: {}, onset: 5, dur: 30, hl: 30, fearHL: 10 });
  C.NODES.forEach(n => assert.equal(Math.max(...r.paths[n.id].map(Math.abs)), 0, n.id));
  const a = C.run(C.scenario('hormuz')), b = C.run(C.scenario('hormuz'));
  assert.deepEqual(Array.from(a.paths.spx), Array.from(b.paths.spx));
});

test('signs for a Hormuz closure make economic sense', () => {
  const r = C.run(C.scenario('hormuz')), ex = id => C.extreme(r.paths[id], 63).v;
  assert.ok(ex('oil') > 30); assert.ok(ex('gas') > 30); assert.ok(ex('au') > 3); assert.ok(ex('vix') > 8); assert.ok(ex('usd') > 0);
  assert.ok(ex('spx') < -3); assert.ok(ex('airlines') < ex('spx')); assert.ok(ex('energy') > 10); assert.ok(ex('gdp') < 0); assert.ok(ex('cpi') > 0.5);
});
test('an oil glut is the mirror image', () => {
  const r = C.run(C.scenario('glut')), ex = id => C.extreme(r.paths[id], 63).v;
  assert.ok(ex('oil') < -10); assert.ok(ex('energy') < 0); assert.ok(ex('cpi') < 0); assert.ok(ex('airlines') > 0);
});
test('Taiwan blockade hits chips and Taiwan hardest', () => {
  const r = C.run(C.scenario('taiwan')), ex = id => C.extreme(r.paths[id], 63).v;
  assert.ok(ex('semis') < ex('spx') && ex('twii') < ex('spx') && ex('spx') < -10);
});
test('impact is monotone in severity and bounded by the caps', () => {
  const sc = C.scenario('rusnato'); let prev = 0;
  [0.25, 0.5, 1, 1.5, 2].forEach(s => { const v = Math.abs(C.extreme(C.run(sc, { sev: s }).paths.spx, 63).v); assert.ok(v >= prev - 1e-9, 'monotone'); prev = v; });
  const big = C.run(C.scenario('nuclear'), { sev: 40 });
  C.NODES.filter(n => n.cap).forEach(n => { const x = big.paths[n.id]; assert.ok(Math.max(...x) <= n.cap[1] + 1e-9 && Math.min(...x) >= n.cap[0] - 1e-9, n.id + ' within cap'); });
});
test('small shocks scale linearly (before saturation)', () => {
  const sc = C.scenario('hormuz'), a = C.run(sc, { sev: 0.01 }), b = C.run(sc, { sev: 0.02 });
  ['oil', 'spx', 'gdp', 'y10', 'au'].forEach(id => { const x = C.extreme(a.paths[id], 63).v, y = C.extreme(b.paths[id], 63).v; assert.ok(Math.abs(y - 2 * x) <= 1e-6 * Math.max(1, Math.abs(y)), id); });
});
test('soft cap is continuous, odd-ish and bounded', () => {
  assert.equal(C.soft(5, -50, 50), 5); assert.ok(C.soft(1e6, -50, 80) <= 80 && C.soft(-1e6, -50, 80) >= -50);
  let prev = -Infinity; for (let x = -200; x <= 200; x += 1) { const y = C.soft(x, -50, 80); assert.ok(y >= prev); prev = y; }
});
test('fades after the event ends', () => {
  const r = C.run(C.scenario('mideast')); assert.ok(Math.abs(r.paths.oil[252]) < 0.1 * Math.abs(C.extreme(r.paths.oil, 252).v));
});
test('Monte Carlo is ordered, reproducible and centred near the deterministic run', () => {
  const sc = C.scenario('hormuz'), a = C.monteCarlo(sc, { runs: 300, seed: 7, fan: ['spx'] }), b = C.monteCarlo(sc, { runs: 300, seed: 7, fan: ['spx'] });
  C.NODES.forEach(n => C.HORIZONS.forEach(h => { const s = a.nodes[n.id].h[h]; assert.ok(s.p5 <= s.p25 + 1e-9 && s.p25 <= s.p50 + 1e-9 && s.p50 <= s.p75 + 1e-9 && s.p75 <= s.p95 + 1e-9, n.id + h); }));
  assert.equal(a.nodes.spx.h[21].p50, b.nodes.spx.h[21].p50);
  const det = a.det.paths.oil[21], med = a.nodes.oil.h[21].p50; assert.ok(Math.abs(med - det) < 0.35 * Math.abs(det), `oil median ${med} vs det ${det}`);
  assert.equal(a.fan.spx.p50.length, 253); assert.ok(a.fan.spx.p95[30] > a.fan.spx.p5[30]);
  assert.ok(a.prob('spx', 21, -5, true) > 0.2 && a.prob('spx', 21, -80, true) === 0);
});
test('tornado ranks drivers', () => {
  const t = C.tornado(C.scenario('hormuz'), 'oil', 21);
  assert.ok(t.rows.length > 20); for (let i = 1; i < t.rows.length; i++) assert.ok(t.rows[i - 1].swing >= t.rows[i].swing);
  assert.ok(/Crude supply|Severity/.test(t.rows[0].label), t.rows[0].label);
  const e = C.EDGES.find(x => x.a === 'c_oil' && x.b === 'oil'); assert.equal(e.w, 6.0, 'edges restored after the tornado');
});
test('path attribution finds the causal chains', () => {
  const p = C.topPaths(C.scenario('hormuz'), 'oil'); assert.ok(p.paths.length && p.paths[0].src === 'c_oil'); assert.ok(p.paths[0].value > 0);
  const q = C.topPaths(C.scenario('taiwan'), 'spx'); assert.ok(q.count > 20); q.paths.forEach(x => { assert.equal(x.nodes.length, x.edges.length + 1); assert.equal(x.nodes[x.nodes.length - 1], 'spx'); });
});
test('response surface grows with severity', () => {
  const s = C.surface(C.scenario('hormuz'), 'oil', 21, {}, 7); assert.equal(s.z.length, 7); assert.ok(Math.abs(s.z[6][3]) > Math.abs(s.z[0][3]));
});
test('matrix runs every scenario', () => {
  const m = C.matrix(21); assert.equal(m.length, C.SCENARIOS.length - 1); m.forEach(r => assert.ok(isFinite(r.vals.spx)));
});
test('calibration recovers a known beta', () => {
  let s = 3; const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647 - 0.5; };
  const oil = [[0, 100]], en = [[0, 100]]; for (let i = 1; i < 200; i++) { const r = rnd() * 0.06; oil.push([i, oil[i - 1][1] * (1 + r)]); en.push([i, en[i - 1][1] * (1 + 0.5 * r + rnd() * 0.004)]); }
  const c = C.calibrate({ oil, energy: en }).find(x => x.from === 'oil' && x.to === 'energy'); assert.ok(Math.abs(c.beta - 0.5) < 0.05, 'beta ' + c.beta); assert.ok(c.r2 > 0.9);
});
test('ridge regression recovers factor betas', () => {
  let s = 11; const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647 - 0.5; };
  const x1 = [], x2 = [], y = []; for (let i = 0; i < 300; i++) { const a = rnd(), b = rnd(); x1.push(a); x2.push(b); y.push(1.2 * a - 0.4 * b + rnd() * 0.02); }
  const r = C.ridge(y, [x1, x2], 0.001); assert.ok(Math.abs(r.beta[0] - 1.2) < 0.03 && Math.abs(r.beta[1] + 0.4) < 0.03 && r.r2 > 0.98);
});
test('formatting', () => { assert.equal(C.fmtV('spx', -12.34), '−12.3%'); assert.equal(C.fmtV('y10', 25), '+25.0bp'); assert.equal(C.fmtV('vix', 8), '+8.0 pts'); assert.equal(C.fmtV('cpi', 0.5), '+0.50pp'); });
