/* ============================================================================
   Agula Terminal — BSTR: bond portfolio scenario & stress lab
   Build a portfolio of fixed-coupon bonds priced off today's US Treasury curve (plus a credit
   spread), see its duration, convexity and key-rate DV01s, then stress it: parallel shifts and
   twists (full repricing vs duration / convexity estimates), PCA factor shocks, replayed
   historical episodes (2008, 2013, 2020, 2022, 2023, 2025…), the worst historical windows,
   historical-simulation and factor Monte Carlo VaR, and factor-neutral hedges.
   Source: US Treasury daily par yield curve, up to 20 years (no FRED).
   ========================================================================== */
'use strict';

(() => {
  const { panel, kv, $, $$ } = APP;
  const esc = U.esc, B = BSE, C = CRVE;
  const tl = t => t < 1 ? Math.round(t * 12) + 'm' : t + 'y';
  const usd = (x, d = 0) => x == null || !isFinite(x) ? '—' : (x < 0 ? '−$' : '$') + U.fmt(Math.abs(x), d);
  const usdS = x => x == null || !isFinite(x) ? '—' : (x < 0 ? '−$' : '+$') + U.fmtBig(Math.abs(x), 2).replace(/^\$/, '');
  const pct = (x, d = 2) => x == null || !isFinite(x) ? '—' : (x * 100).toFixed(d) + '%';
  const TABS = [['port', 'Portfolio & risk'], ['scn', 'Scenarios'], ['hist', 'History & VaR'], ['hedge', 'Hedging'], ['guide', 'Methods']];
  const DEFAULT = [
    { name: 'UST 2y', face: 10e6, cpn: 3.5, mat: 2, spr: 0 }, { name: 'UST 5y', face: 10e6, cpn: 3.75, mat: 5, spr: 0 }, { name: 'UST 10y', face: 10e6, cpn: 4.25, mat: 10, spr: 0 },
    { name: 'UST 30y', face: 5e6, cpn: 4.75, mat: 30, spr: 0 }, { name: 'IG corporate 7y', face: 5e6, cpn: 5, mat: 7, spr: 110 },
  ];
  const EPISODES = [
    ['Lehman and the flight to quality', '2008-09-12', '2008-12-31', 'Treasuries rallied as the Fed cut to zero and launched QE1.'],
    ['Taper tantrum', '2013-05-01', '2013-09-05', 'Bernanke hinted at slowing QE; 10-year yields rose about 140bp.'],
    ['Covid rally', '2020-02-19', '2020-03-09', 'Flight to safety: 10-year yields fell to 0.5%.'],
    ['Covid dash for cash', '2020-03-09', '2020-03-18', 'Even Treasuries were sold for cash; long yields jumped until the Fed bought $1tn.'],
    ['2022 hiking shock', '2022-01-03', '2022-10-21', 'The fastest Fed hikes since 1980: the worst bond-market year on record.'],
    ['SVB and regional banks', '2023-03-08', '2023-03-24', '2-year yields fell about 100bp in two weeks as markets priced cuts.'],
    ['2023 bear steepener', '2023-07-31', '2023-10-19', 'Term premium returned: the 10-year hit 5% on supply and fiscal worries.'],
    ['2024 cutting rally', '2024-04-25', '2024-09-16', 'Bull steepening into the first Fed cut.'],
    ['April 2025 tariff shock', '2025-04-02', '2025-04-11', 'Tariff announcements: long yields rose sharply as foreign selling and basis-trade unwinds hit.'],
  ];
  const S = { tab: U.store.get('bstrTab', 'port'), port: U.store.get('bstrPort', DEFAULT), spr: U.store.get('bstrSpr', 100), h: U.store.get('bstrH', 10) };

  APP.register('BSTR', {
    title: 'Bond portfolio stress lab · scenarios, history, VaR, hedges', global: true,
    async render(root) {
      if (!TABS.some(t => t[0] === S.tab)) S.tab = 'port';
      root.innerHTML = `<div class="toolbar"><div class="seg" id="bsTabs">${TABS.map(([k, l]) => `<button data-t="${k}" class="${S.tab === k ? 'on' : ''}">${l}</button>`).join('')}</div>
        <span class="muted small" id="bsSrc">Loading 20 years of US Treasury curves…</span></div><div id="bsBody"><div class="empty"><span class="spin"></span> Loading…</div></div>`;
      $('#bsTabs').addEventListener('click', e => { const b = e.target.closest('[data-t]'); if (!b) return; S.tab = b.dataset.t; U.store.set('bstrTab', S.tab); $$('#bsTabs button').forEach(x => x.classList.toggle('on', x === b)); this.show(); });
      try { this.h = await HUB.curveHistory(20); } catch (e) { const b = $('#bsBody'); if (b) b.innerHTML = `<div class="empty err">${esc(e.message)}</div>`; return; }
      if (!$('#bsBody')) return;
      $('#bsSrc').textContent = `${this.h.source}, ${this.h.dates[0]} to ${this.h.dates[this.h.dates.length - 1]}. Bonds priced off today's curve; par-yield changes applied as zero-rate changes.`;
      this.prepCurve(); this.recalc(); this.show();
    },
    destroy() {},
    prepCurve() {
      const h = this.h;
      this.full = { tenors: h.tenors, dates: h.dates, Y: h.rows };                // with gaps, for history
      const m = C.matrix(h, [0.25, 0.5, 1, 2, 3, 5, 7, 10, 20, 30]), cut = new Date(Date.parse(m.dates[m.dates.length - 1]) - 3 * 365.25 * 864e5).toISOString().slice(0, 10);
      const keep = m.dates.map((d, i) => d >= cut ? i : -1).filter(i => i >= 0);
      this.pca = C.pca({ tenors: m.tenors, dates: keep.map(i => m.dates[i]), Y: keep.map(i => m.Y[i]) });
      const last = m.Y[m.Y.length - 1]; this.today = m.dates[m.dates.length - 1];
      this.par = m.tenors.map((t, j) => [t, last[j]]);
      const bs = C.bootstrap(this.par); this.zero = bs.zero; this.curve = bs;
    },
    recalc() { this.P = B.portfolio(S.port, this.zero); },
    show() {
      const body = $('#bsBody'); if (!body) return;
      if (S.tab === 'guide') return this.guide(body);
      if (!this.P) return;
      try { this[S.tab](body); } catch (e) { body.innerHTML = `<div class="empty err">${esc(e.message)}</div>`; console.error(e); }
    },
    strip() { const P = this.P; return `<div class="kvgrid c5 strip">${kv('Market value', usd(P.mv), 'key')}${kv('DV01', usd(P.dv01) + ' / bp')}${kv('Modified duration', P.dur.toFixed(2))}${kv('Convexity', P.conv.toFixed(1))}${kv('Curve date', this.today)}</div>`; },

    // ------------------------------------------------------------------ portfolio
    port(body) {
      const col = CK.colors(), P = this.P;
      body.innerHTML = `${this.strip()}<div class="grid g2">
          ${panel('Positions', `<div class="tblwrap"><table class="tbl"><thead><tr><th>Name</th><th class="r">Face ($m)</th><th class="r">Coupon %</th><th class="r">Maturity (y)</th><th class="r">Spread (bp)</th><th class="r">Price</th><th class="r">Value</th><th class="r">Duration</th><th class="r">DV01</th><th></th></tr></thead><tbody>
            ${S.port.map((p, i) => { const r = p.face && p.mat > 0 ? B.risk(p, this.zero) : {}; return `<tr><td><input class="txt xs" data-i="${i}" data-k="name" value="${esc(p.name)}" style="width:120px"></td><td class="r"><input class="num xs" data-i="${i}" data-k="face" type="number" step="0.5" value="${p.face / 1e6}"></td><td class="r"><input class="num xs" data-i="${i}" data-k="cpn" type="number" step="0.125" value="${p.cpn}"></td><td class="r"><input class="num xs" data-i="${i}" data-k="mat" type="number" step="0.5" min="0.5" value="${p.mat}"></td><td class="r"><input class="num xs" data-i="${i}" data-k="spr" type="number" step="5" value="${p.spr || 0}"></td>
              <td class="r">${r.price ? r.price.toFixed(3) : '—'}</td><td class="r">${usd(r.mv)}</td><td class="r">${r.dur ? r.dur.toFixed(2) : '—'}</td><td class="r">${usd(r.dv01)}</td><td><button class="btn ghost sm" data-rm="${i}" title="Remove">×</button></td></tr>`; }).join('')}</tbody></table></div>
            <div class="row"><button class="btn sm" id="bsAdd">Add bond</button><button class="btn ghost sm" id="bsReset">Reset example</button></div>
            <p class="hint">Fixed-coupon bonds with semiannual coupons, priced as the present value of their cash flows off today's Treasury zero curve (bootstrapped from par yields) plus the spread. Face is negative for a short position. Prices are dirty (include accrued interest).</p>`)}
          ${panel('Key-rate DV01: where the risk sits on the curve', `<div class="cv"><canvas id="bsKrd"></canvas></div><p class="hint">Dollar loss for a 1bp rise in each key tenor alone (triangular bumps between neighbouring tenors). They add up to the total DV01 of ${usd(P.dv01)}. A barbell and a bullet with the same duration have very different key-rate profiles, and so very different losses in a twist.</p>`)}
        </div>`;
      CK.bars($('#bsKrd'), { labels: P.keys.map(tl), values: P.krd, fmt: v => usd(v), colors: P.krd.map(v => v >= 0 ? col.accent : col.down) });
      body.querySelectorAll('[data-i]').forEach(el => el.addEventListener('change', () => { const p = S.port[+el.dataset.i], k = el.dataset.k; p[k] = k === 'name' ? el.value : k === 'face' ? +el.value * 1e6 : +el.value; this.save(); }));
      body.querySelectorAll('[data-rm]').forEach(el => el.addEventListener('click', () => { S.port.splice(+el.dataset.rm, 1); this.save(); }));
      $('#bsAdd').onclick = () => { S.port.push({ name: 'New bond', face: 1e6, cpn: 4, mat: 5, spr: 0 }); this.save(); };
      $('#bsReset').onclick = () => { S.port = JSON.parse(JSON.stringify(DEFAULT)); this.save(); };
    },
    save() { U.store.set('bstrPort', S.port); this.recalc(); this.show(); },

    // ------------------------------------------------------------------ scenarios
    scn(body) {
      const col = CK.colors(), P = this.P, keys = B.KEYS, sh = f => keys.map(k => [k, f(k)]);
      const run = (shift, spr = 0) => B.scenario(S.port, this.zero, shift, 0).pnl + (spr ? this.creditPnl(shift, spr) : 0);
      const par = [-200, -100, -50, -25, 25, 50, 100, 200].map(d => { const full = run(sh(() => d)), a = B.approx(P, d); return { d, full, dur: a.dur, dc: a.durConv }; });
      const twist = [['Bear steepener: 2y +0, 30y +50bp', k => k <= 2 ? 0 : Math.min(50, (k - 2) / 28 * 50)], ['Bull flattener: 2y +0, 30y −50bp', k => k <= 2 ? 0 : -Math.min(50, (k - 2) / 28 * 50)],
        ['Bear flattener: 2y +75, 30y +25bp', k => 75 - Math.min(50, Math.max(0, (k - 2) / 28 * 50))], ['Bull steepener: 2y −75, 30y −25bp', k => -75 + Math.min(50, Math.max(0, (k - 2) / 28 * 50))],
        ['Belly up: 5–7y +25bp, wings 0', k => k >= 3 && k <= 10 ? 25 * (1 - Math.abs(k - 6) / 4) : 0]].map(([n, f]) => ({ n, shift: sh(f), pnl: run(sh(f)) }));
      const pcaS = this.pca ? [0, 1, 2].flatMap(f => [2, -2].map(k => { const s = C.pcaShock(this.pca, f, k, 21); const shift = keys.map(t => [t, B.interp(s.map(x => [x.t, x.bp]), t)]); return { n: `${['Level', 'Slope', 'Curvature'][f]} ${k > 0 ? '+' : '−'}2σ (1 month)`, shift, pnl: run(shift) }; })) : [];
      const credit = this.creditPnl(null, S.spr);
      const all = [...twist, ...pcaS], worst = all.reduce((a, b) => (b.pnl < a.pnl ? b : a), all[0]);
      body.innerHTML = `${this.strip()}<div class="grid g2">
          ${panel('Parallel shifts: full repricing vs approximations', `<div class="tblwrap"><table class="tbl"><thead><tr><th class="r">Shift</th><th class="r">Full repricing</th><th class="r">% of value</th><th class="r">Duration only</th><th class="r">Duration + convexity</th><th class="r">Convexity effect</th></tr></thead><tbody>${par.map(r => `<tr><td class="r">${r.d > 0 ? '+' : ''}${r.d}bp</td><td class="r ${U.cls(r.full)}"><b>${usdS(r.full)}</b></td><td class="r">${pct(r.full / P.mv)}</td><td class="r muted">${usdS(r.dur)}</td><td class="r">${usdS(r.dc)}</td><td class="r">${usdS(r.full - r.dur)}</td></tr>`).join('')}</tbody></table></div>
            <div class="cv sm"><canvas id="bsPar"></canvas></div><p class="hint">Positive convexity makes losses smaller and gains bigger than duration alone predicts; the gap grows with the square of the move, which is why duration is fine for daily risk but not for a 200bp stress.</p>`)}
          ${panel('Curve twists and PCA factor shocks', `<div class="tblwrap"><table class="tbl"><thead><tr><th>Scenario</th><th class="r">P&amp;L</th><th class="r">% of value</th></tr></thead><tbody>${all.map(r => `<tr class="clk ${r === worst ? 'self' : ''}" data-n="${esc(r.n)}"><td>${esc(r.n)}</td><td class="r ${U.cls(r.pnl)}">${usdS(r.pnl)}</td><td class="r">${pct(r.pnl / P.mv)}</td></tr>`).join('')}</tbody></table></div>
            <div class="row mt"><span class="small muted">Credit spreads widen by</span><input class="num xs" id="bsSpr" type="number" step="25" value="${S.spr}"><span class="small muted">bp on bonds with a spread: <b class="${U.cls(credit)}">${usdS(credit)}</b></span></div>
            <div class="cv sm"><canvas id="bsTw"></canvas></div><p class="hint">PCA shocks use the factor volatilities of the last three years (see CRVM): a 2σ one-month move is roughly a 1-in-40 month. Highlighted: the worst scenario for this portfolio. Click a row to draw its curve change.</p>`)}
        </div>`;
      CK.xy($('#bsPar'), { series: [{ name: 'Full repricing', data: par.map(r => [r.d, r.full]), color: col.accent, width: 2, points: true }, { name: 'Duration only', data: par.map(r => [r.d, r.dur]), color: col.muted, dash: [4, 3] }, { name: 'Duration + convexity', data: par.map(r => [r.d, r.dc]), color: col.key, dash: [2, 2] }], hlines: [{ y: 0 }], xFmt: v => v + 'bp', yFmt: v => U.fmtBig(v, 1) });
      const draw = r => CK.xy($('#bsTw'), { series: [{ name: r.n + ' (bp)', data: r.shift, color: col.down, points: true, width: 2 }], hlines: [{ y: 0 }], xFmt: v => tl(+v.toFixed(2)), yFmt: v => v.toFixed(0), xTicks: [0.25, 2, 5, 10, 20, 30] });
      draw(worst);
      body.querySelectorAll('[data-n]').forEach(el => el.addEventListener('click', () => { const r = all.find(x => x.n === el.dataset.n); body.querySelectorAll('[data-n]').forEach(x => x.classList.toggle('self', x === el)); draw(r); }));
      $('#bsSpr').addEventListener('change', e => { S.spr = +e.target.value || 0; U.store.set('bstrSpr', S.spr); this.show(); });
    },
    /** P&L of widening spreads by `bp` on positions that carry a spread (credit), with an optional curve shift. */
    creditPnl(shift, bp) {
      let pnl = 0; S.port.filter(p => p.face && p.mat > 0 && (p.spr || 0) > 0).forEach(p => { const q = p.face / 100; pnl += (B.price(p, this.zero, shift, bp) - B.price(p, this.zero, shift)) * q; });
      return pnl;
    },

    // ------------------------------------------------------------------ history & VaR
    hist(body) {
      const col = CK.colors(), P = this.P, ep = EPISODES.map(([n, a, b, why]) => { const c = B.changeBetween(this.full, a, b); return c ? { n, why, ...c, pnl: B.scenario(S.port, this.zero, c.shift).pnl } : { n, why, missing: true }; });
      const hs = B.historicalShifts(this.full, S.h).map(x => ({ ...x, pnl: B.krdPnl(P, x.shift) })), pn = hs.map(x => x.pnl), vr = B.varES(pn);
      const worst = [...hs].sort((a, b) => a.pnl - b.pnl), picks = []; worst.forEach(w => { if (picks.length < 6 && !picks.some(p => Math.abs(Date.parse(p.date) - Date.parse(w.date)) < 60 * 864e5)) picks.push(w); });
      const mcN = this.pca ? B.factorMC(P, this.pca, { h: S.h, n: 20000, seed: 5 }) : [], mcT = this.pca ? B.factorMC(P, this.pca, { h: S.h, n: 20000, seed: 6, df: 4 }) : [];
      const vN = mcN.length ? B.varES(mcN) : null, vT = mcT.length ? B.varES(mcT) : null;
      body.innerHTML = `${this.strip()}<div class="grid g2">
          ${panel('Historical episodes replayed on today\'s portfolio', `<div class="tblwrap"><table class="tbl"><thead><tr><th>Episode</th><th>Dates</th><th class="r">2y</th><th class="r">10y</th><th class="r">30y</th><th class="r">P&amp;L</th><th class="r">%</th></tr></thead><tbody>${ep.map(e => e.missing ? `<tr><td>${esc(e.n)}</td><td colspan="6" class="muted small">outside the loaded history</td></tr>` : `<tr title="${esc(e.why)}"><td>${esc(e.n)}</td><td class="small muted">${e.from} → ${e.to}</td>${[2, 10, 30].map(k => { const v = e.shift.find(s => s[0] === k)[1]; return `<td class="r">${v > 0 ? '+' : ''}${v.toFixed(0)}</td>`; }).join('')}<td class="r ${U.cls(e.pnl)}"><b>${usdS(e.pnl)}</b></td><td class="r">${pct(e.pnl / P.mv, 1)}</td></tr>`).join('')}</tbody></table></div>
            <p class="hint">The actual change in the Treasury curve over each episode (bp), applied instantly to today's portfolio and fully repriced. Hover a row for what happened. Spreads are held constant, so corporate bonds' credit losses in 2008 and 2020 are not included: add them with the credit-spread input on the Scenarios tab.</p>`)}
          ${panel(`Value at risk over ${S.h} trading days`, `<div class="row mb"><span class="small muted">Horizon</span><div class="seg" id="bsH">${[[1, '1 day'], [10, '10 days'], [21, '1 month'], [63, '3 months']].map(([v, l]) => `<button data-h="${v}" class="${S.h === v ? 'on' : ''}">${l}</button>`).join('')}</div></div>
            <div class="tblwrap"><table class="tbl"><thead><tr><th>Method</th><th class="r">VaR 95%</th><th class="r">ES 95%</th><th class="r">VaR 99%</th><th class="r">ES 99%</th></tr></thead><tbody>
              <tr><td>Historical simulation (${hs.length.toLocaleString()} windows since ${hs.length ? hs[0].date.slice(0, 4) : '—'})</td>${vr.map(v => `<td class="r">${usd(v.var)}</td><td class="r">${usd(v.es)}</td>`).join('')}</tr>
              ${vN ? `<tr><td>PCA Monte Carlo, normal (3 factors, last 3 years)</td>${vN.map(v => `<td class="r">${usd(v.var)}</td><td class="r">${usd(v.es)}</td>`).join('')}</tr>` : ''}
              ${vT ? `<tr><td>PCA Monte Carlo, fat tails (Student-t, 4 df)</td>${vT.map(v => `<td class="r">${usd(v.var)}</td><td class="r">${usd(v.es)}</td>`).join('')}</tr>` : ''}</tbody></table></div>
            <div class="cv"><canvas id="bsHs"></canvas></div>
            <p class="hint">Historical simulation applies every overlapping ${S.h}-day curve change since the start of the data to today's key-rate DV01s and convexity. It keeps real fat tails and regime shifts but weights 2008 the same as last month. The PCA Monte Carlo reflects recent volatility only; Student-t draws show how much fatter tails add. Expected shortfall (ES) is the average loss beyond VaR.</p>`)}
        </div>
        ${panel(`Worst ${S.h}-day windows in the history`, `<div class="tblwrap"><table class="tbl"><thead><tr><th>Window</th>${B.KEYS.map(k => `<th class="r">${tl(k)}</th>`).join('')}<th class="r">P&amp;L</th></tr></thead><tbody>${picks.map(w => `<tr><td class="small">${w.from} → ${w.date}</td>${w.shift.map(v => `<td class="r ${v > 0 ? 'down' : 'up'}">${v.toFixed(0)}</td>`).join('')}<td class="r down"><b>${usdS(w.pnl)}</b></td></tr>`).join('')}</tbody></table></div><p class="hint">The six worst non-overlapping windows for this portfolio: they reveal which kind of move hurts it most (parallel sell-offs, steepeners or front-end shocks).</p>`)}`;
      CK.hist($('#bsHs'), { values: pn, bins: 70, color: col.accent, xFmt: v => U.fmtBig(v, 1), vlines: [{ x: -vr[0].var, label: 'VaR 95', color: col.key }, { x: -vr[1].var, label: 'VaR 99', color: col.down }] });
      $('#bsH').addEventListener('click', e => { const b = e.target.closest('[data-h]'); if (!b) return; S.h = +b.dataset.h; U.store.set('bstrH', S.h); this.show(); });
    },

    // ------------------------------------------------------------------ hedging
    hedge(body) {
      const col = CK.colors(), P = this.P, hd = this.pca ? B.factorHedge(P, this.pca, this.zero, [2, 10, 30]) : null;
      const dvHedge = (() => { const b = { mat: 10, cpn: B.parYield(this.zero, 10) * 100, face: 1e6 }, r = B.risk(b, this.zero); return { cpn: b.cpn, face: -P.dv01 / r.dv01 * 1e6 }; })();
      body.innerHTML = `${this.strip()}<div class="grid g2">
          ${panel('Level, slope and curvature hedge with 2y, 10y and 30y par bonds', hd ? `<div class="tblwrap"><table class="tbl"><thead><tr><th>Hedge bond</th><th class="r">Coupon (par)</th><th class="r">Face to trade</th><th class="r">DV01</th></tr></thead><tbody>${hd.inst.map(x => `<tr><td>${x.T}-year Treasury</td><td class="r">${x.cpn.toFixed(3)}%</td><td class="r ${U.cls(x.face)}"><b>${x.face < 0 ? 'Sell ' : 'Buy '}${usd(Math.abs(x.face))}</b></td><td class="r">${usd(x.dv01)}</td></tr>`).join('')}</tbody></table></div>
              <table class="tbl"><thead><tr><th>Exposure ($ per 1 unit of factor)</th><th class="r">Before</th><th class="r">After</th></tr></thead><tbody>${['Level', 'Slope', 'Curvature'].map((n, f) => `<tr><td>${n}</td><td class="r">${usd(hd.before[f])}</td><td class="r">${usd(hd.after[f])}</td></tr>`).join('')}</tbody></table>
              <div class="cv sm"><canvas id="bsHk"></canvas></div>
              <p class="hint">Solves for the three hedge notionals that set the portfolio's sensitivity to each PCA factor to zero. What remains is exposure to the smaller factors and to spreads. Factors re-estimated over a different window give different hedges: re-hedge as they drift.</p>` : '<div class="empty small">PCA unavailable.</div>')}
          ${panel('Simple DV01 hedge', `<div class="interp small"><p>To flatten total rate risk with a single 10-year par Treasury (coupon ${dvHedge.cpn.toFixed(3)}%): <b class="${U.cls(dvHedge.face)}">${dvHedge.face < 0 ? 'sell' : 'buy'} ${usd(Math.abs(dvHedge.face))}</b> face. With Treasury futures, divide by the contract DV01 (about $80 per 1bp for a 10-year note future at today's yields; see CTD for the exact cheapest-to-deliver DV01).</p>
            <p>A single-instrument DV01 hedge protects against parallel moves only: a steepener or flattener still produces P&amp;L because the portfolio's key-rate profile differs from the 10-year's. The three-bond factor hedge on the left fixes that, at the cost of more trades.</p>
            <p>Hedging also changes carry: selling Treasuries against a portfolio gives up roll-down and coupon. BMKT's trade lab shows carry and roll-down by tenor.</p></div>`)}
        </div>`;
      if (hd) CK.bars($('#bsHk'), { labels: P.keys.map(tl), values: hd.krdAfter, fmt: v => usd(v), colors: hd.krdAfter.map(v => v >= 0 ? col.accent : col.down) });
    },

    // ------------------------------------------------------------------ guide
    guide(body) {
      body.innerHTML = `<div class="grid g2">${panel('Methods', `<div class="interp small">
        <p><b>Pricing.</b> Each bond is a stream of semiannual coupons and principal, discounted at the Treasury zero rate for its date plus the bond's spread (continuous compounding). The zero curve is bootstrapped from today's par yields with log-linear discount factors.</p>
        <p><b>Risk.</b> DV01, duration and convexity by symmetric 1bp shifts; key-rate DV01s by triangular bumps at 3m, 6m, 1, 2, 3, 5, 7, 10, 20 and 30 years (Ho 1992).</p>
        <p><b>Scenarios.</b> Curve changes are given in bp at the key tenors, interpolated in between, and the portfolio is fully repriced. Historical episodes use the actual change in Treasury par yields between the two dates, applied as zero-rate changes (a close approximation for moderate moves).</p>
        <p><b>VaR.</b> Historical simulation: every overlapping h-day change since the data start, P&amp;L from key-rate DV01s plus convexity. Monte Carlo: three PCA factors with volatilities from the last three years, normal or Student-t.</p>
        <p><b>Limits.</b> Bullet bonds only (no calls, floaters or mortgages); spreads move only when you set them; no funding or carry over the horizon.</p></div>`)}
        ${panel('Further reading', `<div class="tblwrap"><table class="tbl"><tbody>${[
          ['Ho (1992)', 'Key rate durations: measures of interest rate risks', 'The key-rate DV01s used here.'],
          ['Litterman & Scheinkman (1991)', 'Common factors affecting bond returns', 'Level, slope, curvature and factor hedging.'],
          ['Basel Committee (2019)', 'Interest rate risk in the banking book (IRRBB)', 'Supervisory parallel, steepener, flattener and short-rate shocks banks must run.'],
          ['Jorion, Value at Risk (3rd ed.)', 'Historical simulation, Monte Carlo and expected shortfall', 'Reference for the VaR methods.'],
          ['Tuckman & Serrat, Fixed Income Securities', 'Duration, convexity, hedging with key rates and factors', 'The standard practitioner text.'],
        ].map(s => `<tr><td>${esc(s[0])}</td><td><i>${esc(s[1])}</i><div class="muted small wrap">${esc(s[2])}</div></td></tr>`).join('')}</tbody></table></div>`)}</div>`;
    },
  });
})();
