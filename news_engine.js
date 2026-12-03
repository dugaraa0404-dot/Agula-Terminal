/* ============================================================================
   Agula Terminal — NEWS engine: headline sentiment and geopolitical scenario "heat".
   Plain keyword scoring with recency decay. It is a transparent first filter, NOT language
   understanding: it counts words, it does not read context, and it can be fooled by sarcasm,
   quotes and headlines about the opposite thing. Every score comes with the headlines behind it.
   No DOM, no network: also loads in Node for tests.
   ========================================================================== */
'use strict';

const NEWSE = (() => {
  const isNum = x => typeof x === 'number' && isFinite(x);
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

  // ------------------------------------------------------------- sentiment lexicon (finance headlines)
  const POS = {
    beat: 2, beats: 2, surge: 2, surges: 2, soar: 2, soars: 2, jump: 1.5, jumps: 1.5, rally: 2, rallies: 2, record: 1.5, upgrade: 2, upgraded: 2, outperform: 1.5, raises: 1, raised: 1, boost: 1.5, boosts: 1.5,
    growth: 1, strong: 1.5, stronger: 1.5, profit: 1, profits: 1, gain: 1, gains: 1, win: 1.5, wins: 1.5, approval: 1.5, approved: 1.5, buyback: 1.5, dividend: 0.5, expands: 1, expansion: 1, breakthrough: 2,
    rebound: 1.5, rebounds: 1.5, recovery: 1, optimism: 1.5, bullish: 2, top: 0.5, tops: 1.5, exceeds: 1.5, exceeded: 1.5, accelerates: 1.5, deal: 0.8, partnership: 0.8, ceasefire: 1, easing: 1, cut: 0.2,
  };
  const NEG = {
    miss: -2, misses: -2, missed: -2, plunge: -2.5, plunges: -2.5, tumble: -2, tumbles: -2, slump: -2, slumps: -2, crash: -3, crashes: -3, fall: -1, falls: -1, drop: -1, drops: -1, slide: -1.5, slides: -1.5,
    downgrade: -2, downgraded: -2, underperform: -1.5, warns: -2, warning: -1.5, probe: -1.5, investigation: -1.5, lawsuit: -1.5, sued: -1.5, fraud: -3, recall: -2, bankruptcy: -3, default: -2.5, layoffs: -1.5, layoff: -1.5,
    losses: -1.5, loss: -1.5, weak: -1.5, weaker: -1.5, decline: -1.5, declines: -1.5, fears: -1.5, fear: -1.5, risk: -0.5, risks: -0.5, selloff: -2, 'sell-off': -2, bearish: -2, cuts: -1, shutdown: -1.5, ban: -1.5, bans: -1.5,
    tariff: -1, tariffs: -1, sanctions: -1.5, hack: -2, breach: -2, delay: -1, delays: -1, halt: -1.5, halted: -1.5, slowdown: -1.5, recession: -2.5, inflation: -0.8, strike: -0.5, outage: -1.5, crisis: -2,
  };
  const NEGATORS = new Set(['no', 'not', 'never', 'without', 'fails', 'fail', 'unlikely', 'denies', 'despite', 'avoids', 'averts']);
  const tok = s => String(s || '').toLowerCase().replace(/[’']/g, '').split(/[^a-z\-]+/).filter(Boolean);

  // score one headline in [-1, 1]: sum of word weights (a negator within 2 words before flips the sign and softens it), squashed
  function scoreText(text) {
    const w = tok(text); let s = 0, hits = 0; const found = [];
    w.forEach((x, i) => {
      let v = POS[x] ?? NEG[x]; if (v == null) return;
      if (w.slice(Math.max(0, i - 2), i).some(y => NEGATORS.has(y))) v = -0.7 * v;
      s += v; hits++; found.push(x);
    });
    return { score: Math.tanh(s / 3), hits, words: found };
  }
  const tsOf = it => isNum(it.ts) ? it.ts : (it.date ? (isNum(+it.date) && +it.date < 1e11 ? +it.date * 1000 : Date.parse(it.date)) : NaN);
  const recency = (age, halfH) => Math.pow(0.5, Math.max(age, 0) / (halfH * 3600e3));

  // Aggregate sentiment for a list of news items [{title, summary, ts|date}]. Items older than 14 days or undated count at a low fixed weight.
  function sentiment(items, now = Date.now(), halfH = 48) {
    const rows = []; let sw = 0, ss = 0;
    for (const it of items || []) {
      const t = tsOf(it), age = isNum(t) ? now - t : NaN, w = isNum(age) ? (age > 14 * 864e5 ? 0.05 : recency(age, halfH)) : 0.15;
      const r = scoreText((it.title || '') + ' ' + (it.summary || ''));
      rows.push({ title: it.title, url: it.url, site: it.site, ts: t, score: r.score, hits: r.hits, words: r.words, w });
      if (r.hits) { ss += r.score * w; sw += w; }
    }
    const scored = rows.filter(r => r.hits);
    const mean = sw > 0 ? ss / sw : 0, n = rows.length;
    // confidence: more fresh, opinionated headlines → more confidence; never above 0.8 for a word counter
    const conf = clamp(Math.min(scored.length, 12) / 12 * Math.min(1, sw / 3), 0, 0.8);
    return { score: mean, n, nScored: scored.length, pos: scored.filter(r => r.score > 0.15).length, neg: scored.filter(r => r.score < -0.15).length, conf, rows: rows.sort((a, b) => Math.abs(b.score * b.w) - Math.abs(a.score * a.w)) };
  }

  // ------------------------------------------------------------- geopolitical scenario heat
  // For each GSIM scenario id: the phrases that mark a headline as being about it (weight = how specific), plus words that raise or lower the temperature.
  const SCEN = {
    hormuz: { re: [[/strait of hormuz|hormuz/i, 3], [/tanker.{0,25}(seiz|attack|mine)|persian gulf|gulf of oman/i, 2], [/iran.{0,30}(oil|blockade|navy|ship)/i, 1.5]] },
    taiwan: { re: [[/taiwan strait|taiwan.{0,30}(blockade|drills|invasion|incursion)/i, 3], [/pla |chinese military.{0,30}taiwan|taiwan.{0,20}china/i, 1.5], [/tsmc.{0,30}(risk|threat)/i, 1.5]] },
    rusnato: { re: [[/nato.{0,40}russia|russia.{0,40}nato/i, 3], [/baltic|suwalki|kaliningrad|article 5|drone.{0,20}(poland|romania|estonia|lithuania)/i, 2], [/russia.{0,30}(escalat|mobiliz|missile|nuclear)/i, 1.5]] },
    redsea: { re: [[/red sea|suez canal|bab.el.mandeb/i, 3], [/houthi/i, 3], [/container.{0,25}(reroute|cape of good hope)|shipping.{0,20}(diver|attack)/i, 2]] },
    ustrade: { re: [[/us.{0,6}china.{0,25}(trade|tariff|tech|chip|export control)|trade war|export controls?/i, 2.5], [/tariffs?.{0,30}(china|chinese)|rare earth.{0,25}(ban|curb|restrict)/i, 2], [/section 301|entity list|chip ban/i, 2]] },
    mideast: { re: [[/israel.{0,30}iran|iran.{0,30}israel/i, 3], [/hezbollah|gaza|west bank|tehran.{0,20}(strike|missile)/i, 2], [/middle east.{0,25}(war|escalat|conflict)/i, 2]] },
    korea: { re: [[/north korea|pyongyang|kim jong/i, 3], [/korean peninsula|dmz|icbm|nuclear test/i, 2.5], [/seoul.{0,25}(missile|alert)/i, 1.5]] },
    cyber: { re: [[/cyber.?attack|ransomware|hack(ed|ers)?|data breach/i, 2], [/(bank|exchange|swift|payment|grid|pipeline).{0,30}(outage|cyber|hack|ransom)/i, 3], [/zero.day|state.sponsored/i, 1.5]] },
    glut: { re: [[/opec\+?.{0,30}(output|production|quota|cut|hike|price war)/i, 2.5], [/oil.{0,20}(glut|oversupply|collapse|slump)/i, 3], [/saudi.{0,30}(raise|boost|flood).{0,20}(output|supply)/i, 2.5]] },
    chinahard: { re: [[/china.{0,30}(hard landing|property crisis|evergrande|country garden|deflation|stimulus)/i, 2.5], [/china.{0,25}(gdp|growth|exports?).{0,25}(slow|miss|contract|weak|fall)/i, 2], [/yuan.{0,20}(plunge|slump|weak)|pboc.{0,20}(cut|easing)/i, 1.5]] },
    ukr22: { re: [[/ukraine.{0,40}(russia|invasion|offensive|war)|zaporizhzhia|donbas|crimea/i, 2.5], [/kyiv|kiev.{0,20}(strike|attack)/i, 2]] },
    nuclear: { re: [[/nuclear.{0,30}(threat|escalat|weapon|warhead|test|alert|doctrine)/i, 3], [/dirty bomb|tactical nuclear|nuclear (button|war)/i, 3]] },
  };
  const UP = /(attack|strike|missile|blockade|seiz|invade|invasion|escalat|mobiliz|clash|war\b|killed|shell|sanction|threat|warn|tension|drill|retaliat|closure|closed|ban|halt|surge in|buildup|deploy|explosion|drone)/i;
  const DOWN = /(ceasefire|cease-fire|truce|talks|negotiat|de-escalat|deal|agreement|reopen|resum|easing|withdraw|peace|diplomat|summit|truce|restor)/i;
  const BASE = 6;                                           // weighted fresh headlines at which a theme reads 50

  // Heat per scenario: 0 (quiet) to 100 (everything is about it), plus an escalation tone (-1 calming .. +1 escalating) and the headlines that drove it.
  function scenarioHeat(items, now = Date.now(), halfH = 36) {
    const out = {}; const seen = new Set();
    for (const id of Object.keys(SCEN)) out[id] = { id, raw: 0, n: 0, up: 0, down: 0, top: [] };
    for (const it of items || []) {
      const title = (it.title || ''), key = title.toLowerCase().replace(/\W+/g, ' ').trim().slice(0, 80); if (!title || seen.has(key)) continue; seen.add(key);
      const t = tsOf(it), age = isNum(t) ? now - t : 3 * 864e5, w = age > 10 * 864e5 ? 0.02 : recency(age, halfH), text = title + ' ' + (it.summary || '');
      const up = UP.test(text), dn = DOWN.test(text);
      for (const [id, def] of Object.entries(SCEN)) {
        let m = 0; for (const [re, wt] of def.re) if (re.test(text)) m = Math.max(m, wt);
        if (!m) continue;
        const tone = (up ? 1 : 0) - (dn ? 1 : 0), val = w * (m / 3) * (1 + 0.35 * tone);
        const o = out[id]; o.raw += Math.max(val, 0.02 * w); o.n++; if (tone > 0) o.up++; else if (tone < 0) o.down++;
        o.top.push({ title, url: it.url, site: it.site, ts: t, w: val, tone });
      }
    }
    for (const o of Object.values(out)) {
      o.heat = Math.round(100 * (1 - Math.exp(-o.raw / BASE * Math.LN2)));
      o.tone = o.n ? clamp((o.up - o.down) / o.n, -1, 1) : 0; o.top.sort((a, b) => b.w - a.w); o.top = o.top.slice(0, 5);
    }
    return out;
  }

  // ------------------------------------------------------------- heat over time
  // Rebuild hourly heat from an archive of headlines: the heat at time T uses only headlines published (or first seen) by T,
  // aged from T. Same scoring as scenarioHeat, so the latest point matches the live number.
  const keyOf = title => String(title || '').toLowerCase().replace(/\W+/g, ' ').trim().slice(0, 80);
  function prepare(items) {
    const seen = new Set(), out = [];
    for (const it of items || []) {
      const title = it.title || '', k = keyOf(title); if (!title || seen.has(k)) continue; seen.add(k);
      let t = tsOf(it); if (!isNum(t)) t = isNum(it.first) ? it.first : NaN; if (!isNum(t)) continue;
      const text = title + ' ' + (it.summary || ''), tone = (UP.test(text) ? 1 : 0) - (DOWN.test(text) ? 1 : 0), m = {};
      let any = false; for (const [id, def] of Object.entries(SCEN)) { let w = 0; for (const [re, wt] of def.re) if (re.test(text)) w = Math.max(w, wt); if (w) { m[id] = w; any = true; } }
      out.push({ t, tone, m, any, title, url: it.url, site: it.site });
    }
    return out;
  }
  function heatSeries(items, { from, to = Date.now(), step = 3600e3, halfH = 36 } = {}) {
    const rows = prepare(items).filter(r => r.any); from = from ?? to - 7 * 864e5;
    const ts = []; for (let T = Math.ceil(from / step) * step; T <= to; T += step) ts.push(T); if (!ts.length || ts[ts.length - 1] < to) ts.push(to);
    const h = Object.fromEntries(Object.keys(SCEN).map(id => [id, []]));
    for (const T of ts) {
      const raw = Object.fromEntries(Object.keys(SCEN).map(id => [id, 0]));
      for (const r of rows) {
        if (r.t > T) continue; const age = T - r.t, w = age > 10 * 864e5 ? 0.02 : recency(age, halfH);
        for (const [id, m] of Object.entries(r.m)) { const val = w * (m / 3) * (1 + 0.35 * r.tone); raw[id] += Math.max(val, 0.02 * w); }
      }
      for (const id of Object.keys(SCEN)) h[id].push(Math.round(100 * (1 - Math.exp(-raw[id] / BASE * Math.LN2))));
    }
    const first = rows.length ? Math.min(...rows.map(r => r.t)) : null;
    return { t: ts, h, n: rows.length, first };
  }
  // scenarios whose heat rose by at least `min` points over the last `hours` (or fell, with falls=true)
  function jumps(series, { hours = 6, min = 20, falls = false } = {}) {
    if (!series || series.t.length < 2) return [];
    const ts = series.t, last = ts.length - 1, target = ts[last] - hours * 3600e3;
    let j = 0; while (j < last && ts[j + 1] <= target) j++;
    if (ts[j] > target + 1800e3) return [];          // history does not reach back far enough
    const out = [];
    for (const [id, v] of Object.entries(series.h)) { const d = v[last] - v[j]; if (d >= min || (falls && d <= -min)) out.push({ id, from: v[j], to: v[last], d, hours }); }
    return out.sort((a, b) => Math.abs(b.d) - Math.abs(a.d));
  }

  // ------------------------------------------------------------- emerging stories that match no scenario
  const STOP = new Set(('the a an and or of to in on for with by at from as is are was were be been it its this that these those after over amid into about against than more most new says said say ' +
    'will would could may might can not no yes how why what who when where which while during before under up down out off top latest live update updates news report reports reported video watch ' +
    'world global market markets stock stocks shares price prices year years week weeks day days today tonight month amp us u.s official officials sources source analysis opinion ' +
    'first last next big major key still just also again near new york times reuters bloomberg cnn bbc ap afp guardian post journal people help back time make makes take takes ' +
    'between since without within across around because them they their his her him she he we our you your i me my one two three four five per cent percent minister president government country countries leader leaders').split(' '));
  const CH_GUESS = [
    [/\b(oil|crude|refiner|pipeline|opec|brent)/i, 'c_oil', 2], [/\b(lng|natural gas|gas supply|gas field)/i, 'c_gas', 3], [/\b(shipping|port|canal|strait|tanker|vessel|freight|container)/i, 'c_ship', 4],
    [/\b(chip|semiconductor|foundry)/i, 'c_semi', 5], [/\b(tariff|export control|trade war|trade deal|customs)/i, 'c_trade', 4], [/\bsanction/i, 'c_sanc', 3],
    [/\b(wheat|grain|corn|rice|food|fertili[sz]er)/i, 'c_food', 4], [/\b(lithium|copper|nickel|cobalt|rare earth|mineral|uranium)/i, 'c_metal', 6], [/\b(cyber|hack|ransomware|outage)/i, 'c_cyber', 3],
    [/\b(war|attack|strike|missile|troops|military|coup|clash|drone|bomb|invasion|airstrike|shelling)/i, 'c_war', 4], [/\b(china).{0,30}(economy|growth|property|slowdown|deflation)/i, 'c_cn', -1],
  ];
  function emerging(items, now = Date.now(), { max = 5, minN = 3, halfH = 36 } = {}) {
    const rows = prepare(items).filter(r => !r.any && now - r.t < 4 * 864e5).map(r => ({ ...r, w: recency(now - r.t, halfH), words: new Set(String(r.title).replace(/\s[-–|]\s[^-–|]+$/, '').split(/[^A-Za-z0-9\-]+/).map(x => x.toLowerCase()).filter(x => x.length >= 4 && !STOP.has(x) && !/^\d+$/.test(x))) }));
    const out = []; let pool = rows;
    while (out.length < max && pool.length >= minN) {
      const sc = new Map(), sites = new Map();
      for (const r of pool) for (const k of r.words) { sc.set(k, (sc.get(k) || 0) + r.w); if (!sites.has(k)) sites.set(k, new Set()); sites.get(k).add(r.site || r.url || r.title); }
      const best = [...sc.entries()].filter(([k]) => pool.filter(r => r.words.has(k)).length >= minN && sites.get(k).size >= 2).sort((a, b) => b[1] - a[1])[0];
      if (!best) break;
      const k = best[0], grp = pool.filter(r => r.words.has(k));
      const co = new Map(); for (const r of grp) for (const x of r.words) if (x !== k) co.set(x, (co.get(x) || 0) + 1);
      const second = [...co.entries()].filter(([, c]) => c >= Math.max(2, grp.length * 0.4)).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([x]) => x);
      const raw = grp.reduce((s, r) => s + r.w * (2 / 3) * (1 + 0.35 * r.tone), 0), heat = Math.round(100 * (1 - Math.exp(-Math.max(raw, 0) / BASE * Math.LN2)));
      const up = grp.filter(r => r.tone > 0).length, dn = grp.filter(r => r.tone < 0).length, text = grp.map(r => r.title).join(' ');
      const ch = {}; for (const [re, id, v] of CH_GUESS) if (re.test(text)) ch[id] = v;
      out.push({ key: k, label: [k, ...second].map(x => x[0].toUpperCase() + x.slice(1)).join(' · '), n: grp.length, sites: new Set(grp.map(r => r.site).filter(Boolean)).size, heat, tone: grp.length ? clamp((up - dn) / grp.length, -1, 1) : 0, up, down: dn, ch,
        latest: Math.max(...grp.map(r => r.t)), top: grp.sort((a, b) => b.t - a.t).slice(0, 5).map(r => ({ title: r.title, url: r.url, site: r.site, ts: r.t, tone: r.tone })) });
      const used = new Set(grp); pool = pool.filter(r => !used.has(r));
    }
    return out;
  }
  // a custom-scenario shock vector for an emerging story: guessed channels, a fear spike scaled by heat, severity from heat and tone
  function storyShock(e) {
    const ch = { ...e.ch }; ch.c_fear = Math.round(4 + 14 * (e.heat / 100) * (e.tone > 0.25 ? 1.3 : 1));
    if (!Object.keys(e.ch).length) ch.c_war = 2;
    return { ch, sev: +clamp(0.5 + 1.1 * (e.heat / 100) * (1 + 0.3 * e.tone), 0.5, 1.6).toFixed(2), onset: e.tone > 0.25 ? 3 : 7, dur: 30, hl: 30 };
  }

  // Lift each scenario's yearly probability by its heat. A fully hot theme at strength 1 multiplies the prior by `cap`; cool themes keep their prior.
  // Escalating tone adds a little, calming tone takes a little away. Probabilities are capped at maxP. This nudges priors; it does not forecast.
  function tilt(priors, heat, strength = 0.5, cap = 3, maxP = 0.5) {
    const out = {};
    for (const [id, p] of Object.entries(priors)) {
      const h = heat[id]; if (!h || !(p > 0)) { out[id] = p; continue; }
      const mult = 1 + (cap - 1) * strength * (h.heat / 100) * (1 + 0.25 * h.tone);
      out[id] = Math.min(p * Math.max(mult, 0.5), maxP);
    }
    return out;
  }
  // a plain-English line per hot theme for the radar
  function narrative(h, name) {
    if (!h || h.n === 0) return `${name}: no headlines matched in this batch.`;
    const tone = h.tone > 0.25 ? 'escalating' : h.tone < -0.25 ? 'calming' : 'mixed';
    return `${name}: ${h.n} headline${h.n > 1 ? 's' : ''}, tone ${tone} (${h.up} escalating, ${h.down} calming).`;
  }

  // ------------------------------------------------------------- the same story from several outlets
  // Google News titles end in " - Outlet"; strip that, keep the meaningful words, and group headlines whose word sets overlap
  // by at least `min` (Jaccard). Returns groups, largest first: [{ key, items: [...], sites: n, first, last }].
  const words = t => new Set(tok(String(t || '').replace(/\s[-–|]\s[^-–|]{2,40}$/, '')).filter(x => x.length > 2 && !STOP.has(x)));
  function cluster(items, min = 0.5) {
    const G = [];
    for (const it of items) {
      const w = words(it.title); if (!w.size) continue;
      let best = null, bj = 0;
      for (const g of G) { let inter = 0; for (const x of w) if (g.w.has(x)) inter++; const j = inter / (w.size + g.w.size - inter); if (j > bj) { bj = j; best = g; } }
      if (best && bj >= min) { best.items.push(it); } else G.push({ w, items: [it] });
    }
    return G.map(g => {
      const ts = g.items.map(tsOf).filter(isNum);
      return { key: [...g.w].slice(0, 6).join(' '), items: g.items, sites: new Set(g.items.map(x => x.site || '')).size, first: ts.length ? Math.min(...ts) : NaN, last: ts.length ? Math.max(...ts) : NaN };
    }).sort((a, b) => b.items.length - a.items.length);
  }
  // most frequent meaningful words in a set of headlines (what the theme is about right now)
  function keywords(items, k = 8) {
    const f = new Map(); for (const it of items) for (const x of words(it.title)) f.set(x, (f.get(x) || 0) + 1);
    return [...f.entries()].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]).slice(0, k).map(([w, n]) => ({ w, n }));
  }

  return { scoreText, sentiment, cluster, keywords, scenarioHeat, heatSeries, jumps, emerging, storyShock, tilt, narrative, SCEN_IDS: Object.keys(SCEN), tsOf, POS, NEG };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = NEWSE;
