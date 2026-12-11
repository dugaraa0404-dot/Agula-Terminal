/* ============================================================================
   Agula Terminal — BMKT: Bond Market Monitor
   Where the bond market stands and which way it is leaning: US Treasuries, real yields and
   breakevens, the term premium, world sovereign 10-year yields, credit spreads by rating,
   bond ETFs, a transparent orientation score (duration / curve / credit) built from factors
   published research links to bond returns, a trade lab (carry & roll, DV01-neutral curve
   trades, butterflies, a duration-timing backtest), and a research & tools guide.
   ========================================================================== */
'use strict';

(() => {
  const { panel, kv, $, $$ } = APP;
  const esc = U.esc, B = BONDE;
  const ymd = t => new Date(t).toISOString().slice(0, 10), ym = t => new Date(t).toISOString().slice(0, 7);
  const bp = (x, d = 0) => x == null || !isFinite(x) ? '—' : (x > 0 ? '+' : '') + x.toFixed(d) + 'bp';
  const pctS = (x, d = 2) => x == null || !isFinite(x) ? '—' : x.toFixed(d) + '%';
  const chgBp = x => x == null || !isFinite(x) ? '—' : `<span class="${U.cls(x)}">${bp(x * 100)}</span>`;
  const chgBpInv = x => x == null || !isFinite(x) ? '—' : `<span class="${U.cls(-x)}">${bp(x * 100)}</span>`;   // for yields/spreads: up = bad for prices
  const ord = n => { const v = Math.round(n), t = v % 100; return v + (t >= 11 && t <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][v % 10] || 'th'); };
  const pctTag = p => !isFinite(p) ? '—' : `<span class="${p > 85 || p < 15 ? 'key' : 'muted'}" title="Where today sits in the series' own history (0 = lowest, 100 = highest)">${ord(p)}</span>`;   // highlight extremes

  // bond ETFs: approximate effective durations (years), for orientation only — check the issuer's page for current figures
  const ETFS = [['SGOV', 'T-bills 0–3m', 0.1], ['SHY', 'Treasury 1–3y', 1.9], ['IEI', 'Treasury 3–7y', 4.3], ['IEF', 'Treasury 7–10y', 7.0], ['TLT', 'Treasury 20y+', 16],
    ['TIP', 'TIPS (inflation-linked)', 6.5], ['AGG', 'US aggregate', 6.0], ['LQD', 'IG corporates', 8.2], ['VCSH', 'Short IG corporates', 2.6], ['HYG', 'High yield', 3.0], ['JNK', 'High yield', 3.0],
    ['EMB', 'EM sovereign (USD)', 6.8], ['MUB', 'Municipals', 6.0], ['BNDX', 'Intl govt/corp (hedged)', 7.0], ['BWX', 'Intl treasuries (unhedged)', 7.5], ['FLOT', 'Floating-rate IG', 0.1]];
  // ICE BofA indices: approximate durations, used only for the breakeven-widening estimate
  const CREDIT = [['BAMLC0A1CAAA', 'AAA', 'IG', 7.5], ['BAMLC0A2CAA', 'AA', 'IG', 6.5], ['BAMLC0A3CA', 'A', 'IG', 6.8], ['BAMLC0A4CBBB', 'BBB', 'IG', 6.7], ['BAMLC0A0CM', 'US IG (all)', 'IG', 6.8],
    ['BAMLH0A1HYBB', 'BB', 'HY', 3.5], ['BAMLH0A2HYB', 'B', 'HY', 3.0], ['BAMLH0A3HYC', 'CCC & lower', 'HY', 2.8], ['BAMLH0A0HYM2', 'US HY (all)', 'HY', 3.2],
    ['BAMLEMCBPIOAS', 'EM corporates', 'EM', 4.5], ['BAMLHE00EHYIOAS', 'Euro high yield', 'EUR', 3.0]];
  const TABS = [['ov', 'Overview'], ['sov', 'Sovereigns'], ['cr', 'Credit'], ['inf', 'Inflation & real'], ['lab', 'Trade lab'], ['fed', 'Fed odds'], ['basis', 'Futures basis'], ['mod', 'Models & odds'], ['alr', 'Alerts'], ['res', 'Research & tools']];

  const fbNames = l => { const n = []; const has = re => (l || []).some(x => re.test(x));
    if (has(/Treasury/)) n.push('the US Treasury'); if (has(/New York Fed/)) n.push('the New York Fed'); if (has(/^ECB$/)) n.push('the ECB'); if (has(/^OECD$/)) n.push('the OECD'); if (has(/Federal Reserve Board/)) n.push('the Fed Board'); if (has(/Bank of England/)) n.push('the Bank of England'); if (has(/Japan MOF/)) n.push("Japan's MOF");
    return n.length > 1 ? n.slice(0, -1).join(', ') + ' and ' + n[n.length - 1] : n[0] || 'other sources'; };
  APP.register('BMKT', {
    title: 'Bond Market Monitor · sovereigns, credit, inflation, direction', global: true,
    async render(root) {
      this.tab = U.store.get('bmktTab', this.tab || 'ov'); if (!TABS.some(t => t[0] === this.tab)) this.tab = 'ov';
      root.innerHTML = `<div class="toolbar"><div class="seg" id="bmTabs">${TABS.map(([k, l]) => `<button data-t="${k}" class="${this.tab === k ? 'on' : ''}">${l}</button>`).join('')}</div>
        <span class="muted small" id="bmSrc">Loading bond-market data (FRED, US Treasury)…</span></div><div id="bmBody"><div class="empty">Loading…</div></div>`;
      $('#bmTabs').addEventListener('click', e => { const b = e.target.closest('[data-t]'); if (!b) return; this.tab = b.dataset.t; U.store.set('bmktTab', this.tab); $$('#bmTabs button').forEach(x => x.classList.toggle('on', x === b)); this.show(); });
      HUB.track('screen', ['^MOVE', '^TNX', '^IRX', ...ETFS.map(e => e[0])]);
      this.tries = 0; await this.load();
    },
    /** Fetch bonds + curve; while the server is still collecting FRED series, show what arrived and poll again. */
    async load() {
      clearTimeout(this.retryT);
      const [bd, cv] = await Promise.allSettled([HUB.bonds(), HUB.curve()]);
      if (!$('#bmBody')) return;
      const d = bd.status === 'fulfilled' ? bd.value : null;
      this.d = d && (Object.keys(d.series || {}).length || Object.keys(d.sovereigns || {}).length) ? d : null;
      this.cv = cv.status === 'fulfilled' ? cv.value : this.cv || null;
      this.loading = !!(d && d.loading);
      this.err = bd.status === 'rejected' ? bd.reason.message : null;
      this.cvErr = cv.status === 'rejected' ? cv.reason.message : null;
      this.prep();
      const n = d ? Object.keys(d.series || {}).length + Object.keys(d.sovereigns || {}).length : 0;
      $('#bmSrc').textContent = this.loading ? `Collecting FRED series in the background… ${n} received so far; the screen fills in as they arrive.`
        : this.d ? `${this.d.fredDown || (this.d.fallback || []).length && !Object.values(this.d.series).some(x => x.src === 'FRED') ? `FRED is not reachable from this server; using ${fbNames(this.d.fallback)} instead. ICE BofA credit spreads exist only on FRED (Credit tab shows the Gilchrist–Zakrajšek spread, the excess bond premium and an ETF proxy).` : this.d.source + '.'} Updated ${this.d.asOf.slice(0, 16).replace('T', ' ')} UTC${this.d.missing.length ? ` · ${this.d.missing.length} series unavailable` : ''}${this.cv ? '' : ' · Treasury curve unavailable'}`
        : `Bond data unavailable${this.err ? ': ' + this.err.replace(/\.$/, '') : ''}. Treasury curve ${this.cv ? 'loaded' : 'also unavailable'}.`;
      this.show();
      const again = this.loading || !this.d || !this.cv;        // keep trying for whatever is still missing
      if (again && this.tries < 40) { this.tries++; this.retryT = setTimeout(() => this.load(), this.loading ? 6000 : [5, 10, 20, 30][Math.min(this.tries - 1, 3)] * 1000); }
      this.banner();
    },
    /** A strip above the tabs' content when bond data is missing but the screen still has something to show. */
    banner() {
      let el = $('#bmBan'); const body = $('#bmBody'); if (!body) return;
      if (this.d || this.loading || (!this.d && !this.cv)) { if (el) el.remove(); return; }
      if (!el) { el = document.createElement('div'); el.id = 'bmBan'; el.className = 'panel'; body.parentNode.insertBefore(el, body); }
      el.innerHTML = `<div class="row" style="gap:8px;flex-wrap:wrap"><span class="small"><b class="key">Bond series not loaded</b> (${esc((this.err || 'unknown error').replace(/\.$/, ''))}). Showing what the Treasury curve allows; retrying automatically.</span>
        <button class="btn sm ghost" id="bmBanRetry">Retry now</button><button class="btn sm ghost" id="bmBanDiag">Test connections</button></div><div id="bmBanBox"></div>`;
      $('#bmBanRetry').onclick = () => { this.tries = 0; this.load(); };
      $('#bmBanDiag').onclick = () => this.diag($('#bmBanBox'));
    },
    /** Explain a failure: which provider this server cannot reach, and what to do about it. */
    async diag(box) {
      box.innerHTML = '<div class="muted small">Testing this server\'s connections to FRED, US Treasury and Yahoo…</div>';
      let j; try { j = await HUB.diagSources(); } catch (e) { box.innerHTML = `<div class="err small">${esc(e.message)}</div>`; return; }
      box.innerHTML = `<table class="tbl"><thead><tr><th>Source</th><th>Host</th><th class="r">Result</th><th class="r">Time</th><th>Used for</th></tr></thead><tbody>${j.probes.map(p =>
        `<tr><td>${esc(p.source)}</td><td class="muted">${esc(p.host)}</td><td class="r ${p.ok ? 'up' : 'down'}">${p.ok ? 'OK' : esc(p.error || 'HTTP ' + p.status)}</td><td class="r">${p.ms} ms</td><td class="muted small">${esc(p.usedFor)}</td></tr>`).join('')}</tbody></table>
        <p class="small muted">FRED API key set: <b>${j.fredApiKey ? 'yes' : 'no'}</b>. Bond loader: ${j.bondLoader.loading ? 'running' : 'idle'}, ${j.bondLoader.series} series, ${j.bondLoader.sovereigns} sovereigns${j.bondLoader.bySource ? ` (${esc(Object.entries(j.bondLoader.bySource).map(([k, v]) => k + ': ' + v).join(', '))})` : ''}${j.bondLoader.errors.length ? ` · last errors: ${esc(j.bondLoader.errors.join('; '))}` : ''}.</p>
        <p class="small">${esc(j.hint)}</p>`;
    },
    destroy() { clearTimeout(this.retryT); HUB.track('screen', []); },
    onTick() { if (this.tab === 'ov') this.etfTape(); },
    /** Turn raw payload into stats for every series. */
    prep() {
      const S = this.d ? this.d.series : {}, st = {};
      Object.entries(S).forEach(([k, v]) => { st[k] = B.stats(v.data, 10); });
      this.st = st;
      const ff = st.DFEDTARU ? st.DFEDTARU.last : null;
      this.orient = B.orientation({ y10: st.DGS10, y2: st.DGS2, y3m: st.DGS3MO, real10: st.DFII10, be10: st.T10YIE, tp10: st.THREEFYTP10, ff, hy: st.BAMLH0A0HYM2, ig: st.BAMLC0A0CM, ccc: st.BAMLH0A3HYC, bb: st.BAMLH0A1HYBB, t10y3m: st.T10Y3M });
    },
    ser(k) { return this.d && this.d.series[k] ? B.clean(this.d.series[k].data) : []; },
    show() {
      const body = $('#bmBody'); if (!body) return;
      const needsData = !['fed', 'basis', 'alr', 'res'].includes(this.tab);   // these tabs run on Yahoo futures or local settings
      if (!this.d && !this.cv && needsData) {
        body.innerHTML = this.loading || (!this.err && !this.cvErr) ? `<div class="empty">Collecting bond data from FRED… this first load can take up to a minute; the screen refreshes by itself.</div>`
          : `<div class="panel"><div class="empty err">No bond data yet.<br><span class="small">Bond series (FRED): ${esc(this.err || 'none received')}<br>Treasury curve: ${esc(this.cvErr || 'none received')}</span></div>
            <div class="row" style="justify-content:center;gap:8px"><button class="btn" id="bmRetry">Retry now</button><button class="btn" id="bmDiag">Test connections</button><span class="muted small">Retrying automatically every 30 s. Fed odds and futures basis tabs still work (Yahoo).</span></div><div id="bmDiagBox" style="margin-top:8px"></div></div>`;
        const r = $('#bmRetry'), dg = $('#bmDiag');
        if (r) r.onclick = () => { this.tries = 0; body.innerHTML = '<div class="empty">Retrying…</div>'; this.load(); };
        if (dg) { dg.onclick = () => this.diag($('#bmDiagBox')); this.diag($('#bmDiagBox')); }
        return;
      }
      ({ ov: () => this.overview(body), sov: () => this.sovereigns(body), cr: () => this.credit(body), inf: () => this.inflation(body), lab: () => this.lab(body), fed: () => this.fed(body), basis: () => this.basis(body), mod: () => this.models(body), alr: () => this.alerts(body), res: () => this.research(body) })[this.tab]();
    },

    // ------------------------------------------------------------------ OVERVIEW
    overview(body) {
      const st = this.st, g = k => st[k], cvNow = this.cv ? this.cv.now : null, y = t => cvNow ? (cvNow.find(p => p[0] === t) || [])[1] : null;
      const strip = [['2y', g('DGS2'), 'pct'], ['10y', g('DGS10'), 'pct'], ['30y', g('DGS30'), 'pct'], ['2s10s', g('T10Y2Y'), 'bp'], ['3m10y', g('T10Y3M'), 'bp'], ['10y real', g('DFII10'), 'pct'],
        ['10y breakeven', g('T10YIE'), 'pct'], ['Term premium', g('THREEFYTP10'), 'bp'], ['IG OAS', g('BAMLC0A0CM'), 'bp'], ['HY OAS', g('BAMLH0A0HYM2'), 'bp']].map(([l, s, u]) =>
        kv(l, s ? (u === 'bp' ? (s.last * 100).toFixed(0) + 'bp' : pctS(s.last)) + ` <small>${chgBpInv(s.d1m)} 1m</small>` : '—')).join('');
      const O = this.orient, card = (k, title) => { const gr = O.groups[k]; const w = isFinite(gr.score) ? (gr.score + 1) * 50 : 50;
        return `<div class="bmo"><div class="row"><b>${title}</b><span class="badge">${gr.n} factor${gr.n === 1 ? '' : 's'}</span></div><div class="bmo-l ${gr.score > 0.25 ? 'up' : gr.score < -0.25 ? 'down' : 'key'}">${gr.label}</div>
          <div class="bmo-bar"><i style="left:${w.toFixed(1)}%"></i></div><div class="row small muted"><span>${k === 'duration' ? 'short' : k === 'curve' ? 'flatten' : 'de-risk'}</span><span>score ${isFinite(gr.score) ? U.fmtSigned(gr.score, 2) : '—'}${isFinite(gr.agree) ? ` · ${(gr.agree * 100).toFixed(0)}% agree` : ''}</span><span>${k === 'duration' ? 'long' : k === 'curve' ? 'steepen' : 'add risk'}</span></div></div>`; };
      const reg = (lbl, back) => { if (!this.cv || !this.cv[back]) return ''; const at = (arr, t) => (arr.find(p => p[0] === t) || [])[1]; const d2 = y(2) - at(this.cv[back], 2), d10 = y(10) - at(this.cv[back], 10);
        const r = B.curveRegime(d2 * 100, d10 * 100); return r ? `<tr><td>${lbl}</td><td class="r">${chgBpInv(d2 * 100)}</td><td class="r">${chgBpInv(d10 * 100)}</td><td class="r">${bp(r.slopeBp)}</td><td class="wrap"><b>${r.name}</b><div class="small muted">${esc(r.read)}</div></td></tr>` : ''; };
      const iw = B.inversionWatch(this.ser('T10Y3M').length ? this.d.series.T10Y3M.data : (this.cv ? this.cv.spreads.T10Y3M : []));
      body.innerHTML = `<div class="kvgrid c5 strip">${strip}</div>
        ${panel('Orientation: which way the evidence leans', `<div class="grid g3">${card('duration', 'Duration')}${card('curve', 'Curve')}${card('credit', 'Credit')}</div>
          <div class="tblwrap mt"><table class="tbl"><thead><tr><th>Group</th><th>Factor</th><th class="r">Now</th><th class="r">Score</th><th>Reading</th><th>Evidence</th></tr></thead><tbody>${O.factors.map(f => `<tr><td class="muted">${f.group}</td><td>${esc(f.name)}</td><td class="r mono">${esc(f.raw)}</td><td class="r ${U.cls(f.score)}">${U.fmtSigned(f.score, 2)}</td><td class="wrap small">${esc(f.why)}</td><td class="wrap small muted">${esc(f.ref)}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">No factor data yet.</td></tr>'}</tbody></table></div>
          <p class="hint">Each factor is scaled to −1…+1 and averaged with equal weights. These are tilts that historically paid on average over many years, with long losing stretches; they are not forecasts and not investment advice.</p>`)}
        <div class="grid g2">${panel('Curve regime: how the 2y and 10y moved', `<div class="tblwrap"><table class="tbl"><thead><tr><th>Over</th><th class="r">2y</th><th class="r">10y</th><th class="r">2s10s</th><th>Regime</th></tr></thead><tbody>${reg('1 week', 'w1')}${reg('1 month', 'm1')}${reg('1 year', 'y1')}</tbody></table></div>`)}
          ${panel('Recession watch: 10y − 3m Treasury spread', `<div class="cv"><canvas id="bmInv"></canvas></div>${iw ? `<p class="note small"><b>${esc(iw.phase)}</b> · now ${bp(iw.last * 100)} · deepest ${bp(iw.deepest * 100)}. ${esc(iw.read)}</p>` : ''}`)}</div>
        <div class="grid g2">${panel('Treasury curve today vs 1 month and 1 year ago', '<div class="cv"><canvas id="bmCv"></canvas></div>')}
          ${panel('Credit spreads: investment grade and high yield', '<div class="cv"><canvas id="bmSp"></canvas></div>')}</div>
        ${panel('Bond ETF tape', '<div id="bmEtf"><div class="empty small">Loading ETF history…</div></div><p class="hint">Durations are approximate and only for orientation; check the issuer\'s page. MOVE = ICE BofA Treasury implied-volatility index (the bond market\'s VIX).</p>')}`;
      const col = CK.colors();
      const inv = this.ser('T10Y3M').length ? this.ser('T10Y3M') : (this.cv ? B.clean(this.cv.spreads.T10Y3M) : []);
      CK.xy($('#bmInv'), { series: [{ name: '10y − 3m (%)', data: inv, color: col.accent, fill: true }], hlines: [{ y: 0, label: 'inversion line', color: col.down }], xFmt: ym, yFmt: v => v.toFixed(1) });
      if (this.cv) { const pts = a => a.map(p => [p[0], p[1] * 100]); CK.xy($('#bmCv'), { series: [{ name: 'Today', data: pts(this.cv.now), color: col.accent, width: 2.2, points: true }, { name: '1M ago', data: pts(this.cv.m1), color: col.muted, dash: [4, 3] }, { name: '1Y ago', data: pts(this.cv.y1), color: col.key, dash: [2, 2] }], xFmt: v => v + 'y', yFmt: v => v.toFixed(2) + '%' }); }
      CK.xy($('#bmSp'), { series: [{ name: 'IG OAS (%)', data: this.ser('BAMLC0A0CM'), color: col.accent }, { name: 'HY OAS (%)', data: this.ser('BAMLH0A0HYM2'), color: col.down }], xFmt: ym, yFmt: v => v.toFixed(1) });
      this.loadEtfs();
    },
    async loadEtfs() {
      if (!this.etfHist) {
        this.etfHist = {};
        await Promise.all(ETFS.map(async ([s]) => { try { this.etfHist[s] = await HUB.history(s, '1D'); } catch (e) { this.etfHist[s] = null; } }));
      }
      this.etfTape();
    },
    etfTape() {
      const box = $('#bmEtf'); if (!box || !this.etfHist) return;
      const ret = (bars, days) => { if (!bars || bars.length < 2) return null; const L = U.last(bars), p = B.asOf(bars.map(b => [b.t, b.c]), L.t - days * 864e5); return p ? L.c / p[1] - 1 : null; };
      const ytd = bars => { if (!bars || !bars.length) return null; const L = U.last(bars), y0 = Date.UTC(new Date(L.t).getUTCFullYear(), 0, 1), p = [...bars].reverse().find(b => b.t < y0); return p ? L.c / p.c - 1 : null; };
      const mv = HUB.quote('^MOVE');
      box.innerHTML = `${mv ? `<div class="row small mb"><span class="muted">MOVE index</span> <b class="mono">${U.fmt(mv.last, 1)}</b> <span class="${U.cls(mv.chgPct || 0)}">${U.fmtPct(mv.chgPct || 0, 2)}</span> <span class="muted">${mv.last > 120 ? '· stressed bond volatility' : mv.last < 80 ? '· calm bond market' : '· normal range'}</span></div>` : ''}
        <div class="tblwrap"><table class="tbl"><thead><tr><th>ETF</th><th>Exposure</th><th class="r">Dur.≈</th><th class="r">Last</th><th class="r">1D</th><th class="r">1M</th><th class="r">YTD</th><th class="r">1Y</th><th class="r">1Y ÷ dur.</th></tr></thead><tbody>${ETFS.map(([s, n, dur]) => {
          const h = this.etfHist[s], q = HUB.quote(s), last = q ? q.last : h && h.length ? U.last(h).c : null, r1y = ret(h, 365), c = (x) => `<td class="r ${U.cls(x)}">${x == null ? '—' : U.fmtPct(x, 2)}</td>`;
          return `<tr><td class="clk" data-sym="${s}"><b>${s}</b></td><td class="small">${esc(n)}</td><td class="r muted">${dur}</td><td class="r">${last == null ? '—' : U.fmt(last, 2)}</td>${c(q && q.chgPct != null ? q.chgPct : ret(h, 1))}${c(ret(h, 30))}${c(ytd(h))}${c(r1y)}<td class="r small muted">${r1y == null || dur < 0.5 ? '—' : U.fmtPct(r1y / dur, 2)}</td></tr>`; }).join('')}</tbody></table></div>`;
      box.querySelectorAll('[data-sym]').forEach(el => el.addEventListener('click', () => APP.open('DES', el.dataset.sym)));
    },

    // ------------------------------------------------------------------ SOVEREIGNS
    sovereigns(body) {
      const sov = this.d ? this.d.sovereigns : {};
      if (!Object.keys(sov).length) { body.innerHTML = `<div class="empty">Monthly sovereign yields are unavailable: FRED, the ECB and the OECD did not answer${this.loading ? ' yet (still loading)' : ''}. Use <b>Test connections</b> on the Overview tab to see which ones this server can reach.</div>${this.dailyHtml()}`; this.dailyDraw(); return; }
      const rows = B.sovereigns(sov, 'US'), region = this.sovReg || 'All', shown = rows.filter(r => region === 'All' || r.region === region);
      const regions = ['All', ...new Set(rows.map(r => r.region))];
      const de = rows.find(r => r.code === 'DE'), us = rows.find(r => r.code === 'US'), jp = rows.find(r => r.code === 'JP');
      body.innerHTML = `<div class="kvgrid c5 strip">${[us, de, rows.find(r => r.code === 'GB'), jp, rows.find(r => r.code === 'IT')].filter(Boolean).map(r => kv(`${r.name} 10y`, pctS(r.last) + ` <small>${chgBpInv(r.d1y)} 1y</small>`)).join('')}${de && us ? kv('UST − Bund', bp((us.last - de.last) * 100)) : ''}</div>
        <div class="grid g2">${panel('10-year government bond yields', `<div class="seg mb" id="bmReg">${regions.map(r => `<button data-r="${r}" class="${r === region ? 'on' : ''}">${r}</button>`).join('')}</div>
          <div class="tblwrap"><table class="tbl"><thead><tr><th>Country</th><th class="r">10y</th><th class="r">1m</th><th class="r">1y</th><th class="r">vs UST</th><th class="r">vs Bund</th><th class="r">10y pct</th><th>3 years</th><th class="r">As of</th></tr></thead><tbody>${shown.map((r, i) => `<tr><td>${esc(r.name)}</td><td class="r"><b>${pctS(r.last)}</b></td><td class="r">${chgBpInv(r.d1m)}</td><td class="r">${chgBpInv(r.d1y)}</td><td class="r">${bp(r.spreadBp)}</td><td class="r">${r.code === 'DE' ? '—' : bp(r.vsBundBp)}</td><td class="r">${pctTag(r.pct)}</td><td class="sp"><canvas class="spk" data-i="${i}"></canvas></td><td class="r small muted">${ym(Date.parse(r.date))}</td></tr>`).join('')}</tbody></table></div>`)}
          <div class="stack">${panel('Yield ranking', '<div class="cv"><canvas id="bmSovBar"></canvas></div>')}${panel('Euro-area spreads over German Bunds', '<div class="cv"><canvas id="bmEur"></canvas></div><p class="hint">Periphery spreads are the euro area\'s stress gauge: they widened sharply in 2011–12 and 2020 and compress when the ECB backstops (TPI, OMT, PEPP).</p>')}</div></div>
        ${this.dailyHtml()}
        ${panel('Reading the sovereign map', `<div class="interp small"><p><b>Level.</b> A 10-year yield ≈ expected average policy rate over 10 years + a term premium. High-yield sovereigns (EM, high-inflation economies) pay for inflation and currency risk; very low yields (Japan, Switzerland) reflect low inflation and, in Japan's case, decades of central-bank yield control.</p>
          <p><b>Spreads vs Bund / UST.</b> Inside the euro area, the spread to Germany is mostly credit and redenomination risk because the currency is shared. Across currencies, a spread mixes credit risk with expected inflation and currency moves: compare on a currency-hedged basis before calling a bond "cheap".</p>
          <p><b>Direction.</b> The 1-year change column shows whether the global rates cycle is synchronized. When most countries move the same way, global factors (US yields, oil, risk appetite) dominate; dispersion means local central banks are diverging, which is where relative-value trades live.</p>
          <p class="muted">Monthly table: OECD long-term interest rates (monthly averages of 10-year benchmark yields) via FRED; when FRED is unreachable, the ECB's long-term "convergence" rates for EU members, the OECD's own API for the rest and the Treasury 10y for the US (${esc([...new Set(Object.values(sov).map(x => x.src || 'FRED'))].join(', '))} on this load). They arrive with a lag of about one month; the daily panel above fills the gap.</p></div>`)}`;
      $('#bmReg').addEventListener('click', e => { const b = e.target.closest('[data-r]'); if (!b) return; this.sovReg = b.dataset.r; this.sovereigns(body); });
      body.querySelectorAll('canvas.spk').forEach(c => CK.spark(c, shown[+c.dataset.i].spark, U.last(shown[+c.dataset.i].spark) <= shown[+c.dataset.i].spark[0]));
      const col = CK.colors();
      CK.bars($('#bmSovBar'), { labels: shown.map(r => r.code), values: shown.map(r => r.last), fmt: v => v.toFixed(2) + '%', colors: shown.map(r => r.code === 'US' ? col.accent : r.code === 'DE' ? col.key : col.muted) });
      const deS = sov.DE ? B.clean(sov.DE.series) : [], spr = c => sov[c] ? B.clean(sov[c].series).map(([t, v]) => { const d = B.asOf(deS, t); return d ? [t, (v - d[1]) * 100] : null; }).filter(Boolean) : null;
      this.dailyDraw();
      CK.xy($('#bmEur'), { series: [['IT', 'Italy'], ['ES', 'Spain'], ['FR', 'France'], ['PT', 'Portugal'], ['GR', 'Greece']].map(([c, n], i) => ({ name: n, data: spr(c), color: col.series[i] })).filter(s => s.data), xFmt: ym, yFmt: v => v.toFixed(0) + 'bp' });
    },

    // ------------------------------------------------------------------ DAILY BENCHMARKS (non-FRED)
    /** Daily 10-year benchmarks straight from the issuers' statisticians: US Treasury, ECB curves, Bank of England, Japan MOF. */
    dailyHtml() {
      const st = this.st || {}, src = k => this.d && this.d.series[k] ? this.d.series[k].src : '';
      const R = [['DGS10', 'US 10y Treasury'], ['EA10AAA', 'Euro area 10y, AAA curve (≈ Bund)'], ['EA10ALL', 'Euro area 10y, all issuers'], ['GB10', 'UK 10y gilt (zero-coupon)'], ['GB5', 'UK 5y gilt (zero-coupon)'],
        ['JP2', 'Japan 2y JGB'], ['JP10', 'Japan 10y JGB'], ['JP30', 'Japan 30y JGB']].filter(([k]) => st[k]);
      if (R.length < 2) return '';
      const sp = (a, b) => st[a] && st[b] ? bp((st[a].last - st[b].last) * 100) : '—';
      return panel('Daily benchmark yields (no one-month lag)', `<div class="kvgrid c5 strip">${kv('UST − euro AAA', sp('DGS10', 'EA10AAA'))}${kv('Gilt − UST', sp('GB10', 'DGS10'))}${kv('UST − JGB', sp('DGS10', 'JP10'))}${kv('JGB 30y − 2y', sp('JP30', 'JP2'))}${kv('Euro all − AAA', st.EA10SPR ? bp(st.EA10SPR.last * 100) : '—')}</div>
        <div class="grid g2"><div class="tblwrap"><table class="tbl"><thead><tr><th>Benchmark</th><th class="r">Yield</th><th class="r">1w</th><th class="r">1m</th><th class="r">1y</th><th class="r">Pct</th><th class="r">Date</th><th>Source</th></tr></thead><tbody>${R.map(([k, n]) =>
          `<tr><td>${esc(n)}</td><td class="r"><b>${pctS(st[k].last)}</b></td><td class="r">${chgBpInv(st[k].d1w)}</td><td class="r">${chgBpInv(st[k].d1m)}</td><td class="r">${chgBpInv(st[k].d1y)}</td><td class="r">${pctTag(st[k].pct)}</td><td class="r small muted">${esc(st[k].date)}</td><td class="small muted">${esc(src(k))}</td></tr>`).join('')}</tbody></table></div>
        <div class="cv"><canvas id="bmDaily"></canvas></div></div>
        <p class="hint">The ECB AAA curve is fitted to AAA-rated euro government bonds, so it tracks Bunds closely; "all issuers" adds Italy, Spain, France and the rest, and the gap between them is a daily euro sovereign-credit gauge. BoE yields are fitted zero-coupon rates, not a single bond's yield. JGB yields: Japan Ministry of Finance benchmark rates. Percentiles use the last 5 years.</p>`);
    },
    dailyDraw() {
      const c = $('#bmDaily'); if (!c) return;
      const col = CK.colors(), ks = [['DGS10', 'US'], ['EA10AAA', 'Euro AAA'], ['GB10', 'UK'], ['JP10', 'Japan']], cut = Date.now() - 3 * 365.25 * 864e5;
      CK.xy(c, { series: ks.map(([k, n], i) => ({ name: n + ' 10y', data: this.ser(k).filter(p => p[0] >= cut), color: col.series[i] })).filter(x => x.data.length), xFmt: ym, yFmt: v => v.toFixed(1) + '%' });
    },

    // ------------------------------------------------------------------ PUBLIC CREDIT GAUGES (non-FRED)
    /** Gilchrist–Zakrajšek spread, excess bond premium, its recession probability, and the euro sovereign all − AAA gap. */
    pubCreditHtml() {
      const st = this.st || {}, gz = st.GZSPREAD, ebp = st.EBP, pr = st.EBPPROB, ea = st.EA10SPR;
      if (!gz && !ebp && !ea) return '';
      const tone = ebp ? (ebp.last > 0.5 ? 'elevated: bond investors are demanding more than default risk justifies, which has preceded slowdowns' : ebp.last < -0.25 ? 'negative: risk appetite is strong and credit is priced richly' : 'near normal') : '';
      return panel('Credit spreads from public sources (Federal Reserve Board, ECB)', `<div class="kvgrid c5 strip">${kv('GZ spread', gz ? (gz.last * 100).toFixed(0) + 'bp <small>' + chgBpInv(gz.d1y) + ' 1y</small>' : '—')}${kv('Excess bond premium', ebp ? (ebp.last * 100).toFixed(0) + 'bp <small>' + chgBpInv(ebp.d1y) + ' 1y</small>' : '—')}${kv('Default-risk part (GZ − EBP)', gz && ebp ? ((gz.last - ebp.last) * 100).toFixed(0) + 'bp' : '—')}${kv('Recession prob. (12m)', pr ? pr.last.toFixed(0) + '%' : '—')}${kv('Euro govt all − AAA', ea ? (ea.last * 100).toFixed(0) + 'bp' : '—')}</div>
        <div class="grid g2"><div><div class="cv"><canvas id="bmGz"></canvas></div><p class="hint">${gz ? `As of ${esc(gz.date)} (monthly, about a month behind). ` : ''}The GZ spread averages the spreads of individual US corporate bonds over synthetic Treasuries with the same cash flows. Gilchrist &amp; Zakrajšek (2012) split it into expected default risk and the excess bond premium (EBP), which is ${tone || 'the part not explained by default risk'}. The recession probability is their model's 12-month-ahead estimate from the EBP.</p></div>
        <div><div class="cv"><canvas id="bmEaSpr"></canvas></div><p class="hint">Euro area 10y government yield fitted on all issuers minus the AAA-only curve (ECB, daily): it widens when Italian, Spanish and French bonds sell off against Germany and the Netherlands.</p></div></div>`);
    },
    pubCreditDraw() {
      const col = CK.colors(), a = $('#bmGz'), b = $('#bmEaSpr');
      if (a) CK.xy(a, { series: [{ name: 'GZ spread (%)', data: this.ser('GZSPREAD'), color: col.accent }, { name: 'Excess bond premium (%)', data: this.ser('EBP'), color: col.down, fill: true }].filter(x => x.data.length), hlines: [{ y: 0, color: col.dim }], xFmt: ym, yFmt: v => v.toFixed(1) });
      if (b) CK.xy(b, { series: [{ name: 'Euro all − AAA 10y (bp)', data: this.ser('EA10SPR').map(p => [p[0], p[1] * 100]), color: col.key, fill: true }].filter(x => x.data.length), xFmt: ym, yFmt: v => v.toFixed(0) });
    },

    // ------------------------------------------------------------------ CREDIT
    /** No ICE BofA spreads: read credit from bond ETFs instead (credit ETF vs duration-matched Treasury ETF). */
    async creditProxy(body) {
      const all = this.d && this.d.errors ? this.d.errors : [], ice = all.filter(e => /BAML/.test(e)), errs = ice.length ? ice : all.filter(e => /batch/.test(e)).slice(0, 1);
      const why = this.d && this.d.fredDown ? 'This server cannot reach FRED, and the ICE BofA option-adjusted spreads are only published there. Setting FRED_API_KEY may help if only fred.stlouisfed.org is blocked (the API uses api.stlouisfed.org).'
        : this.loading ? 'FRED is still sending series; ICE BofA spreads may arrive in a moment (the screen refreshes by itself).'
        : `FRED did not return the ICE BofA option-adjusted spreads${errs.length ? ` (${esc(errs.slice(0, 2).join('; '))})` : ''}. Since April 2026 FRED publishes only the last 3 years of ICE data, under ICE's license; the server now asks for exactly that window and retries on each refresh.`;
      body.innerHTML = `<div class="panel"><div class="small"><b class="key">Credit spreads unavailable.</b> ${why} <button class="btn sm ghost" id="bmCrDiag">Test connections</button></div><div id="bmCrDiagBox"></div></div>
        ${this.pubCreditHtml()}
        ${panel('Credit proxy from bond ETFs (Yahoo): credit ETF minus duration-matched Treasury ETF', '<div id="bmCrPx"><div class="empty small">Loading ETF history…</div></div>')}`;
      $('#bmCrDiag').onclick = () => this.diag($('#bmCrDiagBox'));
      this.pubCreditDraw();
      const PAIRS = [['HYG', 'IEI', 'High yield vs 3–7y Treasuries'], ['JNK', 'IEI', 'High yield (SPDR) vs 3–7y Treasuries'], ['LQD', 'IEF', 'IG corporates vs 7–10y Treasuries'], ['VCSH', 'SHY', 'Short IG vs 1–3y Treasuries'], ['EMB', 'IEF', 'EM sovereigns (USD) vs 7–10y Treasuries']];
      const syms = [...new Set(PAIRS.flat().filter(x => /^[A-Z]+$/.test(x) && x.length <= 4))];
      const got = await Promise.allSettled(syms.map(x => HUB.history(x, '1D'))), H = {};
      syms.forEach((x, i) => { if (got[i].status === 'fulfilled' && got[i].value.length > 300) H[x] = got[i].value; });
      const box = $('#bmCrPx'); if (!box) return;
      const rel = (a, b) => { const m = new Map(H[b].map(x => [new Date(x.t).toISOString().slice(0, 10), x.c])); const out = [];
        H[a].forEach(x => { const d = new Date(x.t).toISOString().slice(0, 10), c = m.get(d); if (c) out.push([x.t, x.c / c]); }); const b0 = out.length ? out[0][1] : 1; return out.map(p => [p[0], p[1] / b0 * 100]); };
      const ret = (r, n) => r.length > n ? r[r.length - 1][1] / r[r.length - 1 - n][1] - 1 : NaN;
      const rows = PAIRS.filter(([a, b]) => H[a] && H[b]).map(([a, b, n]) => { const r = rel(a, b), n63 = [];
        for (let i = 63; i < r.length; i++) n63.push(r[i][1] / r[i - 63][1] - 1);
        const r3 = ret(r, 63); return { a, b, n, r, r1: ret(r, 21), r3, r12: ret(r, 252), pct: B.pctRank(n63, r3) }; });
      if (!rows.length) { box.innerHTML = '<div class="empty small">ETF history is unavailable too (Yahoo did not answer).</div>'; return; }
      const f = v => isFinite(v) ? `<span class="${v >= 0 ? 'up' : 'down'}">${U.fmtSigned(v * 100, 2)}%</span>` : '—';
      box.innerHTML = `<div class="tblwrap"><table class="tbl"><thead><tr><th>Pair</th><th></th><th class="r">1m</th><th class="r">3m</th><th class="r">1y</th><th class="r">3m vs 5y history</th></tr></thead><tbody>${rows.map(r =>
        `<tr><td><b>${r.a} − ${r.b}</b></td><td class="muted small">${esc(r.n)}</td><td class="r">${f(r.r1)}</td><td class="r">${f(r.r3)}</td><td class="r">${f(r.r12)}</td><td class="r">${pctTag(r.pct)}</td></tr>`).join('')}</tbody></table></div>
        <div class="cv"><canvas id="bmCrCh"></canvas></div>
        <p class="hint">Relative total return of the credit ETF over a Treasury ETF of similar duration: rising = credit outperforming = spreads tightening; falling = spreads widening. A low 3m percentile means an unusually sharp widening by the last 5 years' standard. ETF prices include rate moves the duration match does not fully remove, and they ignore distributions on ex-dividend days, so read the direction, not the exact level. This is not an option-adjusted spread.</p>`;
      const col = CK.colors(), cs = [col.down, col.key, col.accent, col.muted, col.up];
      CK.xy($('#bmCrCh'), { series: rows.map((r, i) => ({ name: `${r.a}/${r.b} (start = 100)`, data: r.r, color: cs[i % cs.length] })), xFmt: ym, yFmt: v => v.toFixed(0) });
    },
    credit(body) {
      const st = this.st, rows = CREDIT.map(([k, n, grp, dur]) => st[k] ? { k, grp, dur, ...st[k], n, be: B.creditBreakeven(st[k].last, dur) } : null).filter(Boolean);
      if (!rows.length) return this.creditProxy(body);
      const ccc = st.BAMLH0A3HYC, bb = st.BAMLH0A1HYBB, bbb = st.BAMLC0A4CBBB, hy = st.BAMLH0A0HYM2, ig = st.BAMLC0A0CM;
      body.innerHTML = `<div class="kvgrid c5 strip">${kv('IG OAS', ig ? (ig.last * 100).toFixed(0) + 'bp' : '—')}${kv('HY OAS', hy ? (hy.last * 100).toFixed(0) + 'bp' : '—')}${kv('HY − IG', hy && ig ? ((hy.last - ig.last) * 100).toFixed(0) + 'bp' : '—')}${kv('BB − BBB (crossover)', bb && bbb ? ((bb.last - bbb.last) * 100).toFixed(0) + 'bp' : '—')}${kv('CCC ÷ BB', ccc && bb ? (ccc.last / bb.last).toFixed(2) + '×' : '—')}
        ${kv('IG yield', st.BAMLC0A0CMEY ? pctS(st.BAMLC0A0CMEY.last) : '—')}${kv('HY yield', st.BAMLH0A0HYM2EY ? pctS(st.BAMLH0A0HYM2EY.last) : '—')}${kv('HY spread share of yield', hy && st.BAMLH0A0HYM2EY ? U.fmtPct(hy.last / st.BAMLH0A0HYM2EY.last, 0, false) : '—')}${kv('EM corp OAS', st.BAMLEMCBPIOAS ? (st.BAMLEMCBPIOAS.last * 100).toFixed(0) + 'bp' : '—')}${kv('Euro HY OAS', st.BAMLHE00EHYIOAS ? (st.BAMLHE00EHYIOAS.last * 100).toFixed(0) + 'bp' : '—')}</div>
        ${panel('Spread ladder by rating (option-adjusted spread over Treasuries)', `<div class="tblwrap"><table class="tbl"><thead><tr><th>Index</th><th></th><th class="r">OAS</th><th class="r">1w</th><th class="r">1m</th><th class="r">3m</th><th class="r">1y</th><th class="r">Range (history)</th><th class="r">Percentile</th><th class="r">z</th><th class="r">Dur.≈</th><th class="r">1y breakeven widening</th></tr></thead><tbody>${rows.map(r => `<tr><td><b>${esc(r.n)}</b></td><td class="muted small">${r.grp}</td><td class="r"><b>${(r.last * 100).toFixed(0)}bp</b></td><td class="r">${chgBpInv(r.d1w)}</td><td class="r">${chgBpInv(r.d1m)}</td><td class="r">${chgBpInv(r.d3m)}</td><td class="r">${chgBpInv(r.d1y)}</td><td class="r small muted">${(r.min * 100).toFixed(0)}–${(r.max * 100).toFixed(0)}bp</td><td class="r">${pctTag(r.pct)}</td><td class="r">${isFinite(r.z) ? U.fmtSigned(r.z, 1) : '—'}</td><td class="r muted">${r.dur}</td><td class="r">${isFinite(r.be) ? r.be.toFixed(0) + 'bp' : '—'}</td></tr>`).join('')}</tbody></table></div>
          <p class="hint">Percentile and z-score are measured over the history FRED serves for each index (from ${esc(rows[0].from)}; ICE limits how far back FRED publishes). Breakeven widening = spread ÷ duration: how far the spread can widen over a year before the extra yield over Treasuries is lost. Durations are approximate index figures.</p>`)}
        ${this.pubCreditHtml()}
        <div class="grid g2">${panel('High yield by rating', '<div class="cv"><canvas id="bmHy"></canvas></div>')}${panel('Investment grade by rating', '<div class="cv"><canvas id="bmIg"></canvas></div>')}</div>
        ${panel('How credit investors read this', `<div class="interp small"><p><b>Spread = expected default loss + a risk premium.</b> Historically, realized default losses explain only part of corporate spreads, especially for investment grade (the "credit spread puzzle"): much of the spread pays for liquidity, tail risk and the tendency of defaults to cluster in recessions.</p>
          <p><b>Tight vs wide.</b> Low spread percentiles leave little cushion: the breakeven column shows how small a widening wipes out a year of carry. Wide spreads have historically been followed by better excess returns, but they widen most exactly when the economy turns, so the entry point matters.</p>
          <p><b>Quality signals.</b> A rising CCC ÷ BB ratio means investors are separating weak from solid borrowers (decompression), often ahead of default waves. The BB − BBB "crossover" gap prices the cliff at the investment-grade line: fallen angels are often sold by forced sellers and have tended to recover afterwards.</p>
          <p><b>Leading indicator.</b> Gilchrist &amp; Zakrajšek (2012) split spreads into expected default and an "excess bond premium"; a rising premium has predicted slower growth and lower equity returns.</p></div>`)}`;
      const col = CK.colors(), mk = ks => ks.map(([k, n], i) => ({ name: n, data: this.ser(k), color: col.series[i] })).filter(s => s.data.length);
      CK.xy($('#bmHy'), { series: mk([['BAMLH0A1HYBB', 'BB'], ['BAMLH0A2HYB', 'B'], ['BAMLH0A3HYC', 'CCC']]), xFmt: ym, yFmt: v => v.toFixed(1) + '%' });
      this.pubCreditDraw();
      CK.xy($('#bmIg'), { series: mk([['BAMLC0A1CAAA', 'AAA'], ['BAMLC0A2CAA', 'AA'], ['BAMLC0A3CA', 'A'], ['BAMLC0A4CBBB', 'BBB']]), xFmt: ym, yFmt: v => v.toFixed(2) + '%' });
    },

    // ------------------------------------------------------------------ INFLATION & REAL YIELDS
    inflation(body) {
      const st = this.st, row = (k, l) => st[k] ? `<tr><td>${l}</td><td class="r"><b>${pctS(st[k].last)}</b></td><td class="r">${chgBp(st[k].d1m)}</td><td class="r">${chgBp(st[k].d3m)}</td><td class="r">${chgBp(st[k].d1y)}</td><td class="r">${pctTag(st[k].pct)}</td><td class="r small muted">${st[k].date}</td></tr>` : '';
      const n10 = st.DGS10, r10 = st.DFII10, b10 = st.T10YIE, tp = st.THREEFYTP10;
      body.innerHTML = `<div class="kvgrid c5 strip">${kv('10y nominal', n10 ? pctS(n10.last) : '—')}${kv('= 10y real (TIPS)', r10 ? pctS(r10.last) : '—')}${kv('+ 10y breakeven', b10 ? pctS(b10.last) : '—')}${kv('5y5y forward inflation', st.T5YIFR ? pctS(st.T5YIFR.last) : '—')}${kv('10y term premium', tp ? (tp.last * 100).toFixed(0) + 'bp' : '—')}</div>
        <div class="grid g2">${panel('Real yields and breakevens', `<div class="tblwrap"><table class="tbl"><thead><tr><th>Series</th><th class="r">Now</th><th class="r">1m</th><th class="r">3m</th><th class="r">1y</th><th class="r">10y pct</th><th class="r">Date</th></tr></thead><tbody>${row('DFII5', '5y real yield (TIPS)')}${row('DFII10', '10y real yield (TIPS)')}${row('T5YIE', '5y breakeven inflation')}${row('T10YIE', '10y breakeven inflation')}${row('T5YIFR', '5y5y forward inflation')}${row('THREEFYTP10', '10y term premium (Kim–Wright)')}</tbody></table></div>
            <p class="note small mt">${b10 && st.T5YIFR ? `Long-run inflation expectations (5y5y) at ${pctS(st.T5YIFR.last)} are ${Math.abs(st.T5YIFR.last - 2.3) < 0.35 ? 'anchored near the Fed\'s 2% PCE target (CPI-based breakevens usually run ~0.2–0.4pt above PCE)' : st.T5YIFR.last > 2.65 ? 'above the range consistent with the 2% target: a de-anchoring warning' : 'below the usual range: markets doubt inflation will reach target'}.` : ''} ${r10 ? `A ${pctS(r10.last)} real yield is ${r10.last > 2 ? 'high by post-2008 standards: TIPS lock in a real return well above the 2010s average' : r10.last < 0.5 ? 'low: real returns on safe bonds are thin' : 'moderate'}.` : ''}</p>`)}
          ${panel('10y nominal = real + breakeven', '<div class="cv"><canvas id="bmDec"></canvas></div>')}</div>
        <div class="grid g2">${panel('Breakeven inflation', '<div class="cv"><canvas id="bmBe"></canvas></div>')}${panel('10-year term premium (Kim–Wright)', '<div class="cv"><canvas id="bmTp"></canvas></div><p class="hint">The extra yield for locking money up for 10 years instead of rolling bills. It was negative for much of the late 2010s (QE, low inflation risk) and turns up when inflation uncertainty and bond supply rise.</p>')}</div>
        ${panel('Using this', `<div class="interp small"><p><b>TIPS vs nominals.</b> If you expect inflation above the breakeven, TIPS beat nominal Treasuries of the same maturity; below it, nominals win. Breakevens also carry a liquidity discount and an inflation risk premium, so they are a noisy forecast.</p>
          <p><b>Real yields drive valuations.</b> Long-duration assets (growth stocks, gold, long bonds) are most sensitive to the real yield. Sharp real-yield rises (2013 taper tantrum, 2022) hit all of them at once.</p>
          <p><b>Why yields move.</b> Decompose a 10y move into breakeven (inflation news) and real yield (growth / policy / term premium). A sell-off led by real yields and the term premium is a "bear steepener" story about supply and uncertainty; one led by breakevens is about inflation.</p></div>`)}`;
      const col = CK.colors();
      CK.xy($('#bmDec'), { series: [{ name: '10y nominal', data: this.ser('DGS10'), color: col.accent, width: 2 }, { name: '10y real', data: this.ser('DFII10'), color: col.key }, { name: '10y breakeven', data: this.ser('T10YIE'), color: col.down }], hlines: [{ y: 0, color: col.dim }], xFmt: ym, yFmt: v => v.toFixed(1) + '%' });
      CK.xy($('#bmBe'), { series: [{ name: '5y', data: this.ser('T5YIE'), color: col.accent }, { name: '10y', data: this.ser('T10YIE'), color: col.key }, { name: '5y5y fwd', data: this.ser('T5YIFR'), color: col.down }], hlines: [{ y: 2, label: '2% target (PCE)', color: col.dim }], xFmt: ym, yFmt: v => v.toFixed(1) + '%' });
      CK.xy($('#bmTp'), { series: [{ name: 'Term premium (%)', data: this.ser('THREEFYTP10'), color: col.accent, fill: true }], hlines: [{ y: 0, color: col.dim }], xFmt: ym, yFmt: v => v.toFixed(2) });
    },

    // ------------------------------------------------------------------ TRADE LAB
    lab(body) {
      const L = this.labSt = this.labSt || U.store.get('bmktLab', { h: 0.25, a: 2, b: 10, dv: 10000, kind: 'steepener', lk: 3, pair: 'TLT/SHY' });
      const cv = this.cv ? this.cv.now.filter(p => p[0] >= 0.25) : [], fund = (this.st.SOFR || this.st.DGS3MO || {}).last;
      const funding = fund != null ? fund / 100 : cv.length ? cv[0][1] : 0.04;
      const cr = cv.length ? B.carryRoll(cv, funding, L.h) : [];
      const tenors = cv.map(p => p[0]).filter(t => t >= 1);
      body.innerHTML = `<div class="grid g2">${panel('Carry & roll-down by Treasury tenor', `<div class="row mb"><span class="small muted">Horizon</span><div class="seg" id="bmH">${[[0.25, '3 months'], [0.5, '6 months'], [1, '12 months']].map(([v, l]) => `<button data-h="${v}" class="${L.h === v ? 'on' : ''}">${l}</button>`).join('')}</div><span class="small muted">funded at ${U.fmtPct(funding, 2, false)} (${this.st.SOFR ? 'SOFR' : '3m bill'})</span></div>
            ${cr.length ? `<div class="tblwrap"><table class="tbl"><thead><tr><th class="r">Tenor</th><th class="r">Yield</th><th class="r">Mod. dur</th><th class="r">Carry</th><th class="r">Roll-down</th><th class="r">Total</th><th class="r">Per dur.</th><th class="r">BE rise</th></tr></thead><tbody>${cr.map(r => `<tr><td class="r">${r.t < 1 ? r.t * 12 + 'm' : r.t + 'y'}</td><td class="r">${U.fmtPct(r.y, 2, false)}</td><td class="r muted">${U.fmt(r.D, 2)}</td><td class="r ${U.cls(r.carry)}">${U.fmtPct(r.carry, 2)}</td><td class="r ${U.cls(r.roll)}">${U.fmtPct(r.roll, 2)}</td><td class="r ${U.cls(r.total)}"><b>${U.fmtPct(r.total, 2)}</b></td><td class="r">${U.fmtPct(r.perDur, 3)}</td><td class="r">${bp(r.beBp)}</td></tr>`).join('')}</tbody></table></div>
            <p class="hint">Carry = (yield − funding) × horizon. Roll-down = the price gain from ageing down an unchanged curve. "Per unit of duration" ranks tenors by return per unit of rate risk; desks use it to pick where on the curve to own duration (Koijen, Moskowitz, Pedersen &amp; Vrugt 2018 show carry predicts returns across asset classes, bonds included).</p>` : '<div class="empty small">Needs the Treasury curve.</div>'}`)}
          ${panel('Curve trade & butterfly sizer (DV01-neutral)', `<div class="fields" id="bmCt">
              <div class="field"><label>Short leg</label><select data-k="a">${tenors.map(t => `<option ${L.a === t ? 'selected' : ''} value="${t}">${t}y</option>`).join('')}</select></div>
              <div class="field"><label>Long leg</label><select data-k="b">${tenors.map(t => `<option ${L.b === t ? 'selected' : ''} value="${t}">${t}y</option>`).join('')}</select></div>
              <div class="field"><label>Trade</label><select data-k="kind"><option value="steepener" ${L.kind === 'steepener' ? 'selected' : ''}>Steepener</option><option value="flattener" ${L.kind === 'flattener' ? 'selected' : ''}>Flattener</option></select></div>
              <div class="field"><label>DV01 per leg ($ per bp)</label><input class="num" data-k="dv" type="number" step="1000" min="100" value="${L.dv}"></div></div><div id="bmCtOut" class="mt"></div>`)}</div>
        ${panel('Bot lab: duration-timing backtest (time-series momentum)', `<div class="row mb"><span class="small muted">Pair</span><div class="seg" id="bmPair">${['TLT/SHY', 'IEF/SHY', 'TLT/SGOV', 'LQD/SHY', 'HYG/SHY'].map(p => `<button data-p="${p}" class="${L.pair === p ? 'on' : ''}">${p}</button>`).join('')}</div>
            <span class="small muted">Lookback</span><div class="seg" id="bmLk">${[1, 3, 6, 12].map(m => `<button data-l="${m}" class="${L.lk === m ? 'on' : ''}">${m}m</button>`).join('')}</div></div>
          <div id="bmBt"><div class="empty small">Loading 10 years of weekly prices…</div></div>
          <p class="hint">Rule: at each month-end hold the first fund if its trailing return beats the second's, otherwise hold the second; trade at the next month's prices, 5bp per switch. Total-return effects of distributions depend on the price feed's adjustment. A historical test of a simple rule, not a promise: momentum in bonds has long flat spells and suffers at sharp reversals.</p>`)}`;
      const save = () => U.store.set('bmktLab', L);
      $('#bmH').addEventListener('click', e => { const b = e.target.closest('[data-h]'); if (b) { L.h = +b.dataset.h; save(); this.lab(body); } });
      $('#bmPair').addEventListener('click', e => { const b = e.target.closest('[data-p]'); if (b) { L.pair = b.dataset.p; save(); this.lab(body); } });
      $('#bmLk').addEventListener('click', e => { const b = e.target.closest('[data-l]'); if (b) { L.lk = +b.dataset.l; save(); this.lab(body); } });
      const ctIn = $('#bmCt'); if (ctIn) ctIn.addEventListener('change', e => { const el = e.target.closest('[data-k]'); if (!el) return; L[el.dataset.k] = el.dataset.k === 'kind' ? el.value : +el.value; save(); this.curveTrade(cv); });
      this.curveTrade(cv); this.backtest();
    },
    curveTrade(cv) {
      const box = $('#bmCtOut'); if (!box) return; const L = this.labSt;
      if (!cv.length) { box.innerHTML = '<div class="empty small">Needs the Treasury curve.</div>'; return; }
      const leg = t => { const y = B.interp(cv, t); return { t, y, D: B.parDuration(t, y) }; };
      if (!(L.b > L.a)) { box.innerHTML = '<div class="empty small err">The long leg must be longer than the short leg.</div>'; return; }
      const tr = B.curveTrade(leg(L.a), leg(L.b), L.dv, L.kind), fly = B.butterfly(leg(2), leg(5), leg(10), L.dv);
      const t1 = this.cv && this.cv.m1, slopeThen = t1 ? (B.interp(t1, L.b) - B.interp(t1, L.a)) * 1e4 : null;
      box.innerHTML = `<div class="kvgrid c3">${kv(`${L.a}y notional`, (tr.shortNotional >= 0 ? 'Buy ' : 'Sell ') + '$' + U.fmt(Math.abs(tr.shortNotional) / 1e6, 2) + 'm', 'key')}${kv(`${L.b}y notional`, (tr.longNotional >= 0 ? 'Buy ' : 'Sell ') + '$' + U.fmt(Math.abs(tr.longNotional) / 1e6, 2) + 'm', 'key')}${kv('Hedge ratio', U.fmt(tr.ratio, 2) + '×')}
          ${kv(`${L.a}s${L.b}s spread`, tr.spreadBp.toFixed(0) + 'bp')}${kv('1m change', slopeThen != null ? bp(tr.spreadBp - slopeThen) : '—')}${kv('P&L per bp of spread', '$' + U.fmt(L.dv, 0))}</div>
        <p class="note small mt">${esc(tr.read)}</p>
        <h4 class="mt">2s5s10s butterfly</h4><div class="kvgrid c3">${kv('Fly (2×5y − 2y − 10y)', fly.flyBp.toFixed(0) + 'bp', 'key')}${kv('5y body', '$' + U.fmt(Math.abs(fly.bodyNotional) / 1e6, 2) + 'm')}${kv('Wings 2y / 10y', '$' + U.fmt(Math.abs(fly.w1Notional) / 1e6, 1) + 'm / ' + U.fmt(Math.abs(fly.w2Notional) / 1e6, 1) + 'm')}</div>
        <p class="note small">${esc(fly.read)} Sizes are cash-Treasury equivalents from par durations; with futures, divide each leg's DV01 by the contract's DV01 (CME publishes it) to get the contract count.</p>`;
    },
    async backtest() {
      const box = $('#bmBt'); if (!box) return; const L = this.labSt, [a, b] = L.pair.split('/');
      let ha, hb; try { [ha, hb] = await Promise.all([HUB.history(a, '1W'), HUB.history(b, '1W')]); } catch (e) { box.innerHTML = `<div class="empty small err">${esc(e.message)}</div>`; return; }
      if (!$('#bmBt') || this.labSt.pair !== L.pair) return;
      const r = B.durationTiming(ha, hb, L.lk, 5);
      if (!r) { box.innerHTML = '<div class="empty small">Not enough shared history for this pair.</div>'; return; }
      const row = (n, p) => `<tr><td>${n}</td><td class="r ${U.cls(p.cagr)}">${U.fmtPct(p.cagr, 2)}</td><td class="r">${U.fmtPct(p.vol, 1, false)}</td><td class="r">${U.fmt(p.sharpe, 2)}</td><td class="r down">${U.fmtPct(p.mdd, 1)}</td><td class="r">${U.fmtPct(p.hit, 0, false)}</td><td class="r ${U.cls(p.total)}">${U.fmtPct(p.total, 1)}</td></tr>`;
      box.innerHTML = `<div class="grid g2"><div><div class="tblwrap"><table class="tbl"><thead><tr><th></th><th class="r">CAGR</th><th class="r">Vol</th><th class="r">Sharpe*</th><th class="r">Max DD</th><th class="r">Up months</th><th class="r">Total</th></tr></thead><tbody>${row('Timing rule', r.strat)}${row('Hold ' + a, r.longBH)}${row('Hold ' + b, r.shortBH)}</tbody></table></div>
          <div class="kvgrid c3 mt">${kv('Signal now', `Hold <b>${r.now === 'long' ? a : b}</b>`, r.now === 'long' ? 'up' : 'key')}${kv('Time in ' + a, U.fmtPct(r.timeInLong, 0, false))}${kv('Switches', r.switches)}</div><p class="hint">*Sharpe here is mean ÷ volatility without subtracting cash, for comparison only.</p></div>
        <div class="cv"><canvas id="bmBtC"></canvas></div></div>`;
      const col = CK.colors(), ser = p => r.months.map((t, i) => [t, p.curve[i]]);
      CK.xy($('#bmBtC'), { series: [{ name: 'Timing rule', data: ser(r.strat), color: col.accent, width: 2 }, { name: a, data: ser(r.longBH), color: col.down }, { name: b, data: ser(r.shortBH), color: col.muted, dash: [4, 3] }], xFmt: ym, yFmt: v => v.toFixed(2) + '×' });
    },

    // ------------------------------------------------------------------ RESEARCH & TOOLS
    research(body) {
      const studies = [
        ['Litterman & Scheinkman (1991)', 'Common factors affecting bond returns', 'Three factors (level, slope, curvature) explain almost all Treasury curve moves; level alone most of it.', 'Why the screen tracks the 10y (level), 2s10s/3m10y (slope) and the 2s5s10s fly (curvature).'],
        ['Fama & Bliss (1987); Campbell & Shiller (1991)', 'Forward rates and the slope', 'A steep curve predicts higher excess returns on long bonds, contrary to the pure expectations hypothesis.', 'Term-spread factor in the duration score.'],
        ['Cochrane & Piazzesi (2005)', 'Bond risk premia', 'A single tent-shaped combination of forward rates predicts a large share of one-year excess bond returns.', 'Supports using forward/term-structure information, not the yield level alone.'],
        ['Estrella & Mishkin (1996); NY Fed model', 'The yield curve as a recession predictor', 'The 10y − 3m spread is one of the best single predictors of US recessions 2–6 quarters ahead.', 'Recession watch and the credit score\'s inversion factor.'],
        ['Kim & Wright (2005); Adrian, Crump & Moench (2013)', 'Term-premium models', 'Split long yields into expected short rates and a term premium; most long-end swings are term-premium moves.', 'Term-premium level and trend factors.'],
        ['Gilchrist & Zakrajšek (2012)', 'Credit spreads and business cycles', 'The "excess bond premium" in corporate spreads predicts economic activity and equity returns.', 'Credit-spread trend factor; spread ladder.'],
        ['Moskowitz, Ooi & Pedersen (2012)', 'Time-series momentum', 'Futures (bond futures included) that rose over the past months tended to keep rising; returns were strongest in crises.', 'The duration-timing backtest and the yield-trend factor.'],
        ['Asness, Moskowitz & Pedersen (2013)', 'Value and momentum everywhere', 'Value and momentum premia exist in government bonds across countries and are negatively correlated with each other.', 'Combining real-yield value with momentum in one score.'],
        ['Koijen, Moskowitz, Pedersen & Vrugt (2018)', 'Carry', 'Carry (yield plus roll-down) predicts returns in bonds, currencies, equities and commodities.', 'The carry & roll table ranks tenors by return per unit of duration.'],
        ['Brooks & Moskowitz (2017)', 'Yield curve premia', 'Value, momentum and carry measures of the curve predict bond returns better than classic term-structure models alone.', 'Multi-factor orientation instead of a single signal.'],
        ['Huang & Huang (2012) and the "credit spread puzzle"', 'How much of spreads is default?', 'Expected default losses explain only a small part of investment-grade spreads; the rest is risk and liquidity premia.', 'Why tight IG spreads can still pay, and why breakeven widening matters.'],
      ];
      const skills = [
        ['Know your DV01', 'Size every position by its dollar change per basis point, not by notional. Curve trades and hedges are built DV01-neutral (Trade lab).'],
        ['Carry first', 'Ask what you earn if nothing happens: carry + roll-down. A good trade has positive carry or a clear catalyst that pays for negative carry.'],
        ['Trade the calendar', 'CPI, payrolls, FOMC, Treasury refunding and auction results move yields most. See ECO; weak auction tails (stop-through vs. tail) signal supply indigestion.'],
        ['Watch positioning', 'CFTC Commitments of Traders for Treasury futures (FUT → COT) and the cash–futures basis show crowded trades; basis unwinds amplified the March 2020 sell-off.'],
        ['Real vs nominal', 'Split every move into real yield and breakeven (Inflation tab) to know whether it is a growth/policy or an inflation story.'],
        ['Respect volatility', 'Scale positions down when the MOVE index is high: the same DV01 risks more dollars when daily moves double.'],
        ['Credit = equity-like tail', 'High yield behaves like a short put on the economy: harvest spread in calm times, cut exposure when spreads start widening from tight levels.'],
        ['Rules over hunches', 'Automate entries/exits as the bot lab does: signal at the close, trade next period, include costs, judge by drawdown not just return.'],
      ];
      const tools = [
        ['FRED (St. Louis Fed)', 'https://fred.stlouisfed.org/categories/22', 'Free: Treasury yields, TIPS, breakevens, ICE BofA spreads, OECD sovereign yields. This screen\'s main source.'],
        ['US Treasury: daily yield curves', 'https://home.treasury.gov/policy-issues/financing-the-government/interest-rate-statistics', 'Official par, real and bill curves.'],
        ['TreasuryDirect: auctions', 'https://www.treasurydirect.gov/auctions/upcoming/', 'Auction calendar and results (bid-to-cover, high yield, allotments).'],
        ['NY Fed: ACM term premium & recession probability', 'https://www.newyorkfed.org/research/data_indicators/term-premia-tabs', 'Term-premium estimates and the yield-curve recession model.'],
        ['CME FedWatch', 'https://www.cmegroup.com/markets/interest-rates/cme-fedwatch-tool.html', 'Fed-funds futures probabilities for each FOMC meeting.'],
        ['FINRA TRACE (via FINRA Data)', 'https://www.finra.org/finra-data/fixed-income', 'Reported trades in US corporate and agency bonds: real prices and volumes.'],
        ['MSRB EMMA', 'https://emma.msrb.org/', 'Municipal bond trades, official statements and disclosures.'],
        ['ECB Data Portal', 'https://data.ecb.europa.eu/', 'Euro-area yield curves (AAA and all issuers) and policy rates.'],
        ['BIS debt securities statistics', 'https://data.bis.org/topics/DSS', 'Size of bond markets by country, sector and currency.'],
        ['SIFMA research', 'https://www.sifma.org/resources/archive/research/statistics/', 'US issuance, trading volumes and outstanding by sector.'],
        ['Electronic venues: Tradeweb, MarketAxess, Bloomberg', 'https://www.tradeweb.com/', 'Where institutions trade; their public reports show electronic share, liquidity and spreads.'],
        ['Open-source tools: QuantLib / QuantLib-Python', 'https://www.quantlib.org/', 'Curve building, bond and swap pricing, used to verify calculations like YAS\'s.'],
      ];
      body.innerHTML = `${panel('Research behind the signals', `<div class="tblwrap"><table class="tbl"><thead><tr><th>Study</th><th>Topic</th><th>Finding</th><th>Used here</th></tr></thead><tbody>${studies.map(s => `<tr><td class="wrap"><b>${esc(s[0])}</b></td><td class="wrap small">${esc(s[1])}</td><td class="wrap small">${esc(s[2])}</td><td class="wrap small muted">${esc(s[3])}</td></tr>`).join('')}</tbody></table></div>
          <p class="hint">Findings are summarized from the published papers; out-of-sample performance has generally been weaker than in the original samples, and all of these premia have had long losing periods.</p>`)}
        <div class="grid g2">${panel('How professional bond traders work', `<div class="interp small">${skills.map(([h, t]) => `<p><b>${esc(h)}.</b> ${esc(t)}</p>`).join('')}</div>`)}
          ${panel('Data sources, platforms and tools', `<div class="tblwrap"><table class="tbl"><tbody>${tools.map(([n, u, d]) => `<tr><td class="wrap"><a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(n)}</a></td><td class="wrap small muted">${esc(d)}</td></tr>`).join('')}</tbody></table></div>`)}</div>
        ${panel('Inside Agula', `<div class="row wrap">${[['YAS', 'Analyse any bond: yield, duration, convexity, spreads'], ['CURVE', 'Treasury curve fit, zero and forward curves'], ['ECO', 'Release calendar: CPI, payrolls, FOMC'], ['FUT', 'Treasury futures term structure and COT positioning'], ['FX', 'Rate differentials and carry']].map(([c, d]) => `<button class="chipbtn" data-go="${c}"><b>${c}</b> · ${esc(d)}</button>`).join(' ')}</div>`)}`;
      body.querySelectorAll('[data-go]').forEach(el => el.addEventListener('click', () => APP.open(el.dataset.go)));
    },
  });
})();
