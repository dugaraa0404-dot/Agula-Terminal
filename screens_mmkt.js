/* ============================================================================
   Agula Terminal — MMKT: world money markets and funding stress
   Overnight benchmarks (SOFR, €STR, SONIA, TONA) against their central banks' policy rates,
   the US funding corridor (IORB, ON RRP, SOFR percentiles, tri-party repo, bills, RRP take-up),
   a composite funding-stress index, Ornstein–Uhlenbeck fits of each spread to policy,
   calendar effects, spikes, pass-through, compounded-in-arrears term rates, and a Monte Carlo
   of the compounded rate over a future period under a policy path you set.
   Sources: New York Fed, ECB Data Portal, Bank of England, Bank of Japan, US Treasury (no FRED).
   ========================================================================== */
'use strict';

(() => {
  const { panel, kv, $, $$ } = APP;
  const esc = U.esc, M = MME, DAY = 864e5;
  const ym = t => new Date(t).toISOString().slice(0, 7), ymd = t => new Date(t).toISOString().slice(0, 10);
  const pc = (x, d = 2) => x == null || !isFinite(x) ? '—' : x.toFixed(d) + '%';
  const bp = (x, d = 0) => { if (x == null || !isFinite(x)) return '—'; const v = +x.toFixed(d); return (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(d) + 'bp'; };
  const num = (x, d = 1) => x == null || !isFinite(x) ? '—' : U.fmt(x, d);
  const TABS = [['ov', 'World overview'], ['us', 'US funding & stress'], ['an', 'Spread analysis'], ['sim', 'Simulation'], ['guide', 'Methods & sources']];
  // currency → benchmark, policy rate, day-count basis
  const CCY = {
    USD: { rate: 'SOFR', name: 'SOFR', bank: 'Fed', policyName: 'IORB', basis: 360, desc: 'Secured Overnight Financing Rate: overnight Treasury repo, ~$2–3tn a day.' },
    EUR: { rate: 'ESTR', name: '€STR', bank: 'ECB', policyName: 'deposit rate', basis: 360, desc: 'Euro short-term rate: unsecured overnight borrowing by euro-area banks.' },
    GBP: { rate: 'SONIA', name: 'SONIA', bank: 'BoE', policyName: 'Bank Rate', basis: 365, desc: 'Sterling Overnight Index Average: unsecured overnight sterling deposits.' },
    JPY: { rate: 'TONA', name: 'TONA', bank: 'BoJ', policyName: 'policy rate', basis: 365, desc: 'Tokyo Overnight Average: the uncollateralized overnight call rate.' },
  };
  const S = { tab: U.store.get('mmTab', 'ov'), ccy: U.store.get('mmCcy', 'USD'), sim: U.store.get('mmSim', { days: 90, moves: [[45, -25, 60], [0, 0, 0], [0, 0, 0]] }) };

  APP.register('MMKT', {
    title: 'Money Markets · SOFR, €STR, SONIA, TONA, funding stress', global: true,
    async render(root) {
      if (!TABS.some(t => t[0] === S.tab)) S.tab = 'ov';
      root.innerHTML = `<div class="toolbar"><div class="seg" id="mmTabs">${TABS.map(([k, l]) => `<button data-t="${k}" class="${S.tab === k ? 'on' : ''}">${l}</button>`).join('')}</div>
        <span class="muted small" id="mmSrc">Loading overnight rates from the New York Fed, ECB, Bank of England and Bank of Japan…</span></div><div id="mmBody"><div class="empty"><span class="spin"></span> Loading…</div></div>`;
      $('#mmTabs').addEventListener('click', e => { const b = e.target.closest('[data-t]'); if (!b) return; S.tab = b.dataset.t; U.store.set('mmTab', S.tab); $$('#mmTabs button').forEach(x => x.classList.toggle('on', x === b)); this.show(); });
      this.tries = 0; await this.load();
    },
    async load() {
      clearTimeout(this.retryT);
      let d = null, err = null;
      try { d = await HUB.mm(); } catch (e) { err = e.message; }
      if (!$('#mmBody')) return;
      if (d) { this.d = d; this.prep(); }
      $('#mmSrc').textContent = this.d ? `${this.d.sources.join(' · ')}. Updated ${this.d.asOf.slice(0, 16).replace('T', ' ')} UTC${this.d.errors.length ? ` · ${this.d.errors.length} source(s) did not answer` : ''}` : `Money-market data unavailable${err ? ': ' + err : ''}. Retrying…`;
      this.show();
      if (!this.d && this.tries < 6) { this.tries++; this.retryT = setTimeout(() => this.load(), [5, 10, 20, 30, 60, 90][this.tries - 1] * 1000); }
    },
    destroy() { clearTimeout(this.retryT); },
    ser(k) { return (this.d && this.d.series[k]) || []; },
    /** Build policy step series, spreads and statistics once per load. */
    prep() {
      const cor = M.fedCorridor(this.ser('FED_LO'), this.ser('FED_HI'));
      this.cor = cor;
      const pol = {
        USD: cor.map(c => [c.t, c.iorb]),
        EUR: M.clean(this.ser('ECB_DFR')),
        GBP: M.clean(this.ser('BOE_BANK')),
        JPY: M.steps(this.d.bojPolicy || []),
      };
      this.pol = pol;
      this.sp = {}; this.st = {}; this.ou = {};
      Object.entries(CCY).forEach(([c, x]) => {
        const r = this.ser(x.rate);
        this.st[c] = M.stats(r);
        this.sp[c] = pol[c].length ? M.spreadBp(r, pol[c]) : [];
        this.ou[c] = M.ouFit(this.sp[c].filter(p => p[0] > Date.now() - 2 * 365 * DAY));
      });
      // BoJ table staleness: TONA far from the hand-kept policy rate for the last 10 fixings
      const jp = this.sp.JPY.slice(-10);
      this.bojStale = jp.length >= 10 && jp.every(p => Math.abs(p[1]) > 15);
    },
    show() {
      const body = $('#mmBody'); if (!body) return;
      if (S.tab === 'guide') return this.guide(body);
      if (!this.d) { body.innerHTML = '<div class="empty">Waiting for data…</div>'; return; }
      try { this[S.tab](body); } catch (e) { body.innerHTML = `<div class="empty err">${esc(e.message)}</div>`; console.error(e); }
    },
    errNote() {
      const e = this.d.errors; if (!e.length) return '';
      return `<p class="hint">Did not answer: ${e.map(esc).join(' · ')}. The rest of the screen uses the sources that did; missing ones are retried within 15 minutes.</p>`;
    },
    polNow(c) { const p = this.pol[c]; return p.length ? p[p.length - 1][1] : null; },

    // ------------------------------------------------------------------ overview
    ov(body) {
      const col = CK.colors(), rows = Object.entries(CCY).map(([c, x]) => {
        const st = this.st[c], sp = this.sp[c], r = this.ser(x.rate);
        const cmp = days => M.compounded(r, days, x.basis);
        return { c, x, st, pol: this.polNow(c), gap: sp.length ? sp[sp.length - 1][1] : null, c1: cmp(30), c3: cmp(90), c6: cmp(180) };
      });
      const usd = this.polNow('USD') != null && this.cor.length ? this.cor[this.cor.length - 1] : null;
      body.innerHTML = `<div class="kvgrid c4 strip">${rows.map(r => kv(`${r.x.name} (${r.c})`, r.st ? `${pc(r.st.last, 3)} <small class="muted">${r.st.date}</small>` : '—', 'key')).join('')}</div>
        ${panel('Overnight benchmarks vs policy rates', `<div class="tblwrap"><table class="tbl"><thead><tr><th>Rate</th><th class="r">Level</th><th class="r">Policy</th><th class="r">Gap</th><th class="r">1d</th><th class="r">1m</th><th class="r">3m</th><th class="r">1y</th><th class="r" title="Where today sits in the last year's range">1y pct</th><th class="r" title="Compounded in arrears">30d cmp</th><th class="r">90d cmp</th><th class="r">180d cmp</th></tr></thead><tbody>
            ${rows.map(r => `<tr title="${esc(r.x.desc)}"><td><b>${r.x.name}</b> <small class="muted">${r.c}</small></td><td class="r key">${r.st ? pc(r.st.last, 3) : '—'}</td><td class="r">${r.pol != null ? pc(r.pol, 2) : '—'} <small class="muted">${r.x.bank} ${r.x.policyName}</small></td>
              <td class="r ${r.gap > 5 ? 'down' : ''}">${bp(r.gap, 1)}</td><td class="r ${U.cls(r.st && r.st.d1)}">${bp(r.st && r.st.d1, 1)}</td><td class="r">${bp(r.st && r.st.d1m)}</td><td class="r">${bp(r.st && r.st.d3m)}</td><td class="r">${bp(r.st && r.st.d1y)}</td>
              <td class="r">${r.st && r.st.pct != null ? r.st.pct.toFixed(0) : '—'}</td><td class="r">${r.c1 ? pc(r.c1.rate, 3) : '—'}</td><td class="r">${r.c3 ? pc(r.c3.rate, 3) : '—'}</td><td class="r">${r.c6 ? pc(r.c6.rate, 3) : '—'}</td></tr>`).join('')}</tbody></table></div>
            ${usd ? `<p class="hint">Fed target range ${pc(usd.lo)}–${pc(usd.hi)}; interest on reserves (IORB) ${pc(usd.iorb)}; ON RRP rate ${pc(usd.rrp)}. The USD gap is SOFR − IORB: below zero means cash is plentiful; above zero means repo is tight and reserves may be getting scarce.</p>` : ''}
            ${this.bojStale ? `<p class="hint"><b class="key">BoJ policy table may be out of date</b> (TONA has been more than 15bp from it for 10 fixings; last checked ${esc(this.d.bojPolicyChecked)}).</p>` : ''}
            <p class="hint">Compounded rates are backward-looking averages in arrears (ACT/360 for USD and EUR, ACT/365 for GBP and JPY), the way SOFR, €STR, SONIA and TONA loans and swaps accrue. Gap = overnight rate − policy rate.</p>${this.errNote()}`)}
        <div class="grid g2">
          ${panel('Overnight rates (3 years)', '<div class="cv tall"><canvas id="mmLv"></canvas></div><p class="hint">Solid: overnight benchmark. Dashed: policy rate. Divergence between the two shows liquidity conditions; divergence between currencies drives FX carry.</p>')}
          ${panel('Policy differentials vs the US (bp)', '<div class="cv"><canvas id="mmDiff"></canvas></div><p class="hint">Overnight rate minus SOFR. A deeply negative JPY − USD gap is what funds the yen carry trade; when it narrows quickly (as in August 2024), carry positions unwind.</p>')}
        </div>
        <div class="grid g2">
          ${panel('Gap to policy (bp)', '<div class="cv"><canvas id="mmGap"></canvas></div><p class="hint">How far each overnight rate trades from its central bank\'s rate. Steady gaps mean the corridor works; drifting or spiking gaps mean the bank is losing control of its overnight rate.</p>')}
          ${panel('Compounded vs overnight (SOFR Index method)', '<div class="cv"><canvas id="mmIdx"></canvas></div><p class="hint">Rolling 90-day compounded rate in arrears next to the overnight fixing. The compounded rate lags turns in policy by about half the window: it is what a loan resetting on compounded SOFR, €STR, SONIA or TONA actually pays.</p>')}
        </div>`;
      const cols = { USD: col.accent, EUR: col.key, GBP: col.up, JPY: col.down };
      const since = Date.now() - 3 * 365 * DAY, cut = s => s.filter(p => p[0] >= since);
      const ser = [];
      Object.entries(CCY).forEach(([c, x]) => { const r = M.clean(this.ser(x.rate)); if (r.length) ser.push({ name: x.name, data: cut(r), color: cols[c] }); if (this.pol[c].length) ser.push({ name: `${x.bank} ${x.policyName}`, data: cut(this.stepLine(c)), color: cols[c], dash: [4, 3], width: 1 }); });
      CK.xy($('#mmLv'), { series: ser, xFmt: ym, yFmt: v => v.toFixed(2) + '%' });
      const sofr = M.clean(this.ser('SOFR'));
      CK.xy($('#mmDiff'), { series: ['EUR', 'GBP', 'JPY'].map(c => ({ name: `${CCY[c].name} − SOFR`, data: cut(M.spreadBp(this.ser(CCY[c].rate), sofr)), color: cols[c] })).filter(s => s.data.length), hlines: [{ y: 0 }], xFmt: ym, yFmt: v => v.toFixed(0) });
      const roll = (c, n = 90) => { const r = M.clean(this.ser(CCY[c].rate)), out = []; for (let i = 0; i < r.length; i += 5) { const v = M.compounded(r.slice(0, i + 1), n, CCY[c].basis); if (v) out.push([r[i][0], v.rate]); } return out; };
      CK.xy($('#mmIdx'), { series: Object.keys(CCY).flatMap(c => [{ name: `${CCY[c].name} 90d compounded`, data: cut(roll(c)), color: cols[c], width: 2 }]).filter(s => s.data.length), xFmt: ym, yFmt: v => v.toFixed(2) + '%' });
      CK.xy($('#mmGap'), { series: Object.keys(CCY).map(c => ({ name: `${CCY[c].name} − ${CCY[c].policyName}`, data: cut(this.sp[c]), color: cols[c] })).filter(s => s.data.length), hlines: [{ y: 0 }], xFmt: ym, yFmt: v => v.toFixed(0) });
    },
    /** Policy step series sampled on the benchmark's dates, so it draws as steps. */
    stepLine(c) {
      const r = M.clean(this.ser(CCY[c].rate)), p = this.pol[c]; if (!r.length) return p;
      return r.map(([t]) => { const v = M.stepAt(p, t); return v == null ? null : [t, v]; }).filter(Boolean);
    },

    // ------------------------------------------------------------------ US funding
    us(body) {
      const col = CK.colors(), sofr = M.clean(this.ser('SOFR')), iorbS = this.pol.USD;
      const g = {
        sofrIorb: M.spreadBp(sofr, iorbS), effrIorb: M.spreadBp(this.ser('EFFR'), iorbS),
        tail: M.spreadBp(this.ser('SOFR_p99'), sofr, false), disp: M.spreadBp(this.ser('SOFR_p75'), this.ser('SOFR_p25'), false),
        sofrTgcr: M.spreadBp(sofr, this.ser('TGCR'), false), billSofr: M.spreadBp(this.ser('BILL1M'), sofr), rrp: M.clean(this.ser('RRP')), vol: M.clean(this.ser('SOFR_VOL')),
      };
      const gauges = [
        { name: 'SOFR − IORB', series: g.sofrIorb, read: 'Repo trading above interest on reserves: banks would rather lend reserves into repo, a sign reserves are no longer abundant.' },
        { name: 'SOFR 99th pct − SOFR', series: g.tail, read: 'The tail of the repo distribution: some borrowers paying far above the median.' },
        { name: 'SOFR − TGCR', series: g.sofrTgcr, read: 'Cleared and bilateral repo (in SOFR, not in tri-party) costing more than tri-party: dealer balance sheets stretched.' },
        { name: 'SOFR − 1m bill', series: M.spreadBp(sofr, this.ser('BILL1M')), read: 'Repo above bills: collateral is abundant and cash scarce (heavy Treasury issuance absorbing liquidity).' },
        { name: 'ON RRP take-up (low = stress)', series: g.rrp, sign: -1, read: 'The Fed\'s reverse repo is the system\'s spare cash. As it drains towards zero, the buffer that absorbs shocks is gone.' },
      ];
      const si = M.stressIndex(gauges);
      const last = s => s.length ? s[s.length - 1][1] : null, cor = this.cor[this.cor.length - 1];
      const level = si.last == null ? '—' : si.last > 1.5 ? 'Stressed' : si.last > 0.5 ? 'Tightening' : si.last < -0.5 ? 'Abundant' : 'Normal';
      body.innerHTML = `<div class="kvgrid c6 strip">${kv('SOFR − IORB', bp(last(g.sofrIorb), 1), last(g.sofrIorb) > 0 ? 'down' : 'up')}${kv('EFFR − IORB', bp(last(g.effrIorb), 1))}${kv('SOFR 99th − median', bp(last(g.tail)))}${kv('SOFR − TGCR', bp(last(g.sofrTgcr), 1))}${kv('ON RRP', last(g.rrp) != null ? '$' + num(last(g.rrp), 0) + 'bn' : '—')}${kv('Funding stress index', si.last != null ? `${si.last.toFixed(2)} · ${level}` : '—', si.last > 0.5 ? 'down' : 'key')}</div>
        <div class="grid g2">
          ${panel('The Fed\'s corridor', `<div class="cv tall"><canvas id="mmCor"></canvas></div><p class="hint">${cor ? `Target range ${pc(cor.lo)}–${pc(cor.hi)}, IORB ${pc(cor.iorb)}, ON RRP ${pc(cor.rrp)}. ` : ''}The Fed steers the overnight rate between the ON RRP rate (a floor: money funds can always lend to the Fed there) and IORB (what banks earn on reserves). SOFR's 1st–99th percentile band shows how dispersed repo pricing is. IORB is taken as the top of the range − 10bp and ON RRP as the bottom (bottom + 5bp before 19 Dec 2024).</p>`)}
          ${panel('Funding stress index', `<div class="cv"><canvas id="mmSi"></canvas></div><div class="tblwrap"><table class="tbl"><thead><tr><th>Gauge</th><th class="r">Now</th><th class="r">z (1y)</th><th>Why it matters</th></tr></thead><tbody>${gauges.map((x, i) => { const p = si.parts.find(q => q.name === x.name), l = last(M.clean(x.series));
            return `<tr><td>${esc(x.name)}</td><td class="r">${l == null ? '—' : i === 4 ? '$' + num(l, 0) + 'bn' : bp(l, 1)}</td><td class="r ${p && p.z > 1 ? 'down' : p && p.z < -1 ? 'up' : ''}">${p ? p.z.toFixed(2) : '—'}</td><td class="muted small wrap">${esc(x.read)}</td></tr>`; }).join('')}</tbody></table></div>
            <p class="hint">Average of the gauges' z-scores against their own trailing year (RRP flipped, so a draining buffer adds stress). Above +1 is tight, above +1.5 stressed. It is a relative gauge: a year of steadily tightening conditions resets its baseline, so read it with the levels.</p>`)}
        </div>
        <div class="grid g2">
          ${panel('Spreads to IORB and repo dispersion (bp)', '<div class="cv"><canvas id="mmSpr"></canvas></div><p class="hint">September 2019: SOFR jumped 300bp above IORB when reserves ran short at a tax date and Treasury settlement; the Fed restarted repo operations within days. Repo trading at or above IORB through late 2025 was a key reason the Fed ended quantitative tightening in December 2025; the Standing Repo Facility (since 2021) acts as a ceiling.</p>')}
          ${panel('Liquidity buffer and repo volume ($bn)', '<div class="cv"><canvas id="mmRrp"></canvas></div><p class="hint">ON RRP take-up peaked above $2.5tn in 2022 and has since drained as Treasury bills absorbed money-fund cash. SOFR volume shows how big the repo market behind the rate has become.</p>')}
        </div>${this.errNote()}`;
      const since = Date.now() - 3 * 365 * DAY, cut = s => s.filter(p => p[0] >= since);
      const corS = this.cor.filter(c => c.t >= since);
      CK.xy($('#mmCor'), { series: [
        { name: 'Top of range', data: corS.map(c => [c.t, c.hi]), color: col.muted, width: 1 }, { name: 'IORB', data: corS.map(c => [c.t, c.iorb]), color: col.key, dash: [4, 3] },
        { name: 'ON RRP', data: corS.map(c => [c.t, c.rrp]), color: col.up, dash: [4, 3] }, { name: 'Bottom of range', data: corS.map(c => [c.t, c.lo]), color: col.muted, width: 1 },
        { name: 'SOFR 99th', data: cut(M.clean(this.ser('SOFR_p99'))), color: col.down, width: 1, dash: [2, 2] }, { name: 'SOFR 1st', data: cut(M.clean(this.ser('SOFR_p1'))), color: col.dim, width: 1, dash: [2, 2] },
        { name: 'SOFR', data: cut(sofr), color: col.accent, width: 2 }, { name: 'EFFR', data: cut(M.clean(this.ser('EFFR'))), color: col.text, width: 1 },
      ].filter(s => s.data.length), xFmt: ym, yFmt: v => v.toFixed(2) + '%' });
      const sm = si.series.map((p, i, a) => [p[0], M.mean(a.slice(Math.max(0, i - 4), i + 1).map(q => q[1]))]);
      CK.xy($('#mmSi'), { series: [{ name: 'Funding stress index (5-day average)', data: cut(sm), color: col.down, fill: true }], hlines: [{ y: 0 }, { y: 1, label: 'tight', color: col.key }], xFmt: ym, yFmt: v => v.toFixed(1) });
      CK.xy($('#mmSpr'), { series: [{ name: 'SOFR − IORB', data: cut(g.sofrIorb), color: col.accent }, { name: 'EFFR − IORB', data: cut(g.effrIorb), color: col.key }, { name: 'SOFR 75th − 25th', data: cut(g.disp), color: col.muted }, { name: 'SOFR − TGCR', data: cut(g.sofrTgcr), color: col.down }].filter(s => s.data.length), hlines: [{ y: 0 }], xFmt: ym, yFmt: v => v.toFixed(0) });
      CK.xy($('#mmRrp'), { series: [{ name: 'ON RRP take-up', data: cut(g.rrp), color: col.up, fill: true }, { name: 'SOFR volume', data: cut(g.vol), color: col.accent }].filter(s => s.data.length), xFmt: ym, yFmt: v => U.fmt(v, 0) });
    },

    // ------------------------------------------------------------------ analysis
    an(body) {
      const col = CK.colors(), c = S.ccy, x = CCY[c], sp = this.sp[c], f = this.ou[c];
      const ce = M.calendarEffects(sp.filter(p => p[0] > Date.now() - 2 * 365 * DAY)), spk = M.spikes(sp, 60, 4).slice(-12).reverse(), pt = M.passThrough(this.ser(x.rate), this.pol[c], 3).slice(-8).reverse();
      const r = this.ser(x.rate), cmp = [7, 30, 90, 180, 365].map(d => [d, M.compounded(r, d, x.basis)]);
      const cmpRow = Object.entries(CCY).map(([k, y]) => [k, y, this.ou[k]]);
      body.innerHTML = `<div class="row mb"><span class="small muted">Currency</span><div class="seg" id="mmCcy">${Object.entries(CCY).map(([k, y]) => `<button data-c="${k}" class="${k === c ? 'on' : ''}">${y.name}</button>`).join('')}</div><span class="small muted">${esc(x.desc)}</span></div>
        <div class="grid g2">
          ${panel(`${x.name} − ${x.bank} ${x.policyName}: mean reversion`, f ? `<div class="kvgrid c3">${kv('Long-run gap θ', bp(f.theta, 1), 'key')}${kv('Half-life', f.halfLife < 0.5 ? '< 1 day' : num(f.halfLife, 1) + ' days')}${kv('Speed κ', num(f.kappa, 0) + '/yr')}${kv('Daily shock σ', num(f.sdEps, 2) + 'bp')}${kv('Typical range ±2σ', `${bp(f.theta - 2 * f.statSd, 0)} to ${bp(f.theta + 2 * f.statSd, 0)}`)}${kv('Today', bp(f.last, 1), Math.abs(f.last - f.theta) > 2 * f.statSd ? 'down' : '')}</div>
            <div class="cv"><canvas id="mmOu"></canvas></div>
            <p class="hint">Ornstein–Uhlenbeck (Vasicek) process fitted by AR(1) regression on the last two years of daily gaps: dx = κ(θ − x)dt + σdW. A short half-life and small σ mean the central bank holds its rate tightly; a gap that sits outside ±2 stationary standard deviations is unusual for this regime.</p>` : '<div class="empty small">Not enough history for this currency.</div>')}
          ${panel('Control of the overnight rate, by currency', `<div class="tblwrap"><table class="tbl"><thead><tr><th>Rate</th><th class="r">θ (bp)</th><th class="r">Half-life (days)</th><th class="r">Daily σ (bp)</th><th class="r">Stationary sd (bp)</th><th class="r">Today (bp)</th></tr></thead><tbody>${cmpRow.map(([k, y, o]) => `<tr class="${k === c ? 'self' : ''}"><td>${y.name} − ${y.policyName}</td><td class="r">${o ? num(o.theta, 1) : '—'}</td><td class="r">${o ? num(o.halfLife, 1) : '—'}</td><td class="r">${o ? num(o.sdEps, 2) : '—'}</td><td class="r">${o ? num(o.statSd, 1) : '—'}</td><td class="r">${o ? num(o.last, 1) : '—'}</td></tr>`).join('')}</tbody></table></div>
            <p class="hint">Floor systems with abundant reserves (euro area, UK) pin the overnight rate just under the policy rate with tiny noise. The US gap is noisier because repo depends on Treasury collateral, quarter-end balance sheets and the size of reserves.</p>
            <h4 class="subh">Compounded in arrears (${x.basis === 360 ? 'ACT/360' : 'ACT/365'})</h4><div class="tblwrap"><table class="tbl"><thead><tr><th class="r">Window</th><th class="r">Compounded</th><th class="r">Simple average</th><th class="r">Compounding effect</th></tr></thead><tbody>${cmp.map(([d, v]) => `<tr><td class="r">${d} days</td><td class="r key">${v ? pc(v.rate, 4) : '—'}</td><td class="r">${v ? pc(v.simple, 4) : '—'}</td><td class="r">${v ? bp((v.rate - v.simple) * 100, 2) : '—'}</td></tr>`).join('')}</tbody></table></div>`)}
        </div>
        <div class="grid g3">
          ${panel('Calendar effects (2 years)', ce ? `<div class="tblwrap"><table class="tbl"><thead><tr><th>Day type</th><th class="r">Days</th><th class="r">Avg gap</th><th class="r">vs other</th><th class="r">t-stat</th><th class="r">Worst</th></tr></thead><tbody>${ce.map(g => `<tr><td>${g.name}</td><td class="r">${g.n}</td><td class="r">${bp(g.mean, 1)}</td><td class="r ${g.vsOther > 1 ? 'down' : ''}">${g.vsOther == null ? '' : bp(g.vsOther, 1)}</td><td class="r">${g.t == null ? '' : g.t.toFixed(1)}</td><td class="r">${bp(g.max, 0)}</td></tr>`).join('')}</tbody></table></div>
            <p class="hint">Banks report balance sheets at month, quarter and year ends (and non-US banks often only then), so they pull back from repo and the overnight rate jumps. |t| above 2 means the effect is unlikely to be noise.</p>` : '<div class="empty small">Not enough data.</div>')}
          ${panel('Spikes (robust z > 4)', `${spk.length ? `<div class="tblwrap short"><table class="tbl"><thead><tr><th>Date</th><th class="r">Gap</th><th class="r">Normal</th><th class="r">z</th></tr></thead><tbody>${spk.map(s => `<tr><td>${s.date}</td><td class="r down">${bp(s.v, 1)}</td><td class="r muted">${bp(s.normal, 1)}</td><td class="r">${s.z.toFixed(1)}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty small">No spikes in the window.</div>'}<p class="hint">Days where the gap rose more than 4 robust standard deviations (median and MAD of the previous 60 fixings) above normal.</p>`)}
          ${panel('Pass-through of policy changes', `${pt.length ? `<div class="tblwrap short"><table class="tbl"><thead><tr><th>Effective</th><th class="r">Policy</th><th class="r">Overnight</th><th class="r">Ratio</th></tr></thead><tbody>${pt.map(p => `<tr><td>${p.date}</td><td class="r">${bp(p.dPolicy)}</td><td class="r">${bp(p.dRate, 1)}</td><td class="r ${Math.abs(p.ratio - 1) > 0.1 ? 'key' : ''}">${p.ratio.toFixed(2)}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty small">No policy changes in the window.</div>'}<p class="hint">Change in the overnight rate (3 fixings, 3+ days after) per unit of policy change. 1.00 is full pass-through; a ratio far from 1 means market conditions moved too.</p>`)}
        </div>${this.errNote()}`;
      $('#mmCcy').addEventListener('click', e => { const b = e.target.closest('[data-c]'); if (!b) return; S.ccy = b.dataset.c; U.store.set('mmCcy', S.ccy); this.show(); });
      if (f) {
        const since = Date.now() - 2 * 365 * DAY;
        CK.xy($('#mmOu'), { series: [{ name: `${x.name} − ${x.policyName} (bp)`, data: sp.filter(p => p[0] >= since), color: col.accent }],
          hlines: [{ y: f.theta, label: 'θ', color: col.key }, { y: f.theta + 2 * f.statSd, label: '+2σ', color: col.down }, { y: f.theta - 2 * f.statSd, label: '−2σ', color: col.up }], xFmt: ym, yFmt: v => v.toFixed(0) });
      }
    },

    // ------------------------------------------------------------------ simulation
    sim(body) {
      const col = CK.colors(), c = S.ccy, x = CCY[c], f = this.ou[c], pol0 = this.polNow(c), st = this.st[c];
      if (pol0 == null || !f) { body.innerHTML = `<div class="row mb"><div class="seg" id="mmCcy">${Object.entries(CCY).map(([k, y]) => `<button data-c="${k}" class="${k === c ? 'on' : ''}">${y.name}</button>`).join('')}</div></div><div class="empty">Not enough ${x.name} or policy data to simulate.</div>`; $('#mmCcy').addEventListener('click', e => { const b = e.target.closest('[data-c]'); if (b) { S.ccy = b.dataset.c; U.store.set('mmCcy', S.ccy); this.show(); } }); return; }
      const P = S.sim;
      body.innerHTML = `<div class="row mb"><span class="small muted">Currency</span><div class="seg" id="mmCcy">${Object.entries(CCY).map(([k, y]) => `<button data-c="${k}" class="${k === c ? 'on' : ''}">${y.name}</button>`).join('')}</div></div>
        <div class="grid g2">
          ${panel(`Compounded ${x.name} over the next period: Monte Carlo`, `<div class="row mb"><span class="small muted">Period</span><div class="seg" id="mmDays">${[30, 90, 180, 365].map(d => `<button data-d="${d}" class="${P.days === d ? 'on' : ''}">${d === 365 ? '1 year' : d + ' days'}</button>`).join('')}</div>
              <span class="small muted">Start: ${x.bank} ${x.policyName} ${pc(pol0)}, gap ${bp(f.last, 1)}</span></div>
            <table class="tbl"><thead><tr><th>Policy change</th><th class="r">In days</th><th class="r">Size (bp)</th><th class="r">Probability %</th></tr></thead><tbody>${P.moves.map((m, i) => `<tr><td>Meeting ${i + 1}</td><td class="r"><input class="num xs" data-m="${i}" data-k="0" type="number" min="0" step="1" value="${m[0]}"></td><td class="r"><input class="num xs" data-m="${i}" data-k="1" type="number" step="25" value="${m[1]}"></td><td class="r"><input class="num xs" data-m="${i}" data-k="2" type="number" min="0" max="100" step="5" value="${m[2]}"></td></tr>`).join('')}</tbody></table>
            <p class="hint">Enter the next meetings: days from today, size of the move and its probability (take them from WIRP for the Fed, or from your own view). A meeting with size 0 is ignored. Each path draws which moves happen; the gap to policy follows the fitted Ornstein–Uhlenbeck process (θ ${bp(f.theta, 1)}, half-life ${num(f.halfLife, 1)} days, σ ${num(f.sdEps, 2)}bp a day).</p>
            <div id="mmSimOut"></div>`)}
          ${panel('Simulated paths of the overnight rate', '<div class="cv tall"><canvas id="mmFan"></canvas></div><p class="hint">Outer dotted lines: 5th and 95th percentiles; inner lines: 25th and 75th of the daily overnight rate across paths; line: median. Steps come from policy moves, wiggles from the spread process.</p>')}
        </div>
        ${panel('Distribution of the compounded rate', '<div class="cv"><canvas id="mmHist"></canvas></div><p class="hint">The compounded rate over the period is what a SOFR/€STR/SONIA/TONA floating-rate note or swap leg will pay; its distribution is what 1- and 3-month overnight-index futures price (minus a risk premium). A two-humped shape means the outcome hinges on one meeting.</p>')}`;
      $('#mmCcy').addEventListener('click', e => { const b = e.target.closest('[data-c]'); if (b) { S.ccy = b.dataset.c; U.store.set('mmCcy', S.ccy); this.show(); } });
      $('#mmDays').addEventListener('click', e => { const b = e.target.closest('[data-d]'); if (b) { P.days = +b.dataset.d; U.store.set('mmSim', P); this.show(); } });
      body.querySelectorAll('[data-m]').forEach(el => el.addEventListener('change', () => { P.moves[+el.dataset.m][+el.dataset.k] = +el.value || 0; U.store.set('mmSim', P); run(); }));
      const run = () => {
        // cumulative policy path: each meeting changes the rate by its size relative to the previous level
        let lvl = pol0; const path = [];
        [...P.moves].filter(m => m[1] && m[2] > 0).sort((a, b) => a[0] - b[0]).forEach(m => { lvl += m[1] / 100; path.push([Math.max(0, m[0]), lvl, Math.min(1, m[2] / 100)]); });
        // independent draws per meeting can't express "the second cut only if the first happened";
        // for that, set the second meeting's probability as the joint one
        const today = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate());
        const res = M.simulateCompounded({ policy0: pol0, path, ou: f, spread0: f.last, days: P.days, basis: x.basis, n: 3000, seed: 11, start: today, keepPaths: 800 });
        const flat = M.simulateCompounded({ policy0: pol0, path: [], ou: { a: f.theta * (1 - f.b), b: f.b, sdEps: 0, last: f.last }, spread0: f.last, days: P.days, basis: x.basis, n: 1, start: today, keepPaths: 0 });
        $('#mmSimOut').innerHTML = `<div class="kvgrid c3">${kv('Expected compounded', pc(res.mean, 3), 'key')}${kv('Median', pc(res.q50, 3))}${kv('No policy change', pc(flat.mean, 3))}${kv('5% – 95%', `${pc(res.q05, 3)} – ${pc(res.q95, 3)}`)}${kv('25% – 75%', `${pc(res.q25, 3)} – ${pc(res.q75, 3)}`)}${kv('Std dev', bp(res.sd * 100, 1).replace('+', ''))}</div>
          <p class="hint">Implied 3-month-futures-style price: ${U.fmt(100 - res.mean, 3)} (100 − expected rate). Today's ${x.name} ${st ? pc(st.last, 3) : ''}.</p>`;
        // fan chart
        const days = P.days, fan = Array.from({ length: days }, (_, d) => { const v = res.paths.map(p => p[d]); return [today + d * DAY, M.quantile(v, 0.05), M.quantile(v, 0.25), M.quantile(v, 0.5), M.quantile(v, 0.75), M.quantile(v, 0.95)]; });
        CK.xy($('#mmFan'), { series: [
          { name: '95th', data: fan.map(r => [r[0], r[5]]), color: col.dim, width: 1, dash: [2, 2] }, { name: '75th', data: fan.map(r => [r[0], r[4]]), color: col.muted, width: 1 },
          { name: 'Median', data: fan.map(r => [r[0], r[3]]), color: col.accent, width: 2 }, { name: '25th', data: fan.map(r => [r[0], r[2]]), color: col.muted, width: 1 },
          { name: '5th', data: fan.map(r => [r[0], r[1]]), color: col.dim, width: 1, dash: [2, 2] }], hlines: [{ y: pol0, label: `${x.policyName} now`, color: col.key }], yFmt: v => v.toFixed(2) + '%', xFmt: t => ymd(t).slice(5) });
        CK.hist($('#mmHist'), { values: res.samples, bins: 60, color: col.accent, xFmt: v => v.toFixed(2) + '%', vlines: [{ x: res.mean, label: 'mean', color: col.key }, { x: flat.mean, label: 'no change', color: col.muted }] });
      };
      run();
    },

    // ------------------------------------------------------------------ guide
    guide(body) {
      const src = [
        ['New York Fed reference rates', 'https://www.newyorkfed.org/markets/reference-rates', 'SOFR (with 1st/25th/75th/99th percentiles and volume), BGCR, TGCR, EFFR, OBFR and the target range, daily.'],
        ['New York Fed reverse repo operations', 'https://www.newyorkfed.org/markets/desk-operations/reverse-repo', 'Daily ON RRP take-up: the cash money funds park at the Fed.'],
        ['ECB Data Portal: €STR', 'https://data.ecb.europa.eu/data/datasets/EST', '€STR volume-weighted rate and its 25th / 75th percentiles; ECB deposit facility rate (FM dataset).'],
        ['Bank of England database', 'https://www.bankofengland.co.uk/boeapps/database/', 'SONIA (IUDSOIA) and Bank Rate (IUDBEDR).'],
        ['Bank of Japan time-series API', 'https://www.stat-search.boj.or.jp/', 'Uncollateralized overnight call rate (FM01 STRDCLUCON), the TONA. The BoJ policy rate is a table kept in the code (last checked ' + (this.d ? this.d.bojPolicyChecked : '') + ').'],
        ['US Treasury daily par yield curve', 'https://home.treasury.gov/policy-issues/financing-the-government/interest-rate-statistics', '1- and 3-month bill yields.'],
      ];
      const lit = [
        ['Afonso, Cipriani, Copeland, Kovner, La Spada & Martin (2021)', 'The market events of mid-September 2019', 'How a reserve shortage and Treasury settlement sent repo 300bp above IORB.'],
        ['Copeland, Duffie & Yang (2021)', 'Reserves were not so ample after all', 'Banks\' intraday liquidity needs make reserves scarce well before they look scarce.'],
        ['Lopez-Salido & Vissing-Jorgensen (2023)', 'Reserve demand, interest rate control and QT', 'Estimates the reserve demand curve: the slope steepens as reserves fall, which the SOFR − IORB gauge tracks.'],
        ['Duffie & Krishnamurthy (2016)', 'Passthrough efficiency in the Fed\'s new monetary policy setting', 'Why overnight rates do not all move one-for-one with policy, and dispersion as a measure of fragmentation.'],
        ['Vasicek (1977); Hamilton (1996)', 'Mean-reverting short rates; the daily market for federal funds', 'The OU model used for the spread, and calendar effects in overnight rates.'],
        ['ISDA 2021 fallbacks; ARRC conventions', 'Compounding in arrears', 'The day-count and weekend conventions used for the compounded averages.'],
      ];
      body.innerHTML = `<div class="grid g2">
        ${panel('What each part does', `<div class="interp small">
          <p><b>World overview.</b> Each currency's overnight benchmark against its central bank's rate, with changes, where it sits in its one-year range and compounded-in-arrears averages. The overnight rate is the anchor of every other rate: bills, swaps, FRNs and FX forwards all price off it.</p>
          <p><b>US funding & stress.</b> The Fed's corridor (ON RRP floor, IORB, target range) with SOFR's percentile band, spreads that widen when reserves get scarce or dealers run out of balance sheet, the ON RRP buffer, and a composite stress index (the average z-score of five gauges).</p>
          <p><b>Spread analysis.</b> An Ornstein–Uhlenbeck fit of each overnight-minus-policy gap (how tightly the central bank controls its rate), month-, quarter- and year-end effects with t-statistics, robust spike detection and pass-through of each policy change.</p>
          <p><b>Simulation.</b> Monte Carlo of the compounded overnight rate over 30 days to a year: you set the next meetings (timing, size, probability); the gap to policy follows the fitted OU process. The output is the distribution a floating-rate payment or an overnight-index future is exposed to.</p>
          <p><b>Limits.</b> IORB and the ON RRP rate are derived from the target range, not downloaded. The BoJ policy rate is a hand-kept table. Meeting probabilities are drawn independently, so for a path like "second cut only after the first" enter the joint probability on the second meeting.</p></div>`)}
        ${panel('Sources', `<div class="tblwrap"><table class="tbl"><tbody>${src.map(s => `<tr><td><a href="${s[1]}" target="_blank" rel="noopener">${esc(s[0])}</a></td><td class="muted small wrap">${esc(s[2])}</td></tr>`).join('')}</tbody></table></div>
          <h4 class="subh">Research behind the gauges</h4><div class="tblwrap"><table class="tbl"><tbody>${lit.map(s => `<tr><td>${esc(s[0])}</td><td><i>${esc(s[1])}</i><div class="muted small wrap">${esc(s[2])}</div></td></tr>`).join('')}</tbody></table></div>`)}
      </div>`;
    },
  });
})();
