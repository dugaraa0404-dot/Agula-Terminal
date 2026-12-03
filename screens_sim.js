/* ============================================================================
   Agula Terminal — GSIM: geopolitical scenario simulator
   A causal graph (events → energy / shipping / sanctions / fear channels → prices, rates, FX → markets)
   with editable assumptions, Monte-Carlo ranges, sensitivity, 3D visuals and a portfolio stress test.
   This is scenario analysis, not a forecast: the elasticities are priors (CAUSAL.EDGES) that you can check
   against market history with the calibration panel below.
   ========================================================================== */
'use strict';

(() => {
  const { panel, kv, $, $$ } = APP;
  const esc = U.esc, C = CAUSAL, HZ = C.HORIZONS;
  const KEY = 'gsim2';
  const ASSETS = C.NODES.filter(n => n.kind === 'a'), FACTORS = C.NODES.filter(n => n.kind === 'f'), CHANNELS = C.NODES.filter(n => n.kind === 'ch');
  const LAYER = { ch: 0, f: 1, a: 2 };
  const RADAR_AX = ['spx', 'stoxx', 'n225', 'em', 'energy', 'airlines', 'defense', 'banks'];
  const MATRIX_COLS = ['oil', 'au', 'vix', 'spx', 'ndx', 'stoxx', 'em', 'energy', 'airlines', 'defense', 'usd'];
  const scaleOf = n => n.kind === 'ch' ? Math.max(1, n.max || 10) : Math.max(1e-6, 0.5 * Math.max(Math.abs(n.cap ? n.cap[0] : 10), Math.abs(n.cap ? n.cap[1] : 10)));
  const SERIES_COLORS = () => CK.colors().series;

  const S = {
    sc: 'hormuz', over: {}, h: 21, target: 'spx', day: 21, playing: false, mc: null, det: null, busy: false, cmp: ['taiwan', 'rusnato'],
    probs: U.store.get(KEY + 'p', {}), calib: null, radar: null, heat: null, radarErr: null, radarAt: 0, tilt: U.store.get(KEY + 'tilt', { on: true, k: 0.5 }), port: U.store.get(KEY + 'port', 'SPY 40000\nQQQ 20000\nXLE 10000\nGLD 10000\nEEM 20000'), pstress: null, sel: null,
    hist: null, jumps: [], emerging: [], archive: null, auto: U.store.get(KEY + 'auto', { on: false }), view: U.store.get(KEY + 'view', 'all'), focusSym: null,
  };
  { const sv = U.store.get(KEY, null); if (sv && C.scenario(sv.sc)) { S.sc = sv.sc; S.over = sv.over || {}; S.h = HZ.includes(sv.h) ? sv.h : 21; S.target = C.node(sv.target) ? sv.target : 'spx'; } }
  const save = () => U.store.set(KEY, { sc: S.sc, over: S.over, h: S.h, target: S.target });
  { const cb = U.store.get(KEY + 'customBlurb', null); if (cb && C.scenario('custom')) C.scenario('custom').blurb = cb; }
  const sc = () => C.scenario(S.sc);
  const P = () => C.params(sc(), S.over);
  const fv = (id, v, d) => C.fmtV(id, v, d);
  const hl = h => C.HLABEL[h];
  // ---------------------------------------------------------------- live news radar (server re-searches every 10 minutes; this screen re-reads it every 10 minutes)
  const NE = typeof NEWSE !== 'undefined' ? NEWSE : null;
  const priorOf = id => S.probs[id] ?? (C.scenario(id) || {}).p ?? 0;
  function effProbs() {
    const pri = Object.fromEntries(C.SCENARIOS.filter(s => s.id !== 'custom').map(s => [s.id, priorOf(s.id)]));
    return S.tilt.on && S.heat && NE ? NE.tilt(pri, S.heat, S.tilt.k) : pri;
  }
  const HKEY = KEY + 'heatHist';
  function recordHeat() {   // one snapshot per hour, 7 days kept, per browser
    if (!S.heat) return; const h = U.store.get(HKEY, []), t = Math.floor(Date.now() / 3600e3) * 3600e3;
    const snap = { t, h: Object.fromEntries(Object.values(S.heat).map(x => [x.id, x.heat])) };
    if (h.length && h[h.length - 1].t === t) h[h.length - 1] = snap; else h.push(snap);
    U.store.set(HKEY, h.slice(-168));
  }
  async function loadRadar(fresh) {
    if (!NE) return; S.radarErr = null;
    try {
      const [r, hh] = await Promise.all([HUB.geoRadar(fresh), HUB.geoRadarHistory(7, fresh).catch(() => null)]);
      S.radar = r; S.heat = NE.scenarioHeat(r.items || []); S.radarAt = Date.now(); S.archive = hh; recordHeat();
      // history: the server's headline archive (kept while it runs) plus the live batch, rebuilt hour by hour with the same scoring
      const all = (hh && hh.items ? hh.items : []).concat(r.items || []);
      S.hist = NE.heatSeries(all, { from: Date.now() - 7 * 864e5 }); S.jumps = NE.jumps(S.hist, { hours: 6, min: 20 }); S.emerging = NE.emerging(all);
      if (APP.state.screen === 'GSIM') { autoSeverity('news refresh'); notifyJumps(); }
    }
    catch (e) { S.radarErr = e.message; }
    if (APP.state.screen === 'GSIM') { drawRadarNews(); drawMatrix(); markScenarioHeat(); const b = $('#gsBrief'); if (b && S.det) b.innerHTML = brief(); }
  }
  function markScenarioHeat() {
    $$('.gsc').forEach(b => { const h = S.heat && S.heat[b.dataset.id]; let el = b.querySelector('.gsheat'); if (!h || !h.heat) { if (el) el.remove(); return; } if (!el) { el = document.createElement('span'); el.className = 'gsheat'; b.querySelector('b').appendChild(el); } el.textContent = 'news ' + h.heat; el.classList.toggle('jump', S.jumps.some(j => j.id === b.dataset.id)); el.title = `News heat ${h.heat}/100 from ${h.n} headlines in the last 3 days`; });
  }
  const svgLine = (vals, w = 120, h = 22) => { const a = vals.filter(v => v != null); if (a.length < 2) return '<span class="muted small">history builds as you use GSIM</span>'; const lo = Math.min(...a, 0), hi = Math.max(...a, 10); return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true"><polyline fill="none" stroke="var(--key)" stroke-width="1.4" points="${vals.map((v, i) => v == null ? '' : `${(i / (vals.length - 1) * w).toFixed(1)},${(h - 2 - (v - lo) / (hi - lo || 1) * (h - 4)).toFixed(1)}`).filter(Boolean).join(' ')}"/></svg>`; };
  function drawRadarNews() {
    const box = $('#gsRad'); if (!box) return;
    if (!NE) { box.innerHTML = '<div class="empty small">The news engine did not load.</div>'; return; }
    if (S.radarErr && !S.heat) { box.innerHTML = `<div class="empty small err">News radar unavailable: ${esc(S.radarErr)}</div>`; return; }
    if (!S.heat) { box.innerHTML = '<div class="muted small"><span class="spin"></span> Searching the news for every scenario…</div>'; return; }
    const loc = U.store.get(HKEY, []), spark = id => S.hist ? S.hist.h[id].slice(-48) : loc.slice(-48).map(x => x.h[id] ?? null), eff = effProbs(), list = C.SCENARIOS.filter(s => s.id !== 'custom').map(s => ({ s, h: S.heat[s.id] || { heat: 0, n: 0, tone: 0, top: [] } })).sort((a, b) => b.h.heat - a.h.heat);
    const sel = S.heat[S.sc] || { heat: 0, n: 0, top: [], tone: 0 }, age = Math.round((Date.now() - S.radarAt) / 60e3);
    const toneTxt = t => t > 0.25 ? '<b class="down">escalating</b>' : t < -0.25 ? '<b class="up">calming</b>' : 'mixed';
    const A = S.archive, archTxt = A ? `${A.count} headlines archived on the server${A.first ? ' since ' + U.isoDate(A.first) : ''}${A.recording ? ' · recording every 10 min while the server runs' : ''}` : 'server archive unavailable: history rebuilt from the current batch only';
    const jumpHtml = S.jumps.length ? `<div class="gsalert">${S.jumps.map(j => `<span data-rsc="${j.id}">⚠ <b>${esc((C.scenario(j.id) || {}).name || j.id)}</b> news heat ${j.from} → ${j.to} in ${j.hours} h</span>`).join('')}</div>` : '';
    const log = U.store.get(SEVLOG, []).slice(-5).reverse();
    const chips = ch => Object.entries(ch).map(([id, v]) => `<span class="chip">${esc((C.node(id) || {}).label || id)}${v < 0 ? ' (−)' : ''}</span>`).join('');
    const emHtml = S.emerging.length ? S.emerging.map((e, i) => `<div class="gsem"><div class="t"><b>${esc(e.label)}</b><span class="h ${e.heat >= 60 ? 'down' : e.heat >= 30 ? 'key' : 'muted'}">${e.heat}</span></div>
        <small>${e.n} headlines · ${e.sites} sources · ${e.tone > 0.25 ? 'escalating' : e.tone < -0.25 ? 'calming' : 'mixed'} · latest ${U.isoDate(e.latest)}</small>
        <div class="gsheads">${e.top.slice(0, 3).map(t => `<a href="${esc(t.url || '#')}" target="_blank" rel="noopener">${t.tone > 0 ? '▲ ' : t.tone < 0 ? '▼ ' : ''}${esc(t.title)}<span>${esc(t.site || '')}</span></a>`).join('')}</div>
        <div class="row wrap">${chips(NE.storyShock(e).ch)}<span style="flex:1"></span><button class="btn sm" data-em="${i}">Model as custom scenario</button></div></div>`).join('') : '<p class="muted small">Every recent cluster of headlines matches an existing scenario.</p>';
    box.innerHTML = `${jumpHtml}<div class="row"><span class="muted small">${(S.radar.items || []).length} headlines scanned · updated ${age < 1 ? 'just now' : age + ' min ago'} · next refresh in ${Math.max(0, 10 - age)} min</span><span style="flex:1"></span>
        <label class="muted small"><input type="checkbox" id="gsTilt" ${S.tilt.on ? 'checked' : ''}> let news heat adjust the probabilities</label>
        <label class="muted small" for="gsTiltK">strength</label><input type="range" id="gsTiltK" min="0" max="1" step="0.05" value="${S.tilt.k}" style="width:110px;accent-color:var(--key)"><b class="gsval">${S.tilt.k.toFixed(2)}</b>
        <button class="btn ghost sm" id="gsRadRef">Refresh now</button></div>
      <div class="gsrad mt">${list.map(({ s, h }) => `<div class="gsradc ${s.id === S.sc ? 'on' : ''}" data-rsc="${s.id}" title="${esc(NE.narrative(h, s.name))}"><div class="t"><b>${esc(s.name)}</b><span class="h ${h.heat >= 60 ? 'down' : h.heat >= 30 ? 'key' : 'muted'}">${h.heat}</span></div><div class="bar"><i style="width:${h.heat}%"></i></div>
          <small>${h.n} headlines · ${h.n ? (h.tone > 0.25 ? 'escalating' : h.tone < -0.25 ? 'calming' : 'mixed') : 'quiet'} · p ${U.fmtPct(priorOf(s.id), 1, false)} → <b class="${eff[s.id] > priorOf(s.id) * 1.05 ? 'down' : ''}">${U.fmtPct(eff[s.id], 1, false)}</b></small>${svgLine(spark(s.id))}</div>`).join('')}</div>
      <div class="subh mt">News heat over 7 days · ${esc(sc().name)} and the three hottest scenarios</div><div class="cv sm"><canvas id="gsHeatCv"></canvas></div><p class="hint">${archTxt}</p>
      <div class="grid g2 mt"><div><div class="subh">Headlines behind “${esc(sc().name)}” · heat ${sel.heat}/100 · tone ${toneTxt(sel.tone)}</div><div class="gsheads">${sel.top.length ? sel.top.map(t => `<a href="${esc(t.url || '#')}" target="_blank" rel="noopener">${t.tone > 0 ? '▲ ' : t.tone < 0 ? '▼ ' : ''}${esc(t.title)}<span>${esc(t.site || '')}${t.ts ? ' · ' + U.isoDate(t.ts) : ''}</span></a>`).join('') : '<p class="muted small">No matching headlines in the last three days.</p>'}</div></div>
        <div><div class="subh">What the news suggests for the model</div><div class="interp small"><p>News-implied severity for <b>${esc(sc().name)}</b>: <b>${U.fmt(newsSev(sel), 2)}×</b> (now ${U.fmt(P().sev, 2)}×). It maps heat and tone onto the severity slider: quiet news → 0.5×, a dominant escalating story → up to 1.6×.</p>
          <p><button class="btn sm" id="gsUseSev" ${sel.heat ? '' : 'disabled'}>Apply news-implied severity</button>
            <label class="muted small" style="margin-left:10px"><input type="checkbox" id="gsAuto" ${S.auto.on ? 'checked' : ''}> apply automatically on every news refresh</label></p>
          <p class="hint">Automatic mode moves severity towards the news level by at most 0.15× per refresh (every 10 minutes) and sets it straight away when you open a scenario. Moving the severity slider yourself turns it off.</p>
          ${log.length ? `<div class="subh">Severity changes</div><table class="tbl xs"><tbody>${log.map(l => `<tr><td class="muted">${new Date(l.t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</td><td>${esc((C.scenario(l.id) || {}).name || l.id)}</td><td class="r">${l.from.toFixed(2)} → <b>${l.to.toFixed(2)}×</b></td><td class="r muted">heat ${l.heat}</td><td class="muted">${esc(l.why)}</td></tr>`).join('')}</tbody></table>` : ''}
          <p class="hint">Heat counts fresh headlines that match each scenario's phrases (weighted by how specific the phrase is and by age, half-life 36 hours); tone counts escalation words against calming words. It is a keyword filter, not language understanding: read the headlines before acting on it. The probability adjustment multiplies your prior by up to 3× at full heat and strength 1, capped at 50%.</p></div></div></div>
      <div class="subh mt">New stories that match no scenario · last 4 days</div><div class="gsems">${emHtml}</div>
      <p class="hint">Clusters of headlines that share a keyword across at least two sources and match none of the scenario phrases. The shocks for “Model as custom scenario” are guessed from words in the headlines (oil, shipping, sanctions, chips, grain, metals, cyber, conflict), with a fear spike scaled by the heat: a starting point, not a finished scenario.</p>`;
    $$('[data-rsc]', box).forEach(el => el.addEventListener('click', () => pickScenario(el.dataset.rsc)));
    $('#gsTilt').addEventListener('change', e => { S.tilt.on = e.target.checked; U.store.set(KEY + 'tilt', S.tilt); drawRadarNews(); drawMatrix(); });
    $('#gsTiltK').addEventListener('input', e => { S.tilt.k = +e.target.value; U.store.set(KEY + 'tilt', S.tilt); drawRadarNews(); drawMatrix(); });
    $('#gsRadRef').addEventListener('click', () => { box.insertAdjacentHTML('afterbegin', '<div class="muted small"><span class="spin"></span> Refreshing…</div>'); loadRadar(true); });
    $('#gsUseSev').addEventListener('click', () => { const cur = P().sev, to = +newsSev(sel).toFixed(2); S.over.sev = to; logSev({ t: Date.now(), id: S.sc, from: +cur.toFixed(2), to, target: to, heat: sel.heat, tone: +(sel.tone || 0).toFixed(2), why: 'applied by hand' }); renderControls(); sync(); drawRadarNews(); });
    $('#gsAuto').addEventListener('change', e => { S.auto.on = e.target.checked; U.store.set(KEY + 'auto', S.auto); if (S.auto.on) autoSeverity('automatic mode switched on', true); drawRadarNews(); });
    $$('[data-em]', box).forEach(b => b.addEventListener('click', () => modelStory(+b.dataset.em)));
    if (S.hist) {
      const cols = SERIES_COLORS(), ids = [S.sc, ...list.map(x => x.s.id).filter(id => id !== S.sc).slice(0, 3)].filter(id => S.hist.h[id]);
      CK.xy($('#gsHeatCv'), { series: ids.map((id, i) => ({ name: C.scenario(id).name.slice(0, 26), data: S.hist.t.map((t, k) => [t, S.hist.h[id][k]]), color: [CK.colors().key, cols[0], cols[2], cols[3]][i], width: i ? 1.3 : 2.2 })), xFmt: t => { const d = new Date(t); return (d.getMonth() + 1) + '/' + d.getDate(); }, yFmt: v => v.toFixed(0), ymin: 0, ymax: 100, hlines: [{ y: 60, label: 'hot' }] });
    }
  }
  const newsSev = h => U.clamp(0.5 + 1.1 * (h.heat / 100) * (1 + 0.3 * (h.tone || 0)), 0.5, 1.6);
  // ---------------------------------------------------------------- automatic severity, jump alerts
  const SEVLOG = KEY + 'sevlog';
  function logSev(e) { const l = U.store.get(SEVLOG, []); l.push(e); U.store.set(SEVLOG, l.slice(-40)); }
  // step the selected scenario's severity towards the news-implied level: at most 0.15× per refresh, so one noisy batch cannot swing it
  function autoSeverity(why, jumpTo) {
    if (!S.auto.on || !S.heat) return false; const h = S.heat[S.sc]; if (!h) return false;
    const target = +newsSev(h).toFixed(2), cur = P().sev, d = target - cur; if (Math.abs(d) < 0.05) return false;
    const next = +(jumpTo ? target : cur + U.clamp(d, -0.15, 0.15)).toFixed(2);
    S.over.sev = next; logSev({ t: Date.now(), id: S.sc, from: +cur.toFixed(2), to: next, target, heat: h.heat, tone: +(h.tone || 0).toFixed(2), why });
    if ($('#gs_sev')) { controlsRefresh(); sync(); } else save();
    return true;
  }
  function notifyJumps() {
    const al = U.store.get(KEY + 'alerted', {}), now = Date.now(); let changed = false;
    for (const j of S.jumps) { if (al[j.id] && now - al[j.id] < 12 * 3600e3) continue; const s = C.scenario(j.id); if (!s) continue; APP.toast(`GSIM: “${s.name}” news heat jumped ${j.from} → ${j.to} in ${j.hours} hours`, 'err', 9000); al[j.id] = now; changed = true; }
    if (changed) U.store.set(KEY + 'alerted', al);
  }
  function modelStory(i) {
    const e = S.emerging[i]; if (!e) return; const sh = NE.storyShock(e), cs = C.scenario('custom');
    const chTxt = Object.keys(sh.ch).map(id => (C.node(id) || {}).label || id).join(', ');
    cs.blurb = `Built from ${e.n} headlines about “${e.label}” (${U.isoDate(e.latest)}). Shocks guessed from keywords: ${chTxt}. A first draft: check every slider on the Assumptions tab before relying on it.`;
    U.store.set(KEY + 'customBlurb', cs.blurb);
    pickScenario('custom'); S.over = { sev: sh.sev, onset: sh.onset, dur: sh.dur, hl: sh.hl, ch: sh.ch }; $('#gsBlurb').textContent = cs.blurb; renderControls(); sync();
    APP.toast(`Custom scenario built from “${e.label}”: review the shocks.`, 'ok');
  }

  // ---------------------------------------------------------------- computation
  let mcTimer = null, mcSeq = 0;
  function runDet() { S.det = C.run(sc(), S.over); }
  function runMC(now) {
    clearTimeout(mcTimer); const my = ++mcSeq; S.busy = true; setBusy();
    mcTimer = setTimeout(() => {
      if (my !== mcSeq) return;
      const t0 = performance.now();
      S.mc = C.monteCarlo(sc(), { runs: 600, seed: 20261129, fan: [S.target], over: S.over });
      S.busy = false; S.mcMs = performance.now() - t0;
      if (APP.state.screen === 'GSIM') { setBusy(); drawResults(); }
    }, now ? 10 : 380);
  }
  function setBusy() { const b = $('#gsBusy'); if (b) b.innerHTML = S.busy ? '<span class="spin"></span> running 600 simulations…' : `<span class="muted small">600 simulations · ${Math.round(S.mcMs || 0)} ms · seed fixed</span>`; }

  // ---------------------------------------------------------------- narrative
  function brief() {
    const s = sc(), p = P(), det = S.det, h = S.h, mc = S.mc; if (!det) return '';
    const val = id => det.X[C.IDX[id]][h], rows = ASSETS.map(n => ({ n, v: val(n.id) })).sort((a, b) => a.v - b.v);
    const losers = rows.filter(r => r.v < 0).slice(0, 3), winners = rows.filter(r => r.v > 0).slice(-3).reverse();
    const rng = id => { const st = mc && mc.nodes[id] && mc.nodes[id].h[h]; return st ? ` <span class="muted">(likely range ${fv(id, st.p5)} to ${fv(id, st.p95)})</span>` : ''; };
    const L = [];
    L.push(`<b>${esc(s.name)}.</b> ${esc(s.blurb)}`);
    L.push(`<b>What the model assumes.</b> Shock strength ${U.fmt(p.sev, 2)}× the reference case; it builds over ${p.onset} trading days, stays at full strength for about ${p.dur} and then fades with a half-life of ${p.hl} days. Fear (VIX) spikes by ${U.fmt((p.ch.c_fear || 0) * p.sev, 0)} points before it decays.`);
    const o = val('oil'), a = val('au'), v = val('vix'), sp = val('spx');
    L.push(`<b>${hl(h)} after the shock starts.</b> Brent ${fv('oil', o)}${rng('oil')}, gold ${fv('au', a)}, VIX ${fv('vix', v)}${rng('vix')}, S&amp;P 500 ${fv('spx', sp)}${rng('spx')}, US dollar ${fv('usd', val('usd'))}, 10-year yield ${fv('y10', val('y10'))}.`);
    if (losers.length) L.push(`<b>Hardest hit:</b> ${losers.map(r => `${esc(r.n.label)} ${fv(r.n.id, r.v)}`).join(', ')}. <b>Best placed:</b> ${winners.map(r => `${esc(r.n.label)} ${fv(r.n.id, r.v)}`).join(', ')}.`);
    const ex = C.extreme(det.X[C.IDX.spx], 252);
    L.push(`<b>Shape.</b> The S&amp;P 500 bottoms ${ex.v < 0 ? `around day ${ex.day} at ${fv('spx', ex.v)}` : 'nowhere: the model shows no loss'}; the 12-month figure is ${fv('spx', det.X[C.IDX.spx][252])}. Markets usually price the news first and the physical damage later, so the early move is mostly fear and the later one is mostly energy, inflation and rates.`);
    if (s.analogs && s.analogs.length) L.push(`<b>Closest historical analogues:</b> ${s.analogs.map(id => { const e = typeof HISTDATA !== 'undefined' && HISTDATA.byId && HISTDATA.byId[id]; return e ? `<a href="#" data-hist="${id}">${esc(e.title)} (${e.year})</a>` : ''; }).filter(Boolean).join(', ') || 'see the HIST screen'}.`);
    const hn = S.heat && S.heat[s.id]; if (hn) L.push(`<b>News radar.</b> ${hn.n} headlines matched this scenario in the last three days: heat <b>${hn.heat}/100</b>, tone ${hn.tone > 0.25 ? '<b class="down">escalating</b>' : hn.tone < -0.25 ? '<b class="up">calming</b>' : 'mixed'}${S.tilt.on ? `; the news tilt moves its probability from ${U.fmtPct(priorOf(s.id), 1, false)} to ${U.fmtPct(effProbs()[s.id], 1, false)} a year` : ''}.`);
    L.push(`<span class="muted small">Prior probability ${U.fmtPct(S.probs[s.id] ?? s.p, 1, false)} per year is an illustrative assumption you can edit in the matrix below. Everything here is scenario analysis with editable assumptions; it is not a forecast.</span>`);
    return L.map(x => `<p>${x}</p>`).join('');
  }

  // ---------------------------------------------------------------- 3D network and time scrub
  function netData() {
    const det = S.det, t = U.clamp(S.day, 0, det.X[0].length - 1), P0 = P();
    const x = id => det.X[C.IDX[id]][t], xl = (id, lag) => det.X[C.IDX[id]][Math.max(0, t - lag)];
    const nodes = C.NODES.map(n => { const v = x(n.id); return { id: n.id, label: n.label, layer: LAYER[n.kind], v: U.clamp(v / scaleOf(n), -1, 1), text: fv(n.id, v), tip: n.grp || '' }; });
    const edges = C.EDGES.map(e => { const dst = C.node(e.b), flow = e.w * xl(e.a, e.lag); return { a: e.a, b: e.b, s: U.clamp(flow / scaleOf(dst) * 1.6, -1, 1), lag: e.lag }; });
    return { nodes, edges };
  }
  function drawNet() {
    const el = $('#gsNet'); if (!el || !S.det) return;
    const d = netData();
    VIZ.network3d(el, { nodes: d.nodes, edges: d.edges, selected: S.sel, onPick: id => { S.sel = id; const n = C.node(id); if (n.kind !== 'ch') { S.target = n.id; sync(); } nodeCard(id); drawNet(); } });
    const lab = $('#gsDayLab'); if (lab) lab.textContent = `day ${S.day} (${S.day < P().onset ? 'shock building' : S.day < P().onset + P().dur ? 'shock at full strength' : 'fading'})`;
  }
  function nodeCard(id) {
    const box = $('#gsNode'); if (!box) return; const n = C.node(id || S.target), ins = C.EDGES.filter(e => e.b === n.id).sort((a, b) => Math.abs(b.w * (S.det.X[C.IDX[b.a]][S.h] || 0)) - Math.abs(a.w * (S.det.X[C.IDX[a.a]][S.h] || 0))).slice(0, 7);
    const v = S.det.X[C.IDX[n.id]][S.h];
    box.innerHTML = `<div class="gsnh"><b>${esc(n.label)}</b> <span class="muted small">${esc(n.grp || '')} · ${n.kind === 'ch' ? 'shock channel' : n.kind === 'f' ? 'macro factor' : 'market'}</span><b class="${U.cls(v)} gsnv">${fv(n.id, v)}</b></div>
      ${ins.length ? `<div class="subh">What drives it (strongest inflows at ${hl(S.h)})</div><table class="tbl"><tbody>${ins.map(e => { const a = C.node(e.a), c = e.w * (S.det.X[C.IDX[e.a]][Math.max(0, S.h - e.lag)] || 0); return `<tr title="${esc(e.note)} Confidence ${(e.conf * 100).toFixed(0)}%."><td class="wrap">${esc(a.label)}<div class="muted small">${e.w > 0 ? '+' : '−'}${Math.abs(e.w).toFixed(2)} × ${e.lag ? e.lag + 'd lag' : 'same day'} · conf ${(e.conf * 100).toFixed(0)}%</div></td><td class="r ${U.cls(c)}">${U.fmt(c, 2)}</td></tr>`; }).join('')}</tbody></table><p class="hint">Hover a row for the reasoning behind that link. Confidence is how sure the model is of the link, and it sets how wide the Monte-Carlo range is.</p>` : '<p class="muted small">This is an input of the model: you set it with the sliders on the left.</p>'}`;
  }

  // ---------------------------------------------------------------- results (everything that depends on the run)
  function impactRows() {
    const det = S.det, h = S.h, mc = S.mc;
    return [...ASSETS, ...FACTORS].map(n => {
      const v = det.X[C.IDX[n.id]][h], st = mc && mc.nodes[n.id] ? mc.nodes[n.id].h[h] : null, ex = C.extreme(det.X[C.IDX[n.id]], h), q = n.sym ? HUB.quote(n.sym) : null;
      return { n, v, st, ex, q, implied: q && n.u === 'pct' ? q.last * (1 + v / 100) : null };
    });
  }
  function drawImpact() {
    const box = $('#gsImpact'); if (!box) return; const rows = impactRows().sort((a, b) => Math.abs(b.v) - Math.abs(a.v));
    const lo = Math.min(...rows.map(r => r.st ? r.st.p5 : r.v)), hi = Math.max(...rows.map(r => r.st ? r.st.p95 : r.v));
    box.innerHTML = `<div class="tblwrap short tall"><table class="tbl gsimp"><thead><tr><th>Market / factor</th><th class="r">Now</th><th class="r">Model path</th><th class="r" title="Median of 600 simulations">Median</th><th>5th–95th percentile range</th><th class="r" title="Worst point on the way to the horizon">Worst on the way</th><th class="r">Implied level</th></tr></thead><tbody>
      ${rows.map(r => { const n = r.n, st = r.st, a = st ? st.p5 : r.v, b = st ? st.p95 : r.v, X = x => ((x - lo) / (hi - lo || 1) * 100).toFixed(1), z = X(0);
        return `<tr class="clk ${n.id === S.target ? 'self' : ''}" data-t="${n.id}"><td><span class="key">${esc(n.label)}</span> <span class="muted small">${n.kind === 'f' ? 'factor' : esc(n.grp || '')}</span></td>
        <td class="r">${r.q ? U.fmtPx(r.q.last) : '—'}</td><td class="r ${U.cls(r.v)}"><b>${fv(n.id, r.v)}</b></td><td class="r">${st ? fv(n.id, st.p50) : '—'}</td>
        <td><div class="gsrange" title="${st ? fv(n.id, a) + ' … ' + fv(n.id, b) : ''}"><i class="zero" style="left:${z}%"></i><i class="bar" style="left:${X(a)}%;width:${Math.max(1, X(b) - X(a))}%"></i><i class="dot" style="left:${X(r.v)}%"></i></div></td>
        <td class="r ${U.cls(r.ex.v)}">${fv(n.id, r.ex.v)} <span class="muted small">d${r.ex.day}</span></td><td class="r">${r.implied ? U.fmtPx(r.implied) : '—'}</td></tr>`; }).join('')}</tbody></table></div>
      <p class="hint">Click a row to chart it below. The bar is the range 90% of the 600 runs fall in; the dot is the base case. “Implied level” applies the model move to the live price. Gold, oil and rates are the most reliable links; single-country equity moves are the least.</p>`;
  }
  function drawFan() {
    const el = $('#gsFan'); if (!el || !S.mc || !S.det) return; const id = S.target, f = S.mc.fan[id], n = C.node(id); if (!f) return;
    const T = f.p50.length - 1, x = Array.from({ length: T + 1 }, (_, i) => i), p = P();
    $('#gsFanP h3').textContent = `Range of outcomes · ${n.label}`;
    VIZ.fan(el, { x, bands: f, det: Array.from(S.det.X[C.IDX[id]]), fmt: v => fv(id, v, n.u === 'pct' ? 0 : 1).replace('+', ''), xFmt: v => 'd' + v, marks: [{ x: p.onset, label: 'onset' }, { x: S.h, label: hl(S.h) }] });
    const pr = (thr, below) => S.mc.prob(id, S.h, thr, below), st = S.mc.nodes[id].h[S.h];
    const th = n.u === 'pct' ? [-5, -10, -20] : n.u === 'bp' ? [-25, -50] : [-2, -5];
    $('#gsFanTxt').innerHTML = `<b>${esc(n.label)} at ${hl(S.h)}:</b> median ${fv(id, st.p50)}, middle half of runs ${fv(id, st.p25)} to ${fv(id, st.p75)}, extreme tails ${fv(id, st.p5)} / ${fv(id, st.p95)}. ` +
      (n.u === 'pct' ? `Chance of a fall worse than ${th.map(t => `${Math.abs(t)}%: <b>${U.fmtPct(pr(t, true), 0, false)}</b>`).join(' · ')}; chance of a rise above 5%: <b>${U.fmtPct(pr(5, false), 0, false)}</b>.` : `Chance below zero: <b>${U.fmtPct(pr(0, true), 0, false)}</b>.`);
  }
  function drawTornado() {
    const el = $('#gsTor'); if (!el || !S.det) return; const t = C.tornado(sc(), S.target, S.h, S.over), rows = t.rows.sort((a, b) => b.swing - a.swing).slice(0, 10).reverse();
    VIZ.tornado(el, { rows, base: t.base, fmt: v => fv(S.target, v, 1) });
    $('#gsTorP h3').textContent = `What moves the answer · ${C.node(S.target).label} at ${hl(S.h)}`;
    $('#gsTorTxt').innerHTML = rows.length ? `The biggest swing is <b>${esc(rows[rows.length - 1].label)}</b>: ${esc(rows[rows.length - 1].note || '')}. Bars show the result when that single assumption is moved down or up, all else equal. Wide bars are the assumptions worth checking first.` : '';
  }
  function drawSurface() {
    const el = $('#gsSurf'); if (!el || !S.det) return; const s = C.surface(sc(), S.target, S.h, S.over, 13), n = C.node(S.target), p = P();
    $('#gsSurfP h3').textContent = `Severity × duration surface · ${n.label} at ${hl(S.h)}`;
    VIZ.surface3d(el, { xs: s.sevs, ys: s.durs, z: s.z, current: { x: p.sev, y: p.dur }, xLabel: 'severity (× reference)', yLabel: 'days at full strength', zLabel: n.label, xFmt: v => U.fmt(v, 1) + '×', yFmt: v => Math.round(v) + 'd', zFmt: v => fv(S.target, v, 0) });
  }
  function drawRadar() {
    const el = $('#gsRadar'); if (!el) return; const ids = [S.sc, ...S.cmp.filter(x => x !== S.sc)].slice(0, 3), h = S.h;
    const runs = ids.map(id => C.run(C.scenario(id), id === S.sc ? S.over : {}));
    const raw = runs.map(r => RADAR_AX.map(a => r.X[C.IDX[a]][h])), mx = Math.max(1, ...raw.flat().map(Math.abs));
    VIZ.radar(el, { axes: RADAR_AX.map(a => ({ label: C.node(a).label })), series: ids.map((id, i) => ({ name: C.scenario(id).name.slice(0, 20), color: SERIES_COLORS()[i], values: raw[i].map(v => Math.abs(v) / mx), raw: raw[i] })), fmt: v => U.fmt(v, 1) + '%' });
    $('#gsRadarTxt').textContent = `Distance from the centre = size of the move at ${hl(h)} (scale: ${U.fmt(mx, 0)}%). Green dots mark gains and red dots mark losses. Pick the comparison scenarios in the boxes above.`;
  }
  function drawRiver() {
    const el = $('#gsRiver'); if (!el || !S.det) return; const tp = C.topPaths(sc(), S.target, S.over, 6, 8);
    $('#gsRiverP h3').textContent = `Causal river · why ${C.node(S.target).label} moves`;
    if (!tp.paths.length) { el.parentElement.innerHTML = '<div class="empty small">No causal path reaches this variable in this scenario.</div>'; return; }
    VIZ.river(el, { paths: tp.paths.map(p => ({ nodes: p.nodes, value: p.value })), layerOf: id => LAYER[C.node(id).kind], label: id => C.node(id).label });
    $('#gsRiverTxt').innerHTML = `The ribbons show the strongest single routes from the event to <b>${esc(C.node(S.target).label)}</b> (their sum is ${fv(S.target, tp.linear)} on a straight-line basis, before caps and feedback). ` + tp.paths.slice(0, 3).map(p => `${p.nodes.map(id => esc(C.node(id).label)).join(' → ')}: <b class="${U.cls(p.value)}">${fv(S.target, p.value)}</b>`).join('; ') + '.';
  }
  function drawMatrix() {
    const box0 = $('#gsMatBox'); if (!box0) return; const m = C.matrix(S.h, effProbs()), cols = MATRIX_COLS, rows = m;
    const exp = cols.map(c => rows.reduce((s, r) => s + r.p * r.vals[c], 0)), tp = rows.reduce((s, r) => s + r.p, 0);
    const mxabs = Math.max(1, ...rows.flatMap(r => cols.map(c => Math.abs(r.vals[c])))), tone = (c, v) => C.node(c).kind === 'a' ? v : c === 'vix' ? -v : 0;
    $('#gsMatBox').innerHTML = `<div class="tblwrap"><table class="tbl gsmat"><thead><tr><th>Scenario</th><th class="r" title="Your own prior probability that this happens in the next 12 months (editable)">p / yr</th>${cols.map(c => `<th class="r">${esc(C.node(c).label)}</th>`).join('')}</tr></thead><tbody>
      ${rows.map(r => `<tr class="${r.id === S.sc ? 'self' : ''}"><td class="clk" data-sc="${r.id}"><span class="key">${esc(r.name)}</span></td><td class="r"><input class="num xs gsp" data-p="${r.id}" value="${(priorOf(r.id) * 100).toFixed(1)}" title="Your prior. With the news tilt on, the weighted row uses ${(r.p * 100).toFixed(1)}%." aria-label="Probability of ${esc(r.name)} per year, percent">%</td>
        ${cols.map(c => `<td class="r" style="background:${VIZ.signedColor(U.clamp(tone(c, r.vals[c]) / mxabs, -1, 1), 0.28)}">${fv(c, r.vals[c], 1)}</td>`).join('')}</tr>`).join('')}
      <tr class="b"><td>Probability-weighted <span class="muted small">(Σ p × move)</span></td><td class="r">${(tp * 100).toFixed(1)}%</td>${exp.map((v, i) => `<td class="r ${U.cls(v)}">${fv(cols[i], v, 2)}</td>`).join('')}</tr></tbody></table></div>
      <p class="hint">The probabilities are <b>illustrative priors, not forecasts</b>: edit them to your own view. The last row is the expected move if these were the only shocks and they never overlapped; it shows which markets carry the most geopolitical risk, not a price target. Colours: green = gain, red = loss (the VIX and dollar columns are coloured by their effect on risk assets).</p>`;
    $$('.gsp', $('#gsMatBox')).forEach(i => i.addEventListener('change', () => { const v = parseFloat(i.value); if (isFinite(v)) { S.probs[i.dataset.p] = U.clamp(v, 0, 100) / 100; U.store.set(KEY + 'p', S.probs); drawMatrix(); } }));
    $$('[data-sc]', $('#gsMatBox')).forEach(td => td.addEventListener('click', () => pickScenario(td.dataset.sc)));
  }

  // ---------------------------------------------------------------- calibration against market history
  async function calibrate() {
    const box = $('#gsCal'); box.innerHTML = '<div class="muted small"><span class="spin"></span> Loading ten years of weekly prices for the linked markets…</div>';
    const ids = [...new Set(C.CHECKS.flat())], series = {}, wk = t => Math.floor(t / (7 * 864e5));
    await Promise.all(ids.map(async id => { const n = C.node(id); if (!n.sym) return; try { const b = await HUB.history(n.sym, '1W'); series[id] = b.map(x => [wk(x.t), x.c]); } catch (e) { /* skipped below */ } }));
    const res = C.calibrate(series); S.calib = res;
    const ok = res.filter(r => r.beta != null);
    if (!ok.length) { box.innerHTML = '<div class="empty small err">No weekly price history could be loaded, so nothing could be compared.</div>'; return; }
    box.innerHTML = `<div class="tblwrap"><table class="tbl"><thead><tr><th>Link</th><th class="r" title="The model's prior: change in the target per 1 unit of the source">Model prior</th><th class="r" title="Slope of weekly changes over the loaded history">Measured</th><th class="r">R²</th><th class="r">Weeks</th><th>Verdict</th></tr></thead><tbody>
      ${res.map(r => { if (r.beta == null) return `<tr><td>${esc(C.node(r.from).label)} → ${esc(C.node(r.to).label)}</td><td class="r">${r.prior == null ? '—' : r.prior}</td><td colspan="4" class="muted">not enough data</td></tr>`;
        const sign = r.prior != null && Math.sign(r.prior) !== Math.sign(r.beta), ratio = r.prior ? r.beta / r.prior : null, v = sign ? ['bad', 'opposite sign'] : ratio > 2 || ratio < 0.5 ? ['warn', `${U.fmt(ratio, 1)}× the prior`] : ['ok', 'consistent'];
        return `<tr><td>${esc(C.node(r.from).label)} → ${esc(C.node(r.to).label)}</td><td class="r">${r.prior == null ? '—' : U.fmt(r.prior, 3)}</td><td class="r">${U.fmt(r.beta, 3)} <span class="muted small">±${U.fmt(r.se, 3)}</span></td><td class="r">${U.fmt(r.r2, 2)}</td><td class="r">${r.n}</td><td><span class="chipst ${v[0] === 'ok' ? 'on' : v[0] === 'warn' ? '' : 'bad'}">${v[1]}</span></td></tr>`; }).join('')}</tbody></table></div>
      <p class="hint">Ordinary weekly relationships are not the same as crisis relationships (correlations jump in a panic), so “consistent” means the everyday link is about the size assumed, not that the crisis size is proven. “Opposite sign” or a large gap is a reason to question that link before trusting scenario output that depends on it.</p>`;
  }

  // ---------------------------------------------------------------- portfolio stress
  function parsePort(txt) {
    const out = []; (txt || '').split(/\n+/).forEach(l => { const m = l.trim().match(/^([A-Za-z0-9.^=\-]+)[\s,;:]+(-?[\d.,]+)$/); if (m) { const s = HUB.resolve(m[1]); const v = parseFloat(m[2].replace(/,/g, '')); if (s && isFinite(v) && v !== 0) out.push({ sym: s, value: v }); } });
    return out;
  }
  async function stress() {
    const box = $('#gsPortOut'), pos = parsePort($('#gsPort').value); S.port = $('#gsPort').value; U.store.set(KEY + 'port', S.port);
    if (!pos.length) { box.innerHTML = '<div class="empty small">Enter one holding per line: symbol and market value, for example “SPY 40000”.</div>'; return; }
    box.innerHTML = '<div class="muted small"><span class="spin"></span> Estimating each holding\'s sensitivity to the five stress factors from 5 years of weekly returns…</div>';
    const wk = t => Math.floor(t / (7 * 864e5)), fac = C.STRESS_FACTORS.map(([id]) => id);
    const fs = {}; await Promise.all(fac.map(async id => { const b = await HUB.history(C.node(id).sym, '1W'); fs[id] = new Map(b.map(x => [wk(x.t), x.c])); }));
    const chg = (m, id, t, t0) => { const a = m.get(t0), b = m.get(t); if (a == null || b == null || !a) return null; const u = C.node(id).u; return u === 'pct' ? (b / a - 1) * 100 : u === 'bp' ? (b - a) * 100 : b - a; };
    const shocks = fac.map(id => S.det.X[C.IDX[id]][S.h]), rows = [];
    for (const p of pos) {
      let hist; try { hist = await HUB.history(p.sym, '1W'); } catch (e) { rows.push({ p, err: 'no price history' }); continue; }
      const hm = new Map(hist.map(x => [wk(x.t), x.c])), weeks = [...hm.keys()].sort((a, b) => a - b), Y = [], Xs = fac.map(() => []);
      for (let i = 1; i < weeks.length; i++) { const t = weeks[i], t0 = weeks[i - 1]; if (t - t0 !== 1) continue; const y = hm.get(t0) ? (hm.get(t) / hm.get(t0) - 1) * 100 : null; const xs = fac.map(id => chg(fs[id], id, t, t0)); if (y == null || xs.some(x => x == null)) continue; Y.push(y); xs.forEach((x, k) => Xs[k].push(x)); }
      const r = C.ridge(Y, Xs, 0.15); if (!r) { rows.push({ p, err: 'too little history' }); continue; }
      const contrib = r.beta.map((b, k) => b * shocks[k]), tot = contrib.reduce((s, x) => s + x, 0);
      rows.push({ p, beta: r.beta, r2: r.r2, n: r.n, contrib, tot });
    }
    const ok = rows.filter(r => !r.err), gross = pos.reduce((s, p) => s + Math.abs(p.value), 0), net = pos.reduce((s, p) => s + p.value, 0);
    const pl = ok.reduce((s, r) => s + r.p.value * r.tot / 100, 0), byF = fac.map((id, k) => ok.reduce((s, r) => s + r.p.value * r.contrib[k] / 100, 0));
    S.pstress = { pl, byF };
    box.innerHTML = `<div class="gsports"><div><div class="kv"><span>Gross exposure</span><b>${U.fmtBig(gross, 2)}</b></div>${kv('Net exposure', U.fmtBig(net, 2))}${kv(`Scenario P&L at ${hl(S.h)}`, `<span class="${U.cls(pl)}">${pl >= 0 ? '+' : '−'}${U.fmtBig(Math.abs(pl), 2)} (${U.fmtPct(pl / (gross || 1), 1)})</span>`)}
      <div class="subh">By factor</div>${fac.map((id, k) => `<div class="kv"><span>${esc(C.STRESS_FACTORS[k][1])} ${fv(id, shocks[k])}</span><b class="${U.cls(byF[k])}">${byF[k] >= 0 ? '+' : '−'}${U.fmtBig(Math.abs(byF[k]), 2)}</b></div>`).join('')}</div>
      <div class="tblwrap"><table class="tbl"><thead><tr><th>Holding</th><th class="r">Value</th><th class="r">Scenario move</th><th class="r">P&L</th><th class="r" title="How much of its weekly variation the five factors explain">Fit R²</th></tr></thead><tbody>
      ${rows.map(r => r.err ? `<tr><td class="key">${esc(r.p.sym)}</td><td class="r">${U.fmtBig(r.p.value, 2)}</td><td colspan="3" class="muted">${r.err}</td></tr>` : `<tr><td class="key">${esc(r.p.sym)}</td><td class="r">${U.fmtBig(r.p.value, 2)}</td><td class="r ${U.cls(r.tot)}">${U.fmt(r.tot, 1)}%</td><td class="r ${U.cls(r.tot)}">${r.tot >= 0 ? '+' : '−'}${U.fmtBig(Math.abs(r.p.value * r.tot / 100), 2)}</td><td class="r">${U.fmt(r.r2, 2)}</td></tr>`).join('')}</tbody></table></div></div>
      <p class="hint">Each holding's weekly returns are regressed (ridge, shrunk towards zero) on the five stress factors, then multiplied by the scenario's factor moves. A low R² means the holding is driven by things this model does not see (company news, other markets), so treat its number as weak. Betas from calm periods understate crisis losses.</p>`;
  }

  // ---------------------------------------------------------------- orchestration
  function drawResults() {
    if (!S.det) return;
    const b = $('#gsBrief'); if (b) b.innerHTML = brief();
    const safe = f => { try { f(); } catch (e) { console.error('GSIM ' + f.name, e); } };   // one broken panel must not blank the rest
    safe(drawNet); safe(() => nodeCard(S.sel || S.target)); safe(drawImpact);
    if (S.mc) safe(drawFan);
    safe(drawTornado); safe(drawSurface); safe(drawRadar); safe(drawRiver); safe(drawMatrix); safe(drawFocus);
    $$('#gsBrief [data-hist]').forEach(a => a.addEventListener('click', e => { e.preventDefault(); if (SCREENS_HIST()) { SCREENS_HIST().focus = a.dataset.hist; APP.open('HIST'); } }));
  }
  const SCREENS_HIST = () => APP.SCREENS.HIST;
  function sync() { save(); runDet(); const dMax = S.det.X[0].length - 1; S.day = U.clamp(S.day, 0, dMax); const r = $('#gsDay'); if (r) { r.max = Math.min(dMax, 252); r.value = S.day; } controlsRefresh(); drawResults(); runMC(); }
  function pickScenario(id) { S.sc = id; S.over = {}; S.sel = null; S.day = Math.min(P().onset + 14, 60); if (S.auto.on && S.heat && S.heat[id]) autoSeverity('scenario opened', true); const sd = sc(); $$('.gsc').forEach(b => b.classList.toggle('on', b.dataset.id === id)); $('#gsBlurb').textContent = sd.blurb; renderControls(); sync(); drawRadarNews(); markScenarioHeat(); }
  function controlsRefresh() {
    const p = P(); [['sev', U.fmt(p.sev, 2) + '×'], ['onset', p.onset + ' d'], ['dur', p.dur + ' d'], ['hl', p.hl + ' d']].forEach(([k, t]) => { const i = $('#gs_' + k), o = $('#gsv_' + k); if (i && +i.value !== p[k]) i.value = p[k]; if (o) o.textContent = t; });
    CHANNELS.forEach(n => { const i = $('#gsc_' + n.id), o = $('#gscv_' + n.id); const v = p.ch[n.id] || 0; if (i && +i.value !== v) i.value = v; if (o) o.textContent = U.fmt(v * p.sev, n.dec ?? 1) + ' ' + (n.unit || ''); });
    $$('#gsH button').forEach(b => b.classList.toggle('on', +b.dataset.h === S.h));
  }
  function renderControls() {
    const p = P(), sd = sc();
    const sl = (k, label, min, max, step, tip) => `<div class="field gsf"><label for="gs_${k}" title="${tip}">${label} <b id="gsv_${k}" class="gsval"></b></label><input type="range" id="gs_${k}" min="${min}" max="${max}" step="${step}" value="${p[k]}"></div>`;
    $('#gsCtl').innerHTML = `${sl('sev', 'Severity', 0.2, 2.4, 0.05, 'Scales every channel of the scenario at once. 1× is the reference case written in the scenario description.')}
      ${sl('onset', 'Build-up', 1, 60, 1, 'Trading days over which the shock builds to full strength')}${sl('dur', 'Full strength for', 5, 300, 1, 'Trading days the shock stays at full strength')}${sl('hl', 'Fade half-life', 5, 200, 1, 'Trading days after which half of the remaining shock has gone')}
      <details class="gsadv"><summary>Shock channels (advanced)</summary><p class="hint">What the event physically does. Change them to build your own scenario: pick “Build your own” and set the sizes.</p>
      ${CHANNELS.map(n => { const v = p.ch[n.id] || 0, mx = n.max || 10; return `<div class="field gsf"><label for="gsc_${n.id}" title="${esc(n.unit || '')}">${esc(n.label)} <b id="gscv_${n.id}" class="gsval"></b></label><input type="range" id="gsc_${n.id}" data-ch="${n.id}" min="${n.id === 'c_cn' ? -mx : 0}" max="${mx}" step="${mx / 100}" value="${v}"></div>`; }).join('')}</details>
      <div class="row gsrow"><button class="btn ghost sm" id="gsReset">Reset to scenario defaults</button></div>`;
    ['sev', 'onset', 'dur', 'hl'].forEach(k => $('#gs_' + k).addEventListener('input', e => { S.over[k] = +e.target.value; if (k === 'sev' && S.auto.on) { S.auto.on = false; U.store.set(KEY + 'auto', S.auto); APP.toast('Automatic news severity is off: you set the severity by hand.', 'info'); drawRadarNews(); } sync(); }));
    $$('#gsCtl [data-ch]').forEach(i => i.addEventListener('input', () => { S.over.ch = { ...(S.over.ch || {}), [i.dataset.ch]: +i.value }; sync(); }));
    $('#gsReset').addEventListener('click', () => { S.over = {}; renderControls(); sync(); });
    controlsRefresh();
  }

  function exportCsv() {
    const rows = impactRows(), h = ['id', 'name', 'kind', 'unit', `model_${hl(S.h)}`, 'median', 'p5', 'p25', 'p75', 'p95', 'worst_on_the_way', 'worst_day'];
    const lines = [h.join(','), ...rows.map(r => [r.n.id, '"' + r.n.label + '"', r.n.kind, r.n.u, r.v.toFixed(3), r.st ? r.st.p50.toFixed(3) : '', r.st ? r.st.p5.toFixed(3) : '', r.st ? r.st.p25.toFixed(3) : '', r.st ? r.st.p75.toFixed(3) : '', r.st ? r.st.p95.toFixed(3) : '', r.ex.v.toFixed(3), r.ex.day].join(','))];
    APP.saveFile(`agula-${S.sc}-${hl(S.h)}.csv`, lines.join('\n'));
  }

  // ---------------------------------------------------------------- views: narrow the page to one question at a time
  const VIEWS = [['all', 'ALL', 'Every panel'], ['focus', 'YOUR MARKET', 'One security under every scenario, and the chains that move it'], ['news', 'NEWS RADAR', 'Which scenarios the headlines are about right now'],
    ['impact', 'IMPACT', 'Reading, impact table, ranges, sensitivity, comparison'], ['mech', 'MECHANICS', 'Causal network, response surface, causal river'], ['port', 'PORTFOLIO', 'Your holdings under this scenario'], ['check', 'MODEL CHECK', 'Links against market history, and the model\'s limits']];
  const VIEW_OF = { gsBrief: 'impact focus', gsFocus: 'focus', gsRad: 'news', gsNet: 'mech', gsNode: 'mech', gsImpact: 'impact', gsFan: 'impact', gsTor: 'impact', gsSurf: 'mech', gsRiver: 'mech', gsRadar: 'impact', gsPort: 'port', gsMatBox: 'impact', gsCal: 'check', gsHow: 'check' };
  function applyView() {
    const v = S.view;
    Object.entries(VIEW_OF).forEach(([id, views]) => { const el = document.getElementById(id), sec = el && el.closest('.pnl'); if (sec) sec.classList.toggle('vhide', v !== 'all' && !views.split(' ').includes(v)); });
    $$('#gsView button').forEach(b => b.classList.toggle('on', b.dataset.v === v));
    // canvases sized while hidden have no width: draw again now that they are visible
    requestAnimationFrame(() => { drawResults(); if (v === 'all' || v === 'news') drawRadarNews(); });
  }
  // ---------------------------------------------------------------- your market: one security under every scenario
  function focusNode() {
    const sym = S.focusSym || APP.state.sym || 'SPY', m = HUB.meta(sym), r = C.nodeFor(sym, m.cls, `${m.sector || ''} ${m.industry || ''}`);
    return { sym, r, n: r ? C.node(r.id) : null };
  }
  function drawFocus() {
    const box = $('#gsFocus'); if (!box) return;
    const { sym, r, n } = focusNode(), inp = $('#gsFocusSym'); if (inp && document.activeElement !== inp) inp.value = sym;
    $('#gsFocusT').textContent = `Your market · ${sym}${n ? ' → ' + n.label : ''}`;
    if (!r || !n) { $('#gsFocusHow').textContent = ''; box.innerHTML = `<div class="empty small">The model has no market for ${esc(sym)} (${esc(HUB.meta(sym).cls || 'unknown class')}). Try a stock, an ETF, an index, gold, oil, the dollar or Bitcoin.</div>`; return; }
    $('#gsFocusHow').textContent = `modelled as ${n.label}: ${r.how}`;
    const h = S.h, ti = C.IDX[n.id], eff = effProbs();
    const rows = C.SCENARIOS.filter(x => x.id !== 'custom' || x.id === S.sc).map(x => {
      const o = x.id === S.sc ? S.over : {}, X = C.run(x, o).X[ti], v = X[h], ex = C.extreme(X, Math.max(h, 63)), p = x.id === 'custom' ? null : (eff[x.id] ?? priorOf(x.id)), heat = S.heat && S.heat[x.id] ? S.heat[x.id].heat : null;
      return { x, v, ex, p, heat, w: U.isNum(p) ? p * v : null };
    }).sort((a, b) => Math.abs(b.v) - Math.abs(a.v));
    const ew = rows.reduce((t, q) => t + (q.w || 0), 0), worst = rows.reduce((a, b) => (b.v < a.v ? b : a)), best = rows.reduce((a, b) => (b.v > a.v ? b : a));
    const lo = Math.min(0, ...rows.map(q => Math.min(q.v, q.ex.v))), hi = Math.max(0, ...rows.map(q => Math.max(q.v, q.ex.v))), X = x => ((x - lo) / (hi - lo || 1) * 100).toFixed(1);
    const tp = C.topPaths(sc(), n.id, S.over, 6, 6), lab = id => esc((C.node(id) || {}).label || id);
    const chain = p => p.nodes.map((id, k) => `<span class="${k === 0 ? 'key' : k === p.nodes.length - 1 ? '' : 'muted'}">${lab(id)}</span>`).join(' <span class="muted">→</span> ');
    const hot = rows.filter(q => q.heat != null).sort((a, b) => b.heat - a.heat)[0];
    box.innerHTML = `<div class="kvgrid c2">${kv(`Probability-weighted move · ${hl(h)}`, fv(n.id, ew), U.cls(ew))}${kv('Worst scenario', `${esc(worst.x.name)} ${fv(n.id, worst.v)}`, 'down')}${kv('Best scenario', `${esc(best.x.name)} ${fv(n.id, best.v)}`, best.v > 0 ? 'up' : '')}${kv('Hottest in the news', hot ? `${esc(hot.x.name)} · heat ${hot.heat}` : '—')}</div>
      <div class="tblwrap mt"><table class="tbl gsimp"><thead><tr><th>Scenario</th><th class="r">Probability${S.tilt.on && S.heat ? ' (news-adjusted)' : ''}</th><th class="r">News heat</th><th class="r">Move at ${hl(h)}</th><th>Worst point (bar) and the ${hl(h)} value (dot)</th><th class="r">Worst point</th><th class="r">Prob. × move</th></tr></thead><tbody>
      ${rows.map(q => `<tr class="clk ${q.x.id === S.sc ? 'self' : ''}" data-fsc="${q.x.id}"><td class="key">${esc(q.x.name)}</td><td class="r">${U.isNum(q.p) ? U.fmtPct(q.p, 1, false) : '—'}</td><td class="r ${q.heat >= 60 ? 'down' : q.heat >= 30 ? 'key' : 'muted'}">${q.heat ?? '—'}</td><td class="r ${U.cls(q.v)}"><b>${fv(n.id, q.v)}</b></td>
        <td><div class="gsrange"><i class="zero" style="left:${X(0)}%"></i><i class="bar" style="left:${Math.min(X(0), X(q.ex.v))}%;width:${Math.max(1, Math.abs(X(q.ex.v) - X(0)))}%"></i><i class="dot" style="left:${X(q.v)}%"></i></div></td>
        <td class="r ${U.cls(q.ex.v)}">${fv(n.id, q.ex.v)} <span class="muted small">d${q.ex.day}</span></td><td class="r ${U.cls(q.w)}">${U.isNum(q.w) ? fv(n.id, q.w) : '—'}</td></tr>`).join('')}</tbody></table></div>
      <div class="subh mt">How “${esc(sc().name)}” reaches ${esc(n.label)} · strongest causal chains</div>
      ${tp.paths.length ? `<table class="tbl"><tbody>${tp.paths.map(p => `<tr><td>${chain(p)}</td><td class="r ${U.cls(p.value)}" style="white-space:nowrap">${fv(n.id, p.value)}</td></tr>`).join('')}</tbody></table><p class="hint">First-order effect of each chain (shock size × the elasticities along it), ${tp.count} chains in all. Their sum ${fv(n.id, tp.linear)} ignores timing, fade and caps, so it differs from the full run. Click a scenario row to switch to it.</p>` : '<p class="muted small">No causal chain from this scenario reaches this market.</p>'}
      <p class="hint">Each row is a full model run of that scenario at its default settings (the selected one with your edits). “Prob. × move” is the scenario's probability times its move; their sum is the probability-weighted figure above. This ranks the risks to one market; it is not a forecast of its price.</p>`;
  }

  APP.register('GSIM', {
    title: 'Geopolitical scenario simulator', global: true,
    render(root) {
      const cats = [...new Set(C.SCENARIOS.map(s => s.cat))];
      root.innerHTML = `<div class="gslayout">
        <aside class="gsside">
          ${panel('Scenario', `<div class="gscs">${cats.map(c => `<div class="subh">${esc(c)}</div>${C.SCENARIOS.filter(s => s.cat === c).map(s => `<button class="gsc ${s.id === S.sc ? 'on' : ''}" data-id="${s.id}"><b>${esc(s.name)}</b><span>${s.id === 'custom' ? 'set the channels yourself' : 'prior ' + U.fmtPct(S.probs[s.id] ?? s.p, 1, false) + ' / yr'}</span></button>`).join('')}`).join('')}</div><p class="note small" id="gsBlurb">${esc(sc().blurb)}</p>`, { cls: 'gspanel' })}
          ${panel('Assumptions', '<div id="gsCtl"></div>', { cls: 'gspanel' })}
        </aside>
        <div class="gsmain">
          <div class="pnl gstool"><div class="pb row">
            <div class="seg" id="gsH" role="group" aria-label="Horizon">${HZ.map(h => `<button data-h="${h}" class="${h === S.h ? 'on' : ''}">${hl(h)}</button>`).join('')}</div>
            <label class="muted small" for="gsTarget">Chart</label>
            <select id="gsTarget">${[['Markets', ASSETS], ['Macro factors', FACTORS]].map(([g, L]) => `<optgroup label="${g}">${L.map(n => `<option value="${n.id}" ${n.id === S.target ? 'selected' : ''}>${esc(n.label)}</option>`).join('')}</optgroup>`).join('')}</select>
            <span id="gsBusy"></span><span style="flex:1"></span>
            <button class="btn ghost sm" id="gsCsv">Export CSV</button><button class="btn ghost sm" id="gsHist">Compare with history</button>
          </div></div>
          <div class="seg gsviews" id="gsView" role="tablist" aria-label="Show only part of the simulator">${VIEWS.map(([v, l, t]) => `<button data-v="${v}" class="${v === S.view ? 'on' : ''}" title="${esc(t)}">${l}</button>`).join('')}</div>
          ${panel('Reading', '<div class="interp" id="gsBrief"></div>', { badge: 'SCENARIO · NOT A FORECAST' })}
          ${panel('<span id="gsFocusT">Your market</span>', `<div class="row"><label class="muted small" for="gsFocusSym">Security</label><input class="txt" id="gsFocusSym" style="width:120px" placeholder="AAPL, XOM, GLD…"><span class="muted small" id="gsFocusHow"></span></div><div id="gsFocus" class="mt"></div>`, { badge: 'EVERY SCENARIO · ONE MARKET' })}
          ${panel('Live news radar · which scenarios the headlines are about', '<div id="gsRad"></div>', { badge: 'GOOGLE NEWS · 10 MIN' })}
          <div class="grid gsnet">
            ${panel('Causal network in 3D', `<div class="cv xl gsnetcv"><canvas id="gsNet" aria-label="Three-dimensional causal network. Drag to rotate."></canvas></div>
              <div class="row gsscrub"><button class="btn sm" id="gsPlay" aria-label="Play or pause">▶ Play</button><input type="range" id="gsDay" min="0" max="252" value="${S.day}" aria-label="Day of the scenario"><b class="gsval" id="gsDayLab"></b></div>
              <p class="hint">Left ring: what happens. Middle: macro factors. Right: markets. Colour = direction (green up, red down), size = strength, moving dots = the effect travelling along a link; dashed links act with a delay.</p>`, { id: 'gsNetP' })}
            ${panel('Selected node', '<div id="gsNode" class="gsnode"></div>')}
          </div>
          ${panel('Impact by market', '<div id="gsImpact"></div>', { id: 'gsImpP' })}
          <div class="grid g2">
            ${panel('Range of outcomes', '<div class="cv tall"><canvas id="gsFan"></canvas></div><p class="interp small" id="gsFanTxt"></p>', { id: 'gsFanP', badge: 'MONTE CARLO' })}
            ${panel('What moves the answer', '<div class="cv tall"><canvas id="gsTor"></canvas></div><p class="interp small" id="gsTorTxt"></p>', { id: 'gsTorP' })}
          </div>
          <div class="grid g2">
            ${panel('Severity × duration surface', '<div class="cv tall"><canvas id="gsSurf" aria-label="Three-dimensional response surface. Drag to rotate."></canvas></div><p class="hint">Height and colour = the result. Each point is a separate full run. The yellow pin is your current setting.</p>', { id: 'gsSurfP' })}
            ${panel('Causal river', '<div class="cv tall"><canvas id="gsRiver"></canvas></div><p class="interp small" id="gsRiverTxt"></p>', { id: 'gsRiverP' })}
          </div>
          <div class="grid g2">
            ${panel('Scenario comparison', `<div class="row"><label class="muted small" for="gsCmp1">vs</label><select id="gsCmp1">${C.SCENARIOS.filter(s => s.id !== 'custom').map(s => `<option value="${s.id}" ${s.id === S.cmp[0] ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select><select id="gsCmp2" aria-label="Second comparison scenario">${C.SCENARIOS.filter(s => s.id !== 'custom').map(s => `<option value="${s.id}" ${s.id === S.cmp[1] ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></div><div class="cv tall"><canvas id="gsRadar"></canvas></div><p class="hint" id="gsRadarTxt"></p>`)}
            ${panel('Your portfolio under this scenario', `<textarea id="gsPort" class="gsta" rows="6" spellcheck="false" aria-label="Holdings, one per line: symbol and value">${esc(S.port)}</textarea><div class="row"><button class="btn sm" id="gsStress">Stress my holdings</button><span class="muted small">symbol and market value per line; negative = short</span></div><div id="gsPortOut" class="mt"></div>`)}
          </div>
          ${panel('All scenarios side by side', '<div id="gsMatBox"></div>', { id: 'gsMatP' })}
          ${panel('Do the model\'s links match market history?', '<p class="note">The simulator\'s elasticities are priors written from economic reasoning. This check measures the same relationships in ten years of weekly prices and flags the ones that disagree.</p><button class="btn sm" id="gsCalBtn">Check against market history</button><div id="gsCal" class="mt"></div>')}
          ${panel('How the model works, and where it is weak', `<div class="interp" id="gsHow"><p>Each scenario sets the size of <b>channels</b> (oil supply lost, shipping disruption, sanctions, fear, …) that build, hold and fade over time. Every channel feeds <b>macro factors</b> (oil, gas, wheat, dollar, yields, VIX, inflation, growth) and those feed <b>markets</b>, through ${C.EDGES.length} directed links, each with a size (elasticity), a delay in trading days and a confidence. Moves are softly capped so extremes cannot run away, and links with a delay can create feedback loops (dollar ↔ oil).</p>
              <p>The ranges come from re-running the model 600 times with randomised link sizes (wider for low-confidence links), randomised severity, timing and fade, and market noise that scales with fear.</p>
              <p><b>Weak spots.</b> The links are priors, not estimates fitted to crises; the real world has regime changes, policy responses (stock releases, central-bank action) and second-round effects that are only roughly represented; equity moves in particular are less reliable than commodity or rate moves. Use the tornado to see which assumptions matter, the calibration table to challenge them, and the ranges (not the single path) to judge risk.</p></div>`)}
        </div></div>`;
      // wiring
      $$('.gsc', root).forEach(b => b.addEventListener('click', () => pickScenario(b.dataset.id)));
      $$('#gsH button', root).forEach(b => b.addEventListener('click', () => { S.h = +b.dataset.h; sync(); }));
      $('#gsTarget').addEventListener('change', e => { S.target = e.target.value; S.sel = null; sync(); });
      $('#gsDay').addEventListener('input', e => { S.day = +e.target.value; drawNet(); });
      $('#gsPlay').addEventListener('click', () => {
        S.playing = !S.playing; $('#gsPlay').textContent = S.playing ? '❚❚ Pause' : '▶ Play'; clearInterval(S.playT);
        if (S.playing) { if (S.day >= 250) S.day = 0; S.playT = setInterval(() => { if (!$('#gsDay')) { clearInterval(S.playT); return; } S.day = Math.min(252, S.day + 2); $('#gsDay').value = S.day; drawNet(); if (S.day >= 252) { S.playing = false; $('#gsPlay').textContent = '▶ Play'; clearInterval(S.playT); } }, 60); }
      });
      $('#gsCmp1').addEventListener('change', e => { S.cmp[0] = e.target.value; drawRadar(); }); $('#gsCmp2').addEventListener('change', e => { S.cmp[1] = e.target.value; drawRadar(); });
      $('#gsCsv').addEventListener('click', exportCsv);
      $('#gsView').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; S.view = b.dataset.v; U.store.set(KEY + 'view', S.view); applyView(); });
      $('#gsFocusSym').addEventListener('keydown', e => { if (e.key !== 'Enter') return; const r = HUB.resolve(e.target.value); if (!r) { APP.toast(HUB.why(e.target.value), 'err'); return; } S.focusSym = r; if (HUB.ensureMeta) HUB.ensureMeta([r]); drawFocus(); setTimeout(drawFocus, 1500); });
      $('#gsFocus').addEventListener('click', e => { const tr = e.target.closest('tr[data-fsc]'); if (tr) pickScenario(tr.dataset.fsc); });
      $('#gsHist').addEventListener('click', () => { const h = APP.SCREENS.HIST; if (h) { h.focusScenario = sc(); APP.open('HIST'); } });
      $('#gsCalBtn').addEventListener('click', () => calibrate().catch(e => { $('#gsCal').innerHTML = `<div class="empty small err">${esc(e.message)}</div>`; }));
      $('#gsStress').addEventListener('click', () => stress().catch(e => { $('#gsPortOut').innerHTML = `<div class="empty small err">${esc(e.message)}</div>`; }));
      $('#gsImpact').addEventListener('click', e => { const tr = e.target.closest('tr[data-t]'); if (tr) { S.target = tr.dataset.t; S.sel = null; $('#gsTarget').value = S.target; sync(); } });
      renderControls(); runDet(); S.day = Math.min(S.day || 0, 252); $('#gsDay').value = S.day; drawResults(); setBusy(); runMC(true);
      applyView();
      drawRadarNews(); markScenarioHeat(); if (!S.heat || Date.now() - S.radarAt > 5 * 60e3) loadRadar(false);
      clearInterval(S.radT); S.radT = setInterval(() => { if (!document.hidden) loadRadar(true); }, 10 * 60e3);
    },
    onSym() { /* global screen: the symbol does not matter here */ },
    destroy() { clearInterval(S.playT); clearInterval(S.radT); S.playing = false; clearTimeout(mcTimer); mcSeq++; },
  });
})();
