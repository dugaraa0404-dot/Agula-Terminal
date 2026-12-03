// node --test tests/news.test.js — GSIM news heat history, jump alerts, emerging stories
const test = require('node:test'), assert = require('node:assert/strict');
const N = require('./news_engine.js');
const H = 3600e3, now = Date.UTC(2026, 10, 30, 12);
const it = (title, hAgo, site = 'A') => ({ title, ts: now - hAgo * H, site, url: 'https://x/' + encodeURIComponent(title) });

test('heat series: latest point matches live heat and only counts headlines published by then', () => {
  const items = [it('Houthi missile attack on ship in Red Sea', 50), it('Red Sea shipping attack forces reroute', 2), it('Houthi drone strike hits tanker', 1), it('Suez Canal traffic halted after attack', 0.5)];
  const s = N.heatSeries(items, { from: now - 72 * H, to: now });
  const live = N.scenarioHeat(items, now);
  assert.equal(s.h.redsea[s.h.redsea.length - 1], live.redsea.heat);
  const k = s.t.findIndex(t => t >= now - 10 * H);
  assert.ok(s.h.redsea[k] < s.h.redsea[s.h.redsea.length - 1], 'heat rises as the new headlines arrive');
  assert.equal(s.h.taiwan.every(v => v === 0), true);
});
test('jumps: a story that heats up within 6 hours is flagged, a steady one is not', () => {
  const items = [];
  for (let i = 0; i < 8; i++) items.push(it(`Strait of Hormuz tanker seized escalation ${i}`, 0.2 + i * 0.5, 'S' + i));
  for (let i = 0; i < 8; i++) items.push(it(`North Korea missile test ${i}`, 30 + i * 3, 'K' + i));
  const s = N.heatSeries(items, { from: now - 48 * H, to: now });
  const j = N.jumps(s, { hours: 6, min: 20 });
  assert.ok(j.some(x => x.id === 'hormuz' && x.d >= 20));
  assert.ok(!j.some(x => x.id === 'korea'));
  assert.deepEqual(N.jumps({ t: [now - H, now], h: { a: [0, 90] } }, { hours: 6 }), [], 'no alert when history is too short');
});
test('emerging: unmatched headlines cluster by shared keyword across sources and become a shock vector', () => {
  const items = [it('Venezuela oil exports halted after Guyana border clash', 2, 'R'), it('Guyana border tension: troops deployed near Venezuela', 3, 'B'),
    it('Venezuela Guyana dispute escalates as military moves', 5, 'C'), it('Apple unveils new phone', 1, 'D'), it('Houthi attack in Red Sea', 1, 'E')];
  const e = N.emerging(items, now);
  assert.equal(e.length, 1); assert.ok(/Venezuela|Guyana/.test(e[0].label)); assert.equal(e[0].n, 3);
  assert.ok(e[0].ch.c_oil && e[0].ch.c_war, 'oil and conflict channels guessed');
  const sh = N.storyShock(e[0]); assert.ok(sh.ch.c_fear >= 4 && sh.sev >= 0.5 && sh.sev <= 1.6);
});

test('cluster groups one story across outlets; keywords summarise a theme', () => {
  const now = Date.now(), it = (title, site, h) => ({ title, site, ts: now - h * 3600e3 });
  const items = [it('Fed holds rates steady, signals two cuts this year - Reuters', 'Reuters', 1), it('Fed holds rates steady and signals two cuts in 2026 - CNBC', 'CNBC', 2),
    it('Oil jumps as Red Sea attacks disrupt shipping - Bloomberg', 'Bloomberg', 3), it('Fed holds rates steady, signals cuts - WSJ', 'WSJ', 4)];
  const g = N.cluster(items);
  assert.equal(g[0].items.length, 3); assert.equal(g[0].sites, 3); assert.equal(g.length, 2);
  const k = N.keywords(items); assert.ok(k[0].n >= 3 && ['fed', 'holds', 'rates', 'steady', 'signals'].includes(k[0].w));
});
