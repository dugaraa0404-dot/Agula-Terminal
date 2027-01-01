/* ============================================================================
   Agula Terminal — SOVR: sovereign bond research lab
   One place for sovereign risk research, built on monthly 10-year yields back to 1960 (OECD) and
   1990 (ECB) for ~33 countries:
   - Shock atlas: 38 sovereign and rates shocks (1979–2026) on a timeline, each with the country's situation,
     causes, geopolitics, trigger, narrative, reaction, policy, aftermath, lesson, short-seller angle and research
     questions, plus the measured yield and spread reaction and (after 2003) daily equity / FX / Treasury moves.
   - Compare episodes, country dossiers, market switching (Markov regimes, flight-to-quality quadrants, correlation
     flips), narrow statistics (tails, Hill index, AR(1) half-life, ADF, Engle–Granger, lead–lag), historical analogs
     and a sovereign short lab (carry, breakevens, scenario grid, rule-based backtests, vulnerability score).
   Sources: ECB long-term interest rates (convergence criteria), OECD Main Economic Indicators long-term rates,
   World Bank indicators (vulnerability), Yahoo Finance (daily event study). No FRED.
   ========================================================================== */
'use strict';

(() => {
  const { panel, $, $$ } = APP;
  const esc = U.esc, E = SOVE, D = SOVDATA;
  const TABS = [['atlas', 'Shock atlas'], ['cmp', 'Compare episodes'], ['ctry', 'Country dossier'], ['reg', 'Market switching'], ['stat', 'Statistics'], ['ana', 'Analogs'], ['short', 'Short lab'], ['guide', 'Methods']];
  const ISO3 = { US: 'USA', DE: 'DEU', FR: 'FRA', IT: 'ITA', ES: 'ESP', PT: 'PRT', GR: 'GRC', IE: 'IRL', NL: 'NLD', BE: 'BEL', AT: 'AUT', FI: 'FIN', PL: 'POL', HU: 'HUN', CZ: 'CZE', RO: 'ROU', SE: 'SWE', DK: 'DNK', GB: 'GBR', JP: 'JPN', CA: 'CAN', AU: 'AUS', NZ: 'NZL', CH: 'CHE', NO: 'NOR', KR: 'KOR', MX: 'MEX', ZA: 'ZAF', TR: 'TUR', IS: 'ISL', IL: 'ISR', CL: 'CHL', CO: 'COL' };
  const S = { tab: U.store.get('sovTab', 'atlas'), sel: U.store.get('sovSel', 'italy11'), types: new Set(), q: '', cmp: U.store.get('sovCmp', ['greece10', 'italy11', 'gilt22', 'france24']), c: U.store.get('sovC', 'IT'), c2: U.store.get('sovC2', 'ES'),
    kind: U.store.get('sovKind', 'spr'), L: U.store.get('sovL', 18), sh: U.store.get('sovSh', { mode: 'spread', rule: 'z', thr: 1, costBp: 2, repo: null, roll: 10, term: 1 }) };
  const bp = (x, d = 0) => x == null || !isFinite(x) ? '—' : (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x).toFixed(d) + 'bp';
  const bpl = (x, d = 0) => x == null || !isFinite(x) ? '—' : Math.round(x).toFixed(d) + 'bp';
  const pc = (x, d = 2) => x == null || !isFinite(x) ? '—' : x.toFixed(d) + '%';
  const f2 = (x, d = 2) => x == null || !isFinite(x) ? '—' : x.toFixed(d);
  const mt = m => E.mTime(m), ymFmt = t => new Date(t).toISOString().slice(0, 7), yFmt = t => new Date(t).toISOString().slice(0, 4);
  const stars = n => '●'.repeat(n) + '<span class="dim">' + '●'.repeat(5 - n) + '</span>';
  const seg = (id, opts, cur) => `<div class="seg" id="${id}">${opts.map(([k, l]) => `<button data-v="${k}" class="${String(cur) === String(k) ? 'on' : ''}">${l}</button>`).join('')}</div>`;

  APP.register('SOVR', {
    title: 'Sovereign research lab · shocks, regimes, statistics, analogs, shorts', global: true,
    async render(root) {
      if (!TABS.some(t => t[0] === S.tab)) S.tab = 'atlas';
      root.innerHTML = `<div class="toolbar"><div class="seg" id="svTabs">${TABS.map(([k, l]) => `<button data-t="${k}" class="${S.tab === k ? 'on' : ''}">${l}</button>`).join('')}</div>
        <span class="muted small" id="svSrc">Loading long-run 10-year yields from the ECB and OECD…</span></div><div id="svBody"><div class="empty"><span class="spin"></span> Loading…</div></div>`;
      $('#svTabs').addEventListener('click', e => { const b = e.target.closest('[data-t]'); if (!b) return; this.go(b.dataset.t); });
      try { this.d = await HUB.sovLongrun(); } catch (e) { this.d = { series: {}, src: {}, errors: [e.message], asOf: '' }; }
      if (!$('#svBody')) return;
      const n = Object.keys(this.d.series).length;
      $('#svSrc').textContent = n ? `${n} countries · monthly 10-year yields · ECB ${Object.values(this.d.src).filter(s => s === 'ECB').length}, OECD ${Object.values(this.d.src).filter(s => s === 'OECD').length}${this.d.errors.length ? ` · ${this.d.errors.length} source note(s)` : ''}` : 'Yield history did not load: the narratives still work, measured reactions do not.';
      this.show();
    },
    destroy() {},
    go(t) { S.tab = t; U.store.set('sovTab', t); $$('#svTabs button').forEach(x => x.classList.toggle('on', x.dataset.t === t)); this.show(); },
    show() {
      const body = $('#svBody'); if (!body) return;
      try { this[S.tab](body); } catch (e) { body.innerHTML = `<div class="empty err">${esc(e.message)}</div>`; console.error(e); }
    },
    // ------------------------------------------------------------ data helpers
    y(c) { return (this.d && this.d.series[c]) || []; },
    has(c) { return this.y(c).length > 0; },
    name(c) { return (D.COUNTRIES[c] || {}).name || c; },
    bench(c) { const b = (D.COUNTRIES[c] || {}).bench; return b && this.has(b) ? b : c === 'US' ? null : this.has('US') ? 'US' : null; },
    // the series used for risk: spread to benchmark in bp, or the yield in bp for a benchmark
    risk(c, kind = 'spr') { const b = this.bench(c); return kind === 'spr' && b ? E.spread(this.y(c), this.y(b)) : E.clean(this.y(c)).map(p => [p[0], p[1] * 100]); },
    riskLabel(c, kind = 'spr') { const b = this.bench(c); return kind === 'spr' && b ? `${c}–${b} spread` : `${c} 10y yield`; },
    countries() { return Object.keys(D.COUNTRIES).filter(c => this.has(c)); },
    ctrySel(id, cur, all) { const list = all ? Object.keys(D.COUNTRIES) : this.countries(); return `<select id="${id}">${list.map(c => `<option value="${c}" ${c === cur ? 'selected' : ''}>${esc(this.name(c))} (${c})${this.has(c) ? '' : ' · no data'}</option>`).join('')}</select>`; },
    errNote() { return this.d.errors.length ? `<p class="hint">Source notes: ${this.d.errors.map(esc).join(' · ')}</p>` : ''; },
    evFor(c) { return D.events.filter(e => e.countries.includes(c)); },
    measure(e, pre = 6, post = 24) {   // reaction of the first affected country with data
      const c = e.countries.find(x => this.has(x) && (e.bench ? x !== e.bench : true)) || e.countries.find(x => this.has(x)); if (!c) return null;
      const b = e.bench && this.has(e.bench) && c !== e.bench ? e.bench : null;
      const s = b ? E.spread(this.y(c), this.y(b)) : E.clean(this.y(c)).map(p => [p[0], p[1] * 100]);
      const w = E.window(s, e.m, pre, post); if (!w) return null;
      const half = w.peak[1] > 0 ? w.path.find(p => p[0] > w.peak[0] && p[1] <= w.peak[1] / 2) : null;
      return { c, b, w, label: b ? `${c}–${b} spread` : `${c} 10y yield`, halfBack: half ? half[0] - w.peak[0] : null };
    },

    // ------------------------------------------------------------ 1. shock atlas
    atlas(body) {
      const types = Object.keys(D.TYPES);
      body.innerHTML = `${panel('History of sovereign and rates shocks, 1979–2026', `<div class="row wrap">${types.map(t => `<button class="svchip ${S.types.has(t) ? 'on' : ''}" data-ty="${esc(t)}"><span class="hdot" style="background:${D.TYPES[t]}"></span>${esc(t)}</button>`).join('')}
          <input id="svQ" placeholder="Search country, cause, policy…" value="${esc(S.q)}" style="min-width:220px"></div>
          <div class="cv" style="height:250px"><canvas id="svTl"></canvas></div>
          <p class="hint">Line: ${esc(this.name(this.atlasLine()))} 10-year yield (monthly). Dots: episodes, coloured by type, sized by severity; click one. The narratives are short, sourced summaries for orientation; the reaction numbers are measured from the data below.</p>`)}
        <div class="grid g2"><div>${panel('Episodes', '<div id="svList"></div>')}</div><div id="svDetP">${panel('Episode', '<div id="svDet"></div>')}</div></div>${this.errNote()}`;
      $$('[data-ty]', body).forEach(b => b.addEventListener('click', () => { const t = b.dataset.ty; S.types.has(t) ? S.types.delete(t) : S.types.add(t); this.atlas(body); }));
      $('#svQ').addEventListener('input', e => { S.q = e.target.value.toLowerCase(); this.drawTl(); this.drawList(); });
      this.drawTl(); this.drawList(); this.drawDet();
    },
    atlasLine() { const e = D.byId[S.sel]; const c = e && e.countries.find(x => this.has(x)); return c || (this.has('US') ? 'US' : this.countries()[0]); },
    filtered() { return D.events.filter(e => (!S.types.size || S.types.has(e.type)) && (!S.q || [e.title, e.region, e.type, e.situation, e.causes.join(' '), e.geo, e.narrative, e.policy, e.countries.map(c => this.name(c)).join(' ')].join(' ').toLowerCase().includes(S.q))); },
    drawTl() {
      const el = $('#svTl'); if (!el) return; const c = this.atlasLine();
      VIZ.timeline(el, { points: E.clean(this.y(c)).map(p => [mt(p[0]), p[1]]), events: this.filtered().map(e => ({ id: e.id, t: e.t, label: e.title, color: D.TYPES[e.type], sev: e.sev })), log: false, t0: Date.UTC(1978, 0, 1), t1: Date.now(), lanes: 4, selected: S.sel, onPick: ev => this.select(ev.id) });
    },
    drawList() {
      const box = $('#svList'); if (!box) return; const rows = this.filtered();
      box.innerHTML = `<div class="tblwrap short tall"><table class="tbl hist"><thead><tr><th>Date</th><th>Episode</th><th>Size</th><th class="r" title="Largest move of the measured series within 24 months after the event, from the month before">Peak move</th><th class="r" title="Months from the event to that peak">To peak</th><th class="r" title="Months from the peak until half of the move was given back">Half back</th></tr></thead><tbody>
        ${rows.map(e => { const m = this.measure(e); return `<tr class="clk ${e.id === S.sel ? 'self' : ''}" data-id="${e.id}"><td class="mono">${e.m}</td><td><span class="hdot" style="background:${D.TYPES[e.type]}"></span>${esc(e.title)}</td><td class="hsev">${stars(e.sev)}</td>
          <td class="r" title="${m ? esc(m.label) : ''}">${m ? bp(m.w.peak[1]) : '—'}</td><td class="r">${m ? m.w.peak[0] + 'm' : '—'}</td><td class="r">${m && m.halfBack != null ? m.halfBack + 'm' : '—'}</td></tr>`; }).join('') || '<tr><td colspan="6" class="muted">No episodes match.</td></tr>'}</tbody></table></div>
        <p class="hint">${rows.length} episodes. The measured series is the first affected country's spread to its benchmark (or its 10-year yield where there is no benchmark), monthly.</p>`;
      $$('tr[data-id]', box).forEach(tr => tr.addEventListener('click', () => this.select(tr.dataset.id)));
    },
    select(id) { S.sel = id; U.store.set('sovSel', id); this.drawTl(); this.drawList(); this.drawDet(); const d = $('#svDetP'); if (d && d.scrollIntoView && !window.matchMedia('(min-width: 1100px)').matches) d.scrollIntoView({ block: 'nearest' }); },
    drawDet() {
      const box = $('#svDet'); if (!box) return; const e = D.byId[S.sel];
      if (!e) { box.innerHTML = '<div class="empty small">Pick an episode on the timeline or in the list.</div>'; return; }
      const m = this.measure(e), sec = (t, v) => v ? `<div class="subh">${t}</div><p>${esc(v)}</p>` : '';
      const daily = e.t >= Date.UTC(2003, 11, 1);
      box.innerHTML = `<div class="hdh"><span class="hdot big" style="background:${D.TYPES[e.type]}"></span><div><b class="hdt">${esc(e.title)}</b><div class="muted small">${e.date} → ${e.end} · ${esc(e.type)} · ${esc(e.region)} · <span class="hist"><span class="hsev">${stars(e.sev)}</span></span></div></div></div>
        <div class="row wrap">${e.countries.map(c => `<button class="btn ghost sm" data-ctry="${c}">${esc(this.name(c))} dossier</button>`).join('')}</div>
        <div class="grid g2 mt"><div><div class="subh">Yields of the countries involved (change from the month before, bp)</div><div class="cv"><canvas id="svD1"></canvas></div></div>
          <div><div class="subh">${m && m.b ? `Spreads to ${esc(this.name(m.b))} (bp)` : 'Measured series (bp)'}</div><div class="cv"><canvas id="svD2"></canvas></div></div></div>
        ${m ? `<p class="hint">Measured on ${esc(m.label)}: ${bpl(m.w.base * (m.b ? 1 : 1))} the month before; peak move ${bp(m.w.peak[1])} after ${m.w.peak[0]} months; largest fall ${bp(m.w.trough[1])}${m.halfBack != null ? `; half of the peak move was given back ${m.halfBack} months after the peak` : ''}. Monthly averages smooth intra-month spikes.</p>` : '<p class="hint">No monthly yield data for the countries involved (emerging markets before OECD coverage); the narrative stands on its own.</p>'}
        ${sec('Situation before', e.situation)}
        <div class="subh">Causes</div><ul>${e.causes.map(x => `<li>${esc(x)}</li>`).join('')}</ul>
        ${sec('Geopolitics', e.geo)}${sec('Trigger', e.trigger)}${sec('What happened', e.narrative)}${sec('Market reaction', e.reaction)}${sec('Policy response', e.policy)}${sec('Aftermath', e.aftermath)}
        <div class="callout">${sec('Practical lesson', e.lesson)}${sec('The short-seller\'s angle', e.short)}</div>
        <div class="subh">Research questions</div><ul>${e.questions.map(x => `<li>${esc(x)}</li>`).join('')}</ul>
        <div class="row wrap mt"><button class="btn sm" id="svToCmp">${S.cmp.includes(e.id) ? 'In comparison ✓' : 'Add to comparison'}</button><button class="btn ghost sm" id="svToShort">Backtest a short on ${m ? esc(m.c) : 'this country'} →</button><button class="btn ghost sm" id="svToAna">Analogs of today →</button>${daily ? '<button class="btn ghost sm" id="svDaily">Daily stocks / FX / Treasuries reaction</button>' : ''}<button class="btn ghost sm" data-open="HIST">Equity shocks (HIST)</button><button class="btn ghost sm" data-open="WCRV">World curves</button><button class="btn ghost sm" data-open="BMKT">Bond monitor</button></div>
        <div id="svDly"></div>`;
      $$('[data-ctry]', box).forEach(b => b.addEventListener('click', () => { S.c = b.dataset.ctry; U.store.set('sovC', S.c); this.go('ctry'); }));
      $$('[data-open]', box).forEach(b => b.addEventListener('click', () => APP.open(b.dataset.open)));
      $('#svToCmp').addEventListener('click', () => { if (!S.cmp.includes(e.id)) { S.cmp = [...S.cmp, e.id].slice(-6); U.store.set('sovCmp', S.cmp); } $('#svToCmp').textContent = 'In comparison ✓'; });
      $('#svToShort').addEventListener('click', () => { if (m) { S.c = m.c; U.store.set('sovC', S.c); } this.go('short'); });
      $('#svToAna').addEventListener('click', () => { if (m) { S.c = m.c; U.store.set('sovC', S.c); } this.go('ana'); });
      if (daily) $('#svDaily').addEventListener('click', () => this.daily(e));
      const col = CK.colors(), xo = { xFmt: v => (v >= 0 ? '+' : '') + Math.round(v) + 'm', xmin: -6, xmax: 24, vlines: [{ x: 0, label: 'event', color: col.warn }], hlines: [{ y: 0 }], yFmt: v => v.toFixed(0) };
      const ys = e.countries.filter(c => this.has(c)).slice(0, 8).map((c, i) => { const w = E.window(this.y(c), e.m, 6, 24); return w && { name: c, color: col.series[i % 8], data: w.path.map(p => [p[0], p[1] * 100]) }; }).filter(Boolean);
      if (ys.length) CK.xy($('#svD1'), { series: ys, ...xo }); else $('#svD1').parentElement.innerHTML = '<div class="empty small">No data.</div>';
      const b = m && m.b;
      const sp = b ? e.countries.filter(c => c !== b && this.has(c)).slice(0, 8).map((c, i) => { const s = E.spread(this.y(c), this.y(b)), w = E.window(s, e.m, 6, 24); return w && { name: `${c}–${b}`, color: col.series[i % 8], data: w.path.map(p => [p[0], p[1] + w.base]) }; }).filter(Boolean) : m ? [{ name: m.label, color: col.accent, data: m.w.path.map(p => [p[0], p[1] + m.w.base]) }] : [];
      if (sp.length) CK.xy($('#svD2'), { series: sp, ...xo, hlines: [] }); else $('#svD2').parentElement.innerHTML = '<div class="empty small">No data.</div>';
    },
    async daily(e) {
      const box = $('#svDly'); if (!box) return; box.innerHTML = '<div class="empty small"><span class="spin"></span> Loading daily prices…</div>';
      const syms = ['^GSPC', '^TNX', ...(e.fx ? [e.fx] : []), '^STOXX50E', 'GC=F'];
      try {
        const r = await HUB.eventStudy(syms, [e.date], 10, 63), res = r.results[e.date] || {}, col = CK.colors();
        const lbl = { '^GSPC': 'S&P 500 (%)', '^TNX': 'US 10y (bp)', '^STOXX50E': 'Euro Stoxx 50 (%)', 'GC=F': 'Gold (%)' }; if (e.fx) lbl[e.fx] = e.fx.replace('=X', '') + ' (%)';
        const ser = syms.map((s, i) => { const x = res[s]; return x && { name: lbl[s], color: col.series[i % 8], data: x.path.map((v, k) => [x.start + k, s === '^TNX' ? v * 100 : v]) }; }).filter(Boolean);
        if (!$('#svDly')) return;
        box.innerHTML = `<div class="subh">Daily reaction around ${e.date} (from the close before; trading days)</div><div class="cv"><canvas id="svDlyC"></canvas></div><p class="hint">Yahoo Finance daily closes. FX quoted as Yahoo quotes it (e.g. EURUSD up = euro stronger; USDMXN up = peso weaker).</p>`;
        CK.xy($('#svDlyC'), { series: ser, xFmt: v => (v >= 0 ? '+' : '') + Math.round(v) + 'd', xmin: -10, xmax: 63, vlines: [{ x: 0, color: col.warn }], hlines: [{ y: 0 }], yFmt: v => v.toFixed(0) });
      } catch (err) { if ($('#svDly')) box.innerHTML = `<div class="empty small err">${esc(err.message)}</div>`; }
    },

    // ------------------------------------------------------------ 2. compare episodes
    cmp(body) {
      const evs = S.cmp.map(id => D.byId[id]).filter(Boolean), col = CK.colors();
      const ms = evs.map(e => ({ e, m: this.measure(e, 12, 36) }));
      const stat = x => { if (!x.m) return null; const p = x.m.w.path, pre = p.filter(q => q[0] < 0), post = p.filter(q => q[0] >= 0), d = post.slice(1).map((q, i) => q[1] - post[i][1]);
        return { preTrend: pre.length ? -pre[0][1] : null, peak: x.m.w.peak, trough: x.m.w.trough, vol: d.length > 2 ? E.sd(d) : null, jump: d.length ? Math.max(...d) : null, at12: (p.find(q => q[0] === 12) || [])[1], at36: (p.find(q => q[0] === 36) || [])[1], half: x.m.halfBack }; };
      const byType = {}; D.events.forEach(e => { const m = this.measure(e, 6, 24); if (!m) return; (byType[e.type] = byType[e.type] || []).push(m.w.path); });
      body.innerHTML = `<div class="grid g2">${panel('Episodes side by side', `<div class="row wrap">${D.events.map(e => `<button class="svchip ${S.cmp.includes(e.id) ? 'on' : ''}" data-ev="${e.id}" title="${esc(e.title)}">${e.m.slice(0, 4)} ${esc(e.title.length > 26 ? e.title.slice(0, 24) + '…' : e.title)}</button>`).join('')}</div>
          <div class="cv tall"><canvas id="svCmpC"></canvas></div><p class="hint">Each line is the measured series of an episode (spread or yield, monthly) relative to the month before the event. Pick up to six.</p>`)}
        ${panel('How they compare', `<div class="tblwrap"><table class="tbl"><thead><tr><th>Episode</th><th>Series</th><th class="r" title="Move over the 12 months before the event">Run-in</th><th class="r">Peak</th><th class="r">Month</th><th class="r" title="Largest single-month widening after the event">Max jump</th><th class="r" title="Standard deviation of monthly changes after the event">Vol</th><th class="r">+12m</th><th class="r">+36m</th><th class="r">Half back</th></tr></thead><tbody>
          ${ms.map(x => { const s = stat(x); return `<tr><td>${esc(x.e.title)} <small class="muted">${x.e.m}</small></td><td class="muted small">${x.m ? esc(x.m.label) : 'no data'}</td><td class="r">${s ? bp(s.preTrend) : '—'}</td><td class="r key">${s ? bp(s.peak[1]) : '—'}</td><td class="r">${s ? '+' + s.peak[0] : '—'}</td><td class="r">${s ? bp(s.jump) : '—'}</td><td class="r">${s ? f2(s.vol, 0) : '—'}</td><td class="r">${s ? bp(s.at12) : '—'}</td><td class="r">${s ? bp(s.at36) : '—'}</td><td class="r">${s && s.half != null ? s.half + 'm' : '—'}</td></tr>`; }).join('') || '<tr><td colspan="10" class="muted">Pick episodes on the left.</td></tr>'}</tbody></table></div>
          <p class="hint">Run-in shows whether the market moved before the trigger (a warning signal) or was surprised. Half back measures how quickly policy or fundamentals reversed the move: fast for backstopped euro crises after 2012, slow for inflation shocks.</p>
          <div class="subh">Average path by type of episode (median across episodes, bp)</div><div class="cv"><canvas id="svTyC"></canvas></div>`)}</div>`;
      $$('[data-ev]', body).forEach(b => b.addEventListener('click', () => { const id = b.dataset.ev; S.cmp = S.cmp.includes(id) ? S.cmp.filter(x => x !== id) : [...S.cmp, id].slice(-6); U.store.set('sovCmp', S.cmp); this.cmp(body); }));
      const xo = { xFmt: v => (v >= 0 ? '+' : '') + Math.round(v) + 'm', vlines: [{ x: 0, label: 'event', color: col.warn }], hlines: [{ y: 0 }], yFmt: v => v.toFixed(0) };
      const ser = ms.filter(x => x.m).map((x, i) => ({ name: x.e.m.slice(0, 4) + ' ' + x.m.label, color: col.series[i % 8], data: x.m.w.path }));
      if (ser.length) CK.xy($('#svCmpC'), { series: ser, ...xo, xmin: -12, xmax: 36 });
      const ty = Object.entries(byType).filter(([, v]) => v.length >= 2).map(([t, paths]) => ({ name: `${t} (${paths.length})`, color: D.TYPES[t], data: Array.from({ length: 31 }, (_, i) => { const k = i - 6, vals = paths.map(p => (p.find(q => q[0] === k) || [])[1]).filter(E.isNum); return vals.length ? [k, E.quant(vals, 0.5)] : null; }).filter(Boolean) }));
      if (ty.length) CK.xy($('#svTyC'), { series: ty, ...xo, xmin: -6, xmax: 24 });
    },

    // ------------------------------------------------------------ 3. country dossier
    async ctry(body) {
      const c = S.c, info = D.COUNTRIES[c] || { name: c, story: '' }, b = this.bench(c), col = CK.colors();
      const y = E.clean(this.y(c)), r = this.risk(c, 'spr'), last = y.length ? y[y.length - 1] : null, rl = r.length ? r[r.length - 1] : null;
      const z = E.zscore(r, 36), zl = z.length ? z[z.length - 1][1] : null, eps = E.episodes(r, b ? 100 : 150), evs = this.evFor(c);
      const rg = E.regimes(r);
      body.innerHTML = `<div class="toolbar"><label class="muted small">Country</label>${this.ctrySel('svCtry', c, true)}<button class="btn ghost sm" data-open="CTRY">World Bank profile (CTRY)</button><button class="btn ghost sm" data-open="WCRV">World curves</button></div>
        <div class="grid g2">${panel(`${esc(info.name)} · sovereign profile`, `<p>${esc(info.story || 'No dossier text yet.')}</p>
            <div class="kvs">${[['Currency', info.ccy === 'euro' ? 'Euro (no own central bank)' : info.ccy === 'reserve' ? 'Own, reserve / safe-haven currency' : info.ccy === 'peg' ? 'Own, pegged' : 'Own, floating'], ['Backstop', info.backstop || '—'], ['Benchmark', b ? this.name(b) : 'is a benchmark'], ['Data', last ? `${y[0][0]} → ${last[0]} (${this.d.src[c] || '—'})` : 'none'], ['10y yield', last ? pc(last[1]) : '—'], [b ? `Spread to ${b}` : 'Level', rl ? bpl(rl[1]) : '—'], ['Percentile (all history)', rl ? E.pctRank(r, rl[1]).toFixed(0) : '—'], ['36-month z-score', f2(zl)], ['Stress-regime probability', rg ? (rg.filtered[rg.filtered.length - 1] * 100).toFixed(0) + '%' : '—']].map(([k, v]) => `<div><span class="muted">${k}</span><b>${esc(String(v))}</b></div>`).join('')}</div>
            <div class="subh">Episodes in the atlas</div>${evs.length ? `<ul>${evs.map(e => `<li><a href="#" data-ev="${e.id}">${e.m} · ${esc(e.title)}</a></li>`).join('')}</ul>` : '<p class="muted">None yet.</p>'}`)}
          ${panel('Vulnerability to a buyers\' strike', '<div id="svVul"><div class="empty small"><span class="spin"></span> Loading World Bank data…</div></div>')}</div>
        ${panel(`${esc(info.name)}: 10-year yield${b ? ` and spread to ${esc(this.name(b))}` : ''} with episodes`, '<div class="grid g2"><div class="cv tall"><canvas id="svCy"></canvas></div><div class="cv tall"><canvas id="svCs"></canvas></div></div><p class="hint">Dashed lines mark atlas episodes for this country; shaded bands are months the Markov model puts in the stress regime (smoothed probability above 50%).</p>')}
        ${panel('Widening episodes found in the data', `<div class="tblwrap"><table class="tbl"><thead><tr><th>Start</th><th>Peak</th><th class="r">From</th><th class="r">To</th><th class="r">Rise</th><th class="r">Months</th><th class="r">Half back</th><th>Nearest atlas episode</th></tr></thead><tbody>${eps.slice().reverse().map(p => { const near = D.events.filter(e => Math.abs(E.mIdx(e.m) - E.mIdx(p.start)) <= 18 || (e.m >= p.start && e.m <= p.peak)).sort((a, q) => Math.abs(E.mIdx(a.m) - E.mIdx(p.start)) - Math.abs(E.mIdx(q.m) - E.mIdx(p.start)))[0];
            return `<tr><td class="mono">${p.start}</td><td class="mono">${p.peak}${p.open ? ' (open)' : ''}</td><td class="r">${bpl(p.from)}</td><td class="r">${bpl(p.to)}</td><td class="r key">${bp(p.rise)}</td><td class="r">${p.months}</td><td class="r">${p.halfBack != null ? p.halfBack + 'm' : '—'}</td><td>${near ? `<a href="#" data-ev="${near.id}">${esc(near.title)}</a>` : '<span class="muted">—</span>'}</td></tr>`; }).join('') || '<tr><td colspan="8" class="muted">No run-up above the threshold.</td></tr>'}</tbody></table></div>
          <p class="hint">A run-up starts at a trough and ends when at least half of the rise is given back. Threshold: ${b ? '100bp of spread' : '150bp of yield'}. This finds episodes the atlas does not yet cover: a research lead list.</p>`)}`;
      $('#svCtry').addEventListener('change', ev => { S.c = ev.target.value; U.store.set('sovC', S.c); this.ctry(body); });
      $$('[data-open]', body).forEach(x => x.addEventListener('click', () => { if (x.dataset.open === 'CTRY' && ISO3[c]) U.store.set('ctry', ISO3[c]); APP.open(x.dataset.open); }));
      $$('[data-ev]', body).forEach(a => a.addEventListener('click', ev => { ev.preventDefault(); S.sel = a.dataset.ev; U.store.set('sovSel', S.sel); this.go('atlas'); }));
      const vl = evs.map(e => ({ x: mt(e.m), color: D.TYPES[e.type] + 'aa' }));
      const bands = []; if (rg) { let st = null; rg.smooth.forEach(([m, p], i) => { if (p > 0.5 && st == null) st = m; if ((p <= 0.5 || i === rg.smooth.length - 1) && st != null) { bands.push({ x0: mt(st), x1: mt(m), color: col.down + '22' }); st = null; } }); }
      if (y.length) CK.xy($('#svCy'), { series: [{ name: `${c} 10y`, data: y.map(p => [mt(p[0]), p[1]]), color: col.accent }, ...(b ? [{ name: `${b} 10y`, data: E.clean(this.y(b)).filter(p => p[0] >= y[0][0]).map(p => [mt(p[0]), p[1]]), color: col.muted }] : [])], xFmt: yFmt, yFmt: v => v.toFixed(1) + '%', vlines: vl, vbands: bands });
      if (r.length) CK.xy($('#svCs'), { series: [{ name: this.riskLabel(c), data: r.map(p => [mt(p[0]), p[1]]), color: col.key }], xFmt: yFmt, yFmt: v => v.toFixed(0), vlines: vl, vbands: bands, hlines: [{ y: 0 }] });
      this.vuln(c);
    },
    async vuln(c, target = '#svVul') {
      const box = $(target); if (!box) return; const info = D.COUNTRIES[c] || {}, b = this.bench(c);
      let wb = null; try { if (ISO3[c]) wb = await HUB.country(ISO3[c]); } catch (e) { /* shown below */ }
      if (!$(target)) return;
      const lv = id => { const s = wb && wb.indicators[id]; if (!s || !s.series.length) return null; return s.series[s.series.length - 1]; };
      const get = id => { const l = lv(id); return l ? l[1] : null; }, yr = id => { const l = lv(id); return l ? l[0] : ''; };
      const y = E.clean(this.y(c)), r = b ? E.spread(this.y(c), this.y(b)) : [];
      const res = E.vulnerability({ debt: get('GC.DOD.TOTL.GD.ZS'), deficit: get('GC.BAL.CASH.GD.ZS'), ca: get('BN.CAB.XOKA.GD.ZS'), extDebt: get('DT.DOD.DECT.GN.ZS'), cpi: get('FP.CPI.TOTL.ZG'), y10: y.length ? y[y.length - 1][1] : null, spread: r.length ? r[r.length - 1][1] : null }, { ccy: info.ccy, backstop: info.backstop });
      const ids = { 'Government debt, % of GDP': 'GC.DOD.TOTL.GD.ZS', 'Budget balance, % of GDP': 'GC.BAL.CASH.GD.ZS', 'Current account, % of GDP': 'BN.CAB.XOKA.GD.ZS', 'External debt, % of GNI': 'DT.DOD.DECT.GN.ZS', Inflation: 'FP.CPI.TOTL.ZG' };
      box.innerHTML = `<div class="big ${res.score > 60 ? 'down' : res.score > 35 ? 'warn' : 'up'}">${res.score == null ? '—' : res.score.toFixed(0)}<small class="muted"> / 100</small></div>
        <div class="tblwrap"><table class="tbl"><thead><tr><th>Factor</th><th class="r">Value</th><th class="r">Score</th><th class="r">Weight</th></tr></thead><tbody>${res.parts.map(p => `<tr><td>${esc(p.name)}${ids[p.name] ? ` <small class="muted">${yr(ids[p.name])}</small>` : ''}</td><td class="r">${p.fmt === 'txt' ? esc(p.v) : p.fmt === 'bp' ? bpl(p.v) : f2(p.v, 1) + '%'}</td><td class="r"><span class="bar" style="display:inline-block;width:${Math.round(p.score * 60)}px;height:6px;background:${CK.divergingColor(-p.score, 1)}"></span> ${(p.score * 100).toFixed(0)}</td><td class="r muted">${p.w}</td></tr>`).join('')}</tbody></table></div>
        <p class="hint">A transparent rule of thumb, not a rating: each factor is scaled between a comfortable and a dangerous level and weighted. What it cannot see matters as much: who holds the debt (domestic savers vs foreign funds), debt maturity, and the politics of the central bank. ${wb ? 'World Bank data are annual and often one to two years old; central-government debt differs from general-government (IMF/Eurostat) figures.' : 'World Bank data did not load, so only market factors are scored.'}</p>`;
    },

    // ------------------------------------------------------------ 4. market switching
    reg(body) {
      const c = S.c, kind = S.kind, r = this.risk(c, kind), rg = E.regimes(r), b = this.bench(c), col = CK.colors();
      const all = this.countries().map(k => { const s = this.risk(k, 'spr'), m = E.regimes(s); return m && { k, p: m.filtered[m.filtered.length - 1], lbl: this.riskLabel(k), d: m.dur, sg: m.sigma, last: s[s.length - 1] }; }).filter(Boolean).sort((a, q) => q.p - a.p);
      const core = b || 'DE', qd = b ? E.quadrants(this.y(b), this.y(c)) : [], rc = b ? E.rollingCorr(E.diff(this.y(c)), E.diff(this.y(b)), 24) : [];
      const recent = qd.slice(-24), cnt = k => recent.filter(q => q.k === k).length;
      body.innerHTML = `<div class="toolbar"><label class="muted small">Country</label>${this.ctrySel('svRc', c)}${seg('svRk', [['spr', 'Spread'], ['yld', 'Yield']], kind)}</div>
        <div class="grid g2">${panel(`Two-regime Markov switching on monthly changes of the ${esc(this.riskLabel(c, kind))}`, rg ? `<div class="cv tall"><canvas id="svRg"></canvas></div>
            <div class="tblwrap"><table class="tbl"><thead><tr><th>Regime</th><th class="r">Mean change / month</th><th class="r">Volatility / month</th><th class="r">Stay probability</th><th class="r">Expected length</th></tr></thead><tbody>
              <tr><td>Calm</td><td class="r">${bp(rg.mu[0], 1)}</td><td class="r">${f2(rg.sigma[0], 1)}bp</td><td class="r">${(rg.P[0][0] * 100).toFixed(1)}%</td><td class="r">${f2(rg.dur[0], 0)} months</td></tr>
              <tr><td class="down">Stress</td><td class="r">${bp(rg.mu[1], 1)}</td><td class="r">${f2(rg.sigma[1], 1)}bp</td><td class="r">${(rg.P[1][1] * 100).toFixed(1)}%</td><td class="r">${f2(rg.dur[1], 0)} months</td></tr></tbody></table></div>
            <p class="hint">Hamilton (1989) model estimated by EM: each month is drawn from a calm or a stress distribution and the regime follows a Markov chain. Filtered probability (solid) uses only data up to that month (what you could have known); smoothed (dashed) uses the full sample. Long-run share of time in stress: ${(rg.ergodic * 100).toFixed(0)}%. Latest filtered stress probability: <b>${(rg.filtered[rg.filtered.length - 1] * 100).toFixed(0)}%</b>.</p>` : '<div class="empty">Not enough data.</div>')}
          ${panel('Which markets are in the stress regime now', `<div class="tblwrap short tall"><table class="tbl"><thead><tr><th>Country</th><th>Series</th><th class="r">Latest</th><th class="r">Stress prob.</th><th class="r">Stress vol</th><th class="r">Calm vol</th></tr></thead><tbody>${all.map(x => `<tr class="clk" data-c="${x.k}"><td>${esc(this.name(x.k))}</td><td class="muted small">${esc(x.lbl)}</td><td class="r">${x.last ? bpl(x.last[1]) : '—'}</td><td class="r ${x.p > 0.5 ? 'down' : ''}" style="background:${CK.divergingColor(-x.p, 1, 0.4)}">${(x.p * 100).toFixed(0)}%</td><td class="r">${f2(x.sg[1], 0)}</td><td class="r muted">${f2(x.sg[0], 0)}</td></tr>`).join('')}</tbody></table></div>
            <p class="hint">Each country's own model on its spread to benchmark (benchmarks on their yield). Switching across many markets at once signals a global shock; a single market in stress signals a local story. Click a row to study it.</p>`)}</div>
        ${b ? `<div class="grid g2">${panel(`Cross-market switching: ${esc(this.name(c))} vs ${esc(this.name(core))}`, `<div class="cv"><canvas id="svRq"></canvas></div>
            <div class="kvs">${[['Flight to quality', cnt('ff')], ['Joint sell-off', cnt('ru')], ['Joint rally', cnt('rr')], ['Convergence', cnt('cv')]].map(([k, v]) => `<div><span class="muted">${k} (last 24m)</span><b>${v}</b></div>`).join('')}</div>
            <p class="hint">Each month is classified by the sign of the two yield moves. "Flight to quality" (${esc(c)} up, ${esc(core)} down) is the signature of a credit or redenomination scare; "joint sell-off" is a global rates shock; "convergence" is the risk-on trade. Bars: ${esc(c)} minus ${esc(core)} monthly change, coloured by quadrant.</p>`)}
          ${panel(`Rolling 24-month correlation of monthly yield changes, ${esc(c)} vs ${esc(core)}`, `<div class="cv"><canvas id="svRr"></canvas></div><p class="hint">The clearest "market switch" in sovereign history: until 2009 periphery yields moved almost one-for-one with Bunds (correlation near 1); in 2010–12 the correlation turned negative as they became credit instruments. Watch for the same flip in France, the UK or Japan.</p>`)}</div>` : ''}`;
      $('#svRc').addEventListener('change', e => { S.c = e.target.value; U.store.set('sovC', S.c); this.reg(body); });
      $$('#svRk button').forEach(x => x.addEventListener('click', () => { S.kind = x.dataset.v; U.store.set('sovKind', S.kind); this.reg(body); }));
      $$('tr[data-c]', body).forEach(tr => tr.addEventListener('click', () => { S.c = tr.dataset.c; U.store.set('sovC', S.c); this.reg(body); }));
      if (rg) {
        const vl = this.evFor(c).map(e => ({ x: mt(e.m), color: D.TYPES[e.type] + '88' })), mx = Math.max(...r.map(p => Math.abs(p[1]))) || 1;
        CK.xy($('#svRg'), { series: [{ name: this.riskLabel(c, kind) + ' (scaled)', data: r.map(p => [mt(p[0]), p[1] / mx]), color: col.muted, width: 1.2 }, { name: 'Stress prob. (filtered)', data: rg.filt.map(p => [mt(p[0]), p[1]]), color: col.down }, { name: 'smoothed', data: rg.smooth.map(p => [mt(p[0]), p[1]]), color: col.warn, dash: [4, 3], width: 1.2 }], xFmt: yFmt, yFmt: v => v.toFixed(1), vlines: vl, hlines: [{ y: 0.5 }] });
      }
      if (b && qd.length) {
        const qc = { ff: col.down, ru: col.warn, rr: col.up, cv: col.accent };
        CK.xy($('#svRq'), { series: [{ type: 'bar', data: qd.slice(-120).map(q => [mt(q.m), (q.dp - q.dc) * 100, qc[q.k]]) }], xFmt: ymFmt, yFmt: v => v.toFixed(0), legend: false, hlines: [{ y: 0 }] });
        CK.xy($('#svRr'), { series: [{ name: 'correlation', data: rc.map(p => [mt(p[0]), p[1]]), color: col.key }], xFmt: yFmt, yFmt: v => v.toFixed(1), hlines: [{ y: 0 }, { y: 1, dash: [2, 2] }], ymin: -1, ymax: 1 });
      }
    },

    // ------------------------------------------------------------ 5. statistics
    stat(body) {
      const c = S.c, c2 = S.c2, kind = S.kind, r = this.risk(c, kind), d = E.diff(r).map(p => p[1]), st = E.stats(d), col = CK.colors();
      const h = E.hill(d, Math.max(8, Math.floor(d.length * 0.05))), lb = E.ljungBox(d, 12), ar = E.ar1(r.map(p => p[1])), ad = E.adf(r.map(p => p[1]), 1), ac = E.acf(d, 12);
      const r2 = this.risk(c2, kind), al = E.align(r, r2), eg = al.length > 40 ? E.engleGranger(al.map(p => p[1]), al.map(p => p[2])) : null;
      const dal = E.align(E.diff(r), E.diff(r2)), cc = dal.length > 30 ? E.crossCorr(dal.map(p => p[1]), dal.map(p => p[2]), 6) : [], best = cc.length ? cc.reduce((a, q) => (Math.abs(q[1]) > Math.abs(a[1]) ? q : a)) : null;
      const recent = E.diff(r.filter(p => p[0] >= E.mStr(E.mIdx(r.length ? r[r.length - 1][0] : '2000-01') - 60))).map(p => p[1]), sr = E.stats(recent);
      body.innerHTML = `<div class="toolbar"><label class="muted small">Series</label>${this.ctrySel('svSc', c)}<label class="muted small">Pair with</label>${this.ctrySel('svSc2', c2)}${seg('svSk', [['spr', 'Spread'], ['yld', 'Yield']], kind)}</div>
        <div class="grid g2">${panel(`Distribution of monthly changes: ${esc(this.riskLabel(c, kind))}`, st ? `<div class="cv"><canvas id="svSh"></canvas></div>
            <div class="tblwrap"><table class="tbl"><thead><tr><th>Statistic</th><th class="r">Full sample</th><th class="r">Last 5 years</th><th>Reading</th></tr></thead><tbody>
              ${[['Months', st.n, sr && sr.n, ''], ['Mean', bp(st.mean, 1), sr && bp(sr.mean, 1), 'drift per month'], ['Std deviation', f2(st.sd, 1) + 'bp', sr && f2(sr.sd, 1) + 'bp', 'typical monthly move'], ['Skewness', f2(st.skew), sr && f2(sr.skew), st.skew > 0.3 ? 'widenings larger than tightenings' : 'roughly symmetric'], ['Excess kurtosis', f2(st.kurt, 1), sr && f2(sr.kurt, 1), st.kurt > 3 ? 'fat tails: crises' : 'moderate tails'], ['Jarque–Bera', f2(st.jb, 0), sr && f2(sr.jb, 0), st.jb > 5.99 ? 'not normal (5%)' : 'normality not rejected'],
                ['1% / 99% quantile', `${bp(st.q01)} / ${bp(st.q99)}`, sr && `${bp(sr.q01)} / ${bp(sr.q99)}`, 'monthly VaR for long / short'], ['Expected shortfall 95% (widening)', bp(st.es95), sr && bp(sr.es95), 'average of the worst 5% of months for a long'], ['Hill tail index (widening)', h ? f2(h.alpha) : '—', '', h ? (h.alpha < 3 ? 'very fat right tail' : 'moderate tail') : ''], ['Ljung–Box Q(12)', f2(lb, 1), '', lb > 21 ? 'changes are autocorrelated: momentum or mean reversion' : 'no significant autocorrelation']].map(([k, a, bb, t]) => `<tr><td>${k}</td><td class="r">${a}</td><td class="r muted">${bb || ''}</td><td class="muted small">${t}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">Not enough data.</div>')}
          ${panel('Persistence and mean reversion of the level', `<div class="kvs">${[['AR(1) coefficient', ar ? f2(ar.phi, 3) : '—'], ['Half-life of a shock', ar && ar.halfLife != null ? (isFinite(ar.halfLife) ? ar.halfLife.toFixed(1) + ' months' : 'no reversion') : '—'], ['Long-run level', ar && ar.longRun != null ? bpl(ar.longRun) : '—'], ['ADF t-statistic (1 lag)', ad ? f2(ad.t) : '—'], ['Stationary at 5%?', ad ? (ad.stationary ? 'yes' : 'no (unit root not rejected)') : '—']].map(([k, v]) => `<div><span class="muted">${k}</span><b>${v}</b></div>`).join('')}</div>
            <div class="subh">Autocorrelation of monthly changes (lags 1–12)</div><div class="cv"><canvas id="svSa"></canvas></div>
            <p class="hint">A half-life of a few months means spread shocks revert quickly (a relative-value trade); a unit root means they can trend for years (a macro trade). Bars outside ±${(1.96 / Math.sqrt(d.length || 1)).toFixed(2)} are significant at 5%.</p>`)}</div>
        <div class="grid g2">${panel(`Pair: ${esc(this.riskLabel(c, kind))} vs ${esc(this.riskLabel(c2, kind))}`, `<div class="kvs">${[['Common months', al.length], ['Hedge ratio (levels)', eg ? f2(eg.beta) : '—'], ['Engle–Granger t', eg ? f2(eg.t) : '—'], ['Cointegrated (5%)?', eg ? (eg.cointegrated ? 'yes: the gap mean-reverts' : 'no') : '—'], ['Half-life of the gap', eg && eg.halfLife != null && isFinite(eg.halfLife) ? eg.halfLife.toFixed(1) + ' months' : '—'], ['Strongest lead–lag', best ? (best[0] === 0 ? `same month (${f2(best[1])})` : best[0] > 0 ? `${esc(c)} leads by ${best[0]}m (${f2(best[1])})` : `${esc(c2)} leads by ${-best[0]}m (${f2(best[1])})`) : '—']].map(([k, v]) => `<div><span class="muted">${k}</span><b>${v}</b></div>`).join('')}</div>
            <div class="subh">Cross-correlation of monthly changes (k &gt; 0: ${esc(c)} leads)</div><div class="cv"><canvas id="svSx"></canvas></div>
            <p class="hint">Lead–lag is how contagion is studied: in 2010–11 Greek and Irish spreads led Portuguese and Spanish ones. Monthly data only catch slow contagion; same-month correlation absorbs fast spillovers.</p>`)}
          ${panel('Rolling 36-month beta of monthly changes', `<div class="cv"><canvas id="svSb"></canvas></div><p class="hint">How many bp ${esc(c)} moves per 1bp move in ${esc(c2)}. A rising beta means the two are being traded as the same risk (for example France drifting towards Italy).</p>`)}</div>`;
      $('#svSc').addEventListener('change', e => { S.c = e.target.value; U.store.set('sovC', S.c); this.stat(body); });
      $('#svSc2').addEventListener('change', e => { S.c2 = e.target.value; U.store.set('sovC2', S.c2); this.stat(body); });
      $$('#svSk button').forEach(x => x.addEventListener('click', () => { S.kind = x.dataset.v; U.store.set('sovKind', S.kind); this.stat(body); }));
      if (st) CK.hist($('#svSh'), { values: d, bins: 50, xFmt: v => v.toFixed(0), vlines: [{ x: st.q01, label: '1%', color: col.up }, { x: st.q99, label: '99%', color: col.down }], colorFn: v => (v > 0 ? col.down : col.up) });
      CK.xy($('#svSa'), { series: [{ type: 'bar', data: ac.map((v, i) => [i + 1, v]), signColor: true }], legend: false, xFmt: v => Math.round(v), yFmt: v => v.toFixed(2), hlines: [{ y: 1.96 / Math.sqrt(d.length || 1), dash: [2, 2] }, { y: -1.96 / Math.sqrt(d.length || 1), dash: [2, 2] }, { y: 0 }] });
      if (cc.length) CK.xy($('#svSx'), { series: [{ type: 'bar', data: cc.map(p => [p[0], p[1]]), color: col.accent }], legend: false, xFmt: v => Math.round(v), yFmt: v => v.toFixed(2), hlines: [{ y: 0 }] });
      const rb = E.rollingBeta(E.diff(r), E.diff(r2), 36);
      if (rb.length) CK.xy($('#svSb'), { series: [{ name: 'beta', data: rb.map(p => [mt(p[0]), p[1]]), color: col.key }], xFmt: yFmt, yFmt: v => v.toFixed(2), hlines: [{ y: 0 }, { y: 1, label: 'one-for-one' }] });
    },

    // ------------------------------------------------------------ 6. analogs
    ana(body) {
      const c = S.c, kind = S.kind, L = S.L, r = this.risk(c, kind), tg = E.tail(r, L), col = CK.colors();
      const lib = {}; this.countries().forEach(k => { lib[k] = this.risk(k, kind); });
      const res = tg ? E.analogs(tg.path, lib, { horizon: 12, k: 8, selfKey: c, endMonth: tg.end, gap: 24 }) : null;
      const nearEv = a => D.events.filter(e => e.countries.includes(a.key) && Math.abs(E.mIdx(e.m) - E.mIdx(a.end)) <= L).sort((x, q) => Math.abs(E.mIdx(x.m) - E.mIdx(a.end)) - Math.abs(E.mIdx(q.m) - E.mIdx(a.end)))[0];
      body.innerHTML = `<div class="toolbar"><label class="muted small">Today's path of</label>${this.ctrySel('svAc', c)}${seg('svAk', [['spr', 'Spread'], ['yld', 'Yield']], kind)}${seg('svAl', [[12, '12m'], [18, '18m'], [24, '24m'], [36, '36m']], L)}</div>
        ${!res ? '<div class="empty">Not enough data.</div>' : `<div class="grid g2">${panel(`The last ${L} months of the ${esc(this.riskLabel(c, kind))} vs the closest paths in history`, `<div class="cv tall"><canvas id="svAn"></canvas></div><p class="hint">Search over every ${L}-month window of every country (same kind of series), matching on changes from the start of the window (root-mean-square distance). Windows of the same country in the last 24 months are excluded; at most three non-overlapping windows per country are kept.</p>`)}
          ${panel('What happened next in the closest analogs (12 months)', `<div class="cv tall"><canvas id="svAf"></canvas></div><p class="hint">Median and 10–90% range of the next 12 months across the top ${res.top.length} analogs, added to today's level (${bpl(tg.level)}). Analogs are a way to ask "when did this happen before and how did it end?", not a forecast: sample sizes are tiny and regimes differ.</p>`)}</div>
          ${panel('Closest analogs', `<div class="tblwrap"><table class="tbl"><thead><tr><th>#</th><th>Country</th><th>Window ends</th><th class="r">Distance</th><th class="r">Correlation</th><th class="r">Level then</th><th class="r">+3m</th><th class="r">+6m</th><th class="r">+12m</th><th>Nearest atlas episode</th></tr></thead><tbody>${res.top.map((a, i) => { const ev = nearEv(a); return `<tr><td>${i + 1}</td><td>${esc(this.name(a.key))}</td><td class="mono">${a.end}</td><td class="r">${f2(a.d, 0)}</td><td class="r">${f2(a.r)}</td><td class="r">${bpl(a.level)}</td><td class="r ${U.cls(-a.next[2])}">${bp(a.next[2])}</td><td class="r ${U.cls(-a.next[5])}">${bp(a.next[5])}</td><td class="r ${U.cls(-a.next[11])}">${bp(a.next[11])}</td><td>${ev ? `<a href="#" data-ev="${ev.id}">${esc(ev.title)}</a>` : '<span class="muted">—</span>'}</td></tr>`; }).join('')}</tbody></table></div>`)}`}`;
      $('#svAc').addEventListener('change', e => { S.c = e.target.value; U.store.set('sovC', S.c); this.ana(body); });
      $$('#svAk button').forEach(x => x.addEventListener('click', () => { S.kind = x.dataset.v; U.store.set('sovKind', S.kind); this.ana(body); }));
      $$('#svAl button').forEach(x => x.addEventListener('click', () => { S.L = +x.dataset.v; U.store.set('sovL', S.L); this.ana(body); }));
      $$('[data-ev]', body).forEach(a => a.addEventListener('click', ev => { ev.preventDefault(); S.sel = a.dataset.ev; U.store.set('sovSel', S.sel); this.go('atlas'); }));
      if (!res) return;
      const xo = { xFmt: v => Math.round(v) + 'm', yFmt: v => v.toFixed(0) };
      CK.xy($('#svAn'), { series: [{ name: `${c} now (to ${tg.end})`, data: tg.path.map((v, i) => [i, v]), color: col.text, width: 2.6 }, ...res.top.slice(0, 6).map((a, i) => ({ name: `${a.key} ${a.end}`, data: a.path.map((v, j) => [j, v]), color: col.series[i % 8], width: 1.2 }))], ...xo, hlines: [{ y: 0 }] });
      const f = res.fan;
      CK.xy($('#svAf'), { series: [{ name: 'history', data: tg.path.map((v, i) => [i - L + 1, tg.level - tg.path[L - 1] + v]), color: col.text }, { name: '90%', data: [[0, tg.level], ...f.map(p => [p.h, tg.level + p.q90])], color: col.down, dash: [4, 3], width: 1.2 }, { name: 'median', data: [[0, tg.level], ...f.map(p => [p.h, tg.level + p.q50])], color: col.key, width: 2 }, { name: '10%', data: [[0, tg.level], ...f.map(p => [p.h, tg.level + p.q10])], color: col.up, dash: [4, 3], width: 1.2 }], ...xo, vlines: [{ x: 0, label: 'now', color: col.warn }] });
    },

    // ------------------------------------------------------------ 7. short lab
    short(body) {
      const c = S.c, b = this.bench(c), sh = S.sh, col = CK.colors(), y = E.clean(this.y(c)), yb = b ? E.clean(this.y(b)) : [];
      const yl = y.length ? y[y.length - 1][1] : 4, ybl = yb.length ? yb[yb.length - 1][1] : null;
      const mode = b ? sh.mode : 'outright', repo = sh.repo != null ? sh.repo : Math.max(0, yl - (sh.term || 1));
      const car = E.shortCarry({ y: yl, repo, rollBp: sh.roll }), spc = b ? E.spreadCarry({ yX: yl, yB: ybl }) : null;
      const dur = car.modDur, conv = car.conv, carry = mode === 'spread' && spc ? spc.carry : car.total;
      const moves = [-100, -50, -25, 0, 25, 50, 100, 200, 300], hs = [0.25, 0.5, 1];
      const bt = E.backtest(this.y(c), b ? this.y(b) : null, { mode, rule: sh.rule, thr: +sh.thr, costBp: +sh.costBp, term: +sh.term });
      const evIn = (s, e) => D.events.filter(v => v.countries.includes(c) && v.m >= E.mStr(E.mIdx(s) - 3) && v.m <= e);
      body.innerHTML = `<div class="toolbar"><label class="muted small">Short</label>${this.ctrySel('svKc', c)}${b ? seg('svKm', [['spread', `vs ${b} (spread)`], ['outright', 'Outright']], mode) : '<span class="muted small">outright (benchmark issuer)</span>'}</div>
        <div class="grid g2">${panel('Cost of carry and breakeven', `<div class="row wrap fatool"><label>Repo rate % <input id="svKr" type="number" step="0.05" value="${repo.toFixed(2)}" style="width:80px"></label><label>Curve roll-down bp/yr <input id="svKl" type="number" step="1" value="${sh.roll}" style="width:70px"></label></div>
            <div class="kvs">${[['10-year yield', pc(yl)], ...(b ? [[`${b} 10-year`, pc(ybl)], ['Spread', bpl((yl - ybl) * 100)]] : []), ['Modified duration', f2(dur)], ['Convexity', f2(conv, 0)], ['Carry (outright short, %/yr)', pc(car.carry)], ['Roll-down cost (%/yr)', pc(car.roll)], ...(spc ? [['Carry (spread short, %/yr)', pc(spc.carry)], [`Hedge: ${b} notional per 1 of ${c}`, f2(spc.hedge)]] : []), ['Breakeven move per year', bp(mode === 'spread' && spc ? spc.breakevenBp : car.breakevenBp)]].map(([k, v]) => `<div><span class="muted">${k}</span><b>${v}</b></div>`).join('')}</div>
            <p class="hint">A cash short borrows the bond in repo and sells it: you earn the repo rate on the cash and pay the bond's coupon (≈ its yield), and you lose the roll-down as the bond ages on an upward-sloping curve. The breakeven is how far ${mode === 'spread' ? 'the spread' : 'the yield'} must rise per year before the short makes money. A bond that is "special" in repo (hard to borrow) costs more: lower the repo rate to see the effect.</p>`)}
          ${panel(`Scenario P&L of the ${mode === 'spread' ? 'spread' : 'outright'} short (% of notional)`, `<div class="tblwrap"><table class="tbl"><thead><tr><th>${mode === 'spread' ? 'Spread' : 'Yield'} move</th>${hs.map(h => `<th class="r">${h * 12} months</th>`).join('')}</tr></thead><tbody>${moves.map(mv => `<tr><td>${bp(mv)}</td>${hs.map(h => { const v = E.shortPnl(dur, conv, mv, carry, h); return `<td class="r" style="background:${CK.divergingColor(v, 10, 0.5)}">${f2(v)}%</td>`; }).join('')}</tr>`).join('')}</tbody></table></div>
            <p class="hint">Full-convexity approximation: P&amp;L = D·Δy − ½·C·Δy² + carry × time. Convexity works against a short: rallies hurt more than sell-offs help. Crisis-size moves from the atlas: Italy +450bp (2011), UK 30-year +130bp in a week (2022), Greece +2,000bp (2010–12); and central-bank squeezes: −100bp in a day (BoE, 28 Sep 2022), −200bp in months (Draghi 2012).</p>`)}</div>
        ${panel('Rule-based backtest (monthly, no look-ahead)', `<div class="row wrap fatool"><label>Rule <select id="svKu">${[['z', 'Spread z-score (36m) above'], ['mom', 'Momentum: 3m widening above (×25bp)'], ['regime', 'Markov stress regime (filtered) > 50%'], ['combo', 'Stress regime and widening'], ['always', 'Always short']].map(([k, l]) => `<option value="${k}" ${sh.rule === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
            <label>Threshold <input id="svKt" type="number" step="0.25" value="${sh.thr}" style="width:70px"></label><label>Cost bp/trade <input id="svKx" type="number" step="0.5" value="${sh.costBp}" style="width:60px"></label>${mode === 'outright' ? `<label>Yield − repo, pp <input id="svKf" type="number" step="0.25" value="${sh.term}" style="width:60px"></label>` : ''}</div>
          ${bt ? `<div class="grid g2"><div class="cv tall"><canvas id="svKe"></canvas></div><div><div class="kvs">${[['Total', pc(bt.stats.total)], ['Annualised', pc(bt.stats.ann)], ['Volatility', pc(bt.stats.vol)], ['Sharpe', f2(bt.stats.sharpe)], ['Max drawdown', pc(bt.stats.maxDD)], ['Hit rate (months short)', isFinite(bt.stats.hit) ? (bt.stats.hit * 100).toFixed(0) + '%' : '—'], ['Time in market', (bt.stats.exposure * 100).toFixed(0) + '%'], ['Trades', bt.stats.nTrades], ['Best / worst month', `${pc(bt.stats.best)} / ${pc(bt.stats.worst)}`]].map(([k, v]) => `<div><span class="muted">${k}</span><b>${v}</b></div>`).join('')}</div>
            <div class="tblwrap short"><table class="tbl"><thead><tr><th>From</th><th>To</th><th class="r">P&amp;L</th><th>Episodes during</th></tr></thead><tbody>${bt.trades.slice().sort((a, q) => Math.abs(q.pnl) - Math.abs(a.pnl)).slice(0, 12).map(t => `<tr><td class="mono">${t.start}</td><td class="mono">${t.end}${t.open ? ' (open)' : ''}</td><td class="r ${U.cls(t.pnl)}">${pc(t.pnl)}</td><td class="small">${evIn(t.start, t.end).map(e => esc(e.title)).join('; ') || '<span class="muted">—</span>'}</td></tr>`).join('')}</tbody></table></div></div></div>
          <p class="hint">Signal measured at the end of each month, position held over the next month. Monthly return of the short ≈ ${mode === 'spread' ? `−spread/12 + D·(Δy<sub>${esc(c)}</sub> − Δy<sub>${esc(b)}</sub>)` : '−(yield − repo)/12 + D·Δy'}, minus costs on each switch. Monthly averages hide intra-month squeezes, so real drawdowns were deeper. The largest trades are listed with the atlas episodes they overlapped.</p>` : '<div class="empty">Not enough data for a backtest.</div>'}`)}
        <div class="grid g2">${panel('Vulnerability score', '<div id="svKv"><div class="empty small"><span class="spin"></span></div></div>')}
          ${panel('How sovereign shorts are actually put on, and what kills them', `<ul>
            <li><b>Cash short via repo</b>: borrow the bond, sell it; cost = coupon minus repo, higher when the issue is "special".</li>
            <li><b>Futures</b>: sell Bund, BTP, OAT, Bono, gilt, JGB or Treasury futures: no borrowing, but watch the cheapest-to-deliver and roll (see CTD).</li>
            <li><b>Spread trades</b>: short the weak issuer against the benchmark with matched DV01: isolates credit and redenomination risk from global rates.</li>
            <li><b>CDS</b>: buy protection; the EU has banned uncovered (naked) sovereign CDS since November 2012, so it is mainly a hedge for bond holders.</li>
            <li><b>Currency</b>: for own-currency issuers the crisis often shows up in FX, not bonds (UK 1992, 2016; Turkey 2018).</li>
            <li><b>What kills shorts</b>: central-bank backstops (OMT 2012, BoE 2022, PEPP 2020, TPI 2022), short-selling bans (Germany May 2010, EU 2012), negative carry over long waits (Japan 1998–2021), flight-to-quality rallies in reserve issuers (US 2011).</li></ul>
            <div class="row wrap"><button class="btn ghost sm" data-open="CTD">Futures basis (CTD)</button><button class="btn ghost sm" data-open="BSTR">Portfolio stress (BSTR)</button><button class="btn ghost sm" data-open="MMKT">Repo & money markets</button></div>`)}</div>`;
      const save = () => U.store.set('sovSh', S.sh);
      $('#svKc').addEventListener('change', e => { S.c = e.target.value; U.store.set('sovC', S.c); S.sh.repo = null; save(); this.short(body); });
      $$('#svKm button').forEach(x => x.addEventListener('click', () => { S.sh.mode = x.dataset.v; save(); this.short(body); }));
      const num = (id, k) => { const el = $(id); if (el) el.addEventListener('change', e => { const v = parseFloat(e.target.value); if (isFinite(v)) { S.sh[k] = v; save(); this.short(body); } }); };
      num('#svKr', 'repo'); num('#svKl', 'roll'); num('#svKt', 'thr'); num('#svKx', 'costBp'); num('#svKf', 'term');
      $('#svKu').addEventListener('change', e => { S.sh.rule = e.target.value; save(); this.short(body); });
      $$('[data-open]', body).forEach(x => x.addEventListener('click', () => APP.open(x.dataset.open)));
      if (bt) { const r = this.risk(c, mode === 'spread' ? 'spr' : 'yld'), mx = Math.max(...r.map(p => Math.abs(p[1]))) || 1, emx = Math.max(...bt.eq.map(p => Math.abs(p[1]))) || 1;
        const bands = []; let st = null; bt.pos.forEach((p, i) => { if (p && st == null) st = bt.months[i]; if ((!p || i === bt.pos.length - 1) && st != null) { bands.push({ x0: mt(st), x1: mt(bt.months[i]), color: col.down + '1c' }); st = null; } });
        CK.xy($('#svKe'), { series: [{ name: 'Cumulative P&L (%)', data: bt.eq.map(p => [mt(p[0]), p[1]]), color: col.key, width: 2 }, { name: `${this.riskLabel(c, mode === 'spread' ? 'spr' : 'yld')} (scaled)`, data: r.filter(p => p[0] >= bt.months[0]).map(p => [mt(p[0]), p[1] / mx * emx]), color: col.muted, width: 1 }], xFmt: yFmt, yFmt: v => v.toFixed(0), vbands: bands, hlines: [{ y: 0 }] }); }
      this.vuln(c, '#svKv');
    },

    // ------------------------------------------------------------ 8. methods
    guide(body) {
      body.innerHTML = `<div class="grid g2">${panel('What this screen is for', `<p>Sovereign risk research in one place: <b>what happened</b> (the atlas of 38 episodes from the Volcker shock to the 2026 long-end sell-off, each with the country's situation, causes, geopolitics, trigger, reaction, policy response, aftermath and the short-seller's angle), <b>how it looked in the data</b> (measured reactions, comparisons, regimes, statistics), <b>whether today resembles it</b> (analogs) and <b>what a position would have done</b> (short lab).</p>
          <p>Workflow: pick an episode → read the narrative → open the country dossier → check the regime and statistics → run analogs on today's path → test a short with the same rule across history.</p>`)}
        ${panel('Data', `<ul><li><b>ECB</b> long-term interest rates for convergence purposes (IRS dataset): monthly average 10-year government yields for all EU members, mostly from 1993 or later.</li><li><b>OECD</b> Main Economic Indicators long-term interest rates (DF_FINMARK, IRLT): monthly 10-year yields for non-EU members, often back to the 1950s–60s.</li><li><b>World Bank</b> WDI for the vulnerability score (annual).</li><li><b>Yahoo Finance</b> daily closes for the event study of episodes after 2003.</li></ul><p class="hint">Monthly averages smooth intra-month spikes: Greek yields above 35% and the 2022 gilt spike look smaller here than in daily data. Data are cached for a day. ${esc(this.d.asOf ? 'Loaded ' + this.d.asOf.slice(0, 16).replace('T', ' ') + ' UTC.' : '')}</p>`)}
        ${panel('Methods', `<ul>
          <li><b>Markov switching</b> (Hamilton 1989): two Gaussian regimes for monthly changes, EM estimation with Kim smoother. Filtered probabilities use only past data and are what the backtest uses.</li>
          <li><b>Quadrants</b>: sign of periphery vs core yield moves (flight to quality, joint sell-off, joint rally, convergence), and rolling correlation to find the moment a bond stops trading as a rates instrument and starts trading as credit.</li>
          <li><b>Tails</b>: quantiles, expected shortfall, Jarque–Bera, Hill estimator of the tail index on the largest 5% of widenings.</li>
          <li><b>Persistence</b>: AR(1) half-life, augmented Dickey–Fuller (critical value −2.86 at 5%), Engle–Granger cointegration (−3.34), Ljung–Box Q.</li>
          <li><b>Contagion</b>: cross-correlation of monthly changes at leads and lags; rolling betas.</li>
          <li><b>Episodes</b>: trough-to-peak run-ups that give back at least half of the rise.</li>
          <li><b>Analogs</b>: nearest neighbours on change paths (RMSE), across all countries; the fan is the distribution of the next 12 months.</li>
          <li><b>Short P&amp;L</b>: par-bond duration and convexity; carry = repo − yield (outright) or −spread (DV01-neutral spread trade); monthly backtest with switching costs.</li></ul>`)}
        ${panel('Further reading', `<ul><li>Reinhart &amp; Rogoff, <i>This Time Is Different</i> (2009): 800 years of sovereign defaults.</li><li>De Grauwe &amp; Ji (2013), self-fulfilling crises in a monetary union.</li><li>Hamilton (1989), regime switching; Kim &amp; Nelson (1999).</li><li>Longstaff, Pan, Pedersen &amp; Singleton (2011), how sovereign credit risk is driven by global factors.</li><li>Krishnamurthy, Nagel &amp; Vissing-Jorgensen (2018), ECB policies and euro spreads.</li><li>Arslanalp &amp; Tsuda, IMF investor-base datasets (who holds sovereign debt).</li></ul>
          <div class="row wrap"><button class="btn ghost sm" data-open="WCRV">World curves</button><button class="btn ghost sm" data-open="BMKT">Bond monitor</button><button class="btn ghost sm" data-open="HIST">Equity shocks</button><button class="btn ghost sm" data-open="CTRY">Country macro</button><button class="btn ghost sm" data-open="GEO">Geopolitical map</button></div>`)}</div>`;
      $$('[data-open]', body).forEach(x => x.addEventListener('click', () => APP.open(x.dataset.open)));
    },
  });
})();
