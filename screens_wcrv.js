/* ============================================================================
   Agula Terminal — WCRV: world and regional government curves
   US, euro area (AAA and all issuers), UK, Japan, Canada and Australia curves side by side,
   Nelson–Siegel level / slope / curvature by region, 10-year spreads and 2s10s, spillovers
   (beta and correlation of daily changes to US yields), euro-area and EU sovereign spreads
   to Bunds, and FX-hedged yields for investors in each currency.
   Sources: US Treasury, ECB, Bank of England, Japan Ministry of Finance, Bank of Canada,
   Reserve Bank of Australia; short rates for hedging from MMKT (no FRED).
   ========================================================================== */
'use strict';

(() => {
  const { panel, kv, $, $$ } = APP;
  const esc = U.esc, W = WCE;
  const ym = t => new Date(t).toISOString().slice(0, 7);
  const tl = t => t < 1 ? Math.round(t * 12) + 'm' : t + 'y';
  const pc = (x, d = 2) => x == null || !isFinite(x) ? '—' : x.toFixed(d) + '%';
  const bp = (x, d = 0) => { if (x == null || !isFinite(x)) return '—'; const v = +x.toFixed(d); return (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(d) + 'bp'; };
  const REG = ['US', 'EA_AAA', 'EA_ALL', 'UK', 'JP', 'CA', 'AU'];
  const CCY = { US: 'USD', EA_AAA: 'EUR', EA_ALL: 'EUR', UK: 'GBP', JP: 'JPY', CA: 'CAD', AU: 'AUD' };
  const SHORT = { USD: 'SOFR', EUR: 'ESTR', GBP: 'SONIA', JPY: 'TONA' };
  const CTRY = { DE: 'Germany', FR: 'France', IT: 'Italy', ES: 'Spain', PT: 'Portugal', GR: 'Greece', NL: 'Netherlands', BE: 'Belgium', AT: 'Austria', IE: 'Ireland', FI: 'Finland', PL: 'Poland', HU: 'Hungary', CZ: 'Czechia', RO: 'Romania', SE: 'Sweden', DK: 'Denmark' };
  const TABS = [['cur', 'Curves by region'], ['spr', 'Spreads & spillovers'], ['eu', 'European sovereigns'], ['hedge', 'FX-hedged yields'], ['guide', 'Methods & sources']];
  const S = { tab: U.store.get('wcTab', 'cur') };

  APP.register('WCRV', {
    title: 'World government curves · regions, spreads, spillovers, hedged yields', global: true,
    async render(root) {
      if (!TABS.some(t => t[0] === S.tab)) S.tab = 'cur';
      root.innerHTML = `<div class="toolbar"><div class="seg" id="wcTabs">${TABS.map(([k, l]) => `<button data-t="${k}" class="${S.tab === k ? 'on' : ''}">${l}</button>`).join('')}</div>
        <span class="muted small" id="wcSrc">Loading curves from the US Treasury, ECB, Bank of England, Japan MoF, Bank of Canada and RBA…</span></div><div id="wcBody"><div class="empty"><span class="spin"></span> Loading…</div></div>`;
      $('#wcTabs').addEventListener('click', e => { const b = e.target.closest('[data-t]'); if (!b) return; S.tab = b.dataset.t; U.store.set('wcTab', S.tab); $$('#wcTabs button').forEach(x => x.classList.toggle('on', x === b)); this.show(); });
      const [w, m] = await Promise.allSettled([HUB.worldCurves(), HUB.mm()]);
      if (!$('#wcBody')) return;
      if (w.status === 'rejected') { $('#wcBody').innerHTML = `<div class="empty err">${esc(w.reason.message)}</div>`; $('#wcSrc').textContent = ''; return; }
      this.d = w.value; this.mm = m.status === 'fulfilled' ? m.value : null;
      $('#wcSrc').textContent = `${Object.keys(this.d.curves).length} curves · ${Object.keys(this.d.eu10y).length} EU countries · updated ${this.d.asOf.slice(0, 16).replace('T', ' ')} UTC${this.d.errors.length ? ` · ${this.d.errors.length} source(s) did not answer` : ''}`;
      this.prep(); this.show();
    },
    destroy() {},
    name(r) { return (this.d.names && this.d.names[r]) || r; },
    ser(r, lbl) { const c = this.d.curves[r]; return c && c.series[lbl] ? c.series[lbl] : []; },
    prep() {
      this.regs = REG.filter(r => this.d.curves[r]);
      this.lc = {}; this.ns = {};
      this.regs.forEach(r => { this.lc[r] = W.latestCurve(this.d.curves[r]); this.ns[r] = W.nsFit(this.lc[r].pts); });
    },
    show() {
      const body = $('#wcBody'); if (!body) return;
      if (S.tab === 'guide') return this.guide(body);
      if (!this.d) return;
      try { this[S.tab](body); } catch (e) { body.innerHTML = `<div class="empty err">${esc(e.message)}</div>`; console.error(e); }
    },
    errNote() { const e = this.d.errors; return e.length ? `<p class="hint">Did not answer: ${e.map(esc).join(' · ')}. Retried within 15 minutes.</p>` : ''; },
    colors() { const c = CK.colors(); return { US: c.accent, EA_AAA: c.key, EA_ALL: c.warn, UK: c.up, JP: c.down, CA: c.series[2], AU: c.series[3] }; },

    // ------------------------------------------------------------------ curves
    cur(body) {
      const col = this.colors(), cols = [0.25, 1, 2, 5, 10, 30];
      const row = r => { const p = this.lc[r].pts, y = t => { const v = W.at(p, t); return p.length && t >= p[0][0] - 0.01 && t <= p[p.length - 1][0] + 0.01 ? v : null; }, f = this.ns[r];
        const s2s10 = y(2) != null && y(10) != null ? (y(10) - y(2)) * 100 : null, s5s30 = y(5) != null && y(30) != null ? (y(30) - y(5)) * 100 : null;
        return `<tr><td><b>${esc(this.name(r))}</b> <small class="muted">${this.lc[r].date || ''}</small></td>${cols.map(t => `<td class="r ${t === 10 ? 'key' : ''}">${pc(y(t))}</td>`).join('')}<td class="r ${U.cls(s2s10)}">${bp(s2s10)}</td><td class="r">${bp(s5s30)}</td><td class="r">${f ? pc(f.level) : '—'}</td><td class="r">${f ? bp(f.slope * 100) : '—'}</td><td class="r">${f ? bp(f.curvature * 100) : '—'}</td></tr>`; };
      body.innerHTML = `${panel('Government curves today', `<div class="tblwrap"><table class="tbl"><thead><tr><th>Region</th>${cols.map(t => `<th class="r">${tl(t)}</th>`).join('')}<th class="r">2s10s</th><th class="r">5s30s</th><th class="r" title="Nelson–Siegel β0: the long-run level">NS level</th><th class="r" title="−β1: long end minus short end">NS slope</th><th class="r" title="β2: hump in the belly">NS curvature</th></tr></thead><tbody>${this.regs.map(row).join('')}</tbody></table></div>
          <p class="hint">Par or spot yields as each source publishes them (US: Treasury par; euro area: ECB Svensson spot rates; UK: gilt par yields; Japan: MoF JGB par; Canada: benchmark bonds; Australia: RBA). Nelson–Siegel factors put every region on the same footing even where tenors differ; they are shown only where a region publishes at least five tenors spanning nine years or more. ${this.errNote()}</p>`)}
        <div class="grid g2">
          ${panel('Curves side by side', '<div class="cv tall"><canvas id="wcCv"></canvas></div><p class="hint">Points: published yields. Lines: Nelson–Siegel fits. The vertical gap between curves is mostly the gap in policy rates at the short end and in term premium and inflation expectations at the long end.</p>')}
          ${panel('10-year yields over time', '<div class="cv tall"><canvas id="wcH"></canvas></div><p class="hint">Long-end yields move together globally (the "global factor" in bond yields; Jotikasthira, Le &amp; Lundblad 2015). The yen curve stayed pinned by yield-curve control until 2024 and has re-priced as the BoJ raised rates.</p>')}
        </div>`;
      const curveSer = [];
      this.regs.forEach(r => { const p = this.lc[r].pts, f = this.ns[r]; if (!p.length) return;
        curveSer.push({ name: this.name(r), data: p, color: col[r], points: true, width: 0.01 });
        if (f) curveSer.push({ name: '', data: Array.from({ length: 60 }, (_, i) => { const t = 0.25 + i * (30 - 0.25) / 59; return [t, f.y(t)]; }).filter(q => q[0] >= p[0][0] - 0.01 && q[0] <= p[p.length - 1][0] + 0.01), color: col[r], width: 1.6 }); });
      CK.xy($('#wcCv'), { series: curveSer, xFmt: v => tl(+v.toFixed(2)), yFmt: v => v.toFixed(2) + '%', xTicks: [0.25, 2, 5, 10, 20, 30] });
      CK.xy($('#wcH'), { series: this.regs.map(r => ({ name: this.name(r), data: W.clean(this.ser(r, '10Y')), color: col[r] })).filter(s => s.data.length), xFmt: ym, yFmt: v => v.toFixed(1) + '%' });
    },

    // ------------------------------------------------------------------ spreads & spillovers
    spr(body) {
      const col = this.colors(), us10 = this.ser('US', '10Y'), others = this.regs.filter(r => r !== 'US');
      const sp = others.map(r => ({ r, s: W.spill(this.ser(r, '10Y'), us10, 365), s3: W.spill(this.ser(r, '10Y'), us10, 365 * 3), spr: W.spread(this.ser(r, '10Y'), us10) }));
      // correlation matrix of daily 10y changes (1 year)
      const corr = this.regs.map(a => this.regs.map(b => a === b ? 1 : (W.spill(this.ser(a, '10Y'), this.ser(b, '10Y'), 365) || {}).corr));
      body.innerHTML = `<div class="grid g2">
          ${panel('Spillovers from US 10-year yields', `<div class="tblwrap"><table class="tbl"><thead><tr><th>Region</th><th class="r">10y vs US</th><th class="r">1y change</th><th class="r">Beta (1y)</th><th class="r">Beta (3y)</th><th class="r">Correlation</th><th class="r">R²</th><th class="r">Daily vol</th></tr></thead><tbody>${sp.map(x => { const last = x.spr.length ? x.spr[x.spr.length - 1] : null, yr = x.spr.filter(p => last && p[0] <= last[0] - 365 * 864e5).pop();
              return `<tr><td>${esc(this.name(x.r))}</td><td class="r">${last ? bp(last[1]) : '—'}</td><td class="r">${last && yr ? bp(last[1] - yr[1]) : '—'}</td><td class="r key">${x.s ? x.s.beta.toFixed(2) : '—'}</td><td class="r">${x.s3 ? x.s3.beta.toFixed(2) : '—'}</td><td class="r">${x.s ? x.s.corr.toFixed(2) : '—'}</td><td class="r">${x.s ? (x.s.r2 * 100).toFixed(0) + '%' : '—'}</td><td class="r muted">${x.s ? x.s.volY.toFixed(1) + 'bp' : '—'}</td></tr>`; }).join('')}</tbody></table></div>
            <p class="hint">Beta: how many bp a region's 10-year moves on average for a 1bp move in the US 10-year on the same day (OLS on daily changes). Same-day betas understate spillovers to Asia (Tokyo closes before New York opens); R² is the share of the region's daily variance that moves with the US.</p>`)}
          ${panel('Correlation of daily 10-year changes (1 year)', `<div class="tblwrap"><table class="tbl"><thead><tr><th></th>${this.regs.map(r => `<th class="r">${esc(r.replace('EA_', 'EA '))}</th>`).join('')}</tr></thead><tbody>${this.regs.map((a, i) => `<tr><td>${esc(this.name(a))}</td>${corr[i].map(v => `<td class="r" style="background:${v == null ? 'transparent' : CK.divergingColor(v, 1, 0.35)}">${v == null ? '—' : v.toFixed(2)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
            <p class="hint">Euro-area curves and gilts usually move most with Treasuries; Japan the least. Falling correlations mean local policy is dominating; rising ones mean a global shock (inflation, risk-off) is in charge.</p>`)}
        </div>
        <div class="grid g2">
          ${panel('10-year spread to US Treasuries (bp)', '<div class="cv"><canvas id="wcSp"></canvas></div>')}
          ${panel('Rolling 1-year beta to US 10-year', '<div class="cv"><canvas id="wcRb"></canvas></div><p class="hint">Spillovers are not constant: they rose in the 2022 global inflation shock and fall when a central bank moves on its own.</p>')}
        </div>${this.errNote()}`;
      CK.xy($('#wcSp'), { series: sp.map(x => ({ name: this.name(x.r), data: x.spr, color: col[x.r] })).filter(s => s.data.length), hlines: [{ y: 0 }], xFmt: ym, yFmt: v => v.toFixed(0) });
      CK.xy($('#wcRb'), { series: others.map(r => ({ name: this.name(r), data: W.rollingBeta(this.ser(r, '10Y'), us10, 250, 5), color: col[r] })).filter(s => s.data.length), hlines: [{ y: 0 }, { y: 1, label: 'one-for-one' }], xFmt: ym, yFmt: v => v.toFixed(2) });
    },

    // ------------------------------------------------------------------ EU sovereigns
    eu(body) {
      const col = CK.colors(), eu = this.d.eu10y, de = eu.DE || [];
      if (!Object.keys(eu).length) { body.innerHTML = `<div class="empty">EU 10-year yields did not load.</div>${this.errNote()}`; return; }
      const rows = Object.keys(CTRY).filter(c => eu[c]).map(c => { const st = W.levelStats(eu[c], 12), sp = c === 'DE' ? null : W.spread(eu[c], de), sst = sp && sp.length ? W.levelStats(sp.map(p => [new Date(p[0]).toISOString().slice(0, 10), p[1]]), 12) : null; return { c, st, sst }; });
      const pick = ['IT', 'ES', 'FR', 'PT', 'GR', 'BE'].filter(c => eu[c]);
      body.innerHTML = `<div class="grid g2">
          ${panel('10-year yields and spreads to Bunds (monthly)', `<div class="tblwrap"><table class="tbl"><thead><tr><th>Country</th><th class="r">10y yield</th><th class="r">12m change</th><th class="r">Spread to Bund</th><th class="r">12m change</th><th class="r" title="Percentile of the spread over the last ten years">10y pct</th><th class="r">10y high</th></tr></thead><tbody>${rows.map(x => `<tr><td>${esc(CTRY[x.c])} <small class="muted">${x.c}${['PL', 'HU', 'CZ', 'RO', 'SE', 'DK'].includes(x.c) ? ' · own currency' : ''}</small></td><td class="r">${x.st ? pc(x.st.last) : '—'}</td><td class="r">${x.st ? bp(x.st.chg * 100) : '—'}</td><td class="r key">${x.sst ? bp(x.sst.last) : x.c === 'DE' ? 'benchmark' : '—'}</td><td class="r ${x.sst ? U.cls(-x.sst.chg) : ''}">${x.sst ? bp(x.sst.chg) : ''}</td><td class="r">${x.sst ? x.sst.pct.toFixed(0) : ''}</td><td class="r muted">${x.sst ? bp(x.sst.hi) : ''}</td></tr>`).join('')}</tbody></table></div>
            <p class="hint">ECB long-term interest rates for convergence purposes: the monthly average 10-year government yield of each EU member (latest ${de.length ? esc(String(de[de.length - 1][0]).slice(0, 7)) : '—'}). For non-euro members the spread mixes credit and currency (inflation and policy-rate) differences, so compare those mainly with their own history.</p>`)}
          ${panel('Euro-area periphery spreads to Bunds (bp)', `<div class="cv tall"><canvas id="wcEu"></canvas></div><p class="hint">The euro area's stress gauge: Italian and Greek spreads exceeded 500bp and 2,000bp in 2011–12, and widened again in 2020 and 2022 before the ECB's Transmission Protection Instrument capped fragmentation. French spreads widened from 2024 on budget and political risk.</p>`)}
        </div>${this.errNote()}`;
      CK.xy($('#wcEu'), { series: pick.map((c, i) => ({ name: CTRY[c], data: W.spread(eu[c], de), color: col.series[i % 8] })).filter(s => s.data.length), hlines: [{ y: 0 }], xFmt: ym, yFmt: v => v.toFixed(0) });
    },

    // ------------------------------------------------------------------ hedged yields
    hedge(body) {
      const mm = this.mm && this.mm.series, short = {};
      Object.entries(SHORT).forEach(([c, k]) => { const s = mm && mm[k]; if (s && s.length) short[c] = s[s.length - 1][1]; });
      const regs = this.regs.filter(r => r !== 'EA_ALL' && short[CCY[r]] != null), homes = Object.keys(short);
      const y10 = r => { const p = this.lc[r].pts; return p.length && p[p.length - 1][0] >= 10 ? W.at(p, 10) : null; };
      if (!regs.length || !homes.length) { body.innerHTML = `<div class="empty">Short rates for hedging come from MMKT${this.mm ? '' : ', which did not load'}; without them hedged yields cannot be computed.</div>`; return; }
      body.innerHTML = `<div class="grid g2">${panel('10-year yields hedged into each home currency', `<div class="tblwrap"><table class="tbl"><thead><tr><th>Bond ↓ / Investor →</th>${homes.map(h => `<th class="r">${h} investor</th>`).join('')}<th class="r">Unhedged</th></tr></thead><tbody>${regs.map(r => `<tr><td>${esc(this.name(r))} 10y <small class="muted">${CCY[r]}</small></td>${homes.map(h => { const v = W.hedged(y10(r), short[CCY[r]], short[h]); const best = Math.max(...regs.map(q => W.hedged(y10(q), short[CCY[q]], short[h])).filter(isFinite)); return `<td class="r ${v === best ? 'up' : ''}">${pc(v)}</td>`; }).join('')}<td class="r muted">${pc(y10(r))}</td></tr>`).join('')}</tbody></table></div>
          <p class="hint">Hedged yield = foreign 10-year yield + (home overnight rate − foreign overnight rate), using ${homes.map(h => `${SHORT[h] === 'ESTR' ? '€STR' : SHORT[h]} ${pc(short[h])}`).join(', ')}. That is the carry from holding the bond and rolling short FX forwards (covered interest parity). Green marks the best hedged yield for each investor. The cross-currency basis (not included) usually makes hedging dollars more expensive for euro and yen investors by 10–40bp a year. Canada and Australia are left out until their overnight rates are added.</p>`)}
        ${panel('Reading it', `<div class="interp small"><p>A Japanese investor earns far more on an unhedged Treasury than on a JGB, but hedging the dollar costs roughly the SOFR − TONA gap, which can wipe out the pickup: that is why Japanese life insurers' foreign-bond buying depends on hedging costs, not on yields alone.</p><p>For a dollar investor the hedge works the other way: buying a low-yielding JGB or Bund and hedging back to dollars earns the rate gap, so a hedged JGB can yield close to, or above, a Treasury. When hedged yields across markets line up, the remaining differences are term premium and the basis.</p><p>Rolling hedges reprice every month or quarter: if the Fed cuts while the BoJ hikes, hedged Treasury yields rise for yen investors.</p></div>`)}</div>`;
    },

    // ------------------------------------------------------------------ guide
    guide(body) {
      const src = [
        ['US Treasury daily par yield curve', 'https://home.treasury.gov/policy-issues/financing-the-government/interest-rate-statistics', '1 month to 30 years, daily.'],
        ['ECB euro-area yield curves', 'https://data.ecb.europa.eu/data/datasets/YC', 'Svensson spot rates for AAA-rated and all euro-area central-government bonds, daily.'],
        ['ECB long-term interest rates (convergence)', 'https://data.ecb.europa.eu/data/datasets/IRS', 'Monthly 10-year government yields for every EU member.'],
        ['Bank of England database', 'https://www.bankofengland.co.uk/boeapps/database/', 'Gilt nominal par yields: 5y (IUDSNPY), 10y (IUDMNPY), 20y (IUDLNPY).'],
        ['Japan Ministry of Finance', 'https://www.mof.go.jp/english/policy/jgbs/reference/interest_rate/', 'JGB par yields, 1 to 40 years, daily.'],
        ['Bank of Canada Valet API', 'https://www.bankofcanada.ca/valet/docs', 'Benchmark Government of Canada bond yields: 2, 3, 5, 7, 10 years and long.'],
        ['Reserve Bank of Australia, table F2', 'https://www.rba.gov.au/statistics/tables/', 'Commonwealth government bond yields: 2, 3, 5, 10 years.'],
      ];
      body.innerHTML = `<div class="grid g2">${panel('Methods', `<div class="interp small">
        <p><b>Nelson–Siegel.</b> Each region's latest curve is fitted with y(t) = β0 + β1·(1 − e^{−t/λ})/(t/λ) + β2·[(1 − e^{−t/λ})/(t/λ) − e^{−t/λ}]; λ by grid search, β by least squares. β0 is the long-run level, −β1 the slope, β2 the curvature: the same factors as the PCA in CRVM, but defined by formula so they are comparable across regions with different tenors.</p>
        <p><b>Spillovers.</b> OLS of daily changes in each region's 10-year yield on the US 10-year, over one and three years, plus a rolling one-year beta. Same-day data understate effects on markets that close before New York.</p>
        <p><b>Hedged yields.</b> Covered interest parity: the cost of hedging with short forwards is the short-rate differential. Overnight rates from MMKT stand in for 3-month rates; the cross-currency basis is ignored.</p>
        <p><b>Data mix.</b> Sources publish different yield types (par vs spot) and times of day; compare levels with a few basis points of tolerance.</p></div>`)}
        ${panel('Sources', `<div class="tblwrap"><table class="tbl"><tbody>${src.map(s => `<tr><td><a href="${s[1]}" target="_blank" rel="noopener">${esc(s[0])}</a></td><td class="muted small wrap">${esc(s[2])}</td></tr>`).join('')}</tbody></table></div>`)}</div>`;
    },
  });
})();
