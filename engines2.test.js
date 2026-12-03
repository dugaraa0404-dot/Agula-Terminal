// node --test tests/engines2.test.js — derivatives, risk, strategy lab, news, desk analysts
const test = require('node:test'), assert = require('node:assert/strict');
global.DERIV = require('./deriv_engine.js');
const D = DERIV, R = require('./risk_engine.js'), L = require('./lab_engine.js'), N = require('./news_engine.js');
global.DeskEngine = require('./desk_engine.js'); const A = require('./desk_agents.js');

function bars(n = 900, seed = 7, drift = 0.0004, vol = 0.012, start = Date.UTC(2021, 0, 4)) {
  let s = seed; const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const g = () => { let u = 0; while (!u) u = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd()); };
  const out = []; let p = 100, t = start;
  for (let i = 0; i < n; i++) { const o = p; p = p * Math.exp(drift + vol * g()); const h = Math.max(o, p) * (1 + Math.abs(vol * g()) / 3), l = Math.min(o, p) * (1 - Math.abs(vol * g()) / 3); out.push({ t, o, h, l, c: p, v: 1e6 }); t += 864e5; if (new Date(t).getUTCDay() === 6) t += 2 * 864e5; }
  return out;
}

test('Black-Scholes: put-call parity, known value, implied vol round trip', () => {
  const S = 100, K = 105, T = 0.5, r = 0.04, q = 0.01, v = 0.25;
  const c = D.price('C', S, K, T, r, q, v), p = D.price('P', S, K, T, r, q, v);
  assert.ok(Math.abs(c - p - (S * Math.exp(-q * T) - K * Math.exp(-r * T))) < 1e-8);
  assert.ok(Math.abs(D.price('C', 100, 100, 1, 0.05, 0, 0.2) - 10.4506) < 1e-3);
  assert.ok(Math.abs(D.impliedVol('C', c, S, K, T, r, q) - v) < 1e-5);
  const g = D.greeks('C', S, K, T, r, q, v); assert.ok(g.delta > 0 && g.delta < 1 && g.gamma > 0 && g.vega > 0);
});
test('strategy optimizer ranks candidates and respects the view', () => {
  const S = 100, T = 30 / 365, ch = D.syntheticChain(S, T, 0.04, 0, 0.25);
  const cands = D.candidates(ch, S, T, 0.04, 0); assert.ok(cands.length >= 10);
  const bull = D.optimize(cands, S, D.viewFrom(60, 0.25, 0.25, T)), bear = D.optimize(cands, S, D.viewFrom(-60, 0.25, 0.25, T));
  assert.ok(Array.isArray(bull) ? bull.length : bull.ranked.length);
  const top = x => (Array.isArray(x) ? x : x.ranked)[0];
  assert.notEqual(top(bull).name, top(bear).name, 'bull and bear views pick different structures');
});
test('futures arithmetic', () => {
  const F = D.fairFutures(100, 0.05, 0.01, 0, 1); assert.ok(Math.abs(F - 100 * Math.exp(0.04)) < 1e-9);
  assert.equal(D.curveShape([10, 11, 12, 13]).includes('contango'), true); assert.equal(D.curveShape([13, 12, 11, 10]).includes('backward'), true);
  assert.ok(D.rollYield(100, 98, 1) > 0, 'backwardation earns positive roll');
  const c = D.carryTrade({ spot: 100, fut: 102, days: 90, feeBps: 5 }); assert.ok(c.grossPct > c.netPct && c.netAnnual > 0);
  assert.ok(Math.abs(D.fundingAnnual(0.0001) - 0.0001 * 3 * 365) < 1e-9);
});
test('risk: beta on date-aligned returns recovers a planted beta', () => {
  const b = bars(800, 3), a = b.map((x, i) => ({ ...x }));
  for (let i = 1; i < a.length; i++) { const rb = b[i].c / b[i - 1].c - 1; a[i].c = a[i - 1].c * (1 + 1.5 * rb + 0.002 * Math.sin(i * 1.7)); }
  const bs = R.betaSet(R.dailyReturns(a), R.dailyReturns(b)), beta = bs.plain.beta;
  const gap = R.betaSet(R.dailyReturns(a), R.dailyReturns(b.filter((_, i) => i % 9 !== 4)));   // benchmark missing some days
  assert.ok(gap.j.d.length > 600 && gap.j.d.length < 790, 'joined by date, not by position'); assert.ok(Math.abs(beta - 1.5) < 0.12, 'beta ' + beta);
  
});
test('lab: backtest has no look-ahead (shifting future prices does not change past returns)', () => {
  const b = bars(700, 11), key = 'SMA';
  const r1 = L.backtest(b, key, null), b2 = b.map((x, i) => i >= 600 ? { ...x, o: x.o * 1.3, h: x.h * 1.3, l: x.l * 1.3, c: x.c * 1.3 } : x), r2 = L.backtest(b2, key, null);
  const ret = r => r.ret || r.returns; assert.deepEqual(ret(r1).slice(0, 590), ret(r2).slice(0, 590));
  const wf = L.walkForward(b, key, {}); assert.ok(wf);
  const bt = L.bootstrap(ret(r1), 252, { n: 200 }); assert.ok(bt);
  const hc = L.haircut(1.0, 1000, 20); assert.ok(hc.benchAnn > 0 && hc.psr < 1, 'more trials raise the bar');
});
test('news: sentiment sign and scenario heat', () => {
  assert.ok(N.scoreText('Shares surge after earnings beat').score > 0); assert.ok(N.scoreText('Stock plunges on fraud probe').score < 0);
  assert.ok(N.scoreText('Company will not default').score > N.scoreText('Company will default').score, 'negation softens');
  const now = Date.now(), items = [{ title: 'Houthi missiles attack ships in the Red Sea', ts: now - 3600e3 }, { title: 'Container lines reroute around Cape of Good Hope as Red Sea attacks continue', ts: now - 7200e3 }, { title: 'Apple unveils new iPhone', ts: now }];
  const h = N.scenarioHeat(items, now); assert.ok(h.redsea.heat > 20 && h.redsea.tone > 0 && h.taiwan.heat === 0);
  const t = N.tilt({ redsea: 0.15, taiwan: 0.02 }, h, 1); assert.ok(t.redsea > 0.15 && t.taiwan === 0.02);
});
test('desk analysts produce bounded scores and a vote', () => {
  const b = bars(600, 5, 0.001); const tech = A.technical(b), rk = A.risk(b, 'EQ');
  [tech, rk].forEach(a => assert.ok(a.score == null || (a.score >= -100 && a.score <= 100)));
  const agg = A.aggregate([tech, rk, A.sentiment([{ title: 'Profits surge, record growth', ts: Date.now() }])], 'EQ');
  assert.ok(agg.score >= -100 && agg.score <= 100); const d = A.debate([tech, rk]); assert.ok(d);
});
test('journal grades a call from the bar it was based on', () => {
  const b = bars(60, 9), e = { t: b[30].t + 20 * 3600e3, bar: b[29].t, sym: 'X', price: b[29].c, score: 50, analysts: { tech: 40 } };
  const ev = A.evaluate([e], { X: b }, b[59].t + 864e5), r = ev.rows[0];
  assert.ok(Math.abs(r.fwd[1] - (b[30].c / b[29].c - 1)) < 1e-12, 'one-day grade starts at the decision bar');
  assert.ok(Math.abs(r.fwd[21] - (b[50].c / b[29].c - 1)) < 1e-12);
});

