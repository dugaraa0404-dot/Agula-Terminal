/* ============================================================================
   Agula Terminal — HIST: history of geopolitical and market shocks
   45 curated events from 1973 to 2025 on a long S&P 500 timeline. For every event the market reaction is
   measured from price data (one request for all events): S&P 500, VIX, oil, gold, 10-year yield, dollar.
   Includes a playbook (what usually happens, by type of event) and a check of the scenario model against history.
   ========================================================================== */
'use strict';

(() => {
  const { panel, kv, $, $$ } = APP;
  const esc = U.esc, H = HISTDATA, C = CAUSAL;
  const SYMS = [['^GSPC', 'S&P 500', 'pct'], ['^VIX', 'VIX', 'pts'], ['CL=F', 'Crude oil', 'pct'], ['GC=F', 'Gold', 'pct'], ['^TNX', '10-yr yield', 'bp'], ['DX-Y.NYB', 'US dollar', 'pct']];
  const DAYS = [0, 5, 21, 63];
  const S = { cats: new Set(), q: '', sel: null, cmp: [], res: null, bars: null, err: null, sort: ['t', -1], show: 'chart' };
  const stars = n => '●'.repeat(n) + '<span class="dim">' + '●'.repeat(5 - n) + '</span>';
  const fmtMove = (v, kind) => v == null ? '—' : kind === 'pct' ? U.fmt(v, 1) + '%' : kind === 'bp' ? (v >= 0 ? '+' : '−') + Math.abs(v * 100).toFixed(0) + 'bp' : (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(1);
  const sgn = (v, kind, inv) => v == null ? '' : U.cls(inv ? -v : v);

  // value of the path on day d (day 0 = first close on or after the event, base = previous close)
  function at(e, sym, d) {
    const r = S.res && S.res.results[e.date] && S.res.results[e.date][sym]; if (!r) return null;
    const k = d - r.start; return k >= 0 && k < r.path.length ? r.path[k] : null;
  }
  function worst(e, sym, upto = 63) {   // lowest (or for VIX highest) value up to a day
    const r = S.res && S.res.results[e.date] && S.res.results[e.date][sym]; if (!r) return null;
    const a = r.path.slice(Math.max(0, -r.start), Math.max(0, -r.start) + upto + 1); if (!a.length) return null;
    return r.level ? Math.max(...a) : Math.min(...a);
  }
  const q = (a, p) => { const s = a.slice().sort((x, y) => x - y); if (!s.length) return null; const k = (s.length - 1) * p, lo = Math.floor(k), hi = Math.ceil(k); return s[lo] + (s[hi] - s[lo]) * (k - lo); };
  const filtered = () => H.events.filter(e => (!S.cats.size || S.cats.has(e.cat)) && (!S.q || (e.title + ' ' + e.what + ' ' + e.region + ' ' + e.cat).toLowerCase().includes(S.q)));

  // ---------------------------------------------------------------- timeline
  function drawTimeline() {
    const el = $('#hiTl'); if (!el) return; const evs = filtered().map(e => ({ id: e.id, t: e.t, label: e.title, color: H.CATS[e.cat], sev: e.sev }));
    const pts = S.bars ? S.bars.filter(b => b.t >= Date.UTC(1970, 0, 1)).map(b => [b.t, b.c]) : [];
    VIZ.timeline(el, { points: pts, events: evs, log: true, t0: Date.UTC(1970, 0, 1), t1: Date.now(), lanes: 4, selected: S.sel, onPick: ev => select(ev.id) });
  }

  // ---------------------------------------------------------------- list
  function drawList() {
    const box = $('#hiList'); if (!box) return; const rows = filtered(), [key, dir] = S.sort;
    const val = { t: e => e.t, sev: e => e.sev, spx0: e => at(e, '^GSPC', 0), spx21: e => at(e, '^GSPC', 21), vix: e => worst(e, '^VIX', 21), oil: e => at(e, 'CL=F', 21), au: e => at(e, 'GC=F', 21) }[key] || (e => e.t);
    rows.sort((a, b) => { const x = val(a), y = val(b); if (x == null && y == null) return 0; if (x == null) return 1; if (y == null) return -1; return (x - y) * dir; });
    const th = (k, t, cls = '', tip = '') => `<th class="${cls} srt ${S.sort[0] === k ? 'on' : ''}" data-k="${k}" title="${esc(tip)}">${t}${S.sort[0] === k ? (S.sort[1] > 0 ? ' ▲' : ' ▼') : ''}</th>`;
    const cell = (v, kind, inv) => `<td class="r ${sgn(v, kind, inv)}">${fmtMove(v, kind)}</td>`;
    box.innerHTML = `<div class="tblwrap short tall"><table class="tbl hist"><thead><tr><th></th>${th('t', 'Date')}<th>Event</th>${th('sev', 'Size', '', 'How large the shock was (1–5), my judgement')}${th('spx0', 'S&P day 0', 'r', 'S&P 500 change on the first trading day of reaction')}${th('spx21', 'S&P +21d', 'r', 'S&P 500 change after 21 trading days, from the close before the event')}${th('oil', 'Oil +21d', 'r')}${th('au', 'Gold +21d', 'r')}</tr></thead><tbody>
      ${rows.map(e => `<tr class="clk ${e.id === S.sel ? 'self' : ''}" data-id="${e.id}"><td><input type="checkbox" class="hcmp" data-id="${e.id}" ${S.cmp.includes(e.id) ? 'checked' : ''} aria-label="Compare ${esc(e.title)}"></td><td class="mono">${e.date}</td><td title="${esc(e.cat)}"><span class="hdot" style="background:${H.CATS[e.cat]}"></span>${esc(e.title)}</td><td class="hsev">${stars(e.sev)}</td>
        ${cell(at(e, '^GSPC', 0), 'pct')}${cell(at(e, '^GSPC', 21), 'pct')}${cell(at(e, 'CL=F', 21), 'pct')}${cell(at(e, 'GC=F', 21), 'pct')}</tr>`).join('') || '<tr><td colspan="8" class="muted">No events match.</td></tr>'}</tbody></table></div>
      <p class="hint">${rows.length} events. Tick boxes to compare their paths below. Moves are measured from the last close before the event; day 0 is the first trading day on which markets could react. Missing values mean the price series does not go back that far (VIX starts in 1990, gold and crude in 2000).</p>`;
  }

  // ---------------------------------------------------------------- selected event
  function select(id) { S.sel = id; drawTimeline(); drawList(); drawDetail(); const d = $('#hiDetP'); if (d && d.scrollIntoView && !window.matchMedia('(min-width: 1100px)').matches) d.scrollIntoView({ block: 'nearest' }); }
  function pathSeries(e, sym, label, color, scale = 1) {
    const r = S.res && S.res.results[e.date] && S.res.results[e.date][sym]; if (!r) return null;
    return { name: label, color, width: 1.8, data: r.path.map((v, i) => [r.start + i, v * scale]), smooth: false };
  }
  function drawDetail() {
    const box = $('#hiDet'); if (!box) return; const e = H.byId[S.sel];
    if (!e) { box.innerHTML = '<div class="empty small">Click an event on the timeline or in the list.</div>'; return; }
    const sc = C.SCENARIOS.filter(s => (s.analogs || []).includes(e.id));
    const col = CK.colors();
    box.innerHTML = `<div class="hdh"><span class="hdot big" style="background:${H.CATS[e.cat]}"></span><div><b class="hdt">${esc(e.title)}</b><div class="muted small">${e.date} · ${esc(e.cat)} · ${esc(e.region)} · size ${stars(e.sev)}</div></div></div>
      <p>${esc(e.what)}</p><p class="muted">${esc(e.why)}</p>
      ${sc.length ? `<div class="row">${sc.map(s => `<button class="btn ghost sm" data-sc="${s.id}">Simulate: ${esc(s.name)} →</button>`).join('')}</div>` : ''}
      <div class="grid g2 mt"><div><div class="subh">Markets (% from the close before)</div><div class="cv"><canvas id="hiC1"></canvas></div></div><div><div class="subh">Fear and rates (points / basis points)</div><div class="cv"><canvas id="hiC2"></canvas></div></div></div>
      <div class="tblwrap"><table class="tbl"><thead><tr><th>Market</th>${DAYS.map(d => `<th class="r">${d === 0 ? 'Day 0' : '+' + d + 'd'}</th>`).join('')}<th class="r" title="Largest fall (VIX: largest rise) in the 63 trading days after">Worst in 63d</th></tr></thead><tbody>
      ${SYMS.map(([s, n, k]) => `<tr><td class="key">${n}</td>${DAYS.map(d => { const v = at(e, s, d); return `<td class="r ${sgn(v, k, s === '^VIX')}">${fmtMove(v, k)}</td>`; }).join('')}<td class="r">${fmtMove(worst(e, s), k)}</td></tr>`).join('')}</tbody></table></div>`;
    $$('[data-sc]', box).forEach(b => b.addEventListener('click', () => { U.store.set('gsim2', { ...(U.store.get('gsim2', {}) || {}), sc: b.dataset.sc, over: {} }); APP.open('GSIM'); }));
    const mk = [pathSeries(e, '^GSPC', 'S&P 500', col.text), pathSeries(e, 'CL=F', 'Crude oil', col.key), pathSeries(e, 'GC=F', 'Gold', col.series[4] || '#ffd24a'), pathSeries(e, 'DX-Y.NYB', 'Dollar', col.accent)].filter(Boolean);
    const fr = [pathSeries(e, '^VIX', 'VIX (pts)', col.down), pathSeries(e, '^TNX', '10-yr yield (bp)', col.accent, 100)].filter(Boolean);
    const xo = { xFmt: v => (v >= 0 ? '+' : '') + Math.round(v) + 'd', xmin: -10, xmax: 63, vlines: [{ x: 0, label: 'day 0', color: col.warn }] };
    const draw = (id, series, f) => { const el = $(id); if (!el) return; if (!series.length) { el.parentElement.innerHTML = '<div class="empty small">No price data this far back.</div>'; return; } CK.xy(el, { series, ...xo, yFmt: f, hlines: [{ y: 0 }] }); };
    draw('#hiC1', mk, v => U.fmt(v, 0) + '%'); draw('#hiC2', fr, v => U.fmt(v, 0));
  }

  // ---------------------------------------------------------------- comparison of selected events
  function drawCompare() {
    const box = $('#hiCmp'); if (!box) return; const evs = S.cmp.map(id => H.byId[id]).filter(Boolean).slice(0, 6), col = CK.colors();
    if (evs.length < 2) { box.innerHTML = '<div class="empty small">Tick two to six events in the list to overlay the S&P 500 path after each.</div>'; return; }
    box.innerHTML = '<div class="cv tall"><canvas id="hiCmpC"></canvas></div>';
    const series = evs.map((e, i) => pathSeries(e, '^GSPC', `${e.year} ${e.title.length > 26 ? e.title.slice(0, 25) + '…' : e.title}`, col.series[i % 8])).filter(Boolean);
    if (!series.length) { box.innerHTML = '<div class="empty small">No S&P 500 data for these events.</div>'; return; }
    CK.xy($('#hiCmpC'), { series, xFmt: v => (v >= 0 ? '+' : '') + Math.round(v) + 'd', xmin: -10, xmax: 63, yFmt: v => U.fmt(v, 0) + '%', hlines: [{ y: 0 }], vlines: [{ x: 0, color: col.warn, label: 'day 0' }] });
  }

  // ---------------------------------------------------------------- playbook: what usually happens, by type
  function drawPlaybook() {
    const box = $('#hiPlay'); if (!box || !S.res) return; const evs = filtered();
    const rows = SYMS.map(([s, n, k]) => DAYS.slice(1).map(d => { const v = evs.map(e => at(e, s, d)).filter(x => x != null); return { s, n, k, d, v, med: q(v, 0.5), q1: q(v, 0.25), q3: q(v, 0.75), pos: v.length ? v.filter(x => x > 0).length / v.length : null }; }));
    const lab = S.cats.size ? [...S.cats].join(' + ') : 'all events';
    box.innerHTML = `<p class="note">What the markets did after <b>${esc(lab)}</b> (${evs.length} events). Median, middle half of outcomes and how often the move was upward; the number of events with data is shown for each cell.</p>
      <div class="tblwrap"><table class="tbl"><thead><tr><th>Market</th>${DAYS.slice(1).map(d => `<th class="r">+${d}d median <span class="muted small">(25th – 75th)</span></th><th class="r">up</th>`).join('')}</tr></thead><tbody>
      ${rows.map(r => `<tr><td class="key">${r[0].n}</td>${r.map(c => c.v.length < 3 ? '<td class="r muted" colspan="2">too few events</td>' : `<td class="r ${sgn(c.med, c.k, c.s === '^VIX')}"><b>${fmtMove(c.med, c.k)}</b> <span class="muted small">(${fmtMove(c.q1, c.k)} – ${fmtMove(c.q3, c.k)}) n=${c.v.length}</span></td><td class="r">${U.fmtPct(c.pos, 0, false)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
      <p class="hint">Use the type filters above the timeline to see the pattern for one kind of event (for example war, trade or energy). The spread is wide: a median says what is typical, not what will happen next time.</p>`;
  }

  // ---------------------------------------------------------------- does the scenario model resemble what happened?
  function drawModelCheck() {
    const box = $('#hiModel'); if (!box || !S.res) return; const cols = [['spx', '^GSPC'], ['oil', 'CL=F'], ['au', 'GC=F'], ['vix', '^VIX']];
    const rows = C.SCENARIOS.filter(s => s.id !== 'custom' && (s.analogs || []).length).map(s => {
      const run = C.run(s), evs = s.analogs.map(id => H.byId[id]).filter(Boolean);
      const cells = cols.map(([id, sym]) => { const real = evs.map(e => at(e, sym, 21)).filter(x => x != null), model = run.X[C.IDX[id]][21]; return { id, model, real: real.length ? real.reduce((a, b) => a + b, 0) / real.length : null, n: real.length }; });
      return { s, cells, evs };
    });
    box.innerHTML = `<div class="tblwrap"><table class="tbl"><thead><tr><th>Scenario</th><th>Historical analogues</th>${cols.map(([id]) => `<th class="r">${esc(C.node(id).label)}<br><span class="muted small">model | actual avg +21d</span></th>`).join('')}</tr></thead><tbody>
      ${rows.map(r => `<tr><td class="key clk" data-sc="${r.s.id}">${esc(r.s.name)}</td><td class="muted small wrap">${r.evs.map(e => e.year + ' ' + esc(e.title)).join('; ')}</td>${r.cells.map(c => { const k = C.node(c.id).u === 'pct' ? 'pct' : 'pts'; return `<td class="r">${c.model == null ? '—' : fmtMove(c.model, k)} <span class="muted">|</span> <b class="${c.real == null ? 'muted' : ''}">${c.real == null ? '—' : fmtMove(c.real, k)}</b></td>`; }).join('')}</tr>`).join('')}</tbody></table></div>
      <p class="hint">A rough reality check, not a fit: the analogues differ from each scenario in size, and a real episode includes everything else going on at the time (rates, earnings, other news). Look for scenarios where the model is far larger than the average history (it may be too pessimistic) or has the opposite sign.</p>`;
    $$('[data-sc]', box).forEach(td => td.addEventListener('click', () => { U.store.set('gsim2', { ...(U.store.get('gsim2', {}) || {}), sc: td.dataset.sc, over: {} }); APP.open('GSIM'); }));
  }

  function redrawAll() { drawTimeline(); drawList(); drawDetail(); drawCompare(); drawPlaybook(); drawModelCheck(); }

  APP.register('HIST', {
    title: 'History of shocks: events and market reactions', global: true,
    async render(root) {
      const def = APP.SCREENS.HIST;
      if (def.focus) { S.sel = def.focus; def.focus = null; } else if (def.focusScenario) { const f = (def.focusScenario.analogs || []).map(id => H.byId[id]).find(Boolean); if (f) S.sel = f.id; def.focusScenario = null; }
      if (!S.sel) S.sel = 'ukraine2022';
      root.innerHTML = `<div class="grid hiwrap">
        ${panel('Timeline of shocks', `<div class="row hifilt"><div class="seg" id="hiCats" role="group" aria-label="Filter by type"><button data-c="" class="${S.cats.size ? '' : 'on'}">All</button>${Object.keys(H.CATS).filter(c => H.events.some(e => e.cat === c)).map(c => `<button data-c="${esc(c)}" class="${S.cats.has(c) ? 'on' : ''}"><span class="hdot" style="background:${H.CATS[c]}"></span>${esc(c)}</button>`).join('')}</div><input class="txt" id="hiQ" placeholder="Search events (e.g. oil, Iran, tariffs)" value="${esc(S.q)}" aria-label="Search events"></div>
          <div class="cv hitl"><canvas id="hiTl" aria-label="Timeline of events over the S&P 500"></canvas></div><p class="hint">The line is the S&P 500 (log scale) since 1970. Dots are events; bigger = larger shock, colour = type. Hover for the name, click to open it.</p>`, { badge: 'S&P 500 · YAHOO' })}
        <div class="grid g2 hisplit">
          ${panel('Events', '<div id="hiList"><div class="muted small"><span class="spin"></span> Measuring the market reaction to every event…</div></div>')}
          ${panel('Selected event', '<div id="hiDet" class="interp"></div>', { id: 'hiDetP' })}
        </div>
        ${panel('Compare events', '<div id="hiCmp"></div>')}
        ${panel('Playbook: what usually happens', '<div id="hiPlay"></div>', { badge: 'MEASURED FROM PRICES' })}
        ${panel('Does the scenario model resemble history?', '<div id="hiModel"></div>')}
        <p class="hint">Event descriptions are short summaries for orientation and may simplify a complicated story. All market reactions are measured from Yahoo Finance price history; small differences from other sources can arise from time zones and from adjusted data.</p>
      </div>`;
      $('#hiCats').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; const c = b.dataset.c; if (!c) S.cats.clear(); else S.cats.has(c) ? S.cats.delete(c) : S.cats.add(c); $$('#hiCats button').forEach(x => x.classList.toggle('on', x.dataset.c ? S.cats.has(x.dataset.c) : !S.cats.size)); drawTimeline(); drawList(); drawPlaybook(); });
      $('#hiQ').addEventListener('input', e => { S.q = e.target.value.trim().toLowerCase(); drawTimeline(); drawList(); drawPlaybook(); });
      $('#hiList').addEventListener('click', e => {
        const th = e.target.closest('th[data-k]'); if (th) { const k = th.dataset.k; S.sort = [k, S.sort[0] === k ? -S.sort[1] : (k === 't' ? -1 : -1)]; drawList(); return; }
        const cb = e.target.closest('.hcmp'); if (cb) { const id = cb.dataset.id; S.cmp = cb.checked ? [...S.cmp, id].slice(-6) : S.cmp.filter(x => x !== id); drawCompare(); drawList(); return; }
        const tr = e.target.closest('tr[data-id]'); if (tr) select(tr.dataset.id);
      });
      drawTimeline(); drawDetail(); drawCompare();
      const [bars, res] = await Promise.allSettled([HUB.history('^GSPC', 'MAX'), HUB.eventStudy(SYMS.map(s => s[0]), H.events.map(e => e.date), 10, 63)]);
      if (APP.state.screen !== 'HIST') return;
      if (bars.status === 'fulfilled') { S.bars = bars.value; drawTimeline(); }
      if (res.status === 'fulfilled') { S.res = res.value; redrawAll(); }
      else { drawList(); $('#hiList').insertAdjacentHTML('afterbegin', `<div class="empty small err">Market reactions could not be loaded: ${esc(res.reason.message)}</div>`); drawPlaybook(); }
    },
  });
})();
