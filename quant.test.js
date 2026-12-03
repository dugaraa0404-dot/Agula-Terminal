// node --test quant.test.js — one set of indicators for the whole terminal
const test = require('node:test'), assert = require('node:assert/strict');
const Q = require('./quant.js'), DE = require('./desk_engine.js');

function bars(n = 400, seed = 5) {
  let s = seed; const r = () => { s = (s * 16807) % 2147483647; return s / 2147483647 - 0.5; };
  const out = []; let p = 100; for (let i = 0; i < n; i++) { const o = p; p *= 1 + r() * 0.03 + 0.0005; out.push({ t: Date.UTC(2024, 0, 1) + i * 864e5, o, h: Math.max(o, p) * (1 + Math.abs(r()) * 0.01), l: Math.min(o, p) * (1 - Math.abs(r()) * 0.01), c: p, v: 1e6 * (1 + r()) }); }
  return out;
}
const close = (a, b, eps = 1e-9) => a == null ? b == null : Math.abs(a - b) < eps;

test('EMA starts from the simple average of its first n values (TA-Lib and the Python bots)', () => {
  const e = Q.ema([1, 2, 3, 4, 5, 6], 3); assert.deepEqual(e.slice(0, 3), [null, null, 2]); assert.ok(close(e[3], 3)); assert.ok(close(e[5], 5));
  const g = Q.ema([null, null, 1, 2, 3, 4], 3); assert.equal(g[3], null); assert.ok(close(g[4], 2));   // leading nulls skipped
});
test('ATR: first value at bar n is the mean true range of bars 1..n', () => {
  const b = bars(40), a = Q.atr(b, 14), tr = Q.trueRange(b);
  assert.equal(a[13], null); assert.ok(close(a[14], tr.slice(1, 15).reduce((x, y) => x + y) / 14));
});
test('RSI known value (Wilder): all gains = 100, all losses = 0', () => {
  assert.equal(Q.rsi([1, 2, 3, 4, 5, 6], 3)[5], 100); assert.equal(Q.rsi([6, 5, 4, 3, 2, 1], 3)[5], 0);
});
test('Bollinger bands use the population standard deviation', () => {
  const x = [2, 4, 4, 4, 5, 5, 7, 9], b = Q.bbands(x, 8, 1); assert.ok(close(b.up[7] - b.mid[7], 2));
});
test('DESK, LAB and CHART see identical indicator values', () => {
  const b = bars(), c = b.map(x => x.c), ind = DE.indicators(b), m = Q.macd(c).hist, r = Q.rsi(c, 14), a = Q.atr(b, 14);
  for (let i = 0; i < b.length; i++) { assert.ok(close(ind.macd[i], m[i]), 'macd ' + i); assert.ok(close(ind.rsi[i], r[i]), 'rsi ' + i); assert.ok(close(ind.atr[i], a[i]), 'atr ' + i); }
});
test('new tools: ADX, CCI, Williams %R, MFI, SuperTrend, SAR, Ichimoku, pivots, levels, patterns', () => {
  const b = bars(), n = b.length - 1, x = Q.adx(b);
  assert.ok(x.adx[n] >= 0 && x.adx[n] <= 100 && x.pdi[n] >= 0);
  assert.ok(Number.isFinite(Q.cci(b)[n])); const w = Q.williamsR(b)[n]; assert.ok(w <= 0 && w >= -100);
  const f = Q.mfi(b)[n]; assert.ok(f >= 0 && f <= 100);
  const st = Q.supertrend(b); assert.ok([1, -1].includes(st.dir[n])); assert.ok(st.dir[n] > 0 ? st.line[n] < b[n].c : st.line[n] > b[n].c);
  const sar = Q.psar(b); assert.ok(Number.isFinite(sar[n]));
  const ic = Q.ichimoku(b); assert.ok(Number.isFinite(ic.tenkan[n]) && Number.isFinite(ic.spanB[n]));
  const p = Q.pivots({ h: 110, l: 90, c: 100 }); assert.ok(close(p.classic.P, 100) && close(p.classic.R1, 110) && close(p.classic.S1, 90));
  const sr = Q.srLevels(b); assert.ok(sr.length > 0); for (let i = 1; i < sr.length; i++) assert.ok(sr[i - 1].p >= sr[i].p);
  const fb = Q.fibLevels(b); assert.equal(fb.levels.length, 7);
  const eng = Q.candles([{ o: 10, h: 10.2, l: 8.9, c: 9 }, { o: 9.8, h: 9.9, l: 8.8, c: 9 }, { o: 8.9, h: 10.5, l: 8.85, c: 10.4 }], 3);
  assert.ok(eng.some(k => k.name === 'Bullish engulfing'));
});
test('technical summary and pivot period', () => {
  const b = bars(), s = Q.taSummary(b);
  assert.equal(s.rows.length, 10 + 8 + 5); assert.ok(['Moving averages', 'Oscillators', 'Trend'].every(g => s.groups[g]));
  assert.equal(s.overall.buy + s.overall.neutral + s.overall.sell, s.overall.n);
  // steadily rising prices: moving averages all say buy
  const up = Array.from({ length: 260 }, (_, i) => ({ t: Date.UTC(2024, 0, 1) + i * 864e5, o: 100 + i, h: 101.5 + i, l: 99.5 + i, c: 101 + i, v: 1 }));
  assert.equal(Q.taSummary(up).groups['Moving averages'].label, 'Strong buy');
  const pw = Q.priorPeriod(up, '1D'); assert.ok(pw && pw.label === 'last week' && pw.h > pw.l);
  const mon = Q.priorPeriod(up, '1W'); assert.ok(mon.k.length === 7);
});
