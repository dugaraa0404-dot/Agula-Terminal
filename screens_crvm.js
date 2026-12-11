/* ============================================================================
   Agula Terminal — CRVM: curve factors and short-rate simulation
   PCA of the US Treasury curve (level, slope, curvature; rich / cheap tenors; factor
   scenarios), Vasicek and CIR fitted to the 3-month bill, Hull–White fitted to today's curve,
   and Monte Carlo of the short rate and of future 2- and 10-year yields under each model.
   Source: US Treasury daily par yield curve (no FRED).
   ========================================================================== */
'use strict';

(() => {
  const { panel, kv, $, $$ } = APP;
  const esc = U.esc, C = CRVE, DAY = 864e5;
  const ym = d => String(d).slice(0, 7);
  const tl = t => t < 1 ? Math.round(t * 12) + 'm' : t + 'y';
  const pc = (x, d = 2) => x == null || !isFinite(x) ? '—' : (x * 100).toFixed(d) + '%';   // decimals → %
  const bp = (x, d = 0) => { if (x == null || !isFinite(x)) return '—'; const v = +x.toFixed(d); return (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(d) + 'bp'; };
  const TENORS = [0.25, 0.5, 1, 2, 3, 5, 7, 10, 20, 30];
  const TABS = [['pca', 'Curve factors (PCA)'], ['sr', 'Short-rate models'], ['scn', 'Factor scenarios'], ['guide', 'Methods']];
  const FN = ['Level', 'Slope', 'Curvature'];
  const S = { tab: U.store.get('crvmTab', 'pca'), win: U.store.get('crvmWin', 3), model: U.store.get('crvmModel', 'hw'), T: U.store.get('crvmT', 1), hw: U.store.get('crvmHw', null) };

  APP.register('CRVM', {
    title: 'Curve factors & short-rate simulation · PCA, Vasicek, CIR, Hull–White', global: true,
    async render(root) {
      if (!TABS.some(t => t[0] === S.tab)) S.tab = 'pca';
      root.innerHTML = `<div class="toolbar"><div class="seg" id="cmTabs">${TABS.map(([k, l]) => `<button data-t="${k}" class="${S.tab === k ? 'on' : ''}">${l}</button>`).join('')}</div>
        <span class="small muted">Window</span><div class="seg" id="cmWin">${[[1, '1y'], [3, '3y'], [6, 'All']].map(([v, l]) => `<button data-w="${v}" class="${S.win === v ? 'on' : ''}">${l}</button>`).join('')}</div>
        <span class="muted small" id="cmSrc">Loading the US Treasury curve history…</span></div><div id="cmBody"><div class="empty"><span class="spin"></span> Loading…</div></div>`;
      $('#cmTabs').addEventListener('click', e => { const b = e.target.closest('[data-t]'); if (!b) return; S.tab = b.dataset.t; U.store.set('crvmTab', S.tab); $$('#cmTabs button').forEach(x => x.classList.toggle('on', x === b)); this.show(); });
      $('#cmWin').addEventListener('click', e => { const b = e.target.closest('[data-w]'); if (!b) return; S.win = +b.dataset.w; U.store.set('crvmWin', S.win); $$('#cmWin button').forEach(x => x.classList.toggle('on', x === b)); this.prep(); this.show(); });
      try { this.h = await HUB.curveHistory(); } catch (e) { const b = $('#cmBody'); if (b) b.innerHTML = `<div class="empty err">${esc(e.message)}</div>`; return; }
      if (!$('#cmBody')) return;
      $('#cmSrc').textContent = `${this.h.source}, ${this.h.dates[0]} to ${this.h.dates[this.h.dates.length - 1]}${this.h.errors.length ? ' · ' + this.h.errors.length + ' year(s) missing' : ''}`;
      this.prep(); this.show();
    },
    destroy() {},
    prep() {
      if (!this.h) return;
      const full = C.matrix(this.h, TENORS), cut = new Date(Date.parse(full.dates[full.dates.length - 1]) - S.win * 365.25 * DAY).toISOString().slice(0, 10);
      const keep = full.dates.map((d, i) => d >= cut ? i : -1).filter(i => i >= 0);
      this.m = { tenors: full.tenors, dates: keep.map(i => full.dates[i]), Y: keep.map(i => full.Y[i]) };
      this.p = C.pca(this.m);
      const last = this.m.Y[this.m.Y.length - 1];
      this.par = this.m.tenors.map((t, j) => [t, last[j]]);
      this.curve = C.bootstrap(this.par);
      const r = this.m.Y.map(y => y[0] / 100);                      // 3-month bill as the short-rate proxy
      this.vas = C.fitVasicek(r); this.cir = C.fitCIR(r);
      this.hwP = S.hw || (this.vas ? { a: U.clamp(this.vas.kappa, 0.02, 1.5), sigma: U.clamp(this.vas.sigma, 0.002, 0.03) } : { a: 0.1, sigma: 0.01 });
    },
    show() {
      const body = $('#cmBody'); if (!body) return;
      if (S.tab === 'guide') return this.guide(body);
      if (!this.p) { body.innerHTML = '<div class="empty">Not enough curve history yet.</div>'; return; }
      try { this[S.tab](body); } catch (e) { body.innerHTML = `<div class="empty err">${esc(e.message)}</div>`; console.error(e); }
    },

    // ------------------------------------------------------------------ PCA
    pca(body) {
      const col = CK.colors(), p = this.p, rc = C.richCheap(p), fcol = [col.accent, col.key, col.down];
      const sc = p.scores, lastS = sc[sc.length - 1], zs = [0, 1, 2].map(f => { const a = sc.map(s => s[f]), s = C.sd(a); return s > 0 ? (lastS[f] - C.mean(a)) / s : 0; });
      body.innerHTML = `<div class="kvgrid c4 strip">${FN.map((n, f) => kv(`${n} explains`, (p.share[f] * 100).toFixed(1) + '%', f ? '' : 'key')).join('')}${kv('First three together', ((p.share[0] + p.share[1] + p.share[2]) * 100).toFixed(1) + '%')}</div>
        <div class="grid g2">
          ${panel('Factor loadings: how each factor moves the curve', `<div class="cv"><canvas id="cmLd"></canvas></div><p class="hint">Each line is an eigenvector of the covariance of daily yield changes: the shape of a typical move. Level shifts every tenor the same way, slope moves the short and long ends in opposite directions, curvature moves the belly against the wings. Litterman &amp; Scheinkman (1991) found these three explain about 96–98% of Treasury moves; the window here gives ${((p.share[0] + p.share[1] + p.share[2]) * 100).toFixed(1)}%.</p>`)}
          ${panel('Explained variance and factor volatility', `<div class="cv sm"><canvas id="cmEv"></canvas></div><div class="tblwrap"><table class="tbl"><thead><tr><th>Factor</th><th class="r">Share</th><th class="r">Vol per day</th><th class="r">Vol per month</th><th class="r">Score today</th><th class="r">z (window)</th></tr></thead><tbody>${FN.map((n, f) => `<tr><td>${n}</td><td class="r">${(p.share[f] * 100).toFixed(1)}%</td><td class="r">${p.volBp[f].toFixed(1)}bp</td><td class="r">${(p.volBp[f] * Math.sqrt(21)).toFixed(0)}bp</td><td class="r">${lastS[f].toFixed(2)}</td><td class="r ${Math.abs(zs[f]) > 1.5 ? 'key' : ''}">${zs[f].toFixed(2)}</td></tr>`).join('')}</tbody></table></div>
            <p class="hint">Vol is the factor's standard deviation in bp of a unit-length move (loadings are unit vectors). Scores are today's curve projected on each factor, relative to the window's average curve.</p>`)}
        </div>
        <div class="grid g2">
          ${panel('Factor history', '<div class="cv tall"><canvas id="cmSc"></canvas></div><p class="hint">Level tracks the Fed cycle; slope falls into inversions (2022–24) and rises when the curve re-steepens; curvature is the belly versus the wings and often moves around policy turns.</p>')}
          ${panel('Rich / cheap against the three-factor curve', `<div class="tblwrap"><table class="tbl"><thead><tr><th>Tenor</th><th class="r">Yield</th><th class="r">Residual</th><th class="r">Typical (sd)</th><th class="r">z</th><th>Read</th></tr></thead><tbody>${rc.map((r, j) => `<tr><td>${tl(r.t)}</td><td class="r">${this.par[j][1].toFixed(2)}%</td><td class="r">${bp(r.resid, 1)}</td><td class="r muted">${r.sd.toFixed(1)}bp</td><td class="r ${Math.abs(r.z) > 1.5 ? 'key' : ''}">${r.z.toFixed(2)}</td><td class="small">${r.z > 1.5 ? 'cheap (yield high vs the curve)' : r.z < -1.5 ? 'rich (yield low vs the curve)' : ''}</td></tr>`).join('')}</tbody></table></div>
            <div class="cv sm"><canvas id="cmRc"></canvas></div><p class="hint">Residual = actual yield − the curve rebuilt from level, slope and curvature. A tenor far above its usual residual is cheap relative to its neighbours; relative-value desks buy it against a duration-matched butterfly. Residuals mean-revert but can persist when supply or demand (auctions, index buying) is the cause.</p>`)}
        </div>`;
      CK.xy($('#cmLd'), { series: FN.map((n, f) => ({ name: n, data: p.tenors.map((t, j) => [t, p.loadings[f][j]]), color: fcol[f], points: true, width: 2 })), hlines: [{ y: 0 }], xFmt: v => tl(+v.toFixed(2)), yFmt: v => v.toFixed(2), xTicks: [0.25, 2, 5, 10, 20, 30] });
      CK.bars($('#cmEv'), { labels: p.allShares.slice(0, 6).map((_, i) => 'PC' + (i + 1)), values: p.allShares.slice(0, 6).map(v => v * 100), fmt: v => v.toFixed(1) + '%', horizontal: true, colors: p.allShares.slice(0, 6).map((_, i) => i < 3 ? fcol[i] : col.muted) });
      const ts = p.dates.map(d => Date.parse(d + 'T00:00:00Z'));
      CK.xy($('#cmSc'), { series: FN.map((n, f) => ({ name: n, data: sc.map((s, i) => [ts[i], s[f]]), color: fcol[f] })), hlines: [{ y: 0 }], xFmt: t => new Date(t).toISOString().slice(0, 7), yFmt: v => v.toFixed(1) });
      CK.bars($('#cmRc'), { labels: rc.map(r => tl(r.t)), values: rc.map(r => r.z), fmt: v => v.toFixed(2), colors: rc.map(r => r.z > 0 ? col.down : col.up) });
    },

    // ------------------------------------------------------------------ short-rate models
    sr(body) {
      const col = CK.colors(), v = this.vas, c = this.cir, hw = this.hwP, taus = [0.25, 0.5, 1, 2, 3, 5, 7, 10, 20, 30];
      const hl = k => k > 0 ? (Math.log(2) / k).toFixed(1) + 'y' : '—';
      body.innerHTML = `<div class="grid g2">
          ${panel('Fitted short-rate models (3-month bill as the short rate)', `<div class="tblwrap"><table class="tbl"><thead><tr><th>Model</th><th class="r">Speed κ (a)</th><th class="r">Half-life</th><th class="r">Long-run θ</th><th class="r">Vol σ</th><th>Notes</th></tr></thead><tbody>
              <tr><td>Vasicek</td><td class="r">${v ? v.kappa.toFixed(3) : '—'}</td><td class="r">${v ? hl(v.kappa) : '—'}</td><td class="r">${v ? pc(v.theta) : '—'}</td><td class="r">${v ? bp(v.sigma * 1e4).replace('+', '') + '/yr' : '—'}</td><td class="small muted">Gaussian; rates can go negative</td></tr>
              <tr><td>CIR</td><td class="r">${c ? c.kappa.toFixed(3) : '—'}</td><td class="r">${c ? hl(c.kappa) : '—'}</td><td class="r">${c ? pc(c.theta) : '—'}</td><td class="r">${c ? (c.sigma * 100).toFixed(2) + '·√r' : '—'}</td><td class="small muted">${c ? (c.feller ? 'Feller holds: r stays above 0' : 'Feller fails: r can touch 0') : ''}</td></tr>
              <tr><td>Hull–White</td><td class="r"><input class="num xs" id="cmA" type="number" step="0.01" min="0.01" value="${hw.a.toFixed(3)}"></td><td class="r">${hl(hw.a)}</td><td class="r muted">fits today's curve</td><td class="r"><input class="num xs" id="cmS" type="number" step="0.001" min="0.001" value="${hw.sigma.toFixed(4)}"></td><td class="small muted">θ(t) chosen so the model reprices every zero bond today</td></tr></tbody></table></div>
            <p class="hint">Vasicek and CIR are fitted by regression on the daily 3-month bill over the window: they describe the statistical (real-world) dynamics and ignore the term premium, so their implied curves differ from the market's. Hull–White takes today's curve as given and only needs a mean-reversion speed and a volatility (defaults from the Vasicek fit; edit them to test).</p>
            <div class="cv"><canvas id="cmMc"></canvas></div><p class="hint">Market zero curve (bootstrapped from today's par yields) against the curves Vasicek and CIR would price with no risk premium. The gap at the long end is roughly the term premium plus convexity.</p>`)}
          ${panel('Monte Carlo of the short rate', `<div class="row mb"><span class="small muted">Model</span><div class="seg" id="cmMod">${[['hw', 'Hull–White'], ['vasicek', 'Vasicek'], ['cir', 'CIR']].map(([k, l]) => `<button data-m="${k}" class="${S.model === k ? 'on' : ''}">${l}</button>`).join('')}</div>
              <span class="small muted">Horizon</span><div class="seg" id="cmT">${[1, 2, 5].map(t => `<button data-T="${t}" class="${S.T === t ? 'on' : ''}">${t}y</button>`).join('')}</div></div>
            <div class="cv"><canvas id="cmFan"></canvas></div><div id="cmSimOut"></div>`)}
        </div>
        ${panel('Distribution of the 10-year yield at the horizon', '<div class="cv"><canvas id="cmHist"></canvas></div><p class="hint">Each path ends with a short rate; the model\'s bond-price formula turns it into the whole curve at that date. One-factor models move every tenor with the same shock, so they understate slope changes: compare with the PCA, where slope and curvature are separate factors.</p>')}`;
      const zc = this.curve ? taus.map(t => [t, this.curve.zero(t) * 100]) : [];
      CK.xy($('#cmMc'), { series: [{ name: 'Market zero curve', data: zc, color: col.accent, width: 2, points: true },
        v ? { name: 'Vasicek', data: C.modelCurve('vasicek', v, taus).map(p => [p[0], p[1] * 100]), color: col.key, dash: [4, 3] } : null,
        c ? { name: 'CIR', data: C.modelCurve('cir', c, taus).map(p => [p[0], p[1] * 100]), color: col.down, dash: [2, 2] } : null].filter(Boolean), xFmt: v => tl(+v.toFixed(2)), yFmt: v => v.toFixed(2) + '%', xTicks: [0.25, 2, 5, 10, 20, 30] });
      const rerun = () => this.simRun();
      $('#cmMod').addEventListener('click', e => { const b = e.target.closest('[data-m]'); if (!b) return; S.model = b.dataset.m; U.store.set('crvmModel', S.model); $$('#cmMod button').forEach(x => x.classList.toggle('on', x === b)); rerun(); });
      $('#cmT').addEventListener('click', e => { const b = e.target.closest('[data-T]'); if (!b) return; S.T = +b.dataset.T; U.store.set('crvmT', S.T); $$('#cmT button').forEach(x => x.classList.toggle('on', x === b)); rerun(); });
      ['cmA', 'cmS'].forEach(id => $('#' + id).addEventListener('change', () => { const a = +$('#cmA').value, s = +$('#cmS').value; if (a > 0 && s > 0) { this.hwP = S.hw = { a, sigma: s }; U.store.set('crvmHw', S.hw); rerun(); } }));
      rerun();
    },
    simRun() {
      const out = $('#cmSimOut'); if (!out) return;
      const col = CK.colors(), kind = S.model, m = kind === 'hw' ? this.hwP : kind === 'cir' ? this.cir : this.vas;
      if (!m || (kind === 'hw' && !this.curve)) { out.innerHTML = '<div class="empty small">This model could not be fitted on the window.</div>'; return; }
      const r = C.simulate(kind, m, { T: S.T, dt: 1 / 52, n: 3000, seed: 17, tenors: [2, 10], curve: this.curve });
      const row = (name, d) => `<tr><td>${name}</td><td class="r">${pc(d.q05)}</td><td class="r">${pc(d.q25)}</td><td class="r key">${pc(d.q50)}</td><td class="r">${pc(d.q75)}</td><td class="r">${pc(d.q95)}</td><td class="r">${pc(d.mean)}</td></tr>`;
      out.innerHTML = `<div class="tblwrap"><table class="tbl"><thead><tr><th>In ${S.T}y</th><th class="r">5%</th><th class="r">25%</th><th class="r">Median</th><th class="r">75%</th><th class="r">95%</th><th class="r">Mean</th></tr></thead><tbody>${row('Short rate', r.rT)}${row('2-year yield', r.yields[0])}${row('10-year yield', r.yields[1])}</tbody></table></div>
        <p class="hint">${3000} paths, weekly steps${kind === 'cir' ? ', full-truncation Euler' : ', exact Gaussian steps'}. Chance the short rate ends below zero: ${(r.pNeg * 100).toFixed(1)}%. ${kind === 'hw' ? `Check: the simulated ${S.T}-year discount factor is ${r.dfMean.toFixed(5)} vs ${this.curve.df(S.T).toFixed(5)} from the market curve (they match by construction, up to sampling noise). Hull–White paths centre on the market forwards, i.e. they are risk-neutral and include the term premium.` : 'Vasicek and CIR paths drift towards the long-run θ estimated from history: a real-world forecast, not a market price.'}</p>`;
      CK.xy($('#cmFan'), { series: [
        { name: '95th', data: r.fan.map(f => [f[0], f[5] * 100]), color: col.dim, dash: [2, 2], width: 1 }, { name: '75th', data: r.fan.map(f => [f[0], f[4] * 100]), color: col.muted, width: 1 },
        { name: 'Median', data: r.fan.map(f => [f[0], f[3] * 100]), color: col.accent, width: 2 }, { name: '25th', data: r.fan.map(f => [f[0], f[2] * 100]), color: col.muted, width: 1 },
        { name: '5th', data: r.fan.map(f => [f[0], f[1] * 100]), color: col.dim, dash: [2, 2], width: 1 }], hlines: [{ y: 0 }], xFmt: v => v.toFixed(1) + 'y', yFmt: v => v.toFixed(2) + '%' });
      CK.hist($('#cmHist'), { values: Array.from(r.yields[1].samples, x => x * 100), bins: 60, color: col.accent, xFmt: v => v.toFixed(2) + '%', vlines: [{ x: this.par[this.par.length - 3][1], label: '10y today', color: col.key }] });
    },

    // ------------------------------------------------------------------ scenarios
    scn(body) {
      const col = CK.colors(), p = this.p, days = 21, sig = 2;
      const scen = [];
      FN.forEach((n, f) => { [sig, -sig].forEach(k => scen.push({ name: `${n} ${k > 0 ? '+' : '−'}${Math.abs(k)}σ`, sh: C.pcaShock(p, f, k, days) })); });
      // combined, signs chosen to make the classic named moves
      const comb = (name, ws) => ({ name, sh: p.tenors.map((t, j) => ({ t, bp: ws.reduce((s, w, f) => s + w * sig * p.volBp[f] * Math.sqrt(days) * p.loadings[f][j], 0) })) });
      scen.push(comb('Bear steepener (level +, slope +)', [1, 1, 0]), comb('Bull flattener (level −, slope −)', [-1, -1, 0]), comb('Bull steepener (level −, slope +)', [-1, 1, 0]), comb('Bear flattener (level +, slope −)', [1, -1, 0]));
      this.scen = scen; const pick = U.store.get('crvmScn', 0);
      body.innerHTML = `<div class="grid g2">
          ${panel(`Factor shocks over one month (${sig}σ)`, `<div class="tblwrap"><table class="tbl"><thead><tr><th>Scenario</th>${p.tenors.map(t => `<th class="r">${tl(t)}</th>`).join('')}</tr></thead><tbody>${scen.map((s, i) => `<tr class="clk ${i === pick ? 'self' : ''}" data-s="${i}"><td>${esc(s.name)}</td>${s.sh.map(x => `<td class="r ${x.bp > 0 ? 'down' : 'up'}">${x.bp.toFixed(0)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
            <p class="hint">Change in yield (bp) by tenor. A ${sig}σ factor move over ${days} trading days = ${sig} × daily factor vol × √${days} × loading. These are statistically plausible, internally consistent curve moves (the covariance across tenors is kept), which is why risk systems use PCA scenarios rather than arbitrary tenor bumps. Click a row to draw it.</p>`)}
          ${panel('Today\'s curve and the shocked curve', '<div class="cv tall"><canvas id="cmScn"></canvas></div>')}
        </div>`;
      const draw = i => {
        const s = scen[i];
        CK.xy($('#cmScn'), { series: [{ name: 'Today', data: this.par, color: col.accent, width: 2, points: true }, { name: s.name, data: this.par.map(([t, y], j) => [t, y + s.sh[j].bp / 100]), color: col.down, dash: [4, 3], points: true }],
          xFmt: v => tl(+v.toFixed(2)), yFmt: v => v.toFixed(2) + '%', xTicks: [0.25, 2, 5, 10, 20, 30] });
      };
      body.querySelectorAll('[data-s]').forEach(el => el.addEventListener('click', () => { U.store.set('crvmScn', +el.dataset.s); body.querySelectorAll('[data-s]').forEach(x => x.classList.toggle('self', x === el)); draw(+el.dataset.s); }));
      draw(Math.min(pick, scen.length - 1));
    },

    // ------------------------------------------------------------------ guide
    guide(body) {
      body.innerHTML = `<div class="grid g2">${panel('Methods', `<div class="interp small">
        <p><b>PCA.</b> Daily changes of ten Treasury par yields (3m to 30y) over the chosen window form a covariance matrix; its eigenvectors (Jacobi rotations) are the factor loadings and its eigenvalues their variances. Factor scores are today's demeaned curve projected on the loadings; the residual after three factors is the rich / cheap measure.</p>
        <p><b>Vasicek and CIR.</b> Fitted on the daily 3-month bill: Vasicek by the exact AR(1) form of the Ornstein–Uhlenbeck process, CIR by least squares on Δr/√r. Zero-coupon prices use the closed forms. CIR paths use full-truncation Euler (Lord, Koekkoek &amp; van Dijk 2010).</p>
        <p><b>Hull–White.</b> One-factor model dr = (θ(t) − a r)dt + σdW with θ(t) fitted to today's zero curve (bootstrapped from par yields, log-linear discount factors). Simulated as r = x + φ(t) with x an exact OU process; bond prices at the horizon use the analytical formula, so every path carries a whole curve.</p>
        <p><b>Limits.</b> Par yields are used as given (no smoothing). One-factor models cannot produce independent slope moves. Historical fits mix regimes when the window spans a hiking and a cutting cycle; try 1y and 3y windows.</p></div>`)}
        ${panel('Further reading', `<div class="tblwrap"><table class="tbl"><tbody>${[
          ['Litterman & Scheinkman (1991)', 'Common factors affecting bond returns', 'Level, slope and curvature explain almost all Treasury return variance.'],
          ['Vasicek (1977)', 'An equilibrium characterization of the term structure', 'Mean-reverting Gaussian short rate with closed-form bond prices.'],
          ['Cox, Ingersoll & Ross (1985)', 'A theory of the term structure of interest rates', 'Square-root diffusion: volatility scales with the rate level, no negative rates.'],
          ['Hull & White (1990)', 'Pricing interest-rate derivative securities', 'Time-dependent drift that fits the initial curve exactly; the workhorse for Bermudan swaptions and callable bonds.'],
          ['Diebold & Li (2006)', 'Forecasting the term structure of government bond yields', 'Dynamic Nelson–Siegel: a parametric cousin of the PCA factors (in BMOD).'],
          ['Brigo & Mercurio (2006)', 'Interest Rate Models: Theory and Practice', 'Reference text for every model here.'],
        ].map(s => `<tr><td>${esc(s[0])}</td><td><i>${esc(s[1])}</i><div class="muted small wrap">${esc(s[2])}</div></td></tr>`).join('')}</tbody></table></div>`)}</div>`;
    },
  });
})();
