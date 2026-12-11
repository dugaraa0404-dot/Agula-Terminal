/* ============================================================================
   Agula Terminal — BMKT, part 2: Fed meeting odds · Treasury futures basis / CTD ·
   models & probabilities · bond alerts (plus the background alert checker and the
   WIRP / CTD shortcuts). Extends the BMKT screen defined in screens_bmkt.js.
   ========================================================================== */
'use strict';

(() => {
  const { panel, kv, $ } = APP;
  const esc = U.esc, R = RATESE, B = BONDE, DAY = 864e5;
  const ymd = t => new Date(t).toISOString().slice(0, 10), ym = t => new Date(t).toISOString().slice(0, 7);
  const P = (x, d = 0) => x == null || !isFinite(x) ? '—' : (x * 100).toFixed(d) + '%';
  const bp = (x, d = 0) => x == null || !isFinite(x) ? '—' : (x > 0 ? '+' : '') + x.toFixed(d) + 'bp';
  const n32 = x => { if (!isFinite(x)) return '—'; const s = x < 0 ? '−' : '', a = Math.abs(x), w = Math.floor(a), f = (a - w) * 32; return `${s}${w}-${f.toFixed(1).padStart(4, '0')}`; };
  const pctBar = (p, cls) => `<span class="pbar ${cls}"><i style="width:${(Math.max(0, Math.min(1, p)) * 100).toFixed(1)}%"></i><em>${P(p)}</em></span>`;
  const statsOf = d => { const st = {}; Object.entries((d && d.series) || {}).forEach(([k, v]) => { st[k] = B.stats(v.data, 10); }); return st; };

  // long-run average annual default rates by rating (approximate; S&P global corporate default studies, 1981 onward)
  const HIST_PD = [['BAMLC0A1CAAA', 'AAA', 0.0000], ['BAMLC0A2CAA', 'AA', 0.0002], ['BAMLC0A3CA', 'A', 0.0005], ['BAMLC0A4CBBB', 'BBB', 0.0015], ['BAMLH0A1HYBB', 'BB', 0.006], ['BAMLH0A2HYB', 'B', 0.03], ['BAMLH0A3HYC', 'CCC & lower', 0.25]];
  const ALERT_KEYS = [['T10Y3M', '10y − 3m spread (%)'], ['T10Y2Y', '10y − 2y spread (%)'], ['DGS2', '2-year yield (%)'], ['DGS10', '10-year yield (%)'], ['DGS30', '30-year yield (%)'], ['DFII10', '10y real yield (%)'],
    ['T10YIE', '10y breakeven (%)'], ['T5YIFR', '5y5y inflation (%)'], ['THREEFYTP10', 'Term premium (%)'], ['BAMLC0A0CM', 'IG spread (%)'], ['BAMLC0A4CBBB', 'BBB spread (%)'], ['BAMLH0A0HYM2', 'HY spread (%)'],
    ['BAMLH0A3HYC', 'CCC spread (%)'], ['BAMLEMCBPIOAS', 'EM corporate spread (%)'], ['MOVE', 'MOVE index (level)']];
  const keyLabel = k => (ALERT_KEYS.find(x => x[0] === k) || [k, k])[1];
  const PRESETS = [['Curve inverts (10y − 3m < 0)', 'T10Y3M', 'level', '<', 0], ['2s10s inverts', 'T10Y2Y', 'level', '<', 0], ['Curve re-steepens (10y − 3m > 0.5)', 'T10Y3M', 'level', '>', 0.5],
    ['HY spread above its 90th percentile', 'BAMLH0A0HYM2', 'pct', '>', 90], ['HY spread above 5%', 'BAMLH0A0HYM2', 'level', '>', 5], ['IG spread below its 10th percentile', 'BAMLC0A0CM', 'pct', '<', 10],
    ['10-year above 5%', 'DGS10', 'level', '>', 5], ['MOVE above 120', 'MOVE', 'level', '>', 120], ['5y5y inflation above 2.75%', 'T5YIFR', 'level', '>', 2.75]];

  function alertValues(st) {
    const v = {}; Object.entries(st).forEach(([k, s]) => { if (s) v[k] = { last: s.last, pct: s.pct }; });
    const mv = HUB.quote('^MOVE'); if (mv && isFinite(mv.last)) v.MOVE = { last: mv.last, pct: NaN };
    return v;
  }
  function describe(a) { return `${keyLabel(a.key)} ${a.kind === 'pct' ? 'percentile' : ''} ${a.op} ${a.value}${a.kind === 'pct' ? 'th' : ''}`.replace(/\s+/g, ' '); }
  /** Check bond alerts against the latest data; fire the ones that just turned true. */
  async function checkBondAlerts(dataIn) {
    const list = U.store.get('bondAlerts', []); if (!list.length) return [];
    let d = dataIn; if (!d) { try { d = await HUB.bonds(); } catch (e) { return []; } }
    const r = R.evalAlerts(list, alertValues(statsOf(d)));
    U.store.set('bondAlerts', r.alerts);
    if (r.fired.length) {
      const log = U.store.get('bondAlertLog', []);
      r.fired.forEach(a => { const text = `Bond alert: ${describe(a)} (now ${a.kind === 'pct' ? Math.round(a.x) + 'th pct' : U.fmt(a.x, 2)})`; APP.fire(text, 'alert'); log.unshift({ t: Date.now(), text }); });
      U.store.set('bondAlertLog', log.slice(0, 50));
    }
    return r.fired;
  }
  setTimeout(() => checkBondAlerts(), 20e3);
  setInterval(() => { if (!document.hidden) checkBondAlerts(); }, 30 * 60e3);

  Object.assign(APP.SCREENS.BMKT, {
    stOf() { return this.st || {}; },

    // ------------------------------------------------------------------ FED MEETING ODDS
    async fed(body) {
      body.innerHTML = '<div class="empty">Loading 30-day fed funds futures…</div>';
      let j; try { j = await HUB.fedFutures(); } catch (e) { body.innerHTML = `<div class="empty err">${esc(e.message)}</div>`; return; }
      if (this.tab !== 'fed' || !$('#bmBody')) return;
      const st = this.stOf(), T = j.target || {};
      const lo = st.DFEDTARL ? st.DFEDTARL.last : isFinite(T.lo) ? T.lo : null, hi = st.DFEDTARU ? st.DFEDTARU.last : isFinite(T.hi) ? T.hi : null;
      if (lo == null || hi == null) { body.innerHTML = '<div class="empty">The current fed funds target range is unavailable (neither FRED nor the New York Fed answered), so the odds can\'t be anchored. Use <b>Test connections</b> on the Overview tab to see which source this server cannot reach.</div>'; return; }
      const effr = st.EFFR ? st.EFFR.last : isFinite(T.effr) ? T.effr : lo + 0.08;
      const rows = R.fedOdds({ contracts: j.contracts, decisions: j.decisions, effr, target: { lo, hi } });
      if (!rows.length) { body.innerHTML = `<div class="empty">No upcoming FOMC meeting is covered by the fed funds futures that loaded (${j.contracts.length} contracts). Try again later.</div>`; return; }
      const nx = rows[0], last = rows[rows.length - 1], ranges = [...new Set(rows.flatMap(r => r.bins.map(b => b.lo)))].sort((a, b) => b - a);
      const rng = l => `${l.toFixed(2)}–${(l + hi - lo).toFixed(2)}`;
      body.innerHTML = `<div class="kvgrid c5 strip">${kv('Target range', `${lo.toFixed(2)}–${hi.toFixed(2)}%`)}${kv('Effective fed funds', effr.toFixed(2) + '%')}${kv('Next decision', nx.date, 'key')}
          ${kv('Next meeting', nx.pCut > 0.5 ? `cut ${P(nx.pCut)}` : nx.pHike > 0.5 ? `hike ${P(nx.pHike)}` : `hold ${P(nx.pHold)}`, nx.pCut > 0.5 ? 'up' : nx.pHike > 0.5 ? 'down' : 'key')}${kv(`Priced by ${last.date.slice(0, 7)}`, `${bp(last.cumBp)} <small>≈ ${Math.abs(last.cuts).toFixed(1)} ${last.cuts >= 0 ? 'cuts' : 'hikes'}</small>`)}</div>
        <div class="grid g2">${panel('Meeting by meeting', `<div class="tblwrap"><table class="tbl"><thead><tr><th>Decision</th><th class="r">Implied EFFR</th><th class="r">Change</th><th>Cut</th><th>Hold</th><th>Hike</th><th class="r">Cumulative</th><th>Most likely range</th></tr></thead><tbody>${rows.map(r => `<tr><td><b>${r.date}</b></td><td class="r">${r.implied.toFixed(3)}%</td><td class="r ${U.cls(-r.chgBp)}">${bp(r.chgBp, 1)}</td><td>${pctBar(r.pCut, 'up')}</td><td>${pctBar(r.pHold, 'key')}</td><td>${pctBar(r.pHike, 'down')}</td><td class="r ${U.cls(-r.cumBp)}">${bp(r.cumBp, 1)}</td><td>${rng(r.mostLikely.lo)}% <span class="muted small">${P(r.mostLikely.p)}</span></td></tr>`).join('')}</tbody></table></div>`)}
          ${panel('Implied policy path', '<div class="cv"><canvas id="bmFedPath"></canvas></div>')}</div>
        ${panel('Probability of each target range after each meeting', `<div class="tblwrap"><table class="tbl heat"><thead><tr><th>Decision</th>${ranges.map(l => `<th class="r">${rng(l)}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr><td>${r.date}</td>${ranges.map(l => { const b = r.bins.find(x => x.lo === l), p = b ? b.p : 0; return `<td class="r" style="background:rgba(47,211,197,${(p * 0.55).toFixed(3)})">${p >= 0.005 ? P(p) : ''}</td>`; }).join('')}</tr>`).join('')}</tbody></table></div>`)}
        ${panel('How this is calculated', `<div class="interp small"><p>Each 30-day fed funds futures contract settles at 100 minus the <b>average</b> effective fed funds rate of its month. For a month with an FOMC decision on day <i>d</i> of <i>N</i>, the average blends the old rate for <i>d</i> days and the new rate for the rest, so the post-meeting rate = (average − old × d/N) ÷ (1 − d/N). When the next month has no meeting, its contract gives the post-meeting rate directly. This is the method behind CME's FedWatch tool.</p>
          <p>The expected change at each meeting is split between the two nearest 25bp outcomes, and the outcomes are chained across meetings to give the range probabilities. Assumptions: EFFR keeps its current spread to the bottom of the range (${((effr - lo) * 100).toFixed(0)}bp), only 25bp steps, and no risk premium in the futures (in practice, longer-dated contracts carry a small premium, so far-out odds are less reliable).</p>
          <p class="muted">${esc(j.source)}. Meeting calendar: ${esc(j.calendarSource)}. Delayed prices; for trading use CME FedWatch or a live feed.</p></div>`)}`;
      const col = CK.colors(), pts = [[Date.now(), effr], ...rows.map(r => [Date.parse(r.date), r.implied])], step = [];
      pts.forEach((p, i) => { if (i) step.push([p[0], pts[i - 1][1]]); step.push(p); });
      CK.xy($('#bmFedPath'), { series: [{ name: 'Implied EFFR (%)', data: step, color: col.accent, width: 2.2 }, { name: 'Meetings', type: 'scatter', data: rows.map(r => [Date.parse(r.date), r.implied, null, 4]), color: col.key }],
        hlines: [{ y: lo, label: 'range floor', color: col.dim }, { y: hi, label: 'range top', color: col.dim }], xFmt: ym, yFmt: v => v.toFixed(2) + '%' });
    },

    // ------------------------------------------------------------------ TREASURY FUTURES BASIS / CTD
    async basis(body) {
      const roots = ['ZT', 'ZF', 'ZN', 'ZB', 'UB'], root = roots.includes(U.store.get('bmktFutRoot', 'ZN')) ? U.store.get('bmktFutRoot', 'ZN') : 'ZN', sp = R.FUT_SPEC[root];
      const st = this.stOf(), repo0 = U.store.get('bmktRepo', null) ?? (st.SOFR ? st.SOFR.last : 4);
      const pasted = U.store.get('bmktBasket:' + root, '');
      body.innerHTML = `<div class="toolbar"><div class="seg" id="bsRoot">${roots.map(r => `<button data-r="${r}" class="${r === root ? 'on' : ''}">${r} · ${R.FUT_SPEC[r].name}</button>`).join('')}</div></div>
        <div class="grid g2"><div class="stack">${panel('Contract & financing', `<div class="fields"><div class="field"><label>Contract</label><select id="bsCon"><option>Loading…</option></select></div>
            <div class="field"><label>Repo rate % (ACT/360)</label><input class="num" id="bsRepo" type="number" step="0.01" value="${(+repo0).toFixed(2)}"></div>
            <div class="field"><label>Futures price (override)</label><input class="num" id="bsF" type="number" step="0.015625" placeholder="from the contract"></div></div>
            <p class="hint">Deliverable: Treasuries with ${sp.min.toFixed(2)}–${sp.max.toFixed(2)} years left on the first day of the delivery month. Repo defaults to SOFR.</p>`)}
          ${panel('Deliverable basket', `<p class="small muted">Free feeds don't carry cash Treasury prices, so by default the basket is <b>model bonds</b> (par coupons, priced off today's curve). For the real basket, paste one bond per line: <code>coupon% maturity clean-price</code>, e.g. <code>4.25 2034-11-15 99.53125</code> (prices in decimals; 99-17 = 99.53125). CME publishes each contract's deliverable list and conversion factors.</p>
            <textarea id="bsPaste" class="txt" rows="5" style="width:100%;font-family:var(--f-mono)" placeholder="leave empty for the model basket">${esc(pasted)}</textarea><div class="row mt"><button class="btn sm" id="bsGo">Recalculate</button></div>`)}</div>
          ${panel('Summary', '<div id="bsSum"><div class="empty small">Loading contracts…</div></div>')}</div>
        ${panel('Basis, carry and implied repo by bond (sorted: cheapest to deliver first)', '<div id="bsTbl"></div>')}
        ${panel('Reading the basis', `<div class="interp small"><p><b>Gross basis</b> = cash price − futures × conversion factor. <b>Carry</b> = coupon income − repo financing to delivery. <b>Net basis</b> = gross − carry: what the delivery options (which bond, which day, the end-of-day "wildcard") are worth to the short. The <b>cheapest to deliver</b> is the bond with the lowest net basis, equivalently the highest <b>implied repo</b> — the financing rate earned by buying the bond, selling futures and delivering.</p>
          <p><b>Rich or cheap.</b> If the CTD's implied repo is above market repo, futures are rich: cash-and-carry (long bond, short futures) earns more than financing. Below repo, futures are cheap: reverse basis (short bond, long futures). Hedge funds' leveraged basis trades run this at scale; their forced unwind amplified the March 2020 Treasury sell-off.</p>
          <p><b>Which bond is cheapest.</b> Conversion factors price every bond at 6%. With yields below 6%, low-duration bonds tend to be cheapest; above 6%, high-duration bonds. A switch in the CTD changes the futures' duration, so hedges must be re-sized.</p></div>`)}`;
      let curve = null; try { curve = await HUB.futuresCurve(root); } catch (e) { $('#bsSum').innerHTML = `<div class="empty small err">${esc(e.message)}</div>`; }
      if (this.tab !== 'basis' || !$('#bsCon')) return;
      const today = new Date(), cons = curve ? curve.contracts.filter(c => Date.UTC(Math.floor(c.mi / 12), c.mi % 12, 1) > today.getTime() - 20 * DAY) : [];
      const first = Math.max(0, cons.findIndex(c => Date.UTC(Math.floor(c.mi / 12), c.mi % 12, 1) > today.getTime()));   // the next contract not yet in delivery
      $('#bsCon').innerHTML = cons.length ? cons.map((c, i) => `<option value="${i}" ${i === first ? 'selected' : ''}>${esc(c.label)} · ${U.fmt(c.price, 4)}</option>`).join('') : '<option value="">No live contracts — enter a price</option>';
      const run = () => this.basisCalc(root, cons);
      $('#bsRoot').addEventListener('click', e => { const b = e.target.closest('[data-r]'); if (b) { U.store.set('bmktFutRoot', b.dataset.r); this.basis(body); } });
      ['bsCon', 'bsRepo', 'bsF'].forEach(id => $('#' + id).addEventListener('change', run));
      $('#bsGo').addEventListener('click', () => { U.store.set('bmktBasket:' + root, $('#bsPaste').value.trim()); run(); });
      run();
    },
    basisCalc(root, cons) {
      const sum = $('#bsSum'), tbl = $('#bsTbl'); if (!sum) return;
      const c = cons[+$('#bsCon').value], Fin = +$('#bsF').value, F = Fin > 0 ? Fin : c ? c.price : NaN, repo = +$('#bsRepo').value / 100;
      U.store.set('bmktRepo', +$('#bsRepo').value);
      if (!isFinite(F)) { sum.innerHTML = '<div class="empty small">Enter a futures price.</div>'; tbl.innerHTML = ''; return; }
      const conMi = c ? c.mi : (() => { const t = new Date(); let m = t.getUTCFullYear() * 12 + t.getUTCMonth() + 1; while ((m % 12) % 3 !== 2) m++; return m; })();
      const delivFirst = new Date(Date.UTC(Math.floor(conMi / 12), conMi % 12, 1)), settle = new Date(); settle.setUTCHours(0, 0, 0, 0); settle.setUTCDate(settle.getUTCDate() + 1);
      const text = ($('#bsPaste').value || '').trim();
      let bonds = [], bad = [];
      if (text) text.split(/\n+/).forEach(line => { const m = line.trim().split(/[\s,;]+/); const cpn = parseFloat(m[0]), mat = new Date((m[1] || '') + 'T00:00:00Z'), px = parseFloat(m[2]);
        if (isFinite(cpn) && !isNaN(mat) && isFinite(px) && mat > settle) bonds.push({ cpn: cpn / 100, mat, price: px }); else if (line.trim()) bad.push(line.trim()); });
      else if (this.cv) { const par = this.cv.now; bonds = R.modelBasket(root, delivFirst, settle, t => B.interp(par, t)); }
      if (!bonds.length) { sum.innerHTML = `<div class="empty small">${text ? 'No valid bond lines.' : 'The model basket needs the Treasury curve.'}</div>`; tbl.innerHTML = ''; return; }
      const r = R.basisTable({ root, bonds, F, repo, settle, delivFirst }), ctd = r.ctd, sp = R.FUT_SPEC[root], face = sp.face;
      const rich = ctd.irr - repo;
      sum.innerHTML = `<div class="kvgrid c2">${kv('Futures price', `${U.fmt(F, 4)} <small>${n32(F)}</small>`)}${kv('Assumed delivery', ymd(r.delivery) + ` <small>${r.days}d</small>`)}
          ${kv('Cheapest to deliver', `${(ctd.cpn * 100).toFixed(3)}% ${ymd(ctd.mat)}`, 'key')}${kv('CTD conversion factor', ctd.cf.toFixed(4))}
          ${kv('CTD implied repo', P(ctd.irr, 2), 'key')}${kv('vs repo', `${bp(rich * 1e4)} · ${rich > 0.001 ? 'futures rich' : rich < -0.001 ? 'futures cheap' : 'fair'}`, rich > 0 ? 'down' : 'up')}
          ${kv('CTD net basis', `${r.ctd.net32.toFixed(1)}/32`)}${kv('Fair futures (CTD, no option value)', `${U.fmt((ctd.price - ctd.carry) / ctd.cf, 4)} <small>${n32((ctd.price - ctd.carry) / ctd.cf)}</small>`)}${kv('Futures implied yield', P(r.futYield, 3))}
          ${kv('Futures DV01 per contract', '$' + U.fmt(r.futDv01 * face / 100, 2))}${kv('Contracts to hedge $1m 10y DV01*', U.fmt(1e6 * 8.1e-4 / (r.futDv01 * face / 100), 1))}</div>
        <p class="hint">*$1m face of a 10-year par bond (DV01 ≈ $810). Futures DV01 ≈ CTD DV01 ÷ conversion factor.${text ? '' : ' <b>Model basket:</b> par-coupon bonds, not the real deliverables, so implied repo and rich/cheap against the live futures are only indicative; the real CTD usually has an older, lower coupon. Paste the actual basket for trading-grade numbers.'}${bad.length ? ` Skipped ${bad.length} unreadable line(s).` : ''}</p>`;
      tbl.innerHTML = `<div class="tblwrap"><table class="tbl"><thead><tr><th>Bond</th><th class="r">Conv. factor</th><th class="r">Clean price</th><th class="r">Yield</th><th class="r">Gross basis /32</th><th class="r">Carry /32</th><th class="r">Net basis /32</th><th class="r">Implied repo</th><th class="r">Mod. dur</th><th class="r">DV01 /100</th></tr></thead><tbody>${r.rows.map((x, i) => `<tr class="${i === 0 ? 'self' : ''}"><td>${(x.cpn * 100).toFixed(3)}% ${ymd(x.mat)}${i === 0 ? ' <span class="badge">CTD</span>' : ''}${x.model ? ' <small class="muted">model</small>' : ''}</td><td class="r">${x.cf.toFixed(4)}</td><td class="r">${U.fmt(x.price, 3)} <small class="muted">${n32(x.price)}</small></td><td class="r">${P(x.y, 3)}</td><td class="r">${x.gross32.toFixed(1)}</td><td class="r ${U.cls(x.carry)}">${(x.carry * 32).toFixed(1)}</td><td class="r"><b>${x.net32.toFixed(1)}</b></td><td class="r ${U.cls(x.irr - repo)}">${P(x.irr, 2)}</td><td class="r muted">${U.fmt(x.D, 2)}</td><td class="r">${U.fmt(x.dv01, 4)}</td></tr>`).join('')}</tbody></table></div>`;
    },

    // ------------------------------------------------------------------ MODELS & PROBABILITIES
    models(body) {
      const st = this.stOf(), ser = k => this.d && this.d.series[k] ? this.d.series[k].data : [];
      const M = this.modSt = this.modSt || U.store.get('bmktMod', { vol: 'move', drift: 'rw', lvl: 5 });
      const y10 = st.DGS10 ? st.DGS10.last : this.cv ? B.interp(this.cv.now, 10) * 100 : null;
      if (y10 == null) { body.innerHTML = '<div class="empty">Models need the Treasury yields.</div>'; return; }
      const mv = HUB.quote('^MOVE'), rv10 = R.realizedVolBp(ser('DGS10')), volBp = M.vol === 'move' && mv && mv.last > 0 ? mv.last : rv10;
      let fwdDrift = 0; if (this.cv) { const c = this.cv.now, y1 = B.interp(c, 1), y11 = B.interp(c, 11); fwdDrift = ((11 * y11 - y1) / 10 - B.interp(c, 10)) * 1e4; }
      const cone = isFinite(volBp) ? R.yieldCone(y10, volBp, M.drift === 'fwd' ? fwdDrift : 0) : [];
      // recession probit on the last 30 days' average 10y − 3m
      const sp = B.clean(ser('T10Y3M')), lastT = sp.length ? sp[sp.length - 1][0] : 0, recent = sp.filter(p => p[0] > lastT - 30 * DAY).map(p => p[1]);
      const spAvg = recent.length ? U.mean(recent) : null, pRec = spAvg != null ? R.recessionProb(spAvg) : null;
      const recHist = R.grid(ser('T10Y3M'), 30, 10).map(([t, v]) => [t, R.recessionProb(v) * 100]);
      // Vasicek on the 3-month bill
      const vf = R.vasicekFit(ser('DGS3MO'), 7, 10), r0 = st.DGS3MO ? st.DGS3MO.last / 100 : null;
      const vpath = vf && r0 != null ? R.vasicekPath(vf, r0, [0.25, 0.5, 1, 2, 3, 5]) : [];
      // Diebold–Li
      const dl = R.dieboldLi({ 0.25: ser('DGS3MO'), 2: ser('DGS2'), 10: ser('DGS10'), 30: ser('DGS30') }, 12);
      // 12-month return odds per tenor
      const vols = [[0.25, R.realizedVolBp(ser('DGS3MO'))], [2, R.realizedVolBp(ser('DGS2'))], [10, rv10], [30, R.realizedVolBp(ser('DGS30'))]].filter(v => isFinite(v[1]));
      const volAt = t => vols.length ? B.interp(vols, t) : 90, fund = (st.SOFR || st.DGS3MO || {}).last;
      const odds = this.cv && fund != null ? R.returnOdds(B.carryRoll(this.cv.now.filter(p => p[0] >= 1), fund / 100, 1), volAt) : [];
      body.innerHTML = `<div class="kvgrid c5 strip">${kv('Recession odds (12m)', pRec != null ? P(pRec, 0) : '—', pRec > 0.3 ? 'down' : 'key')}${kv('10y yield vol', isFinite(volBp) ? volBp.toFixed(0) + 'bp/yr' : '—')}${kv('Realized 10y vol (1y)', isFinite(rv10) ? rv10.toFixed(0) + 'bp' : '—')}${kv('Forward drift 10y (1y)', bp(fwdDrift))}${kv('Vasicek long-run 3m rate', vf ? P(vf.b, 2) : '—')}</div>
        <div class="grid g2">${panel('10-year yield: probability cone', `<div class="row mb"><span class="small muted">Volatility</span><div class="seg" id="mdVol"><button data-v="move" class="${M.vol === 'move' ? 'on' : ''}" ${mv && mv.last > 0 ? '' : 'disabled'}>MOVE (implied)</button><button data-v="real" class="${M.vol !== 'move' ? 'on' : ''}">Realized</button></div>
              <span class="small muted">Drift</span><div class="seg" id="mdDrift"><button data-d="rw" class="${M.drift === 'rw' ? 'on' : ''}">Random walk</button><button data-d="fwd" class="${M.drift === 'fwd' ? 'on' : ''}">Forwards</button></div></div>
            <div class="tblwrap"><table class="tbl"><thead><tr><th class="r">Horizon</th><th class="r">5%</th><th class="r">25%</th><th class="r">Median</th><th class="r">75%</th><th class="r">95%</th><th class="r">P(&gt; <input class="num xs" id="mdLvl" type="number" step="0.25" value="${M.lvl}">%)</th></tr></thead><tbody>${cone.map(c => `<tr><td class="r">${c.m}m</td>${c.q.map((q, i) => `<td class="r ${i === 2 ? 'key' : ''}">${q.toFixed(2)}%</td>`).join('')}<td class="r"><b>${P(c.pAbove(M.lvl), 0)}</b></td></tr>`).join('')}</tbody></table></div>
            <div class="cv sm"><canvas id="mdCone"></canvas></div>
            <p class="hint">Normal (Bachelier) model: yield changes ~ N(drift, σ√t). MOVE is roughly the annualized normal volatility (bp) priced in 1-month Treasury options. A random walk is a tough benchmark: most models fail to beat it out of sample (Duffee 2002). "Forwards" drifts the 10y to its 1-year-forward rate, i.e. the market-implied path including term premium.</p>`)}
          ${panel('Diebold–Li curve forecast (12 months)', dl ? `<div class="cv"><canvas id="mdDl"></canvas></div><div class="tblwrap"><table class="tbl"><thead><tr><th class="r">Tenor</th><th class="r">Now</th><th class="r">Forecast</th><th class="r">Change</th></tr></thead><tbody>${[0.25, 2, 5, 10, 30].map(t => `<tr><td class="r">${t < 1 ? '3m' : t + 'y'}</td><td class="r">${dl.now(t).toFixed(2)}%</td><td class="r key">${dl.fc(t).toFixed(2)}%</td><td class="r ${U.cls(-(dl.fc(t) - dl.now(t)))}">${bp((dl.fc(t) - dl.now(t)) * 100)}</td></tr>`).join('')}</tbody></table></div>
            <p class="hint">Dynamic Nelson–Siegel: level, slope and curvature fitted each month (λ = 0.0609 per month, ${dl.months} months), each factor forecast with an AR(1) and the curve rebuilt (Diebold &amp; Li 2006). Persistence: level φ=${dl.ar[0].phi.toFixed(3)}, slope φ=${dl.ar[1].phi.toFixed(3)}. It mean-reverts factors toward their sample averages, so it inherits the sample period's history.</p>` : '<div class="empty small">Needs several years of 3m, 2y, 10y and 30y yields.</div>')}</div>
        <div class="grid g2">${panel('Recession probability: NY Fed yield-curve model', `<div class="cv"><canvas id="mdRec"></canvas></div><p class="note small">${pRec != null ? `With a 30-day average 10y − 3m spread of ${bp(spAvg * 100)}, the probit model gives a <b>${P(pRec, 0)}</b> probability of a US recession within 12 months. ` : ''}P = Φ(−0.5333 − 0.6330 × spread) (Estrella &amp; Trubin 2006). Readings above ~30% preceded every recession since 1960 but also gave false alarms (notably 2022–24, when the curve stayed inverted with no recession).</p>`)}
          ${panel('Vasicek short-rate model (3-month bill)', vf ? `<div class="kvgrid c3">${kv('Mean reversion a', vf.a.toFixed(3) + '/yr')}${kv('Half-life', vf.halfLife.toFixed(1) + ' yrs')}${kv('Long-run mean b', P(vf.b, 2))}${kv('Volatility σ', (vf.sigma * 1e4).toFixed(0) + 'bp/√yr')}${kv('Today r₀', P(r0, 2))}${kv('Sample', vf.n + ' weeks')}</div>
            <div class="tblwrap mt"><table class="tbl"><thead><tr><th class="r">Horizon</th><th class="r">Expected 3m rate</th><th class="r">90% range</th><th class="r">P(below today)</th></tr></thead><tbody>${vpath.map(p => `<tr><td class="r">${p.t < 1 ? p.t * 12 + 'm' : p.t + 'y'}</td><td class="r">${P(p.mean, 2)}</td><td class="r">${P(Math.max(p.lo, -0.01), 2)} – ${P(p.hi, 2)}</td><td class="r">${P(R.normCdf((r0 - p.mean) / p.sd), 0)}</td></tr>`).join('')}</tbody></table></div>
            <div class="cv sm"><canvas id="mdVas"></canvas></div><p class="hint">dr = a(b − r)dt + σdW (Vasicek 1977), fitted by regression on weekly data. The chart compares the curve Vasicek implies with no risk premium against today's par curve: the gap is roughly the term premium plus model error. A single-factor model can't produce humps or independent long-end moves.</p>` : '<div class="empty small">Needs about 2 years of 3-month bill yields.</div>')}</div>
        <div class="grid g2">${panel('12-month return odds by Treasury tenor', odds.length ? `<div class="tblwrap"><table class="tbl"><thead><tr><th class="r">Tenor</th><th class="r">Expected (carry + roll)</th><th class="r">Std. dev.</th><th class="r">5% worst</th><th class="r">95% best</th><th class="r">P(loss)</th></tr></thead><tbody>${odds.map(o => `<tr><td class="r">${o.t}y</td><td class="r ${U.cls(o.total)}">${U.fmtPct(o.total, 2)}</td><td class="r muted">${U.fmtPct(o.sd, 2, false)}</td><td class="r down">${U.fmtPct(o.p5, 1)}</td><td class="r up">${U.fmtPct(o.p95, 1)}</td><td class="r"><b>${P(o.pLoss, 0)}</b></td></tr>`).join('')}</tbody></table></div>
            <p class="hint">Excess over ${fund != null ? fund.toFixed(2) + '%' : ''} funding if the curve shape is unchanged, with duration × realized yield vol as the risk. Long-run evidence: the starting yield explains most of a bond fund's next-5-year return, because carry dominates over long horizons.</p>` : '<div class="empty small">Needs the curve and a funding rate.</div>')}
          ${panel('Credit: what spreads imply about defaults', `<div class="tblwrap"><table class="tbl"><thead><tr><th>Rating</th><th class="r">OAS</th><th class="r">Implied default/yr (R=40%)</th><th class="r">Historical default/yr ≈</th><th class="r">Spread ÷ expected loss</th><th class="r">Excess return if history repeats</th></tr></thead><tbody>${HIST_PD.filter(([k]) => st[k]).map(([k, n, h]) => { const s = st[k].last / 100, ip = R.impliedPD(s), el = h * 0.6; return `<tr><td>${n}</td><td class="r">${(s * 1e4).toFixed(0)}bp</td><td class="r">${P(ip, 2)}</td><td class="r muted">${P(h, 2)}</td><td class="r">${el > 0 ? (s / el).toFixed(1) + '×' : '∞'}</td><td class="r ${U.cls(s - el)}">${U.fmtPct(s - el, 2)}</td></tr>`; }).join('')}</tbody></table></div>
            <p class="hint">Implied default ≈ spread ÷ (1 − recovery). Historical rates are approximate long-run averages from S&amp;P's annual global corporate default studies (1981 onward); they vary hugely by cycle, and index constituents differ from rating cohorts. A multiple far above 1 means most of the spread is a risk/liquidity premium, not expected losses (the credit spread puzzle).</p>`)}</div>`;
      const save = () => U.store.set('bmktMod', M);
      $('#mdVol').addEventListener('click', e => { const b = e.target.closest('[data-v]'); if (b && !b.disabled) { M.vol = b.dataset.v; save(); this.models(body); } });
      $('#mdDrift').addEventListener('click', e => { const b = e.target.closest('[data-d]'); if (b) { M.drift = b.dataset.d; save(); this.models(body); } });
      $('#mdLvl').addEventListener('change', e => { M.lvl = +e.target.value; save(); this.models(body); });
      const col = CK.colors();
      if (cone.length) { const ms = [0, ...cone.map(c => c.m)], q = i => [[0, y10], ...cone.map(c => [c.m, c.q[i]])];
        CK.xy($('#mdCone'), { series: [{ name: '95%', data: q(4), color: col.down, dash: [3, 3] }, { name: '75%', data: q(3), color: col.muted }, { name: 'Median', data: q(2), color: col.accent, width: 2 }, { name: '25%', data: q(1), color: col.muted }, { name: '5%', data: q(0), color: col.up, dash: [3, 3] }], hlines: [{ y: M.lvl, label: M.lvl + '%', color: col.key }], xTicks: ms, xFmt: v => v + 'm', yFmt: v => v.toFixed(2) + '%' }); }
      if (dl) { const ts = U.linspace(0.25, 30, 60); CK.xy($('#mdDl'), { series: [{ name: 'Now (fit)', data: ts.map(t => [t, dl.now(t)]), color: col.accent, width: 2 }, { name: '12m forecast', data: ts.map(t => [t, dl.fc(t)]), color: col.key, dash: [5, 3] }, this.cv ? { name: 'Par curve', type: 'scatter', data: this.cv.now.map(p => [p[0], p[1] * 100]), color: col.muted } : null].filter(Boolean), xFmt: v => v + 'y', yFmt: v => v.toFixed(2) + '%' }); }
      CK.xy($('#mdRec'), { series: [{ name: 'P(recession in 12m) %', data: recHist, color: col.down, fill: true }], hlines: [{ y: 30, label: '30% warning', color: col.dim }], xFmt: ym, yFmt: v => v.toFixed(0) + '%' });
      if (vf && this.cv && r0 != null) { const taus = [0.25, 0.5, 1, 2, 3, 5, 7, 10, 20, 30]; CK.xy($('#mdVas'), { series: [{ name: 'Vasicek, no risk premium', data: R.vasicekCurve(vf, r0, taus).map(([t, y]) => [t, y * 100]), color: col.key, dash: [4, 3] }, { name: 'Actual par curve', data: this.cv.now.map(p => [p[0], p[1] * 100]), color: col.accent, points: true }], xFmt: v => v + 'y', yFmt: v => v.toFixed(2) + '%' }); }
    },

    // ------------------------------------------------------------------ ALERTS
    alerts(body) {
      const list = U.store.get('bondAlerts', []), log = U.store.get('bondAlertLog', []), vals = alertValues(this.stOf());
      body.innerHTML = `<div class="grid g2">${panel('New bond alert', `<div class="fields" id="baF"><div class="field"><label>Measure</label><select id="baKey">${ALERT_KEYS.map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select></div>
            <div class="field"><label>Test</label><select id="baKind"><option value="level">Level</option><option value="pct">Percentile in its history (0–100)</option></select></div>
            <div class="field"><label>Condition</label><select id="baOp"><option value=">">above</option><option value="<">below</option></select></div>
            <div class="field"><label>Value</label><input class="num" id="baVal" type="number" step="0.05" value="0"></div></div>
            <div class="row mt"><button class="btn" id="baAdd">Add alert</button><span class="small muted" id="baNow"></span></div>
            <h4 class="mt">Presets</h4><div class="row wrap">${PRESETS.map((p, i) => `<button class="chipbtn" data-p="${i}">${esc(p[0])}</button>`).join(' ')}</div>
            <p class="hint">Alerts are checked when this screen loads and every 30 minutes while Agula is open (FRED data updates daily). They fire once when the condition becomes true and re-arm after it turns false. Sound and browser notifications follow SET.</p>`)}
          ${panel('Active alerts', list.length ? `<div class="tblwrap"><table class="tbl"><thead><tr><th>Alert</th><th class="r">Now</th><th>State</th><th></th></tr></thead><tbody>${list.map((a, i) => { const v = vals[a.key], x = v ? (a.kind === 'pct' ? v.pct : v.last) : null; return `<tr><td>${esc(describe(a))}</td><td class="r">${x == null || !isFinite(x) ? '—' : a.kind === 'pct' ? Math.round(x) + 'th' : U.fmt(x, 2)}</td><td>${a.state ? '<span class="down">TRIGGERED</span>' : '<span class="muted">waiting</span>'}</td><td><button class="chipbtn" data-rm="${i}">Remove</button></td></tr>`; }).join('')}</tbody></table></div>` : '<div class="empty small">No bond alerts yet.</div>')}</div>
        ${panel('Alert log', log.length ? `<div class="tblwrap short"><table class="tbl"><tbody>${log.map(l => `<tr><td class="muted small">${new Date(l.t).toLocaleString()}</td><td>${esc(l.text)}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty small">Nothing has fired yet.</div>')}`;
      const showNow = () => { const v = vals[$('#baKey').value]; $('#baNow').textContent = v ? `now: ${U.fmt(v.last, 2)}${isFinite(v.pct) ? ` · ${Math.round(v.pct)}th percentile` : ''}` : 'no current value'; };
      $('#baKey').addEventListener('change', showNow); showNow();
      const add = (key, kind, op, value) => { const l = U.store.get('bondAlerts', []); l.push({ id: Date.now(), key, kind, op, value: +value }); U.store.set('bondAlerts', l); checkBondAlerts(this.d).then(() => this.alerts(body)); APP.toast('Bond alert added.', 'ok'); };
      $('#baAdd').addEventListener('click', () => { const v = $('#baVal').value; if (v === '' || !isFinite(+v)) return APP.toast('Enter a value.', 'err'); add($('#baKey').value, $('#baKind').value, $('#baOp').value, v); });
      body.querySelectorAll('[data-p]').forEach(el => el.addEventListener('click', () => { const p = PRESETS[+el.dataset.p]; add(p[1], p[2], p[3], p[4]); }));
      body.querySelectorAll('[data-rm]').forEach(el => el.addEventListener('click', () => { const l = U.store.get('bondAlerts', []); l.splice(+el.dataset.rm, 1); U.store.set('bondAlerts', l); this.alerts(body); }));
    },
  });

  // shortcuts that open BMKT on a tab: WIRP / FEDWATCH (meeting odds), CTD (futures basis)
  const shortcut = (code, tab, title) => APP.register(code, { title, global: true,
    render(root) { U.store.set('bmktTab', tab); const s = APP.SCREENS.BMKT; return s.render.call(s, root); },
    destroy() { APP.SCREENS.BMKT.destroy(); }, onTick(x) { APP.SCREENS.BMKT.onTick(x); } });
  shortcut('WIRP', 'fed', 'Fed meeting odds from fed funds futures');
  shortcut('CTD', 'basis', 'Treasury futures: cheapest-to-deliver, basis, implied repo');
  shortcut('BMOD', 'mod', 'Rates models & probabilities');
})();
