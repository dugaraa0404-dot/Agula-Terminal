// node --test day.test.js — intraday playbook engine
const test = require('node:test'), assert = require('node:assert/strict');
const D = require('./day_engine.js');

// n US-style sessions of 5-minute bars, 13:30–20:00 UTC, weekdays; `shape(day, i)` returns the bar's drift
function intraday(n = 25, shape = () => 0, seed = 3) {
  let s = seed; const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647 - 0.5; };
  const out = []; let p = 100, d = Date.UTC(2026, 9, 1);
  for (let k = 0; k < n; d += 864e5) {
    const wd = new Date(d).getUTCDay(); if (wd === 0 || wd === 6) continue;
    for (let i = 0; i < 78; i++) {
      const t = d + 13.5 * 3600e3 + i * 5 * 60e3, o = p; p = p * (1 + shape(k, i) + rnd() * 0.002);
      out.push({ t, o, h: Math.max(o, p) * 1.0005, l: Math.min(o, p) * 0.9995, c: p, v: 1000 + (i < 6 || i > 70 ? 3000 : 0) });
    }
    k++;
  }
  return out;
}

test('sessions split on the overnight pause, not on lunch-sized breaks', () => {
  const b = intraday(10); const s = D.sessions(b, { cls: 'EQ' });
  assert.equal(s.length, 10); assert.ok(s.every(x => x.bars.length === 78));
  assert.equal(D.barMinutes(b), 5);
  // a 60-minute lunch break must not start a new session
  const lunch = b.slice(0, 78).map((x, i) => i >= 30 ? { ...x, t: x.t + 60 * 60e3 } : x);
  assert.equal(D.sessions(lunch, { cls: 'EQ' }).length, 1);
  // crypto uses calendar days
  assert.equal(D.sessions(b.slice(0, 78), { cls: 'CRYPTO' }).length, 1);
});

test('VWAP equals the volume-weighted typical price; falls back to time weighting without volume', () => {
  const B = [{ h: 11, l: 9, c: 10, v: 100 }, { h: 21, l: 19, c: 20, v: 300 }];
  const w = D.vwap(B); assert.ok(Math.abs(w.vwap[1] - 17.5) < 1e-9); assert.ok(w.weighted);
  const t = D.vwap(B.map(x => ({ ...x, v: 0 }))); assert.ok(Math.abs(t.vwap[1] - 15) < 1e-9); assert.equal(t.weighted, false);
  assert.ok(w.sd[1] > 0);
});

test('ORB: trending sessions win, choppy reversals lose, and fills never use the signal bar', () => {
  const trend = intraday(20, (k, i) => i > 6 ? 0.0015 : 0);              // rallies all day after the range
  const tr = D.orbTrades(D.sessions(trend, { cls: 'EQ' }), { minutes: 30, costBps: 0 });
  assert.ok(tr.length >= 15); const s = D.summarizeR(tr); assert.ok(s.avgR > 1, 'trend days: big positive R');
  for (const t of tr) assert.ok(t.tIn > 0 && t.R === t.R);
  const chop = intraday(20, (k, i) => i > 6 && i < 12 ? 0.003 : i >= 12 && i < 25 ? -0.003 : 0); // breaks up, then collapses through the low
  const sc = D.summarizeR(D.orbTrades(D.sessions(chop, { cls: 'EQ' }), { minutes: 30, costBps: 0 }));
  assert.ok(sc.avgR < 0, 'false breakouts lose');
  // a stop loss can never lose much more than 1R without a gap
  for (const t of D.orbTrades(D.sessions(chop, { cls: 'EQ' }), { minutes: 30, costBps: 0 })) assert.ok(t.R > -1.6);
});

test('costs reduce R; targets cap the winners', () => {
  const trend = D.sessions(intraday(15, (k, i) => i > 6 ? 0.0015 : 0), { cls: 'EQ' });
  const a = D.summarizeR(D.orbTrades(trend, { costBps: 0 })), b = D.summarizeR(D.orbTrades(trend, { costBps: 10 })), c = D.orbTrades(trend, { costBps: 0, target: 1 });
  assert.ok(b.avgR < a.avgR); assert.ok(c.every(t => t.R <= 1.0001));
});

test('gap statistics: a gap that trades back to the prior close counts as filled', () => {
  const b = intraday(12); const s = D.sessions(b, { cls: 'EQ' });
  const g = D.gaps(s, 5); assert.equal(g.rows.length, 11);
  // force a 2% gap up on the last session that later trades below the prior close
  const last = s[s.length - 1], pc = s[s.length - 2].c;
  last.bars = last.bars.map((x, i) => ({ ...x, o: pc * 1.02, h: pc * 1.025, l: i === 40 ? pc * 0.99 : pc * 1.01, c: pc * 1.015 })); last.o = pc * 1.02;
  const r = D.gaps(s, 5).rows.pop(); assert.ok(r.gap > 0.015 && r.filled && r.mins === 200);
});

test('analyse: full read on a live session with RVOL, levels sorted, and a sized plan', () => {
  const b = intraday(22, (k, i) => i > 6 ? 0.0008 : 0); const now = b[b.length - 1].t + 60e3;
  const a = D.analyse(b.slice(0, -30), { cls: 'EQ', now: b[b.length - 31].t + 60e3, minutes: 30 });
  assert.ok(a.live); assert.ok(a.rv && a.rv.curve.length > 10 && isFinite(a.rv.now));
  for (let i = 1; i < a.levels.length; i++) assert.ok(a.levels[i - 1].v >= a.levels[i].v);
  assert.ok(a.read.length >= 3); assert.ok(a.tod.length >= 10);
  const z = D.analyse(b, { cls: 'EQ', now: now + 864e5 }); assert.equal(z.live, null);
  const p = D.size(25000, 1, 100, 99); assert.equal(p.qty, 250); assert.equal(p.risk, 250);
  assert.ok(D.size(25000, 1, 100, 99.99).capped);
  assert.throws(() => D.analyse(intraday(3), { cls: 'EQ' }));
});