test('fundamental analyst: the same numbers score differently by sector, Damodaran overrides the table', () => {
  const fin = (vals) => ({ last: k => vals[k], altman: { z: 3.5, fin: false }, piotroski: { score: 5, known: 9 }, g: { fcf: [1e9] } });
  const f = fin({ roic: 0.12, roe: 0.16, nm: 0.12, revg: 0.06, fcfm: 0.10, de: 0.6, icov: 10 });
  const tech = A.fundamental(f, { sector: 'Technology', trailingPE: 25, marketCap: 3e10 });
  const groc = A.fundamental(f, { sector: 'Consumer Defensive', trailingPE: 25, marketCap: 3e10 });
  assert.ok(groc.score > tech.score, '12% margin is ordinary for tech and strong for a staples company');
  const cheapBank = A.fundamental(fin({ roe: 0.13, nm: 0.25, revg: 0.05 }), { sector: 'Financial Services', trailingPE: 10 });
  assert.ok(cheapBank.ev.every(e => !/invested capital|Debt \/ equity|Free-cash-flow/.test(e.t)), 'bank: ROIC, FCF and leverage tests skipped');
  assert.ok(cheapBank.score > 0);
  const dam = { name: 'Software (System & Application)', row: { roc: 0.30, roe: 0.35, netMargin: 0.20, revGrowthHist: 0.12, wacc: 0.10 } };
  const withDam = A.fundamental(f, { sector: 'Technology', trailingPE: 25 }, dam);
  assert.ok(withDam.score < tech.score, 'against a richer industry benchmark the same company looks weaker');
  assert.ok(withDam.ev[0].t.includes('Damodaran'));
  assert.equal(A.benchmark('Nope', null).b.pe, 20);
});

