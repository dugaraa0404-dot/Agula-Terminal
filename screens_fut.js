/* ============================================================================
   Agula Terminal — FUT: futures and perpetuals
   CURVE (term structure now vs 1W / 1M ago, calendar spreads, roll and convenience yield, analyst read)
   SCAN (carry + time-series momentum across 18 markets, risk-balanced sizing)
   SEASONALITY (month-of-year returns of the continuous contract, with sample-size warnings)
   COT (CFTC Commitments of Traders: speculator / commercial positioning, COT index)
   FAIR VALUE (cost of carry) · HEDGE (minimum-variance hedge) · SPECS (contract sizes, P&L) · PERPS (crypto funding, basis)
   Margins change by exchange and by day: type yours in.
   ========================================================================== */
'use strict';

(() => {
  const { panel, kv, $, $$ } = APP;
  const esc = U.esc, D = DERIV, R = RISKE, F = FUTE;
  const errBox = e => `<div class="empty err">${esc(e.message || e)}</div>`;
  const usd = (v, d = 0) => U.isNum(v) ? (v < 0 ? '−$' : '$') + U.fmt(Math.abs(v), d) : '—';
  const pc = (v, d = 1) => { if (!U.isNum(v)) return '—'; const a = (Math.abs(v) * 100).toFixed(d); return (+a === 0 ? '' : v >= 0 ? '+' : '−') + a + '%'; };
  const sint = v => U.isNum(v) ? (v >= 0 ? '+' : '−') + U.fmt(Math.abs(v), 0) : '—';
  const num = (v, d = 2) => U.isNum(v) ? (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(d) : '—';
  const day = t => new Date(t).toISOString().slice(0, 10);
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const TABS = [['curve', 'CURVE'], ['scan', 'SCAN · CARRY + TREND'], ['season', 'SEASONALITY'], ['cot', 'COT POSITIONING'], ['carry', 'FAIR VALUE'], ['hedge', 'HEDGE'], ['specs', 'SPECS & P&L'], ['perps', 'CRYPTO PERPS']];
  // spot-ish symbol and the first-month future used for the hedge tool
  const HEDGE_MAP = { '^GSPC': ['ES=F', 'ES'], '^NDX': ['NQ=F', 'NQ'], '^DJI': ['YM=F', 'YM'], '^RUT': ['RTY=F', 'RTY'], SPY: ['ES=F', 'ES'], QQQ: ['NQ=F', 'NQ'], IWM: ['RTY=F', 'RTY'], 'GC=F': ['GC=F', 'GC'], GLD: ['GC=F', 'GC'], 'CL=F': ['CL=F', 'CL'], USO: ['CL=F', 'CL'], 'BTC-USD': ['BTC=F', 'BTC'], 'ETH-USD': ['ETH=F', 'ETH'] };
  const STORAGE = { CL: 0.03, BZ: 0.03, NG: 0.06, RB: 0.04, HO: 0.04, GC: 0.005, SI: 0.01, HG: 0.02, PL: 0.01, ZC: 0.08, ZW: 0.08, ZS: 0.08 };
  // financial futures: the slope is financing minus a dividend / coupon / foreign rate, not storage and scarcity
  const FINANCIAL = new Set(['ES', 'NQ', 'ZN', 'ZT', 'ZF', 'ZB', 'UB', 'ZQ', '6E', 'BTC', 'ETH']);
  const COT_ROOTS = ['CL', 'BZ', 'NG', 'RB', 'HO', 'GC', 'SI', 'HG', 'PL', 'ZC', 'ZW', 'ZS', 'ES', 'NQ', 'ZT', 'ZF', 'ZN', 'ZB', 'UB', 'ZQ', '6E', 'BTC', 'ETH'];
  let seq = 0;

  const rootSelect = (id, roots, cur, only) => `<select id="${id}">${roots.filter(r => !only || only.includes(r.root)).map(r => `<option value="${r.root}" ${r.root === cur ? 'selected' : ''}>${esc(r.root)} · ${esc(r.name)}</option>`).join('')}</select>`;
  const why = items => items.length ? `<ul class="dk-why">${items.map(([c, t]) => `<li class="${c}">${t}</li>`).join('')}</ul>` : '';

  APP.register('FUT', {
    title: 'Futures & perpetuals · curve, carry + trend scan, seasonality, COT, hedge, crypto funding', global: true,
    async render(root) {
      this.tab = U.store.get('futTab', 'curve'); if (!TABS.some(t => t[0] === this.tab)) this.tab = 'curve';
      root.innerHTML = `<div class="toolbar"><div class="seg" id="fTab">${TABS.map(([k, l]) => `<button data-t="${k}" class="${k === this.tab ? 'on' : ''}">${l}</button>`).join('')}</div></div><div id="fBody"></div>`;
      $('#fTab').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; this.go(b.dataset.t); });
      this.show();
    },
    destroy() { seq++; },
    go(tab) { this.tab = tab; U.store.set('futTab', tab); $$('#fTab button').forEach(x => x.classList.toggle('on', x.dataset.t === tab)); this.show(); },
    show() {
      seq++; const old = $('#fBody'); if (old) { const nb = old.cloneNode(false); old.replaceWith(nb); }   // drop listeners left by the previous tab
      ({ curve: () => this.curve(), scan: () => this.scan(), season: () => this.season(), cot: () => this.cot(), carry: () => this.carry(), hedge: () => this.hedge(), specs: () => this.specs(), perps: () => this.perps() })[this.tab](); },

    // ---------------------------------------------------------------------------------------------- CURVE
    async curve() {
      const body = $('#fBody'), my = seq, root = U.store.get('futRoot', 'CL');
      body.innerHTML = panel('Futures curve', '<div class="muted small">Loading contract list…</div>');
      let roots; try { roots = await HUB.futuresRoots(); } catch (e) { if (my === seq) body.innerHTML = panel('Futures curve', errBox(e)); return; }
      if (my !== seq) return;
      body.innerHTML = panel('Term structure by contract month', `<div class="row wrap"><div class="field"><label>Market</label>${rootSelect('fcRoot', roots, root)}</div>
        <div class="field"><label>Storage cost (% a year, for the convenience-yield estimate)</label><input class="num" type="number" id="fcStor" step="0.5" value="${((STORAGE[root] ?? 0) * 100).toFixed(1)}"></div></div><div id="fcOut"><div class="muted small">Loading prices for each contract month…</div></div>`);
      const go = async () => {
        const r = $('#fcRoot').value; U.store.set('futRoot', r); const out = $('#fcOut'); out.innerHTML = '<div class="muted small">Loading prices for each contract month…</div>';
        let j; try { j = await HUB.futuresCurve(r); } catch (e) { if (my === seq) out.innerHTML = errBox(e); return; }
        if (my !== seq || !$('#fcOut')) return; this.drawCurve(j, +$('#fcStor').value / 100 || 0);
        if (['ZT', 'ZF', 'ZN', 'ZB', 'UB', 'ZQ'].includes(r)) { const n = document.createElement('div'); n.className = 'row mt'; n.innerHTML = r === 'ZQ'
          ? '<button class="btn sm" data-bm="fed">Fed meeting odds from these contracts → BMKT</button>' : '<button class="btn sm" data-bm="basis">Cheapest-to-deliver, basis and implied repo → BMKT</button>';
          n.querySelector('button').addEventListener('click', e => { U.store.set('bmktTab', e.target.dataset.bm); U.store.set('bmktFutRoot', r); APP.open('BMKT'); }); $('#fcOut').prepend(n); }
      };
      $('#fcRoot').addEventListener('change', () => { $('#fcStor').value = ((STORAGE[$('#fcRoot').value] ?? 0) * 100).toFixed(1); go(); }); $('#fcStor').addEventListener('change', go); go();
    },
    drawCurve(j, u) {
      const cs = j.contracts, out = $('#fcOut'), cols = CK.colors(), rf = HUB.rf();
      if (!cs || cs.length < 2) { out.innerHTML = '<div class="empty">Fewer than two live contract months came back, so there is no curve to draw.</div>'; return; }
      const tbl = F.curveTable(cs, rf, u), sm = F.curveSummary(cs), w1 = F.snapshot(cs, 5), m1 = F.snapshot(cs, 21), fin = FINANCIAL.has(j.root);
      const last = cs[cs.length - 1], f1 = cs[0].price;
      // adjacent calendar spreads (near − far) with their own history
      const spreads = cs.slice(0, -1).map((c, i) => {
        const s = F.spreadSeries(c, cs[i + 1]), n = s.length, at = k => n > k ? s[n - 1 - k][1] : null, v = n ? s[n - 1][1] : c.price - cs[i + 1].price;
        return { a: c, b: cs[i + 1], v, pct: c.price / cs[i + 1].price - 1, d1w: at(5) == null ? null : v - at(5), d1m: at(21) == null ? null : v - at(21), z: F.zLast(s), hist: s, n };
      });
      const sp0 = spreads[0];
      // how the curve moved over a month: front-led (prompt shock) or parallel
      const mv = m1 && U.isNum(m1.prices[0]) && U.isNum(m1.prices[cs.length - 1]) ? { front: f1 / m1.prices[0] - 1, back: last.price / m1.prices[cs.length - 1] - 1 } : null;
      const read = [];
      const bw = /backward/.test(sm.shape), ct = /contango/.test(sm.shape);
      read.push([bw ? 'up' : ct ? 'down' : '', `<b>${esc(sm.shape.toUpperCase())}.</b> Rolling a long position from ${esc(cs[0].label)} to ${esc(sm.ref.label)} ${U.isNum(sm.roll12) ? (sm.roll12 >= 0 ? 'earns' : 'costs') + ' about ' + (Math.abs(sm.roll12) * 100).toFixed(1) + '% a year' : 'has no measurable roll'} if the curve keeps this shape. ${fin ? 'For a financial future the slope is mostly financing cost minus the dividend, coupon or foreign interest rate, so it says little about scarcity.' : bw ? 'Backwardation usually means inventories are tight and the market pays for prompt supply.' : ct ? 'Contango usually means supply is ample: storage and financing set the slope, and long-only holders (such as many commodity ETFs) pay it.' : ''}`]);
      if (sm.kink && cs.length > 3) read.push(['key', `The front spread points the other way from the rest of the curve (${esc(cs[0].code)}→${esc(cs[1].code)} ${pc(sm.frontSpreadPct, 2)}, ${esc(cs[1].code)}→${esc(last.code)} ${pc(last.price / cs[1].price - 1, 2)}). A kink like this usually means the tightness, or the glut, is in the prompt month only.`]);
      if (mv) { const gap = mv.front - mv.back; read.push([Math.abs(gap) > 0.02 ? 'key' : '', `Over about a month the front moved ${pc(mv.front)} and the back ${pc(mv.back)}: ${Math.abs(gap) <= 0.02 ? 'a near-parallel shift, which points to a broad repricing rather than a prompt squeeze.' : gap > 0 ? 'a front-led rally. The curve steepened towards backwardation, the usual pattern of a near-term supply shortfall.' : 'a front-led decline. The curve moved towards contango, the usual pattern of near-term oversupply or weak prompt demand.'}`]); }
      if (sp0 && U.isNum(sp0.z)) read.push([Math.abs(sp0.z) > 2 ? 'key' : '', `The front spread (${esc(sp0.a.code)} − ${esc(sp0.b.code)}) is ${num(sp0.v, 3)}, ${sp0.z.toFixed(1)} standard deviations from its ${sp0.n}-day average${Math.abs(sp0.z) > 2 ? ': unusually ' + (sp0.z > 0 ? 'tight (strong prompt)' : 'weak (soft prompt)') + ' for the last three months' : ''}.`]);
      out.innerHTML = `<div class="grid g2"><div><div class="cv tall"><canvas id="fcCv"></canvas></div></div><div class="stack">
          <div class="kvgrid c2">${kv('Curve shape', sm.shape.toUpperCase(), bw ? 'up' : ct ? 'down' : '')}${kv('Front contract', cs[0].label + ' · ' + U.fmtPx(f1))}${kv('Front spread (' + cs[0].code + ' − ' + cs[1].code + ')', num(sp0.v, 3) + ' · ' + pc(sp0.pct, 2), U.cls(sp0.v))}${kv('Roll yield to ' + sm.ref.label + ' (annualised)', pc(sm.roll12), sm.roll12 >= 0 ? 'up' : 'down')}
          ${kv('Back vs front (' + last.label + ')', pc(last.price / f1 - 1))}${kv('Front change, 1 week', w1 && U.isNum(w1.prices[0]) ? pc(f1 / w1.prices[0] - 1) : '—', w1 && U.isNum(w1.prices[0]) ? U.cls(f1 / w1.prices[0] - 1) : '')}${kv('Front change, 1 month', mv ? pc(mv.front) : '—', mv ? U.cls(mv.front) : '')}${kv('Risk-free rate used', U.fmtPct(rf, 2, false))}</div>
          ${why(read)}</div></div>
        <div class="grid g2"><div>${panel('Contracts', `<div class="tblwrap"><table class="tbl"><thead><tr><th>Month</th><th>Symbol</th><th class="r">Price</th><th class="r">1W ago</th><th class="r">vs front</th><th class="r">Roll yield (ann.)</th><th class="r" title="r + storage − the carry the curve implies between this contract and the previous one">${fin ? 'Implied yield' : 'Convenience yield'}</th></tr></thead><tbody>${tbl.map((c, i) => `<tr><td class="key">${esc(c.label)}</td><td class="mono">${esc(c.sym)}</td><td class="r">${U.fmtPx(c.price)}</td><td class="r muted">${w1 && U.isNum(w1.prices[i]) ? U.fmtPx(w1.prices[i]) : '—'}</td><td class="r ${U.cls(c.vsFront)}">${c.vsFront == null ? '—' : pc(c.vsFront)}</td><td class="r ${U.cls(c.roll)}">${c.roll == null ? '—' : pc(c.roll)}</td><td class="r">${c.cy == null ? '—' : pc(c.cy)}</td></tr>`).join('')}</tbody></table></div>`)}</div>
          <div>${panel('Calendar spreads (near − far)', `<div class="tblwrap"><table class="tbl"><thead><tr><th>Spread</th><th class="r">Now</th><th class="r">% of far</th><th class="r">Δ 1W</th><th class="r">Δ 1M</th><th class="r" title="Latest spread versus its own history over the window shown">z (3M)</th></tr></thead><tbody>${spreads.map(s => `<tr><td class="key">${esc(s.a.code)} − ${esc(s.b.code)}</td><td class="r ${U.cls(s.v)}">${num(s.v, 3)}</td><td class="r">${pc(s.pct, 2)}</td><td class="r ${U.cls(s.d1w)}">${num(s.d1w, 3)}</td><td class="r ${U.cls(s.d1m)}">${num(s.d1m, 3)}</td><td class="r ${U.isNum(s.z) && Math.abs(s.z) > 2 ? 'key' : ''}">${U.isNum(s.z) ? s.z.toFixed(1) : '—'}</td></tr>`).join('')}</tbody></table></div>
            <div class="cv sm"><canvas id="fcSp"></canvas></div>`)}</div></div>
        <p class="hint">${esc(j.source)}. Expiring contracts whose last price is stale are dropped. Positive spread = the nearer contract is dearer (backwardation). Convenience yield = risk-free rate + storage − the annualised slope between neighbouring contracts. Spacing uses calendar months, not exact expiry dates.</p>`;
      const series = [{ name: 'Now', data: cs.map((c, i) => [i, c.price]), color: cols.key, points: true, width: 2.2 }];
      if (w1) series.push({ name: '1 week ago (' + day(w1.t).slice(5) + ')', data: w1.prices.map((p, i) => [i, p]), color: cols.accent, width: 1.4, dash: [5, 4] });
      if (m1) series.push({ name: '1 month ago (' + day(m1.t).slice(5) + ')', data: m1.prices.map((p, i) => [i, p]), color: cols.muted, width: 1.2, dash: [2, 3] });
      CK.xy($('#fcCv'), { series, xFmt: v => cs[Math.round(v)] ? cs[Math.round(v)].code : '', xTicks: cs.map((_, i) => i).filter((_, i) => i % Math.ceil(cs.length / 7) === 0), yFmt: v => U.fmtPx(v), legend: true, padL: 66 });
      if (sp0 && sp0.hist.length > 5) CK.xy($('#fcSp'), { series: [{ name: sp0.a.code + ' − ' + sp0.b.code + ' (' + j.unit + ')', data: sp0.hist.map(x => [x[0], x[1]]), color: cols.accent, width: 1.6, fill: true }], xFmt: t => day(t).slice(5), yFmt: v => v.toFixed(Math.abs(v) < 1 ? 3 : 2), hlines: [{ y: 0 }] });
      else { const el = $('#fcSp'); if (el) el.parentElement.innerHTML = '<div class="empty small">Not enough shared history for a spread chart.</div>'; }
    },

    // ---------------------------------------------------------------------------------------------- SCAN
    async scan() {
      const body = $('#fBody'), my = seq, v = U.store.get('futScan', { tv: 10, cap: 1000000, sort: 'score', dir: -1 });
      body.innerHTML = panel('Carry + trend scan', '<div class="muted small">Loading the two nearest contracts and a year of history for every market…</div>');
      let j; try { j = await HUB.futuresScan(); } catch (e) { if (my === seq) body.innerHTML = panel('Carry + trend scan', errBox(e)); return; }
      if (my !== seq) return;
      body.innerHTML = panel('Carry + trend scan · ' + j.markets.length + ' markets', `<div class="row wrap"><div class="field"><label>Target portfolio volatility (% a year)</label><input class="num" type="number" id="fsTv" step="1" min="1" max="40" value="${v.tv}"></div>
          <div class="field"><label>Capital ($)</label><input class="num" type="number" id="fsCap" step="100000" min="10000" value="${v.cap}"></div></div><div id="fsOut"></div>`);
      const draw = () => {
        const out = $('#fsOut'); if (!out) return;
        const tv = Math.max(1, +$('#fsTv').value || 10), cap = Math.max(1e4, +$('#fsCap').value || 1e6); Object.assign(v, { tv, cap }); U.store.set('futScan', v);
        const s = F.scan(j.markets, { targetVol: tv / 100, capital: cap }), cols = CK.colors();
        const key = { score: r => r.score, carry: r => r.carry, mom: r => r.mom, r3m: r => r.trend && r.trend.r3m, vol: r => r.vol, weight: r => r.weight, root: r => r.root }[v.sort] || (r => r.score);
        const rows = [...s.rows].sort((a, b) => { const x = key(a), y = key(b); if (typeof x === 'string') return v.dir * (x < y ? -1 : 1); return v.dir * ((U.isNum(x) ? x : -1e9) - (U.isNum(y) ? y : -1e9)); });
        const longs = s.rows.filter(r => r.agree && r.signal > 0), shorts = s.rows.filter(r => r.agree && r.signal < 0), split = s.rows.filter(r => !r.agree && U.isNum(r.carry) && U.isNum(r.mom));
        const bySec = {}; s.rows.forEach(r => { if (U.isNum(r.weight)) bySec[r.sector] = (bySec[r.sector] || 0) + Math.abs(r.weight); });
        const topSec = Object.entries(bySec).sort((a, b) => b[1] - a[1])[0], gapped = s.rows.filter(r => r.trend && r.trend.gaps > 0), short12 = s.rows.filter(r => r.trend && !r.trend.full12);
        const notes = [];
        if (longs.length || shorts.length) notes.push(['up', `Carry and trend agree on <b>${longs.length}</b> long${longs.length === 1 ? '' : 's'} (${longs.map(r => esc(r.root)).join(', ') || 'none'}) and <b>${shorts.length}</b> short${shorts.length === 1 ? '' : 's'} (${shorts.map(r => esc(r.root)).join(', ') || 'none'}). Agreement is where the two premia have historically reinforced each other.`]);
        if (split.length) notes.push(['', `They disagree on ${split.map(r => esc(r.root)).join(', ')}: those get no position in this simple rule (signal 0). A trader leaning on one premium would size them at half weight.`]);
        if (topSec && s.gross > 0 && topSec[1] / s.gross > 0.4) notes.push(['key', `${esc(topSec[0])} is ${(topSec[1] / s.gross * 100).toFixed(0)}% of gross risk. Markets in one sector move together, so the real volatility will be above the ${tv}% target. Cap a sector or scale it down.`]);
        notes.push(['', `Gross exposure ${(s.gross * 100).toFixed(0)}% of capital, net ${pc(s.net, 0)}. Weights assume zero correlation between markets; real portfolios usually come out 1.3–2× more volatile than this target.`]);
        if (gapped.length) notes.push(['down', `Possible roll jumps in the continuous series of ${gapped.map(r => esc(r.root)).join(', ')} (one-day moves above 6σ). Momentum and volatility for those are distorted: check the CURVE tab before trading them.`]);
        if (short12.length) notes.push(['', `Less than a year of history for ${short12.map(r => esc(r.root)).join(', ')}: momentum uses a shorter 6-1 month window.`]);
        if (j.missing && j.missing.length) notes.push(['', `No data came back for ${j.missing.map(esc).join(', ')}.`]);
        const th = (k, l, cls = 'r', title = '') => `<th class="${cls} sortable" data-s="${k}" ${title ? `title="${title}"` : ''}>${l}${v.sort === k ? (v.dir < 0 ? ' ▾' : ' ▴') : ''}</th>`;
        out.innerHTML = `<div class="kvgrid c4">${kv('Markets with data', String(s.rows.length))}${kv('Both signals long', String(longs.length), 'up')}${kv('Both signals short', String(shorts.length), 'down')}${kv('Signals disagree', String(split.length))}
            ${kv('Gross exposure', (s.gross * 100).toFixed(0) + '% of capital')}${kv('Net exposure', pc(s.net, 0), U.cls(s.net))}${kv('Strongest long score', rows.length ? esc(s.rows[0].root) + ' · ' + num(s.rows[0].score) : '—', 'up')}${kv('Strongest short score', s.rows.length ? esc(s.rows[s.rows.length - 1].root) + ' · ' + num(s.rows[s.rows.length - 1].score) : '—', 'down')}</div>
          <div class="grid g2"><div class="cv tall"><canvas id="fsQ"></canvas></div><div class="cv tall"><canvas id="fsB"></canvas></div></div>
          <div class="tblwrap"><table class="tbl" id="fsTbl"><thead><tr>${th('root', 'Market', '')}<th>Sector</th><th>Front → next</th>${th('carry', 'Carry (ann.)', 'r', 'Annualised roll yield between the two nearest contracts: positive = backwardation')}${th('mom', '12-1M mom.', 'r', 'Return over the last 12 months, skipping the latest month')}${th('r3m', '3M')}<th class="r">1M</th>${th('vol', 'Vol (63d)')}<th>Trend</th>${th('score', 'Score', 'r', 'Average of the cross-sectional z-scores of carry and momentum')}<th class="r">Signal</th>${th('weight', 'Weight', 'r', 'Share of capital, risk-balanced to the target volatility')}<th class="r">Contracts</th></tr></thead><tbody>
          ${rows.map(r => { const t = r.trend || {}; return `<tr data-root="${esc(r.root)}" class="click"><td class="key">${esc(r.root)} <span class="muted small">${esc(r.name)}</span></td><td class="muted">${esc(r.sector)}</td><td class="mono small">${r.front ? U.fmtPx(r.front.price) + ' → ' + U.fmtPx(r.next.price) : '—'}</td><td class="r ${U.cls(r.carry)}">${pc(r.carry)}</td><td class="r ${U.cls(r.mom)}">${pc(r.mom)}</td><td class="r ${U.cls(t.r3m)}">${pc(t.r3m)}</td><td class="r ${U.cls(t.r1m)}">${pc(t.r1m)}</td><td class="r">${U.isNum(r.vol) ? (r.vol * 100).toFixed(0) + '%' : '—'}</td><td class="small">${t.above200 == null ? '—' : (t.above200 ? '<span class="up">▲200d</span>' : '<span class="down">▼200d</span>') + (t.above50 == null ? '' : t.above50 ? ' <span class="up">▲50d</span>' : ' <span class="down">▼50d</span>')}${t.gaps ? ' <span class="key" title="possible roll jump">⚠</span>' : ''}</td><td class="r ${U.cls(r.score)}">${num(r.score)}</td><td class="r ${r.signal > 0 ? 'up' : r.signal < 0 ? 'down' : 'muted'}">${r.signal > 0 ? (r.agree ? 'LONG' : 'long (1 signal)') : r.signal < 0 ? (r.agree ? 'SHORT' : 'short (1 signal)') : 'flat'}</td><td class="r ${U.cls(r.weight)}">${U.isNum(r.weight) ? pc(r.weight, 0) : '—'}</td><td class="r">${U.isNum(r.contracts) ? r.contracts.toFixed(Math.abs(r.contracts) < 1 ? 2 : 1) : '—'}</td></tr>`; }).join('')}</tbody></table></div>
          ${why(notes)}
          <p class="hint">${esc(j.source)}. Carry = ln(F1 ÷ F2) × 12 ÷ months between them. Momentum = 12-month return skipping the last month. Weight = average sign of the two signals × (target vol ÷ √N) ÷ the market's own 63-day volatility. Contract counts use these multipliers: ${Object.entries(F.MULT).map(([k, m]) => k + ' ' + U.fmt(m, 0)).join(', ')}. Carry and trend premia across futures are documented in Koijen, Moskowitz, Pedersen & Vrugt (2018, “Carry”) and Moskowitz, Ooi & Pedersen (2012, “Time series momentum”). Both have had multi-year drawdowns. Costs, slippage and correlations are not modelled, and nothing here is a forecast. Click a row to open its curve.</p>`;
        $('#fsTbl thead').addEventListener('click', e => { const h = e.target.closest('[data-s]'); if (!h) return; const k = h.dataset.s; v.dir = v.sort === k ? -v.dir : (k === 'root' ? 1 : -1); v.sort = k; U.store.set('futScan', v); draw(); });
        $('#fsTbl tbody').addEventListener('click', e => { const tr = e.target.closest('tr[data-root]'); if (!tr) return; U.store.set('futRoot', tr.dataset.root); this.go('curve'); });
        const pts = s.rows.filter(r => U.isNum(r.carry) && U.isNum(r.mom)).map(r => [r.carry * 100, r.mom * 100, r.agree ? (r.signal > 0 ? cols.up : cols.down) : cols.muted, 4, r.root]);
        if (pts.length) CK.xy($('#fsQ'), { series: [{ name: 'carry (x) vs 12-1M momentum (y), %', type: 'scatter', data: pts }], hlines: [{ y: 0 }], vlines: [{ x: 0 }], xFmt: x => x.toFixed(0) + '%', yFmt: y => y.toFixed(0) + '%', hover: false, xLabel: 'top-right: both long · bottom-left: both short' });
        const sc = s.rows.filter(r => U.isNum(r.score)); CK.bars($('#fsB'), { horizontal: true, labels: sc.map(r => r.root), values: sc.map(r => r.score), fmt: x => x.toFixed(2), padL: 48 });
      };
      $('#fsTv').addEventListener('change', draw); $('#fsCap').addEventListener('change', draw); draw();
    },

    // ---------------------------------------------------------------------------------------------- SEASONALITY
    async season() {
      const body = $('#fBody'), my = seq, root = U.store.get('futSeason', U.store.get('futRoot', 'CL'));
      body.innerHTML = panel('Seasonality', '<div class="muted small">Loading…</div>');
      let roots; try { roots = await HUB.futuresRoots(); } catch (e) { if (my === seq) body.innerHTML = panel('Seasonality', errBox(e)); return; }
      if (my !== seq) return;
      body.innerHTML = panel('Month-of-year seasonality · continuous front contract', `<div class="row wrap"><div class="field"><label>Market</label>${rootSelect('fzRoot', roots, root)}</div><div class="field"><label>Years to show in the heat map</label><select id="fzYrs">${[10, 15, 20, 30].map(n => `<option ${n === U.store.get('futSeasonYrs', 15) ? 'selected' : ''}>${n}</option>`).join('')}</select></div></div><div id="fzOut"></div>`);
      const go = async () => {
        const r = $('#fzRoot').value, out = $('#fzOut'); U.store.set('futSeason', r); U.store.set('futSeasonYrs', +$('#fzYrs').value); out.innerHTML = '<div class="muted small">Loading monthly history…</div>';
        let bars; try { bars = await HUB.history(r + '=F', 'MAX'); } catch (e) { if (my === seq) out.innerHTML = errBox(e); return; }
        if (my !== seq || !$('#fzOut')) return;
        const s = F.seasonality(bars); if (!s) { out.innerHTML = '<div class="empty">Fewer than 25 monthly bars: not enough history for seasonality.</div>'; return; }
        const now = new Date().getUTCMonth(), cur = s.months[now], nxt = s.months[(now + 1) % 12], cols = CK.colors(), name = (roots.find(x => x.root === r) || {}).name || r;
        const sig = s.months.filter(m => U.isNum(m.t) && Math.abs(m.t) >= 2), best = [...s.months].filter(m => U.isNum(m.mean)).sort((a, b) => b.mean - a.mean);
        const read = [];
        read.push([cur.mean > 0 ? 'up' : 'down', `<b>${MON[now]}</b> has averaged ${pc(cur.mean)} (median ${pc(cur.median)}), up in ${U.fmtPct(cur.hit, 0, false)} of ${cur.n} years, t = ${U.isNum(cur.t) ? cur.t.toFixed(1) : '—'}. ${s.mtd ? 'This month so far: ' + pc(s.mtd.r) + '.' : ''}`]);
        read.push([nxt.mean > 0 ? 'up' : 'down', `<b>${MON[(now + 1) % 12]}</b> next: average ${pc(nxt.mean)}, up ${U.fmtPct(nxt.hit, 0, false)} of the time (${nxt.n} years).`]);
        if (best.length > 1) read.push(['', `Strongest month on average: ${MON[best[0].m]} (${pc(best[0].mean)}); weakest: ${MON[best[best.length - 1].m]} (${pc(best[best.length - 1].mean)}). The average month: ${pc(s.allMean, 2)}, up ${U.fmtPct(s.allHit, 0, false)} of the time.`]);
        read.push([sig.length ? 'key' : '', sig.length ? `${sig.map(m => MON[m.m]).join(', ')} ${sig.length === 1 ? 'has' : 'have'} |t| ≥ 2. With 12 months tested, about one in two markets will show one such month by chance alone, so treat it as a hypothesis that needs a physical reason (harvest, heating or driving season, index rolls).` : 'No month has |t| ≥ 2: the month-to-month differences are within what chance would produce.']);
        const yrs = Math.min(+$('#fzYrs').value, s.years.length), Y = s.years.slice(-yrs).reverse(), G = s.grid.slice(-yrs).reverse();
        out.innerHTML = `<div class="kvgrid c4">${kv('History', s.from + '–' + s.to + ' · ' + s.n + ' months')}${kv(MON[now] + ' average', pc(cur.mean), U.cls(cur.mean))}${kv(MON[now] + ' hit rate', U.fmtPct(cur.hit, 0, false))}${kv('Month to date', s.mtd ? pc(s.mtd.r) : '—', s.mtd ? U.cls(s.mtd.r) : '')}</div>${why(read)}
          <div class="grid g2"><div>${panel('Average return by calendar month', '<div class="cv tall"><canvas id="fzBar"></canvas></div>')}</div><div>${panel('Hit rate (share of years up)', '<div class="cv tall"><canvas id="fzHit"></canvas></div>')}</div></div>
          ${panel(`Monthly returns, last ${yrs} years · ${esc(name)}`, `<div class="cv" style="height:${Math.max(220, 22 * yrs + 40)}px"><canvas id="fzHm"></canvas></div>`)}
          ${panel('Statistics by month', `<div class="tblwrap"><table class="tbl"><thead><tr><th>Month</th><th class="r">Years</th><th class="r">Mean</th><th class="r">Median</th><th class="r">Up %</th><th class="r" title="mean ÷ (sd ÷ √n)">t-stat</th><th class="r">Best</th><th class="r">Worst</th></tr></thead><tbody>${s.months.map(m => `<tr class="${m.m === now ? 'sel' : ''}"><td class="key">${MON[m.m]}</td><td class="r">${m.n}</td><td class="r ${U.cls(m.mean)}">${pc(m.mean)}</td><td class="r ${U.cls(m.median)}">${pc(m.median)}</td><td class="r">${U.fmtPct(m.hit, 0, false)}</td><td class="r ${U.isNum(m.t) && Math.abs(m.t) >= 2 ? 'key' : ''}">${U.isNum(m.t) ? m.t.toFixed(2) : '—'}</td><td class="r up">${pc(m.best)}</td><td class="r down">${pc(m.worst)}</td></tr>`).join('')}</tbody></table></div>`)}
          <p class="hint">Yahoo Finance continuous front contract (${esc(r)}=F), monthly closes. It switches to the next contract at expiry, so in a steep curve part of each month's return is a roll jump, not a price change. The current month is left out of the statistics. A seasonal tendency is not a forecast: small samples and testing 12 months at once produce patterns by chance.</p>`;
        CK.bars($('#fzBar'), { labels: MON, values: s.months.map(m => U.isNum(m.mean) ? m.mean * 100 : 0), fmt: x => x.toFixed(1) + '%', colors: s.months.map(m => m.m === now ? cols.key : (m.mean >= 0 ? cols.up : cols.down)) });
        CK.bars($('#fzHit'), { labels: MON, values: s.months.map(m => U.isNum(m.hit) ? m.hit * 100 - 50 : 0), fmt: x => (x + 50).toFixed(0) + '%', colors: s.months.map(m => m.m === now ? cols.key : (m.hit >= 0.5 ? cols.up : cols.down)) });
        CK.heatmap($('#fzHm'), { rows: Y.map(String), cols: MON, values: G, color: x => CK.divergingColor(x, 0.1), fmt: x => U.isNum(x) ? (x * 100).toFixed(1) : '', padL: 44 });
      };
      $('#fzRoot').addEventListener('change', go); $('#fzYrs').addEventListener('change', go); go();
    },

    // ---------------------------------------------------------------------------------------------- COT
    async cot() {
      const body = $('#fBody'), my = seq, cur = U.store.get('futCot', COT_ROOTS.includes(U.store.get('futRoot', 'CL')) ? U.store.get('futRoot', 'CL') : 'CL');
      body.innerHTML = panel('Commitments of Traders', '<div class="muted small">Loading…</div>');
      let roots; try { roots = await HUB.futuresRoots(); } catch (e) { if (my === seq) body.innerHTML = panel('Commitments of Traders', errBox(e)); return; }
      if (my !== seq) return;
      body.innerHTML = panel('CFTC Commitments of Traders · who holds the futures', `<div class="row wrap"><div class="field"><label>Market</label>${rootSelect('fkRoot', roots, cur, COT_ROOTS)}</div><div class="field"><label>Look-back for the COT index</label><select id="fkLb">${[[52, '1 year'], [104, '2 years'], [156, '3 years']].map(([n, l]) => `<option value="${n}" ${n === U.store.get('futCotLb', 156) ? 'selected' : ''}>${l}</option>`).join('')}</select></div></div><div id="fkOut"></div>`);
      const go = async () => {
        const r = $('#fkRoot').value, lb = +$('#fkLb').value, out = $('#fkOut'); U.store.set('futCot', r); U.store.set('futCotLb', lb); out.innerHTML = '<div class="muted small">Loading weekly reports from the CFTC…</div>';
        let j, px = null; try { [j, px] = await Promise.all([HUB.futuresCot(r), HUB.history(r + '=F', '1W').catch(() => null)]); } catch (e) { if (my === seq) out.innerHTML = errBox(e) + '<p class="hint">The CFTC public reporting site sometimes rate-limits or is down for maintenance; try again in a few minutes.</p>'; return; }
        if (my !== seq || !$('#fkOut')) return;
        const c = F.cot(j.rows, lb); if (!c) { out.innerHTML = '<div class="empty">Fewer than 8 weekly reports came back.</div>'; return; }
        const L = c.last, cols = CK.colors(), t = x => Date.parse(x.date + 'T00:00:00Z'), w = c.rows.slice(-lb);
        // price change over the last 4 reports, to compare with the positioning change
        let p4 = null; if (px && px.length > 5) { const t4 = t(c.rows[Math.max(0, c.rows.length - 5)]); const a = px.filter(b => b.t <= t4 + 3 * 864e5).pop(), b = px[px.length - 1]; if (a && b) p4 = b.c / a.c - 1; }
        const spec4 = c.rows.length > 4 ? L.spec - c.rows[c.rows.length - 5].spec : null;
        const read = [[c.extreme ? 'key' : c.specIdx >= 70 ? 'up' : c.specIdx <= 30 ? 'down' : '', `<b>COT index ${U.isNum(c.specIdx) ? c.specIdx.toFixed(0) : '—'}</b> (0 = most short, 100 = most long over ${c.weeks} weeks): ${esc(c.reading)}. Net speculative position ${U.fmt(L.spec, 0)} contracts, ${pc(L.specPct)} of open interest${U.isNum(c.specZ) ? ', z = ' + c.specZ.toFixed(1) : ''}.`]];
        if (c.extreme) read.push(['key', `Positioning at an extreme is a crowding warning, not a timing signal: during strong trends speculators stay extreme for months. It has mattered most when the price trend starts to turn and the crowded side has to exit.`]);
        if (U.isNum(p4) && U.isNum(spec4) && Math.sign(p4) !== Math.sign(spec4) && Math.abs(p4) > 0.02) read.push(['key', `Divergence: price ${pc(p4)} over four weeks while speculators ${spec4 > 0 ? 'added' : 'cut'} ${U.fmt(Math.abs(spec4), 0)} net longs. ${spec4 > 0 ? 'Buying into a falling price' : 'Selling into a rising price'} often means ${spec4 > 0 ? 'bottom-picking' : 'short covering is finished or profit-taking'}; watch whether the price confirms.`]);
        else if (U.isNum(p4) && U.isNum(spec4)) read.push(['', `Price ${pc(p4)} over four weeks with speculators ${spec4 >= 0 ? 'adding' : 'cutting'} ${U.fmt(Math.abs(spec4), 0)} net longs: ${Math.abs(p4) <= 0.02 ? 'the price has barely moved, so the change in positioning has not been tested yet.' : 'positioning is following the trend.'}`]);
        if (U.isNum(L.comm)) read.push(['', `Commercials (producers, merchants, hedgers) are net ${L.comm >= 0 ? 'long' : 'short'} ${U.fmt(Math.abs(L.comm), 0)} (${pc(L.commPct)} of OI, index ${U.isNum(c.commIdx) ? c.commIdx.toFixed(0) : '—'}). They hedge physical exposure and mostly take the other side of speculators, adding short hedges as prices rise and lifting them as prices fall, so their position usually moves against the price.`]);
        if (U.isNum(c.oiChg4w)) read.push([Math.abs(c.oiChg4w) > 0.08 ? 'key' : '', `Open interest ${pc(c.oiChg4w)} over four weeks: ${c.oiChg4w > 0.08 ? 'new money is coming in, so the current move has participation.' : c.oiChg4w < -0.08 ? 'positions are being closed, so the move is driven by exits rather than new conviction.' : 'roughly steady.'}`]);
        out.innerHTML = `<div class="kvgrid c4">${kv('Report date (positions as of Tuesday)', L.date)}${kv('Open interest', U.fmt(L.oi, 0))}${kv('Speculators net', U.fmt(L.spec, 0) + ' · ' + pc(L.specPct), U.cls(L.spec))}${kv('Change on the week', sint(c.specChg), U.cls(c.specChg))}
            ${kv('COT index, speculators', U.isNum(c.specIdx) ? c.specIdx.toFixed(0) + ' / 100' : '—', c.extreme ? 'key' : '')}${kv('Commercials net', U.isNum(L.comm) ? U.fmt(L.comm, 0) + ' · ' + pc(L.commPct) : '—', U.cls(L.comm))}${kv('Small traders net', U.isNum(L.small) ? U.fmt(L.small, 0) : '—')}${kv('Open interest, 4 weeks', pc(c.oiChg4w), U.cls(c.oiChg4w))}</div>
          ${why(read)}
          <div class="grid g2"><div>${panel('Net positions, % of open interest', '<div class="cv tall"><canvas id="fkPct"></canvas></div>')}</div><div>${panel('COT index (speculators) and price', '<div class="cv sm"><canvas id="fkIdx"></canvas></div><div class="cv sm"><canvas id="fkPx"></canvas></div>')}</div></div>
          ${panel('Recent reports', `<div class="tblwrap"><table class="tbl"><thead><tr><th>Date</th><th class="r">Open interest</th><th class="r">Spec long</th><th class="r">Spec short</th><th class="r">Spec net</th><th class="r">% OI</th><th class="r">Comm. net</th><th class="r">Small net</th></tr></thead><tbody>${c.rows.slice(-10).reverse().map(x => `<tr><td class="key">${x.date}</td><td class="r">${U.fmt(x.oi, 0)}</td><td class="r">${U.fmt(x.ncLong, 0)}</td><td class="r">${U.fmt(x.ncShort, 0)}</td><td class="r ${U.cls(x.spec)}">${U.fmt(x.spec, 0)}</td><td class="r">${pc(x.specPct)}</td><td class="r ${U.cls(x.comm)}">${U.isNum(x.comm) ? U.fmt(x.comm, 0) : '—'}</td><td class="r">${U.isNum(x.small) ? U.fmt(x.small, 0) : '—'}</td></tr>`).join('')}</tbody></table></div>`)}
          <p class="hint">${esc(j.source)} · ${esc(j.market)} (CFTC code ${esc(j.code)}). Reports are released on Friday for the previous Tuesday, so they are 3 days old when published. Non-commercial = large speculators (funds, CTAs); commercial = hedgers; small = positions below the reporting threshold. COT index = (latest − lowest) ÷ (highest − lowest) of net % OI over the look-back.</p>`;
        // a rolling COT index so the history can be read the same way as the latest value
        const idxSeries = c.rows.map((x, i) => { const win = c.rows.slice(Math.max(0, i - lb + 1), i + 1).map(y => y.specPct), lo = Math.min(...win), hi = Math.max(...win); return win.length >= 26 && hi > lo ? [t(x), (x.specPct - lo) / (hi - lo) * 100] : [t(x), null]; });
        CK.xy($('#fkPct'), { series: [{ name: 'Speculators', data: w.map(x => [t(x), x.specPct * 100]), color: cols.accent, width: 2 }, { name: 'Commercials', data: w.map(x => [t(x), U.isNum(x.commPct) ? x.commPct * 100 : null]), color: cols.key, width: 1.6 }, { name: 'Small traders', data: w.map(x => [t(x), U.isNum(x.small) ? x.small / x.oi * 100 : null]), color: cols.muted, width: 1.2, dash: [3, 3] }], xFmt: v => day(v).slice(0, 7), yFmt: v => v.toFixed(0) + '%', hlines: [{ y: 0 }] });
        CK.xy($('#fkIdx'), { series: [{ name: 'COT index (rolling ' + lb + 'w)', data: idxSeries.slice(-lb), color: cols.accent, width: 1.6 }], xFmt: v => day(v).slice(0, 7), yFmt: v => v.toFixed(0), ymin: 0, ymax: 100, hlines: [{ y: 90, label: 'crowded long' }, { y: 10, label: 'crowded short' }] });
        const t0 = t(w[0]); if (px && px.length) CK.xy($('#fkPx'), { series: [{ name: r + '=F weekly close', data: px.filter(b => b.t >= t0).map(b => [b.t, b.c]), color: cols.key, width: 1.4 }], xFmt: v => day(v).slice(0, 7), yFmt: v => U.fmtPx(v) });
        else { const el = $('#fkPx'); if (el) el.parentElement.innerHTML = '<div class="empty small">No price history for this market.</div>'; }
      };
      $('#fkRoot').addEventListener('change', go); $('#fkLb').addEventListener('change', go); go();
    },

    // ---------------------------------------------------------------------------------------------- CARRY
    carry() {
      const body = $('#fBody'), v = U.store.get('futCarry', { S: 100, r: +(HUB.rf() * 100).toFixed(2), y: 2, u: 0, days: 90, F: 101.2 });
      body.innerHTML = panel('Fair value of a future (cost of carry)', `<div class="grid g2"><div class="stack"><div class="fields">${[['S', 'Spot price', 'number', 0.01], ['r', 'Interest rate % a year', 'number', 0.05], ['y', 'Dividend or convenience yield % a year', 'number', 0.05], ['u', 'Storage cost % a year', 'number', 0.05], ['days', 'Days to expiry', 'number', 1], ['F', 'Observed futures price', 'number', 0.01]].map(([k, l, t, st]) => `<div class="field"><label>${l}</label><input class="num" type="${t}" data-k="${k}" step="${st}" value="${v[k]}"></div>`).join('')}</div>
        <p class="hint">F = S · e^((r − y + u) · T), continuous compounding. For an equity index, y is the dividend yield; for a commodity, y is the convenience yield and u the storage cost; for FX, r minus the foreign rate is the carry.</p></div><div id="fcarOut"></div></div>`);
      const calc = () => {
        const x = {}; $$('[data-k]').forEach(el => { x[el.dataset.k] = +el.value; }); U.store.set('futCarry', x); const T = Math.max(x.days, 1) / 365, fair = D.fairFutures(x.S, x.r / 100, x.y / 100, x.u / 100, T), gap = x.F - fair;
        const ic = D.impliedCarry(x.F, x.S, T), cy = D.impliedConvenience(x.F, x.S, T, x.r / 100, x.u / 100), ba = D.basisAnnual(x.F, x.S, T);
        $('#fcarOut').innerHTML = `<div class="kvgrid c2">${kv('Theoretical futures price', U.fmtPx(fair))}${kv('Observed minus theoretical', (gap >= 0 ? '+' : '') + gap.toFixed(3) + ' (' + pc(gap / fair, 2) + ')', Math.abs(gap / fair) > 0.003 ? (gap > 0 ? 'down' : 'up') : '')}${kv('Basis (futures − spot)', (x.F - x.S >= 0 ? '+' : '') + (x.F - x.S).toFixed(3))}${kv('Basis, annualised', pc(ba))}${kv('Carry implied by the price', pc(ic, 2))}${kv('Implied yield (y − u)', pc(x.r / 100 - ic, 2))}${kv('Implied convenience yield', pc(cy, 2))}</div>
          <p class="note">${Math.abs(gap / fair) < 0.003 ? 'The observed price is within 0.3% of fair value: no arbitrage after costs is likely.' : gap > 0 ? 'The future is ABOVE fair value. In theory: buy the spot, store or finance it, and sell the future (cash-and-carry), if costs and the real yield match these inputs.' : 'The future is BELOW fair value. In theory: sell the spot short, lend the proceeds and buy the future (reverse cash-and-carry), if the spot can be borrowed and the yield matches these inputs.'} Real gaps are often explained by borrow costs, dividend surprises and bid-ask spreads.</p>`;
      };
      body.addEventListener('input', calc); calc();
    },

    // ---------------------------------------------------------------------------------------------- HEDGE
    async hedge() {
      const body = $('#fBody'), my = seq, sym = APP.state.sym, d = HEDGE_MAP[sym] || [sym, null], v = U.store.get('futHedge:' + sym, { fut: d[0], root: d[1] || 'ES', exposure: 1000000 });
      body.innerHTML = panel('Minimum-variance hedge', `<div class="row wrap"><div class="field"><label>Asset you hold</label><input class="txt" id="fhAsset" value="${esc(sym)}" readonly></div><div class="field"><label>Hedge with this future (Yahoo symbol)</label><input class="txt" id="fhFut" value="${esc(v.fut)}"></div>
        <div class="field"><label>Contract spec</label><select id="fhRoot">${D.SPECS.map(s => `<option value="${s.root}" ${s.root === v.root ? 'selected' : ''}>${s.root} · ${esc(s.name)}</option>`).join('')}</select></div><div class="field"><label>Exposure to hedge ($)</label><input class="num" type="number" id="fhExp" step="10000" value="${v.exposure}"></div><div class="field"><label>&nbsp;</label><button class="btn" id="fhGo">Calculate</button></div></div><div id="fhOut"><div class="muted small">Press Calculate. Change the symbol in the command line to hedge something else.</div></div>`);
      const go = async () => {
        const fut = HUB.resolve($('#fhFut').value), root = $('#fhRoot').value, exposure = +$('#fhExp').value || 0, out = $('#fhOut'); if (!fut) { APP.toast('Not a valid futures symbol.', 'err'); return; }
        U.store.set('futHedge:' + sym, { fut, root, exposure }); out.innerHTML = '<div class="muted small">Loading history…</div>';
        try {
          const [a, b] = await Promise.all([HUB.history(sym, '1D'), HUB.history(fut, '1D')]); if (my !== seq) return;
          const j = R.align(R.dailyReturns(a), R.dailyReturns(b)), spec = D.SPECS.find(s => s.root === root), last = b[b.length - 1].c, h = D.hedge(j.a.slice(-504), j.b.slice(-504), exposure, last, spec.mult);
          if (!h) { out.innerHTML = '<p class="note">Not enough overlapping history to estimate a hedge ratio.</p>'; return; }
          const unh = R.std(j.a.slice(-504)) * Math.sqrt(252), hed = h.residualVol * Math.sqrt(252), reduction = 1 - hed / unh, rb = R.rollingBeta({ d: j.d, a: j.a, b: j.b }, 63), last63 = rb.length ? rb[rb.length - 1].beta : null;
          out.innerHTML = `<div class="kvgrid c4">${kv('Hedge ratio (beta of asset on future)', h.h.toFixed(3))}${kv('Correlation', h.rho.toFixed(3))}${kv('R² (share of variance hedged)', U.fmtPct(h.r2, 1, false))}${kv('Last-63-day ratio', last63 == null ? '—' : last63.toFixed(3))}
            ${kv('Future price', U.fmtPx(last))}${kv('Contract value (price × ' + U.fmt(spec.mult, 0) + ')', usd(h.contractValue))}${kv('Contracts to SELL', h.contracts.toFixed(2), 'down')}${kv('Whole contracts', String(h.exactContracts))}
            ${kv('Volatility unhedged → hedged (annual)', U.fmtPct(unh, 1, false) + ' → ' + U.fmtPct(hed, 1, false))}${kv('Risk removed', U.fmtPct(reduction, 0, false), 'up')}${kv('Overlapping days used', String(Math.min(j.d.length, 504)))}</div>
            <div class="cv"><canvas id="fhCv"></canvas></div>
            <p class="note">h = cov(asset, future) ÷ var(future) on daily returns joined by date. A hedge ratio far from 1, or R² below 50%, means the future tracks this asset poorly (basis risk). Whole-contract rounding leaves a small residual position. ${spec.mult < 10 ? 'This is a micro contract.' : ''}</p>`;
          const cols = CK.colors(); CK.xy($('#fhCv'), { series: [{ type: 'scatter', data: j.b.slice(-504).map((x, i) => [x * 100, j.a.slice(-504)[i] * 100]), color: cols.accent, alpha: 0.5, r: 2 }, { name: 'slope = hedge ratio', data: [[-4, -4 * h.h], [4, 4 * h.h]], color: cols.key, width: 2 }], xFmt: v => v.toFixed(0) + '%', yFmt: v => v.toFixed(0) + '%', legend: true, hover: false });
        } catch (e) { if (my === seq) out.innerHTML = errBox(e); }
      };
      $('#fhGo').addEventListener('click', go); if (HEDGE_MAP[sym]) go();
    },

    // ---------------------------------------------------------------------------------------------- SPECS & P&L
    specs() {
      const body = $('#fBody'), v = U.store.get('futPos', { root: 'ES', entry: 5000, exit: 5050, qty: 1, margin: 12000, stop: 4950 });
      body.innerHTML = `<div class="grid g2">${panel('Position and leverage calculator', `<div class="fields"><div class="field"><label>Contract</label><select data-k="root">${D.SPECS.map(s => `<option value="${s.root}" ${s.root === v.root ? 'selected' : ''}>${s.root} · ${esc(s.name)}</option>`).join('')}</select></div>
          ${[['entry', 'Entry price'], ['exit', 'Exit or current price'], ['stop', 'Stop price'], ['qty', 'Contracts (negative = short)'], ['margin', 'Initial margin per contract ($, from your broker)']].map(([k, l]) => `<div class="field"><label>${l}</label><input class="num" type="number" step="any" data-k="${k}" value="${v[k]}"></div>`).join('')}</div><div id="fsOut"></div>
          <p class="hint">Margins are set by the exchange and your broker and change with volatility. They are not stored in Agula: enter the current figure.</p>`)}
        ${panel('Contract specifications', `<div class="tblwrap"><table class="tbl"><thead><tr><th>Root</th><th>Contract</th><th>Exch.</th><th class="r">Multiplier</th><th class="r">Tick</th><th class="r">Tick value</th></tr></thead><tbody>${D.SPECS.map(s => `<tr><td class="key">${s.root}</td><td>${esc(s.name)}</td><td>${s.ex}</td><td class="r">${U.fmt(s.mult, s.mult < 1 ? 1 : 0)}</td><td class="r">${s.tick < 0.01 ? s.tick.toPrecision(2) : s.tick}</td><td class="r">${usd(s.tickValue, 2)}</td></tr>`).join('')}</tbody></table></div><p class="hint">Standard CME / CBOT / COMEX / NYMEX sizes. Check the exchange for the contract you actually trade.</p>`)}</div>`;
      const calc = () => {
        const x = {}; $$('[data-k]').forEach(el => { x[el.dataset.k] = el.tagName === 'SELECT' ? el.value : +el.value; }); U.store.set('futPos', x); const s = D.SPECS.find(z => z.root === x.root), p = D.futuresPosition({ F0: x.entry, F1: x.exit, mult: s.mult, qty: x.qty, margin: x.margin });
        const risk = (x.stop - x.entry) * s.mult * x.qty, riskPts = Math.abs(x.entry - x.stop), against = x.qty > 0 ? x.stop < x.entry : x.stop > x.entry;
        $('#fsOut').innerHTML = `<div class="kvgrid c2">${kv('Notional value', usd(p.notional))}${kv('Leverage (notional ÷ margin)', p.leverage ? p.leverage.toFixed(1) + '×' : '—')}${kv('Move', (p.pts >= 0 ? '+' : '') + p.pts.toFixed(3) + ' pts (' + pc(p.pctMove, 2) + ')')}${kv('Profit or loss', usd(p.pnl), U.cls(p.pnl))}
          ${kv('Return on margin', p.returnOnMargin == null ? '—' : pc(p.returnOnMargin), U.cls(p.pnl))}${kv('Value of one tick', usd(s.tickValue * Math.abs(x.qty), 2))}${kv('Loss if the stop is hit', against ? usd(risk) : 'stop is on the wrong side', 'down')}${kv('Stop distance', riskPts.toFixed(3) + ' pts · ' + U.fmtPct(riskPts / x.entry, 2, false))}${kv('Margin used', usd(x.margin * Math.abs(x.qty)))}${kv('Loss that would wipe out the margin', p.leverage ? '−' + (100 / p.leverage).toFixed(1) + '% move' : '—', 'down')}</div>`;
      };
      body.addEventListener('input', calc); body.addEventListener('change', calc); calc();
    },

    // ---------------------------------------------------------------------------------------------- PERPS
    async perps() {
      const body = $('#fBody'), my = seq; let sym = APP.state.sym; if (!/-USD$/.test(sym)) sym = 'BTC-USD';
      body.innerHTML = panel(`${esc(sym)} perpetual futures`, '<div class="muted small">Loading funding, open interest and basis…</div>');
      let j; try { j = await HUB.cryptoDerivs(sym); } catch (e) { if (my === seq) body.innerHTML = panel(`${esc(sym)} perpetual futures`, errBox(e) + '<p class="hint">Use a coin pair in the command line (BTC, ETH, SOL…) and open FUT again. Binance blocks some hosting regions; Agula running on your own computer usually works.</p>'); return; }
      if (my !== seq) return; const cols = CK.colors();
      const fa = D.fundingAnnual(j.funding), fs = R.fundingStats((j.fundingHist || []).map(x => x[1])), prem = j.mark / j.index - 1, oi$ = j.oi * j.mark;
      const oiH = j.oiHist || [], oiChg = oiH.length > 7 ? oiH[oiH.length - 1][1] / oiH[oiH.length - 8][1] - 1 : null, ls = j.lsRatio || [];
      const q = (j.quarterly || []).map(x => { const days = Math.max(1, Math.round((Date.parse(x.expiry + 'T08:00:00Z') - Date.now()) / 864e5)); return { ...x, days, ann: D.cryptoBasisAnnual(x.mark, x.index, days) }; }).filter(x => x.days > 0);
      const read = [];
      if (fs) { if (fa > 0.3) read.push(['down', `Funding is ${(fa * 100).toFixed(0)}% a year: longs are paying a lot to stay long. Crowded long positioning has often come before sharp pullbacks, though it can persist for weeks in a strong trend.`]); else if (fa < -0.05) read.push(['up', `Funding is negative (${(fa * 100).toFixed(0)}% a year): shorts are paying longs. A crowded short side can fuel squeezes.`]); else read.push(['', `Funding is modest (${(fa * 100).toFixed(1)}% a year): positioning does not look stretched.`]); if (Math.abs(fs.z) > 2) read.push(['key', `The latest funding print is ${fs.z.toFixed(1)} standard deviations from its recent average.`]); }
      if (oiChg != null) read.push([oiChg > 0.15 ? 'key' : '', `Open interest changed ${pc(oiChg, 0)} over 7 days${oiChg > 0.15 ? ': leverage is building' : oiChg < -0.15 ? ': leverage is being flushed' : ''}.`]);
      if (ls.length) read.push(['', `Long/short account ratio ${ls[ls.length - 1][1].toFixed(2)} (${ls[ls.length - 1][1] > 1.5 ? 'more accounts long than short' : ls[ls.length - 1][1] < 0.8 ? 'more accounts short' : 'balanced'}): it counts accounts, not dollars.`]);
      body.innerHTML = panel(`${esc(sym)} perpetual futures · ${esc(j.source)}`, `<div class="kvgrid c4">${kv('Mark price', U.fmtPx(j.mark))}${kv('Index (spot) price', U.fmtPx(j.index))}${kv('Perp premium to spot', pc(prem, 3), U.cls(prem))}${kv('Funding rate (per 8h)', (j.funding * 100).toFixed(4) + '%')}
        ${kv('Funding, annualised', pc(fa, 1), fa > 0 ? 'down' : 'up')}${kv('Funding, recent average (annual)', fs ? pc(fs.mean, 1) : '—')}${kv('Share of positive prints', fs ? U.fmtPct(fs.pos, 0, false) : '—')}${kv('Open interest', U.fmt(j.oi, 0) + ' ' + sym.replace('-USD', '') + ' · ' + usd(oi$ / 1e9, 2) + 'B')}</div>
        ${read.length ? `<ul class="dk-why">${read.map(([c, t]) => `<li class="${c}">${esc(t)}</li>`).join('')}</ul>` : ''}
        <p class="hint">Positive funding means longs pay shorts every 8 hours; it keeps the perpetual close to spot. These are exchange-wide public figures, not signals by themselves.</p>`) +
        `<div class="grid g2">${panel('Funding history (annualised %)', '<div class="cv"><canvas id="fpF"></canvas></div>')}${panel('Open interest and long/short ratio', '<div class="cv sm"><canvas id="fpO"></canvas></div><div class="cv sm"><canvas id="fpL"></canvas></div>')}</div>
        ${q.length ? panel('Dated futures: annualised basis', `<div class="tblwrap"><table class="tbl"><thead><tr><th>Contract</th><th>Expiry</th><th class="r">Days</th><th class="r">Mark</th><th class="r">Index</th><th class="r">Basis</th><th class="r">Annualised</th></tr></thead><tbody>${q.map(x => `<tr><td class="key">${esc(x.sym)}</td><td>${x.expiry}</td><td class="r">${x.days}</td><td class="r">${U.fmtPx(x.mark)}</td><td class="r">${U.fmtPx(x.index)}</td><td class="r">${pc(x.mark / x.index - 1, 2)}</td><td class="r ${U.cls(x.ann)}">${pc(x.ann)}</td></tr>`).join('')}</tbody></table></div><p class="hint">Coin-margined delivery futures. The annualised basis is what a cash-and-carry trade earns before costs.</p>`) : ''}
        ${panel('Cash-and-carry calculator', `<div class="fields"><div class="field"><label>Days to hold</label><input class="num" type="number" id="fpDays" value="${q[0] ? q[0].days : 90}" step="1"></div><div class="field"><label>Futures price</label><input class="num" type="number" id="fpFut" step="any" value="${q[0] ? q[0].mark : j.mark}"></div><div class="field"><label>Spot price</label><input class="num" type="number" id="fpSpot" step="any" value="${j.index}"></div><div class="field"><label>Fee per trade (bp)</label><input class="num" type="number" id="fpFee" value="5" step="1"></div></div><div id="fpOut"></div><p class="hint">Long spot, short the future (or the perpetual). Four trades (open and close both legs) are charged. Exchange risk, margin calls on the short leg and borrow costs are not modelled.</p>`)}`;
      const fl = (j.fundingHist || []).map(x => [x[0], D.fundingAnnual(x[1]) * 100]);
      CK.xy($('#fpF'), { series: [{ type: 'bar', data: fl, signColor: true, barW: 8 * 3600e3 }], xFmt: t => new Date(t).toISOString().slice(5, 10), yFmt: v => v.toFixed(0) + '%', legend: false, hover: true, zeroY: true });   // bars start at zero, or small funding looks large
      // two panels with their own scales: dollars of open interest and an accounts ratio do not share an axis
      if (oiH.length) CK.xy($('#fpO'), { series: [{ name: 'Open interest ($B)', data: oiH.map(x => [x[0], x[1] / 1e9]), color: cols.accent, width: 2 }], xFmt: t => new Date(t).toISOString().slice(5, 10), yFmt: v => v.toFixed(2) });
      if (ls.length) CK.xy($('#fpL'), { series: [{ name: 'Long/short account ratio (1 = balanced)', data: ls.map(x => [x[0], x[1]]), color: cols.key, width: 1.6 }], xFmt: t => new Date(t).toISOString().slice(5, 10), yFmt: v => v.toFixed(2), hlines: [{ y: 1 }] }); else { const el = $('#fpL'); if (el) el.parentElement.innerHTML = '<div class="empty small">No long/short ratio from this exchange.</div>'; }
      const calc = () => { const c = D.carryTrade({ spot: +$('#fpSpot').value, fut: +$('#fpFut').value, days: Math.max(1, +$('#fpDays').value), feeBps: +$('#fpFee').value || 0 }); $('#fpOut').innerHTML = `<div class="kvgrid c4">${kv('Gross spread', pc(c.grossPct, 2))}${kv('Net of fees', pc(c.netPct, 2), U.cls(c.netPct))}${kv('Net, annualised', pc(c.netAnnual, 1), U.cls(c.netAnnual))}${kv('Break-even holding period', c.breakEvenDays ? c.breakEvenDays + ' days' : '—')}</div>`; };
      $('#fpDays').oninput = $('#fpFut').oninput = $('#fpSpot').oninput = $('#fpFee').oninput = calc; calc();
    },
  });
})();
