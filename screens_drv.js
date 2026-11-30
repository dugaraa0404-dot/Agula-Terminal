/* ============================================================================
   Agula Terminal — DRV: options strategy lab
   Vol smile · term structure · 3D surface · a strategy optimizer that ranks structures under YOUR view ·
   editable legs with payoff today and at expiry · P&L grid · Greeks.
   The optimizer shows expected profit under the view you set. It does not know where the price is going.
   ========================================================================== */
'use strict';

(() => {
  const { panel, kv, $, $$ } = APP;
  const esc = U.esc, D = DERIV, R = RISKE, MULT = 100;
  const errBox = e => `<div class="empty err">${esc(e.message || e)}</div>`;
  const usd = (v, d = 0) => U.isNum(v) ? (v < 0 ? '−$' : '$') + U.fmt(Math.abs(v), d) : '—';
  const inf = (v, f) => v === Infinity ? 'unlimited' : v === -Infinity ? 'unlimited loss' : f(v);
  let ST = null, seq = 0;

  const ewmaVol = c => { let v = null; for (let i = 1; i < c.length; i++) { const r = Math.log(c[i] / c[i - 1]); v = v == null ? r * r : 0.94 * v + 0.06 * r * r; } return v == null ? NaN : Math.sqrt(v * 252); };
  function divYield(info, cls) {
    if (cls !== 'EQ' && cls !== 'ETF') return 0;
    let q = info && (info.trailingAnnualDividendYield ?? info.dividendYield); if (!U.isNum(q)) return 0; if (q > 0.25) q /= 100; return U.clamp(q, 0, 0.15);
  }
  const daysTo = exp => Math.max(1, Math.round((Date.parse(exp + 'T21:00:00Z') - Date.now()) / 864e5));

  APP.register('DRV', {
    title: 'Options strategy lab · optimizer, payoff, Greeks, vol surface',
    async render(root, { sym }) {
      const my = ++seq; this.root = root; this.sym = sym;
      root.innerHTML = `<div class="stack" id="drvTop">${panel('Options strategy lab', '<div class="muted small">Loading quote, history and the option chain…</div>')}</div><div id="drvRest"></div>`;
      try {
        const m = HUB.meta(sym), q = HUB.quote(sym) || await HUB.refreshQuote(sym);
        if (!q) throw new Error(`No quote for ${sym}.`);
        const [bars, info] = await Promise.all([HUB.history(sym, '1D'), HUB.profile(sym).catch(() => null)]);
        if (my !== seq) return;
        const c = bars.map(b => b.c), rv21 = R.realizedVol(c, 21), rv63 = R.realizedVol(c, 63), fc = ewmaVol(c), r = HUB.rf(), qd = divYield(info, m.cls);
        let ex = { status: 'unavailable', expirations: [] };
        try { ex = await HUB.expirations(sym); } catch (e) { /* synthetic below */ }
        ST = { sym, cls: m.cls, spot: q.last, bars, c, rv21, rv63, fc, r, q: qd, ex, synthetic: false, view: U.store.get('drvView', { score: 0 }), legs: [], slices: null, elapsed: 0, dv: 0, sel: null };
        ST.view.score = U.clamp(+ST.view.score || 0, -100, 100);
        const exps = (ex.expirations || []).filter(e => daysTo(e) >= 2);
        if (ex.status === 'ok' && exps.length) {
          ST.exps = exps; const pick = exps.find(e => daysTo(e) >= 28) || exps[exps.length - 1]; ST.exp = U.store.get('drvExp:' + sym, null); if (!exps.includes(ST.exp)) ST.exp = pick;
          await this.loadChain(my);
        } else this.useSynthetic(ex.status === 'none' ? `${sym} has no listed options.` : 'Option prices are not available from the data source right now.');
        if (my !== seq) return; this.paint();
      } catch (e) { if (my === seq) $('#drvTop').innerHTML = panel('Options strategy lab', errBox(e)); }
    },
    onSym() { APP.open('DRV'); },
    destroy() { seq++; },
    useSynthetic(why) {
      const S = ST; S.synthetic = true; S.why = why; S.exps = null; S.exp = null; S.days = 30; S.T = 30 / 365; const sg = U.isNum(S.fc) ? S.fc : S.rv21 || 0.3;
      S.chain = D.syntheticChain(S.spot, S.T, S.r, S.q, sg, -0.04); S.iv = sg;
    },
    async loadChain(my) {
      const S = ST; S.days = daysTo(S.exp); S.T = S.days / 365;
      try { S.chain = await HUB.chain(S.sym, S.exp); } catch (e) { if (my !== seq) return; this.useSynthetic(e.message); return; }
      S.synthetic = false; S.iv = D.atmIv(S.chain, S.spot) || S.fc || 0.3;
    },
    // ---------------------------------------------------------------------------------------------- the whole screen
    paint() {
      const S = ST, top = $('#drvTop'), rest = $('#drvRest'); if (!top) return;
      const em = D.expectedMove(S.spot, S.iv, S.T), pcr = D.putCallRatios(S.chain), mp = D.maxPain(S.chain), ivLo = D.ivAt(S.chain, S.spot, 0.9), ivHi = D.ivAt(S.chain, S.spot, 1.1);
      const rvPct = (() => { const v = []; for (let i = 21; i < S.c.length; i++) v.push(R.realizedVol(S.c.slice(0, i + 1), 21)); const ok = v.filter(U.isNum); return ok.length > 30 ? ok.filter(x => x <= S.iv).length / ok.length : null; })();
      const gex = S.synthetic ? null : D.gammaExposure(S.chain, S.spot, S.T, S.r, S.q);
      const premium = S.iv - S.fc, cheap = premium < -0.03, rich = premium > 0.03;
      top.innerHTML = (S.synthetic ? `<div class="warnbox small"><b>SYNTHETIC CHAIN.</b> ${esc(S.why)} Prices below come from Black-Scholes using ${U.fmtPct(S.iv, 0, false)} volatility (a recent-volatility estimate) and a mild put skew. They show how structures behave; they are NOT tradable quotes.</div>` : '') +
        panel(`${esc(S.sym)} options · ${S.synthetic ? 'synthetic' : esc(S.chain.source || 'Yahoo Finance')}`, `<div class="row wrap gap"><div class="field"><label>Expiry</label>${S.exps ? `<select id="drvExp">${S.exps.map(e => `<option value="${e}" ${e === S.exp ? 'selected' : ''}>${e} · ${daysTo(e)}d</option>`).join('')}</select>` : '<span class="mono">30 days (synthetic)</span>'}</div>
          <div class="field grow"><label>Your view on direction: <b id="drvVw">${viewTxt(S.view.score)}</b></label><input type="range" id="drvView" min="-100" max="100" step="5" value="${S.view.score}"></div>
          <div class="field"><label>&nbsp;</label><button class="btn ghost sm" id="drvFromDesk" title="Use the DESK's last conviction score for this symbol, if you ran it">Use DESK score</button></div></div>
          <div class="kvgrid c4">${kv('Spot', U.fmtPx(S.spot))}${kv('At-the-money IV', U.fmtPct(S.iv, 1, false))}${kv('Forecast vol (EWMA)', U.fmtPct(S.fc, 1, false))}${kv('Realised 21d / 63d', U.fmtPct(S.rv21, 0, false) + ' / ' + U.fmtPct(S.rv63, 0, false))}
          ${kv('IV minus forecast', (premium >= 0 ? '+' : '') + (premium * 100).toFixed(1) + ' pts', rich ? 'down' : cheap ? 'up' : '')}${kv('IV vs its 1y realised range', rvPct == null ? '—' : U.fmtPct(rvPct, 0, false) + ' percentile')}${kv('Expected move to expiry (1σ)', '±' + U.fmtPx(em.sd1) + ' (' + U.fmtPct(em.sd1 / S.spot, 1, false) + ')')}${kv('Straddle-implied move', '±' + U.fmtPx(em.straddle))}
          ${kv('Put / call open interest', pcr.oi == null ? '—' : pcr.oi.toFixed(2))}${kv('Put / call volume', pcr.vol == null ? '—' : pcr.vol.toFixed(2))}${kv('Max-pain strike', mp ? U.fmtPx(mp) : '—')}${kv('Skew: IV at 90% minus 110% strike', ivLo && ivHi ? ((ivLo - ivHi) * 100).toFixed(1) + ' pts' : '—')}
          ${gex ? kv('Net gamma ($ per 1% move)', (gex.net >= 0 ? '+' : '−') + '$' + U.fmt(Math.abs(gex.net) / 1e6, 1) + 'M', gex.net >= 0 ? 'up' : 'down') + kv('Gamma flip strike', gex.flip ? U.fmtPx(gex.flip) : '—') : ''}</div>
          <p class="hint">${rich ? 'Options look expensive against the recent-volatility forecast: structures that SELL premium have an edge only if volatility stays below what is priced in.' : cheap ? 'Options look cheap against the recent-volatility forecast: buying premium costs less than recent movement suggests.' : 'Implied and forecast volatility are close: no strong volatility edge either way.'} Gamma exposure assumes customers are long calls and short puts; that is a convention, not an observation of dealer books.</p>`);
      rest.innerHTML = `<div class="grid g2">${panel('Volatility smile', '<div class="cv"><canvas id="drvSmile"></canvas></div><p class="hint">Implied volatility by strike, out-of-the-money options. A steeper left side means the market pays more for downside protection.</p>')}
          ${panel('Term structure and 3D surface', `<div class="row"><button class="btn ghost sm" id="drvSurf">${S.slices ? 'Reload surface' : 'Load the 3D surface (about 10 requests)'}</button><span class="muted small" id="drvSurfSt"></span></div><div class="cv"><canvas id="drvTerm"></canvas></div>`)}</div>
        <div id="drvSurf3">${S.slices ? this.surfPanel() : ''}</div>
        ${panel('Strategy optimizer', '<div id="drvOpt"></div>', { badge: 'UNDER YOUR VIEW' })}
        <div id="drvBuild"></div>`;
      this.drawSmile(); this.drawTerm(); this.optimize(); this.wire(); if (S.slices) this.drawSurf();
    },
    wire() {
      const S = ST, e = $('#drvExp');
      if (e) e.addEventListener('change', async () => { S.exp = e.value; U.store.set('drvExp:' + S.sym, S.exp); S.slices = null; const my = seq; $('#drvOpt').innerHTML = '<div class="muted small">Loading chain…</div>'; await this.loadChain(my); if (my === seq) this.paint(); });
      $('#drvView').addEventListener('input', ev => { S.view.score = +ev.target.value; $('#drvVw').textContent = viewTxt(S.view.score); U.store.set('drvView', S.view); clearTimeout(this.vt); this.vt = setTimeout(() => this.optimize(), 120); });
      $('#drvFromDesk').addEventListener('click', () => {
        const j = U.store.get('deskJournal2', []).find(x => x.sym === S.sym);
        if (!j) { APP.toast(`No DESK run for ${S.sym} yet. Open DESK first.`, 'info'); return; }
        S.view.score = Math.round(j.score / 5) * 5; $('#drvView').value = S.view.score; $('#drvVw').textContent = viewTxt(S.view.score); U.store.set('drvView', S.view); this.optimize();
      });
      $('#drvSurf').addEventListener('click', () => this.loadSurface());
    },
    // ---------------------------------------------------------------------------------------------- charts
    drawSmile() {
      const S = ST, pts = [];
      S.chain.puts.filter(r => r.K <= S.spot && r.iv > 0.01).forEach(r => pts.push([r.K, r.iv * 100])); S.chain.calls.filter(r => r.K >= S.spot && r.iv > 0.01).forEach(r => pts.push([r.K, r.iv * 100]));
      pts.sort((a, b) => a[0] - b[0]); const cols = CK.colors();
      CK.xy($('#drvSmile'), { series: [{ name: 'Implied vol %', data: pts, color: cols.accent, points: true }], vlines: [{ x: S.spot, label: 'spot', color: cols.key }], xFmt: v => U.fmtPx(v), yFmt: v => v.toFixed(0) + '%', legend: false });
    },
    drawTerm() {
      const S = ST, cols = CK.colors(), el = $('#drvTerm'); let data = [];
      if (S.slices) data = S.slices.map(s => { const p = s.points.reduce((b, x) => (b == null || Math.abs(x[0] - 1) < Math.abs(b[0] - 1) ? x : b), null); return [daysTo(s.expiry), p[1] * 100]; }).filter(x => x[1] > 0);
      else data = [[S.days, S.iv * 100]];
      CK.xy(el, { series: [{ name: 'ATM implied vol %', data, color: cols.key, points: true }, { name: 'Forecast vol %', data: [[Math.min(...data.map(x => x[0])), S.fc * 100], [Math.max(...data.map(x => x[0]), S.days + 1), S.fc * 100]], color: cols.dim, dash: [5, 4] }], xFmt: v => Math.round(v) + 'd', yFmt: v => v.toFixed(0) + '%' });
    },
    async loadSurface() {
      const S = ST, st = $('#drvSurfSt'), my = seq; st.textContent = 'Loading…';
      if (S.synthetic) { st.textContent = 'Not available for a synthetic chain.'; return; }
      try { S.slices = await HUB.surface(S.sym, S.spot); } catch (e) { if (my === seq) st.textContent = e.message; return; }
      if (my !== seq) return; $('#drvSurf3').innerHTML = this.surfPanel(); this.drawTerm(); this.drawSurf(); st.textContent = `${S.slices.length} expiries.`;
    },
    surfPanel() { return panel('Implied-volatility surface', '<div class="cv xl"><canvas id="drvS3"></canvas></div><p class="hint">Strike (as % of spot) against days to expiry. Drag to rotate, wheel to zoom.</p>'); },
    drawSurf() {
      const S = ST; if (!S.slices || S.slices.length < 2) return;
      const xs = []; for (let m = 0.8; m <= 1.2001; m += 0.025) xs.push(+m.toFixed(3)); const sl = S.slices.map(s => ({ d: daysTo(s.expiry), p: s.points })).sort((a, b) => a.d - b.d);
      const at = (p, m) => { if (m < p[0][0] - 0.06 || m > p[p.length - 1][0] + 0.06) return null; let i = 0; while (i < p.length - 1 && p[i + 1][0] < m) i++; const a = p[i], b = p[Math.min(i + 1, p.length - 1)]; return a === b || b[0] === a[0] ? a[1] : a[1] + (b[1] - a[1]) * (m - a[0]) / (b[0] - a[0]); };
      const z = xs.map(m => sl.map(s => { const v = at(s.p, m); return v == null ? null : v * 100; }));
      const el = $('#drvS3'); if (!el) return;
      VIZ.surface3d(el, { xs, ys: sl.map(s => s.d), z, current: { x: 1, y: S.days }, xLabel: 'strike ÷ spot', yLabel: 'days to expiry', zLabel: 'IV %', xFmt: v => (v * 100).toFixed(0) + '%', yFmt: v => Math.round(v) + 'd', zFmt: v => v == null ? '—' : v.toFixed(0) + '%' });
    },
    // ---------------------------------------------------------------------------------------------- optimizer
    optimize() {
      const S = ST, el = $('#drvOpt'); if (!el) return;
      const cands = D.candidates(S.chain, S.spot, S.T, S.r, S.q, { sigma: S.iv });
      if (!cands.length) { el.innerHTML = '<p class="note">Not enough liquid strikes in this expiry to build structures. Try another expiry.</p>'; return; }
      const view = { ...D.viewFrom(S.view.score, S.fc, S.iv, S.T, (S.r || 0) - (S.q || 0)), r: S.r }; S.viewUsed = view;
      const res = D.optimize(cands, S.spot, view); S.res = res;
      const rows = res.map((x, i) => {
        const cost = x.a.cost * MULT, spread = x.legs.reduce((s, l) => s + (l.sp || 0) / 2 * l.qty, 0) * MULT, g = D.stratGreeks(x.legs, S.spot, S.r, S.q);
        return `<tr class="clk ${x.excluded ? 'dim' : ''} ${S.sel === x.key ? 'on' : ''}" data-k="${x.key}"><td class="key">${i + 1}</td><td><b>${esc(x.name)}</b><div class="small muted">${legTxt(x.legs)}</div></td><td class="r">${x.stock ? '—' : usd(cost)}${x.stock ? '' : `<div class="small muted">${cost >= 0 ? 'debit' : 'credit'}</div>`}</td>
          <td class="r up">${inf(x.a.maxProfit, v => usd(v * MULT))}</td><td class="r down">${inf(x.a.maxLoss, v => usd(v * MULT))}</td><td class="r">${x.a.breakevens.map(b => U.fmtPx(b)).join(' · ') || '—'}</td><td class="r">${U.fmtPct(x.st.pop, 0, false)}</td>
          <td class="r ${U.cls(x.st.ev)}">${usd(x.st.ev * MULT)}</td><td class="r ${U.cls(x.score)}">${x.excluded ? '—' : (x.score * 100).toFixed(1) + '%'}</td><td class="r small">Δ ${(g.delta * MULT).toFixed(0)}<br>ν ${(g.vega * MULT).toFixed(0)} · θ ${(g.theta * MULT).toFixed(1)}</td><td class="r small">${usd(spread)}</td></tr>`;
      }).join('');
      const best = res.find(x => !x.excluded);
      el.innerHTML = `<p class="note">Your view: <b>${viewTxt(S.view.score)}</b> → expected annual drift ${(view.mu * 100).toFixed(1)}% with ${U.fmtPct(view.sigma, 0, false)} volatility (half forecast, half implied), over ${S.days} days. Each row shows <b>one contract</b> (×${MULT}). <b>EV</b> is the average profit if the view is right about the distribution; <b>EV ÷ risk</b> divides it by the worst loss (or by the capital tied up for share-based and cash-secured structures). Structures with unlimited loss are listed last and never recommended.</p>
        <div class="tblwrap"><table class="tbl drvt"><thead><tr><th>#</th><th>Structure</th><th class="r">Cost</th><th class="r">Max profit</th><th class="r">Max loss</th><th class="r">Break-even</th><th class="r">Chance of profit</th><th class="r">EV</th><th class="r">EV ÷ risk</th><th class="r">Greeks (per contract)</th><th class="r" title="Cost of crossing half the bid-ask spread on every leg">Spread cost</th></tr></thead><tbody>${rows}</tbody></table></div>
        <p class="hint">${best ? `Top pick under this view: <b>${esc(best.name)}</b>. ` : ''}With a neutral view (0) the best structures are the ones whose edge comes from volatility, not direction; a neutral view expects the forward price (rate minus dividend), so no direction is assumed. When a put spread or a risk reversal still tops a neutral list, its edge is the <b>skew</b>: the market charges more for downside strikes than a bell-shaped distribution says they are worth, because crashes are more common than the bell curve allows. That premium is crash insurance, not free money. Probabilities assume a lognormal price with the volatility shown: real returns have fatter tails. Commissions, early assignment and taxes are not included.</p>`;
      el.onclick = ev => { const tr = ev.target.closest('[data-k]'); if (!tr) return; S.sel = tr.dataset.k; const x = S.res.find(y => y.key === S.sel); S.legs = x.legs.map(l => ({ ...l })); S.elapsed = 0; S.dv = 0; this.optimize(); this.build(); document.getElementById('drvBuild').scrollIntoView({ behavior: 'smooth', block: 'start' }); };
      if (!S.legs.length && best) { S.sel = best.key; S.legs = best.legs.map(l => ({ ...l })); const tr = el.querySelector(`[data-k="${best.key}"]`); if (tr) tr.classList.add('on'); }
      this.build();
    },
    // ---------------------------------------------------------------------------------------------- builder
    build() {
      const S = ST, box = $('#drvBuild'); if (!box) return;
      const strikes = [...new Set([...S.chain.calls.map(r => r.K), ...S.chain.puts.map(r => r.K)])].sort((a, b) => a - b), near = strikes.filter(k => Math.abs(k / S.spot - 1) < 0.4);
      const legRow = (l, i) => `<tr data-i="${i}"><td><select data-f="side"><option value="1" ${l.side > 0 ? 'selected' : ''}>Buy</option><option value="-1" ${l.side < 0 ? 'selected' : ''}>Sell</option></select></td>
        <td><select data-f="type"><option value="C" ${l.type === 'C' ? 'selected' : ''}>Call</option><option value="P" ${l.type === 'P' ? 'selected' : ''}>Put</option><option value="S" ${l.type === 'S' ? 'selected' : ''}>Shares</option></select></td>
        <td>${l.type === 'S' ? '<span class="muted">—</span>' : `<select data-f="K">${near.map(k => `<option value="${k}" ${k === l.K ? 'selected' : ''}>${U.fmtPx(k)}</option>`).join('')}</select>`}</td>
        <td><input class="num" type="number" data-f="qty" min="${l.type === 'S' ? 1 : 1}" step="1" value="${l.qty}" style="width:64px"></td><td><input class="num" type="number" data-f="prem" step="0.01" value="${(+l.prem).toFixed(2)}" style="width:84px"></td><td class="r">${U.fmtPct(l.iv, 0, false)}</td><td><button class="x" data-del title="Remove leg">×</button></td></tr>`;
      box.innerHTML = panel('Position builder', `<div class="grid botgrid"><div class="stack"><div class="tblwrap"><table class="tbl"><thead><tr><th>Side</th><th>Type</th><th>Strike</th><th>Qty</th><th>Price</th><th class="r">IV</th><th></th></tr></thead><tbody id="drvLegs">${S.legs.map(legRow).join('')}</tbody></table></div>
          <div class="row"><button class="btn ghost sm" id="drvAdd">Add leg</button><button class="btn ghost sm" id="drvClr">Clear</button><span class="muted small">Prices come from the chain (mid). Edit one to use your own fill.</span></div>
          <div class="fields"><div class="field span2"><label>Days from now (value "today" line): <b id="drvElV">${S.elapsed}</b> of ${S.days}</label><input type="range" id="drvEl" min="0" max="${S.days}" step="1" value="${S.elapsed}"></div>
          <div class="field span2"><label>Change in implied volatility: <b id="drvDvV">${S.dv >= 0 ? '+' : ''}${S.dv}</b> pts</label><input type="range" id="drvDv" min="-20" max="20" step="1" value="${S.dv}"></div></div>
          <div id="drvSum"></div></div>
          <div class="stack"><div class="cv xl"><canvas id="drvPay"></canvas></div><p class="hint">Solid line: profit or loss at expiry. Dashed: today's value after the days and volatility change chosen. Shaded band: ±1 expected move (market-implied). Per contract (×${MULT}).</p></div></div>
          <h4 class="subh">Profit or loss grid: price move × time</h4><div class="cv"><canvas id="drvGrid"></canvas></div>`);
      this.drawBuild();
      const body = $('#drvLegs');
      body.onchange = ev => {
        const tr = ev.target.closest('tr'), i = +tr.dataset.i, f = ev.target.dataset.f, l = S.legs[i]; if (!f) return;
        if (f === 'side') l.side = +ev.target.value; else if (f === 'qty') l.qty = Math.max(1, Math.round(+ev.target.value) || 1); else if (f === 'prem') l.prem = Math.max(0, +ev.target.value || 0);
        else if (f === 'type') { l.type = ev.target.value; if (l.type === 'S') { l.K = 0; l.prem = S.spot; } else { if (!l.K) l.K = nearestK(strikes, S.spot); this.reprice(l); } }
        else if (f === 'K') { l.K = +ev.target.value; this.reprice(l); }
        this.build();
      };
      body.onclick = ev => { if (ev.target.hasAttribute('data-del')) { S.legs.splice(+ev.target.closest('tr').dataset.i, 1); this.build(); } };
      $('#drvAdd').onclick = () => { const row = D.nearest(S.chain.calls, S.spot), m = D.mid(row); S.legs.push({ type: 'C', side: 1, K: row.K, qty: 1, prem: m ? m.px : 1, T: S.T, iv: row.iv > 0.01 ? row.iv : S.iv }); this.build(); };
      $('#drvClr').onclick = () => { S.legs = []; this.build(); };
      $('#drvEl').oninput = ev => { S.elapsed = +ev.target.value; $('#drvElV').textContent = S.elapsed; this.drawBuild(true); };
      $('#drvDv').oninput = ev => { S.dv = +ev.target.value; $('#drvDvV').textContent = (S.dv >= 0 ? '+' : '') + S.dv; this.drawBuild(true); };
    },
    reprice(l) {
      const S = ST, rows = l.type === 'C' ? S.chain.calls : S.chain.puts, row = rows.find(r => r.K === l.K), m = D.mid(row);
      l.prem = m ? m.px : D.price(l.type, S.spot, l.K, S.T, S.r, S.q, S.iv); l.iv = row && row.iv > 0.01 ? row.iv : S.iv; l.T = S.T;
    },
    drawBuild() {
      const S = ST, legs = S.legs, sum = $('#drvSum'), cols = CK.colors(); if (!sum) return;
      if (!legs.length) { sum.innerHTML = '<p class="note">Add a leg or pick a structure above.</p>'; const c = $('#drvPay'); if (c) CK.xy(c, { series: [{ data: [[0, 0], [1, 0]] }], legend: false }); return; }
      const a = D.analyse(legs, S.spot), view = S.viewUsed || { mu: 0, sigma: S.iv, T: S.T, r: S.r }, st = D.stats(legs, S.spot, view.mu, view.sigma, S.T, 1201, S.r), g = D.stratGreeks(legs, S.spot, S.r, S.q, S.elapsed / 365), em = D.expectedMove(S.spot, S.iv, S.T);
      const lo = Math.max(S.spot * 0.4, S.spot - 4 * em.sd1 * 1.0), hi = S.spot + 4 * em.sd1, n = 161, exp = [], now = [], tE = S.elapsed / 365, dv = S.dv / 100;
      for (let i = 0; i < n; i++) { const x = lo + (hi - lo) * i / (n - 1); exp.push([x, D.payoff(legs, x) * MULT]); now.push([x, D.valueNow(legs, x, S.r, S.q, tE, dv) * MULT]); }
      const el = $('#drvPay'); CK.xy(el, { series: [{ name: 'At expiry', data: exp, color: cols.up, width: 2.2 }, { name: S.elapsed || S.dv ? `After ${S.elapsed}d, IV ${S.dv >= 0 ? '+' : ''}${S.dv}` : 'Today', data: now, color: cols.accent, dash: [6, 4], width: 1.8 }], vlines: [{ x: S.spot, label: 'spot', color: cols.key }, ...a.breakevens.map(b => ({ x: b, label: 'BE', color: cols.dim }))], vbands: [{ x0: S.spot - em.sd1, x1: S.spot + em.sd1, color: cols.accent + '14' }], hlines: [{ y: 0, color: cols.muted, dash: [] }], xFmt: v => U.fmtPx(v), yFmt: v => usd(v), padL: 70 });
      const netD = g.delta * MULT, debit = a.cost * MULT, w = st.pop;
      sum.innerHTML = `<div class="kvgrid c2">${kv(debit >= 0 ? 'Debit (you pay)' : 'Credit (you receive)', usd(Math.abs(debit)))}${kv('Max profit', inf(a.maxProfit, v => usd(v * MULT)), 'up')}${kv('Max loss', inf(a.maxLoss, v => usd(v * MULT)), 'down')}${kv('Break-even', a.breakevens.map(b => U.fmtPx(b)).join(' · ') || '—')}
        ${kv('Chance of profit', U.fmtPct(w, 0, false))}${kv('Expected profit (your view)', usd(st.ev * MULT), U.cls(st.ev))}${kv('Worst 5% of outcomes, average', usd(st.cvar5 * MULT), 'down')}${kv('Std dev of profit', usd(st.sd * MULT))}
        ${kv('Delta (shares-equivalent)', netD.toFixed(0))}${kv('Gamma (per $1)', (g.gamma * MULT).toFixed(2))}${kv('Vega (per vol pt)', usd(g.vega * MULT, 0))}${kv('Theta (per day)', usd(g.theta * MULT, 0), U.cls(g.theta))}</div>
        ${a.unlimLoss ? '<p class="warnbox small">This position has UNLIMITED loss. A margin call or a gap can lose far more than any expected-value figure suggests.</p>' : ''}`;
      // grid
      const moves = [-0.15, -0.1, -0.05, -0.025, 0, 0.025, 0.05, 0.1, 0.15], fr = [0, 0.25, 0.5, 0.75, 1];
      const vals = moves.map(m => fr.map(f => D.valueNow(legs, S.spot * (1 + m), S.r, S.q, Math.min(S.T * f, S.T), dv) * MULT)), mx = Math.max(...vals.flat().map(Math.abs)) || 1;
      CK.heatmap($('#drvGrid'), { rows: moves.map(m => (m > 0 ? '+' : '') + (m * 100).toFixed(1) + '%'), cols: fr.map(f => f === 0 ? 'today' : f === 1 ? 'expiry' : Math.round(S.days * f) + 'd'), values: vals, color: v => { const k = Math.min(1, Math.abs(v) / mx); return v >= 0 ? `rgba(54,211,155,${0.1 + 0.6 * k})` : `rgba(255,99,120,${0.1 + 0.6 * k})`; }, fmt: v => usd(v), highlight: (i, j) => i === 4 && j === 0 });
    },
  });
  const nearestK = (ks, s) => ks.reduce((b, k) => (Math.abs(k - s) < Math.abs(b - s) ? k : b), ks[0]);
  const viewTxt = s => s === 0 ? 'neutral' : `${s > 0 ? 'bullish' : 'bearish'} ${Math.abs(s)}`;
  const legTxt = legs => legs.map(l => `${l.side > 0 ? '+' : '−'}${l.qty > 1 ? l.qty + '×' : ''}${l.type === 'S' ? 'shares' : U.fmtPx(l.K) + l.type}`).join(' ');
})();
