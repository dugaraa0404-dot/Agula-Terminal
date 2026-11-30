/* ============================================================================
   Agula Terminal — LAB: strategy research bench
   Scoreboard (every rule, default settings, in-sample vs out-of-sample) · one strategy in depth ·
   parameter map · walk-forward · bootstrap confidence ranges · regimes · ensemble · multiple-testing haircut.
   Next-open fills and costs on every change of position. Past behaviour of rules, not a forecast.
   ========================================================================== */
'use strict';

(() => {
  const { panel, kv, $, $$ } = APP;
  const esc = U.esc, L = LABE;
  const errBox = e => `<div class="empty err">${esc(e.message || e)}</div>`;
  const pc = (v, d = 1) => U.isNum(v) ? (v >= 0 ? '+' : '−') + (Math.abs(v) * 100).toFixed(d) + '%' : '—';
  const pu = (v, d = 0) => U.isNum(v) ? (v * 100).toFixed(d) + '%' : '—';
  const f2 = v => U.isNum(v) && isFinite(v) ? v.toFixed(2) : '—';
  const day = t => new Date(t).toISOString().slice(0, 10);
  const dropOpenBar = (bars, cls) => { const b = bars[bars.length - 1], w = cls === 'CRYPTO' ? 22 * 3600e3 : 9 * 3600e3; return b && Date.now() - b.t < w ? bars.slice(0, -1) : bars; };
  let S = null, seq = 0;
  const cfgGet = () => ({ costBps: 5, fill: 'open', key: 'SMA', ...U.store.get('labCfg', {}) });

  APP.register('LAB', {
    title: 'Strategy lab · scoreboard, walk-forward, bootstrap, parameter map',
    async render(root, { sym }) {
      const my = ++seq, m = HUB.meta(sym), cfg = cfgGet(); if (m.cls === 'CRYPTO' && cfg.costBps < 8 && !U.store.get('labCfg', null)) cfg.costBps = 10;
      root.innerHTML = `<div class="toolbar"><span class="muted small">Costs per side</span><input class="num" type="number" id="lbCost" min="0" max="100" step="1" value="${cfg.costBps}" style="width:64px"><span class="muted small">bp</span>
        <span class="muted small">Fills</span><div class="seg" id="lbFill"><button data-v="open" class="${cfg.fill === 'open' ? 'on' : ''}" title="Signal on a closed bar, trade at the next open">NEXT OPEN</button><button data-v="close" class="${cfg.fill === 'close' ? 'on' : ''}" title="Optimistic: trade at the very close the rule saw">SAME CLOSE</button></div><button class="btn ghost sm" id="lbGo">Run again</button></div><div id="lbBody">${panel('Strategy lab', '<div class="muted small">Loading daily history…</div>')}</div>`;
      const go = async () => {
        cfg.costBps = U.clamp(+$('#lbCost').value || 0, 0, 100); cfg.fill = $('#lbFill .on').dataset.v; U.store.set('labCfg', cfg);
        $('#lbBody').innerHTML = panel('Strategy lab', '<div class="muted small">Loading daily history…</div>');
        try { const raw = await HUB.history(sym, '1D'); if (my !== seq) return; const bars = dropOpenBar(raw.map(b => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v })).filter(b => b.o > 0 && b.c > 0), m.cls); if (bars.length < 300) throw new Error(`${sym} has only ${bars.length} daily bars; the lab needs about 300 (over a year).`); S = { sym, cls: m.cls, bars, ppy: m.cls === 'CRYPTO' ? 365 : 252, cfg, tried: new Set(), sel: cfg.key, params: null, wf: null }; this.paint(); }
        catch (e) { if (my === seq) $('#lbBody').innerHTML = panel('Strategy lab', errBox(e)); }
      };
      $('#lbGo').addEventListener('click', go); $('#lbFill').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; $$('#lbFill button').forEach(x => x.classList.toggle('on', x === b)); go(); }); $('#lbCost').addEventListener('change', go);
      go();
    },
    onSym() { APP.open('LAB'); },
    destroy() { seq++; },
    opts() { return { costBps: S.cfg.costBps, fill: S.cfg.fill, ppy: S.ppy }; },
    note(key, p) { S.tried.add(key + JSON.stringify(p || {})); },

    paint() {
      const o = this.opts(), bars = S.bars, rows = L.compare(bars, o); rows.forEach(r => this.note(r.key, r.params)); S.rows = rows;
      const bh = rows.find(r => r.key === 'BH'), years = (bars[bars.length - 1].t - bars[0].t) / (365.25 * 864e5), cols = CK.colors();
      const tbl = rows.map(r => { const m = r.m, ok = r.oosM && bh.oosM && r.oosM.sharpe > bh.oosM.sharpe; return `<tr class="clk ${r.key === S.sel ? 'on' : ''}" data-k="${r.key}"><td><b>${esc(r.label)}</b></td><td class="r ${U.cls(m.cagr)}">${pc(m.cagr)}</td><td class="r">${pu(m.vol)}</td><td class="r">${f2(m.sharpe)}</td><td class="r down">${pc(m.maxDD, 0)}</td><td class="r">${f2(m.calmar)}</td><td class="r">${pu(m.exposure)}</td><td class="r">${r.trades}</td><td class="r">${r.isM ? f2(r.isM.sharpe) : '—'}</td><td class="r ${ok ? 'up' : ''}"><b>${r.oosM ? f2(r.oosM.sharpe) : '—'}</b></td></tr>`; }).join('');
      $('#lbBody').innerHTML = `${panel(`${esc(S.sym)} · ${bars.length} daily bars, ${years.toFixed(1)} years (${day(bars[0].t)} → ${day(bars[bars.length - 1].t)})`, `<div class="tblwrap"><table class="tbl labt"><thead><tr><th>Strategy (default settings)</th><th class="r">CAGR</th><th class="r">Vol</th><th class="r">Sharpe</th><th class="r">Max DD</th><th class="r">Calmar</th><th class="r">In market</th><th class="r">Trades</th><th class="r" title="Sharpe over the first 60% of history">Sharpe, first 60%</th><th class="r" title="Sharpe over the last 40% of history. Settings were fixed in advance, so neither part was tuned.">Sharpe, last 40%</th></tr></thead><tbody>${tbl}</tbody></table></div>
        <p class="hint">Every rule is run once with its textbook settings (nothing was tuned on this symbol). Sorted by the last-40% Sharpe. <b>Buy and hold is the yardstick</b>: a rule that cannot beat it after costs, with less drawdown or better risk-adjusted return, is not adding value. Costs: ${S.cfg.costBps}bp per side; fills at the ${S.cfg.fill === 'open' ? 'next open' : 'same close (optimistic)'}. Click a row to study it.</p>
        <div class="cv tall"><canvas id="lbEq"></canvas></div>`)}
        <div id="lbSel"></div>`;
      const top = rows.filter(r => r.key !== 'BH').slice(0, 4), series = [{ name: 'Buy & hold', data: bh.eq.map((v, i) => [bars[i].t, v]).slice(1, -1), color: cols.dim, width: 2 }, ...top.map((r, i) => ({ name: r.label, data: r.eq.map((v, k) => [bars[k].t, v]).slice(1, -1), color: cols.series[(i + 1) % 8], width: 1.5 }))];
      CK.xy($('#lbEq'), { series, xFmt: t => new Date(t).toISOString().slice(0, 7), yFmt: v => v.toFixed(1) + '×', padL: 50 });
      $('#lbBody').querySelector('tbody').onclick = e => { const tr = e.target.closest('[data-k]'); if (!tr) return; S.sel = tr.dataset.k; S.params = null; S.wf = null; U.store.set('labCfg', { ...S.cfg, key: S.sel }); $$('.labt tr').forEach(x => x.classList.toggle('on', x === tr)); this.detail(); };
      this.detail();
    },

    // ---------------------------------------------------------------------------------------------- one strategy in depth
    detail() {
      const k = S.sel, st = L.STRATS[k], o = this.opts(), bars = S.bars, params = S.params || { ...st.params }; S.params = params;
      const b = L.backtest(bars, k, params, o); this.note(k, params); S.bt = b; const m = b.m, bh = L.backtest(bars, 'BH', null, o), cols = CK.colors();
      const pin = Object.keys(st.params).map(n => `<div class="field"><label>${n}</label><input class="num" type="number" data-p="${n}" value="${params[n]}" step="any" style="width:80px"></div>`).join('');
      const sig = L.latest(bars, k, params, S.ppy), nowTxt = sig.want > 0 ? (sig.want === 1 ? 'LONG' : 'LONG ×' + sig.want.toFixed(2)) : sig.want < 0 ? 'SHORT' : 'FLAT (cash)', chg = sig.want !== sig.prev ? ' · changed on the last bar' : '';
      const regimes = L.regimes(bars, b.ret, b.held, S.ppy), hc = L.haircut(m.sharpe, m.n, Math.max(S.tried.size, 1), S.ppy), tr = b.trades.slice(-14).reverse();
      $('#lbSel').innerHTML = panel(`${esc(st.label)}`, `<p class="note">${esc(st.desc)}</p><div class="row wrap">${pin}${pin ? '<button class="btn sm" id="lbRun">Run with these settings</button>' : ''}<span class="grow"></span><div class="sigbox"><span class="muted small">Latest signal</span><b class="${sig.want > 0 ? 'up' : sig.want < 0 ? 'down' : ''}">${nowTxt}</b><span class="muted small">${chg}</span></div></div>
        <div class="kpis">${[['CAGR', pc(m.cagr), U.cls(m.cagr)], ['Buy & hold', pc(bh.m.cagr), U.cls(bh.m.cagr)], ['Sharpe', f2(m.sharpe), ''], ['Sortino', f2(m.sortino), ''], ['Max drawdown', pc(m.maxDD, 0), 'down'], ['B&H max drawdown', pc(bh.m.maxDD, 0), 'down'], ['Calmar', f2(m.calmar), ''], ['Time in market', pu(m.exposure), ''], ['Hit rate (days in market)', pu(m.hit), ''], ['Profit factor', f2(m.profitFactor), ''], ['Trades', String(b.trades.length), ''], ['Turnover a year', m.turnover.toFixed(1) + '×', '']].map(([l, v, c]) => `<div class="kpi2"><span>${l}</span><b class="${c}">${v}</b></div>`).join('')}</div>
        <div class="grid g2"><div><div class="cv tall"><canvas id="lbE2"></canvas></div></div><div><div class="cv tall"><canvas id="lbD2"></canvas></div></div></div>
        <div class="warnbox small"><b>How much of this is luck?</b> This is variation number <b>${S.tried.size}</b> tried on ${esc(S.sym)} in this session. Out of that many random strategies, the best one would show a Sharpe of about <b>${f2(hc.benchAnn)}</b> by chance alone. Probability that ${f2(m.sharpe)} beats that bar: <b>${pu(hc.psr)}</b>. ${hc.psr < 0.5 ? 'Treat this result as unproven.' : hc.psr > 0.9 ? 'It clears the luck bar, but that is not a promise about the future.' : 'It is plausible, not convincing.'}</div>
        <div class="row"><button class="btn ghost" id="lbBoot">Bootstrap: how wide is the range?</button><button class="btn ghost" id="lbMap">Parameter map</button><button class="btn ghost" id="lbWf">Walk-forward test</button><button class="btn ghost" id="lbEns">Combine strategies</button></div><div id="lbX"></div>
        <h4 class="subh">By market state</h4><div class="tblwrap"><table class="tbl"><thead><tr><th>State</th><th class="r">Days</th><th class="r">Strategy (annual)</th><th class="r">Buy & hold (annual)</th><th class="r">Sharpe</th><th class="r">In market</th></tr></thead><tbody>${regimes.map(r => `<tr><td>${r.name}</td><td class="r">${r.n}</td><td class="r ${U.cls(r.ann)}">${pc(r.ann, 0)}</td><td class="r ${U.cls(r.bhAnn)}">${pc(r.bhAnn, 0)}</td><td class="r">${f2(r.sharpe)}</td><td class="r">${pu(r.expo)}</td></tr>`).join('')}</tbody></table></div><p class="hint">Trend rules usually shine in persistent uptrends and downtrends and bleed in choppy ranges; mean-reversion rules do the opposite. If a rule only works in one state, you need a view on that state.</p>
        <h4 class="subh">Latest trades</h4>${tr.length ? `<div class="tblwrap"><table class="tbl"><thead><tr><th>Entry</th><th>Exit</th><th>Side</th><th class="r">Bars</th><th class="r">Return</th></tr></thead><tbody>${tr.map(t => `<tr><td>${day(t.entryT)}</td><td>${t.open ? 'open' : day(t.exitT)}</td><td>${t.dir > 0 ? 'long' : 'short'}</td><td class="r">${t.bars}</td><td class="r ${U.cls(t.ret)}">${pc(t.ret)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted small">No trades.</p>'}`);
      const n = bars.length; CK.xy($('#lbE2'), { series: [{ name: st.label, data: b.eq.map((v, i) => [bars[i].t, v]).slice(1, -1), color: cols.key, width: 2 }, { name: 'Buy & hold', data: bh.eq.map((v, i) => [bars[i].t, v]).slice(1, -1), color: cols.dim, width: 1.4 }], xFmt: t => new Date(t).toISOString().slice(0, 7), yFmt: v => v.toFixed(1) + '×', padL: 48 });
      const dd = a => { let pk = -Infinity; return a.map(v => { pk = Math.max(pk, v); return v / pk - 1; }); }, d1 = dd(b.eq), d2 = dd(bh.eq);
      CK.xy($('#lbD2'), { series: [{ name: 'Strategy drawdown', data: d1.map((v, i) => [bars[i].t, v * 100]).slice(1, -1), color: cols.key, fill: true }, { name: 'Buy & hold', data: d2.map((v, i) => [bars[i].t, v * 100]).slice(1, -1), color: cols.down, width: 1.2 }], xFmt: t => new Date(t).toISOString().slice(0, 7), yFmt: v => v.toFixed(0) + '%' });
      const run = $('#lbRun'); if (run) run.onclick = () => { $$('#lbSel [data-p]').forEach(el => { params[el.dataset.p] = +el.value; }); S.wf = null; this.detail(); };
      $('#lbBoot').onclick = () => this.boot(b); $('#lbMap').onclick = () => this.map(); $('#lbWf').onclick = () => this.walk(); $('#lbEns').onclick = () => this.ens();
    },
    boot(b) {
      const o = this.opts(), bs = L.bootstrap(b.ret.slice(0, b.usable), S.ppy, { seed: 7, sims: 600, block: 10 }), cols = CK.colors(), x = $('#lbX');
      if (!bs) { x.innerHTML = '<p class="note">Not enough data.</p>'; return; }
      const row = (lab, k, f) => `<tr><td>${lab}</td><td class="r">${f(bs[k].p5)}</td><td class="r">${f(bs[k].p25)}</td><td class="r"><b>${f(bs[k].p50)}</b></td><td class="r">${f(bs[k].p75)}</td><td class="r">${f(bs[k].p95)}</td></tr>`;
      x.innerHTML = panel('Bootstrap: what luck alone could have done to this result', `<p class="note">The strategy's own daily returns were reshuffled in blocks of about ${bs.block} days, ${bs.sims} times, to build alternative histories with the same ingredients. The spread shows how much of the outcome depends on the ORDER of good and bad days.</p>
        <div class="tblwrap"><table class="tbl"><thead><tr><th></th><th class="r">5th</th><th class="r">25th</th><th class="r">median</th><th class="r">75th</th><th class="r">95th percentile</th></tr></thead><tbody>${row('CAGR', 'cagr', v => pc(v, 0))}${row('Sharpe', 'sharpe', f2)}${row('Max drawdown', 'maxDD', v => pc(v, 0))}</tbody></table></div>
        <div class="kvgrid c4">${kv('Share of histories with positive Sharpe', pu(bs.pSharpePos), bs.pSharpePos > 0.9 ? 'up' : bs.pSharpePos < 0.7 ? 'down' : '')}${kv('Share with positive CAGR', pu(bs.pCagrPos))}${kv('Actual max drawdown', pc(b.m.maxDD, 0), 'down')}${kv('Drawdown worse than actual in', pu(1 - (() => { return 0; })() - 0) === '100%' ? '—' : '—')}</div>
        <p class="hint">A wide range (5th percentile Sharpe below zero) means the track record is compatible with luck. The bootstrap cannot see regime changes that are not in the sample.</p>`);
      void o; void cols;
    },
    map() {
      const k = S.sel, st = L.STRATS[k], x = $('#lbX'), o = this.opts();
      if (!Object.keys(st.grid).length) { x.innerHTML = panel('Parameter map', '<p class="note">This rule has no adjustable settings.</p>'); return; }
      const hm = L.heatmap(S.bars, k, { ...o, metric: 'sharpe' }); L.gridCombos(k).forEach(p => this.note(k, p));
      x.innerHTML = panel('Parameter map: Sharpe for every setting', `<div class="cv tall"><canvas id="lbHm"></canvas></div><p class="note">${hm.plateau > 0.45 ? `<b>A broad plateau</b>: ${pu(hm.plateau)} of the settings score within 20% of the best. Neighbouring settings behave alike, which is what a real effect looks like.` : hm.plateau > 0.2 ? `<b>A moderate plateau</b> (${pu(hm.plateau)} of settings near the best). Prefer settings in the middle of the good zone.` : `<b>A narrow peak</b> (only ${pu(hm.plateau)} of settings near the best). That is the signature of curve-fitting: do not trust the highest cell.`}</p>`);
      const mx = Math.max(...hm.z.flat().filter(U.isNum).map(Math.abs), 0.1), cur = S.params;
      CK.heatmap($('#lbHm'), { rows: hm.ys.map(v => hm.yName ? hm.yName + ' ' + v : ''), cols: hm.xs.map(v => hm.xName + ' ' + v), values: hm.z, color: v => !U.isNum(v) ? 'transparent' : v >= 0 ? `rgba(54,211,155,${0.08 + 0.7 * Math.min(1, v / mx)})` : `rgba(255,99,120,${0.08 + 0.7 * Math.min(1, -v / mx)})`, fmt: v => U.isNum(v) ? v.toFixed(2) : '', padL: 80, highlight: (i, j) => hm.xs[j] === cur[hm.xName] && (!hm.yName || hm.ys[i] === cur[hm.yName]) });
    },
    walk() {
      const k = S.sel, x = $('#lbX'), o = this.opts(), n = S.bars.length, train = Math.round(S.ppy * Math.min(3, Math.max(1.5, n / S.ppy / 3))), test = Math.round(S.ppy * 0.5);
      const wf = L.walkForward(S.bars, k, { ...o, train, test }); L.gridCombos(k).forEach(p => this.note(k, p));
      if (!wf.ok) { x.innerHTML = panel('Walk-forward test', `<p class="note">${esc(wf.reason)}</p>`); return; }
      const bars = S.bars, cols = CK.colors(), eq = L.equity(wf.oos.slice(wf.from, wf.to)), bheq = L.equity(L.backtest(bars, 'BH', null, o).ret.slice(wf.from, wf.to)), hc = L.haircut(wf.m.sharpe, wf.m.n, Math.max(S.tried.size, 1), S.ppy);
      const verdict = wf.efficiency >= 0.7 ? 'Out-of-sample results held up well against the in-sample picks.' : wf.efficiency >= 0.4 ? 'Out-of-sample results kept about half of the in-sample edge: typical for a real but modest effect.' : isFinite(wf.efficiency) ? 'Out-of-sample results kept little of the in-sample edge: a sign of over-fitting.' : 'There was no in-sample edge to keep.';
      x.innerHTML = panel('Walk-forward test: re-tune on the past, trade the unseen future', `<p class="note">Every ${(test / S.ppy * 12).toFixed(0)} months the settings are re-chosen using only the previous ${(train / S.ppy).toFixed(1)} years, then traded on the next ${(test / S.ppy * 12).toFixed(0)} months they have never seen. The joined test periods are an honest out-of-sample record. ${wf.trials} setting${wf.trials > 1 ? 's' : ''} were searched each time.</p>
        <div class="kvgrid c4">${kv('Out-of-sample Sharpe', f2(wf.m.sharpe), wf.m.sharpe > 0 ? 'up' : 'down')}${kv('Buy & hold, same period', f2(wf.bh.sharpe))}${kv('In-sample Sharpe (picked)', f2(wf.isSharpe))}${kv('Efficiency (out ÷ in)', isFinite(wf.efficiency) ? pu(wf.efficiency) : '—')}
        ${kv('Out-of-sample CAGR', pc(wf.m.cagr), U.cls(wf.m.cagr))}${kv('Buy & hold CAGR', pc(wf.bh.cagr), U.cls(wf.bh.cagr))}${kv('Out-of-sample max drawdown', pc(wf.m.maxDD, 0), 'down')}${kv('Beats the luck bar with probability', pu(hc.psr))}</div>
        <p class="hint"><b>${verdict}</b></p><div class="cv"><canvas id="lbWfE"></canvas></div>
        ${wf.stability ? `<p class="hint">Settings chosen across windows: ${wf.stability.map(s => `${s.name} ranged ${s.min}–${s.max} (${s.distinct} different)`).join('; ')}. Stable choices mean the rule is not very sensitive to when it is tuned.</p>` : ''}
        <div class="tblwrap"><table class="tbl"><thead><tr><th>Test window</th><th>Settings chosen</th><th class="r">Sharpe when chosen</th><th class="r">Sharpe in test</th><th class="r">Return in test</th></tr></thead><tbody>${wf.picks.map(p => `<tr><td>${day(p.fromT)} → ${day(p.toT)}</td><td class="mono">${Object.entries(p.p).map(([a, b]) => a + '=' + b).join(' ') || '—'}</td><td class="r">${f2(p.trainSharpe)}</td><td class="r ${U.cls(p.testSharpe)}">${f2(p.testSharpe)}</td><td class="r ${U.cls(p.testRet)}">${pc(p.testRet)}</td></tr>`).join('')}</tbody></table></div>`);
      CK.xy($('#lbWfE'), { series: [{ name: 'Walk-forward (out of sample)', data: eq.map((v, i) => [bars[wf.from + i].t, v]), color: cols.key, width: 2 }, { name: 'Buy & hold', data: bheq.map((v, i) => [bars[wf.from + i].t, v]), color: cols.dim, width: 1.4 }], xFmt: t => new Date(t).toISOString().slice(0, 7), yFmt: v => v.toFixed(1) + '×' });
    },
    ens() {
      const x = $('#lbX'), keys = L.keys().filter(k => k !== 'BH'), cur = S.ensSel || ['SMA', 'MOMO', 'DUAL'];
      x.innerHTML = panel('Combine strategies', `<div class="row wrap">${keys.map(k => `<label class="chk"><input type="checkbox" data-e="${k}" ${cur.includes(k) ? 'checked' : ''}> ${esc(L.STRATS[k].label)}</label>`).join('')}</div><div id="lbEnsOut"></div><p class="hint">Equal-weight average of each rule's wanted position (settings as in the scoreboard). Rules that fail in different markets smooth each other out; rules that fail together do not.</p>`);
      const upd = () => {
        const sel = $$('[data-e]:checked').map(e => e.dataset.e); S.ensSel = sel; const out = $('#lbEnsOut'); if (!sel.length) { out.innerHTML = '<p class="note">Pick at least one.</p>'; return; }
        const o = this.opts(), e = L.ensemble(S.bars, sel.map(key => ({ key })), o), bh = L.backtest(S.bars, 'BH', null, o), m = e.m, cols = CK.colors(); sel.forEach(k => this.note('ENS', sel));
        out.innerHTML = `<div class="kvgrid c4">${kv('Combined CAGR', pc(m.cagr), U.cls(m.cagr))}${kv('Sharpe', f2(m.sharpe))}${kv('Max drawdown', pc(m.maxDD, 0), 'down')}${kv('Time in market', pu(m.exposure))}</div><div class="cv"><canvas id="lbEnsC"></canvas></div>`;
        CK.xy($('#lbEnsC'), { series: [{ name: 'Combined', data: e.eq.map((v, i) => [S.bars[i].t, v]).slice(1, -1), color: cols.key, width: 2 }, { name: 'Buy & hold', data: bh.eq.map((v, i) => [S.bars[i].t, v]).slice(1, -1), color: cols.dim, width: 1.4 }], xFmt: t => new Date(t).toISOString().slice(0, 7), yFmt: v => v.toFixed(1) + '×' });
      };
      x.onchange = upd; upd();
    },
  });
})();