test('fundamental point-in-time test: only past reports, graded vs the benchmark', () => {
  const b = bars(1300), bench = bars(1300, 11, 0.0002), P = ['2021-12-31', '2022-12-31', '2023-12-31', '2024-12-31'];
  const stm = { periods: P, statements: { income: [{ key: 'epsd', values: [5, 5.5, 6, 6.5] }, { key: 'shd', values: [1e9, 1e9, 1e9, 1e9] }, { key: 'rev', values: [10, 11, 12, 13] }] } };
  const seen = [];
  const ratiosFn = (sub, info) => { seen.push({ n: sub.periods.length, pe: info.trailingPE }); const nm = 0.1 * sub.periods.length; return { last: k => ({ nm, revg: 0.1, roe: 0.2 })[k] ?? null, altman: { z: null, z2: null, fin: false }, piotroski: null, g: { fcf: [] } }; };
  const r = A.fundBacktest({ stm, ratiosFn, info: { sector: 'Technology' }, bars: b, bench });
  assert.deepEqual(seen.map(x => x.n), [2, 3, 4], 'each replay sees only the reports published by then');
  assert.ok(seen.every(x => x.pe > 0));
  for (const row of r.rows) {
    assert.ok(row.t >= Date.parse(row.period + 'T00:00:00Z') + 75 * 864e5, 'scored after the filing lag');
    for (const h of [63, 126]) if (row.ex[h] != null) assert.ok(Math.abs(row.ex[h] - row.fwd[h]) < 1, 'excess is return minus the benchmark');
  }
  const g = A.gradeFund([{ score: 30, ex: { 63: 0.05 } }, { score: -30, ex: { 63: -0.02 } }, { score: 40, ex: { 63: -0.01 } }, { score: 5, ex: { 63: 0.2 } }], [63]);
  assert.equal(g[63].n, 3); assert.ok(Math.abs(g[63].hit - 2 / 3) < 1e-9); assert.equal(g[63].nAll, 4);
  assert.ok(Math.abs(A.spearman([1, 2, 3], [10, 20, 30]) - 1) < 1e-12);
});

test('journal: fundamental calls are graded on 3 months against the market, not next week', () => {
  const b = bars(400), spx = bars(400, 11, 0.0002), t0 = b[100].t;
  const entries = Array.from({ length: 12 }, (_, k) => ({ sym: 'X', t: b[100 + k].t, bar: b[100 + k].t, score: 30, analysts: { fund: 40, tech: 20 } }));
  const ev = A.evaluate(entries, { X: b, '^GSPC': spx }, b[399].t + 864e5);
  assert.equal(ev.byAnalyst.fund.own.h, 63); assert.ok(ev.byAnalyst.fund.own.ex);
  assert.equal(ev.byAnalyst.fund.own.n, 12); assert.ok(ev.track.fund && ev.track.fund.h === 63);
  assert.equal(ev.byAnalyst.tech.own.h, 5);
  const r0 = ev.rows[0]; assert.ok(Math.abs(r0.ex[63] - (r0.fwd[63] - (spx[163].c / spx[100].c - 1))) < 1e-9);
});
