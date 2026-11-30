/* ============================================================================
   Agula Terminal — RISK and CRX
   RISK: beta against a benchmark (plain, robust, outlier-free, Dimson), rolling beta, VaR / CVaR three ways,
         drawdowns, capture ratios, tail shape, volatility cone, a position-risk calculator.
   CRX:  crypto analytics: trend stretch (Mayer multiple), drawdown from the high, halving phase,
         volatility cone on a 365-day year, correlation with stocks, gold, the dollar and other coins.
   Returns are joined by calendar date, so crypto's seven-day week and market holidays cannot misalign a regression.
   ========================================================================== */
'use strict';

(() => {
  const { panel, kv, $, $$ } = APP;
  const esc = U.esc, R = RISKE;
  const errBox = e => `<div class="empty err">${esc(e.message || e)}</div>`;
  const usd = (v, d = 0) => U.isNum(v) ? (v < 0 ? '−$' : '$') + U.fmt(Math.abs(v), d) : '—';
  const pc = (v, d = 1) => U.isNum(v) ? (v >= 0 ? '+' : '−') + (Math.abs(v) * 100).toFixed(d) + '%' : '—';
  const pu = (v, d = 1) => U.isNum(v) ? (v * 100).toFixed(d) + '%' : '—';
  const ppyOf = cls => cls === 'CRYPTO' ? 365 : 252;
  const defBench = (sym, cls) => cls === 'CRYPTO' ? (sym === 'BTC-USD' ? '^GSPC' : 'BTC-USD') : cls === 'FX' ? 'DX-Y.NYB' : (sym === '^GSPC' ? '^NDX' : '^GSPC');
  let seq = 0;

  APP.register('RISK', {
    title: 'Risk & beta · regression, VaR, drawdown, capture, volatility cone',
    async render(root, { sym }) {
      const my = ++seq, m = HUB.meta(sym), ppy = ppyOf(m.cls), cfg = U.store.get('riskCfg', { years: 3 });
      const bench = U.store.get('riskBench:' + sym, defBench(sym, m.cls));
      root.innerHTML = `<div class="toolbar"><span class="muted small">Benchmark</span><input class="txt" id="rkBench" value="${esc(bench)}" style="width:110px"><span class="muted small">Window</span><div class="seg" id="rkYrs">${[1, 2, 3, 5].map(y => `<button data-y="${y}" class="${y === cfg.years ? 'on' : ''}">${y}Y</button>`).join('')}</div><button class="btn ghost sm" id="rkGo">Update</button></div><div id="rkBody">${panel('Risk', '<div class="muted small">Loading history…</div>')}</div>`;
      const go = async () => {
        const b = HUB.resolve($('#rkBench').value); if (!b) { APP.toast(HUB.why($('#rkBench').value), 'err'); return; }
        U.store.set('riskBench:' + sym, b); U.store.set('riskCfg', cfg); $('#rkBody').innerHTML = panel('Risk', '<div class="muted small">Loading history…</div>');
        try { const [a, bb] = await Promise.all([HUB.history(sym, '1D'), HUB.history(b, '1D')]); if (my === seq) this.paint(sym, b, a, bb, cfg.years, ppy); } catch (e) { if (my === seq) $('#rkBody').innerHTML = panel('Risk', errBox(e)); }
      };
      $('#rkGo').addEventListener('click', go); $('#rkBench').addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
      $('#rkYrs').addEventListener('click', e => { const bt = e.target.closest('button'); if (!bt) return; cfg.years = +bt.dataset.y; $$('#rkYrs button').forEach(x => x.classList.toggle('on', x === bt)); go(); });
      go();
    },
    onSym() { APP.open('RISK'); },
    destroy() { seq++; },
    paint(sym, bsym, barsA, barsB, years, ppy) {
      const cut = Date.now() - years * 365.25 * 864e5, A = barsA.filter(b => b.t >= cut - 864e5), B = barsB.filter(b => b.t >= cut - 864e5);
      const ra = R.dailyReturns(A), rb = R.dailyReturns(B), bs = R.betaSet(ra, rb), cols = CK.colors(), body = $('#rkBody');
      if (!bs) { body.innerHTML = panel('Risk', '<div class="empty small">Fewer than 30 overlapping days between these two series.</div>'); return; }
      const j = bs.j, ca = A.map(b => b.c), r = ra.map(x => x.r), rat = R.ratios(j.a, j.b, ppy, HUB.rf()), cap = R.capture(j.a, j.b), dd = R.drawdowns(ca), aA = R.annualise(j.a, ppy), aB = R.annualise(j.b, ppy);
      const v95 = R.varSet(r, 0.95), v99 = R.varSet(r, 0.99), sk = R.skew(r), ku = R.exKurt(r), jb = R.jarqueBera(r), dim = R.dimsonBeta(j), rbt = R.rollingBeta(j, 63), out = bs.outliers, cone = R.volCone(ca, [7, 14, 30, 60, 90, 180, 365].filter(n => n <= ca.length - 45), ppy);
      const lo = Math.min(...j.b), hi = Math.max(...j.b), pts = j.d.map((d, i) => { const o = out.find(z => z.d === d); return [j.b[i] * 100, j.a[i] * 100, o ? cols.key : null, o ? 5 : 2.2, o ? d : null]; });
      const wk = (() => { const w = []; for (let i = 5; i < ca.length; i += 5) w.push(ca[i] / ca[i - 5] - 1); return w; })(), mo = (() => { const w = []; for (let i = 21; i < ca.length; i += 21) w.push(ca[i] / ca[i - 21] - 1); return w; })();
      body.innerHTML = `${panel('Asset return vs market return', `<p class="muted small" style="margin:0 0 6px">${years}Y daily return scatter · ${esc(sym)} against ${esc(bsym)} · regression slope = beta</p><div class="cv xl"><canvas id="rkSc"></canvas></div>
        <div class="kvgrid c4 mt">${kv('Beta', bs.plain.beta.toFixed(3))}${kv('Correlation', bs.plain.corr.toFixed(3))}${kv('Market annualised', pu(aB.ret, 2))}${kv('Asset annualised', pu(aA.ret, 2))}
        ${kv('Robust beta (1% / 99% winsorised)', bs.robust ? bs.robust.beta.toFixed(3) : '—')}${kv('Beta without outliers', bs.clean ? bs.clean.beta.toFixed(3) : '—')}${kv('Dimson beta (adds a 1-day lag)', dim ? dim.sum.toFixed(3) : '—')}${kv('Std error of beta', '±' + bs.plain.se.toFixed(3))}
        ${kv('Alpha (annual, vs benchmark)', pc(bs.plain.alpha * ppy))}${kv('R²', pu(bs.plain.r2, 1))}${kv('Observations', String(bs.plain.n))}${kv('Last 63-day beta', rbt.length ? rbt[rbt.length - 1].beta.toFixed(3) : '—')}</div>
        ${out.length ? `<div class="warnbox small"><b>${out.length} extreme point${out.length > 1 ? 's' : ''} (amber).</b> One bad print, a stock split or a date mismatch can pull beta away from what the other ${bs.plain.n - out.length} days say. Beta is ${bs.plain.beta.toFixed(2)} with them and ${bs.clean.beta.toFixed(2)} without. Check: ${out.slice(0, 4).map(o => `${o.d} (market ${pc(o.x, 1)}, asset ${pc(o.y, 1)})`).join('; ')}. If a date is real news, keep it; if it is a data glitch, trust the outlier-free beta.</div>` : ''}
        <p class="hint">Beta is how many percent the asset has moved per 1% move in the benchmark on the same day. Daily beta for thinly traded assets or markets in other time zones is biased low: the Dimson figure adds yesterday's market move to correct it. R² says how much of the asset's daily movement the benchmark explains.</p>`)}
        <div class="grid g2">${panel('Rolling 63-day beta and correlation', '<div class="cv"><canvas id="rkRb"></canvas></div>')}${panel('Drawdown (underwater)', '<div class="cv"><canvas id="rkDd"></canvas></div>')}</div>
        <div class="grid g2">${panel('Risk and return', `<div class="kvgrid c2">${kv('Volatility (annual)', pu(aA.vol, 1))}${kv('Sharpe', rat.sharpe.toFixed(2))}${kv('Sortino', rat.sortino.toFixed(2))}${kv('Treynor', pc(rat.treynor, 1))}
          ${kv('Max drawdown', pc(dd.maxDD, 1), 'down')}${kv('Current drawdown', pc(dd.current, 1), dd.current < -0.1 ? 'down' : '')}${kv('Longest time under water', dd.longest + ' days')}${kv('Tracking error', pu(rat.te, 1))}
          ${kv('Information ratio', rat.info.toFixed(2))}${kv('Active return vs benchmark', pc(rat.active, 1), U.cls(rat.active))}${kv('Up capture', U.isNum(cap.up) ? pu(cap.up, 0) : '—')}${kv('Down capture', U.isNum(cap.down) ? pu(cap.down, 0) : '—', cap.down > 1 ? 'down' : 'up')}
          ${kv('Worst day', pc(Math.min(...r), 1), 'down')}${kv('Best day', pc(Math.max(...r), 1), 'up')}${kv('Worst 5 days / 21 days', pc(Math.min(...wk), 1) + ' / ' + pc(Math.min(...mo), 1), 'down')}${kv('Skew / excess kurtosis', (U.isNum(sk) ? sk.toFixed(2) : '—') + ' / ' + (U.isNum(ku) ? ku.toFixed(1) : '—'))}</div>
          <p class="hint">${jb > 5.99 ? 'Returns are NOT normally distributed (Jarque-Bera ' + jb.toFixed(0) + '): losses beyond the normal-model VaR happen more often than the bell curve says. Trust the historical and Cornish-Fisher columns over the parametric one.' : 'Returns look close to normal over this window.'} Down capture below 100% with up capture near or above 100% is what investors want.</p>`)}
          ${panel('Value at risk', `<div class="tblwrap"><table class="tbl"><thead><tr><th>1 day</th><th class="r">Historical</th><th class="r">Normal</th><th class="r">Cornish-Fisher</th><th class="r">Average loss beyond (CVaR)</th></tr></thead><tbody>
          ${[v95, v99].map(v => `<tr><td class="key">${(v.cl * 100).toFixed(0)}% confidence</td><td class="r">${pu(v.hist, 2)}</td><td class="r">${pu(v.param, 2)}</td><td class="r">${pu(v.cf, 2)}</td><td class="r down">${pu(v.cvar, 2)}</td></tr>`).join('')}</tbody></table></div>
          <h4 class="subh">Position risk</h4><div class="fields"><div class="field"><label>Position size ($)</label><input class="num" type="number" id="rkPos" step="1000" value="${U.store.get('riskPos', 100000)}"></div><div class="field"><label>Horizon (days)</label><input class="num" type="number" id="rkH" min="1" max="60" value="1"></div></div><div id="rkPosOut"></div>
          <p class="hint">VaR is the loss that was exceeded on only ${'5% / 1%'} of days. It says nothing about HOW bad the worst days are: that is the CVaR column. Multi-day figures scale by the square root of time, which understates risk when returns trend.</p>`)}</div>
        <div class="grid g2">${panel('Daily return distribution', '<div class="cv"><canvas id="rkHist"></canvas></div>')}${panel('Volatility cone', '<div class="cv"><canvas id="rkCone"></canvas></div><p class="hint">Today\'s realised volatility for each window (line) against the range that window has covered over this history. Near the top: unusually turbulent. Near the bottom: unusually calm (and options are usually cheaper).</p>')}</div>`;
      // scatter + regression lines
      const xs = [Math.min(lo, -0.03) * 100, Math.max(hi, 0.03) * 100], f = bs.plain, g = bs.robust;
      CK.xy($('#rkSc'), { series: [{ name: 'Daily returns', type: 'scatter', data: pts, color: cols.accent, alpha: 0.45 }, { name: 'Regression (beta ' + f.beta.toFixed(2) + ')', data: xs.map(x => [x, (f.alpha * 100 + f.beta * x)]), color: cols.key, width: 2 }, ...(g ? [{ name: 'Robust (beta ' + g.beta.toFixed(2) + ')', data: xs.map(x => [x, g.alpha * 100 + g.beta * x]), color: cols.up, width: 1.5, dash: [6, 4] }] : [])], xFmt: v => (Math.abs(v - Math.round(v)) < 1e-9 ? v.toFixed(0) : v.toFixed(1)) + '%', yFmt: v => (Math.abs(v - Math.round(v)) < 1e-9 ? v.toFixed(0) : v.toFixed(1)) + '%', xLabel: '', legend: true, hover: false, padL: 48 });
      CK.xy($('#rkRb'), { series: [{ name: 'Beta', data: rbt.map(x => [Date.parse(x.d), x.beta]), color: cols.key, width: 1.8 }, { name: 'Correlation', data: rbt.map(x => [Date.parse(x.d), x.corr]), color: cols.accent, width: 1.2 }], hlines: [{ y: 1, color: cols.dim }], xFmt: t => new Date(t).toISOString().slice(0, 7), yFmt: v => v.toFixed(1) });
      CK.xy($('#rkDd'), { series: [{ name: 'Drawdown %', data: A.map((b, i) => [b.t, dd.dd[i] * 100]), color: cols.down, fill: true, width: 1.4 }], xFmt: t => new Date(t).toISOString().slice(0, 7), yFmt: v => v.toFixed(0) + '%', legend: false });
      CK.hist($('#rkHist'), { values: r.map(x => x * 100), bins: 60, color: cols.accent, vlines: [{ x: -v95.hist * 100, label: 'VaR 95', color: cols.key }, { x: -v99.hist * 100, label: 'VaR 99', color: cols.down }], xFmt: v => v.toFixed(0) + '%' });
      CK.xy($('#rkCone'), { series: [{ name: '95th pct', data: cone.map(c => [c.n, c.p95 * 100]), color: cols.down, dash: [4, 4] }, { name: 'median', data: cone.map(c => [c.n, c.p50 * 100]), color: cols.dim }, { name: '5th pct', data: cone.map(c => [c.n, c.p5 * 100]), color: cols.up, dash: [4, 4] }, { name: 'now', data: cone.map(c => [c.n, c.now * 100]), color: cols.key, width: 2.4, points: true }], xFmt: v => Math.round(v) + 'd', yFmt: v => v.toFixed(0) + '%' });
      const pos = () => { const P = +$('#rkPos').value || 0, h = Math.max(1, +$('#rkH').value || 1), k = Math.sqrt(h); U.store.set('riskPos', P); $('#rkPosOut').innerHTML = `<div class="kvgrid c2">${kv(`VaR 95% (${h}d, historical)`, usd(P * v95.hist * k), 'down')}${kv(`VaR 99% (${h}d)`, usd(P * v99.hist * k), 'down')}${kv(`CVaR 95% (${h}d)`, usd(P * v95.cvar * k), 'down')}${kv('Stress: a repeat of the worst day', usd(P * Math.min(...r)), 'down')}</div>`; };
      $('#rkPos').oninput = $('#rkH').oninput = pos; pos();
    },
  });

  // ============================================================================================== CRX
  const CORR_SET = [['BTC-USD', 'BTC'], ['ETH-USD', 'ETH'], ['SOL-USD', 'SOL'], ['XRP-USD', 'XRP'], ['BNB-USD', 'BNB'], ['^GSPC', 'S&P 500'], ['^NDX', 'Nasdaq'], ['GC=F', 'Gold'], ['DX-Y.NYB', 'Dollar'], ['^VIX', 'VIX']];
  APP.register('CRX', {
    title: 'Crypto analytics · trend stretch, drawdown, cycle, volatility, correlation',
    async render(root, { sym }) {
      const my = ++seq; let s = sym; const note = /-USD$/.test(s) ? '' : `<div class="note small">${esc(sym)} is not a crypto pair, so Bitcoin is shown. Type a coin in the command line (ETH, SOL…) then CRX.</div>`; if (note) s = 'BTC-USD';
      root.innerHTML = note + panel(`${esc(s)} cycle and risk`, '<div class="muted small">Loading history for the coin, stocks, gold and the dollar…</div>', { id: 'cxMain' });
      try {
        const sets = await Promise.all([...new Set([s, ...CORR_SET.map(x => x[0])])].map(x => HUB.history(x, '1D').then(b => [x, b]).catch(() => [x, null]))), H = Object.fromEntries(sets);
        if (my !== seq) return; if (!H[s]) throw new Error(`No history for ${s}.`); this.paint(root, s, H, note);
      } catch (e) { if (my === seq) $('#cxMain').innerHTML = `<header><h3>${esc(s)}</h3></header><div class="pb">${errBox(e)}</div>`; }
    },
    onSym() { APP.open('CRX'); },
    destroy() { seq++; },
    paint(root, s, H, note) {
      const bars = H[s], c = bars.map(b => b.c), cols = CK.colors(), PPY = 365, last = c[c.length - 1], my = R.mayer(c), z = R.stretchZ(c), dd = R.drawdowns(c), ath = Math.max(...c), athDay = new Date(bars[dd.athIdx].t).toISOString().slice(0, 10);
      const ret = n => c.length > n ? last / c[c.length - 1 - n] - 1 : null, cone = R.volCone(c, [7, 14, 30, 60, 90, 180, 365].filter(n => n <= c.length - 45), PPY), hv = R.volPercentile(c, 30, PPY), isBtc = s === 'BTC-USD', hv2 = isBtc ? R.halvingPhase() : null;
      const keys = CORR_SET.filter(([k]) => H[k] && H[k].length > 120), map = Object.fromEntries(keys.map(([k]) => [k, R.dailyReturns(H[k].filter(b => b.t > Date.now() - 90 * 864e5))])), cm = R.corrMatrix(map), cm1 = R.corrMatrix(Object.fromEntries(keys.map(([k]) => [k, R.dailyReturns(H[k].filter(b => b.t > Date.now() - 365 * 864e5))])));
      const col = k => { const i = cm.keys.indexOf(k); return i; }, ci = (a, b, mat = cm) => { const i = mat.keys.indexOf(a), j = mat.keys.indexOf(b); return i >= 0 && j >= 0 ? mat.m[i][j] : NaN; };
      const band = !U.isNum(my) ? '—' : my < 0.8 ? 'far below the 200-day trend' : my < 1.2 ? 'near trend' : my < 2.4 ? 'extended above trend' : 'very extended (historically a late-cycle reading)';
      const stretch = !U.isNum(z) ? '—' : z > 2 ? 'stretched high' : z < -2 ? 'stretched low' : 'normal range';
      const spx = ci(s, '^GSPC'), spx1 = ci(s, '^GSPC', cm1), gold = ci(s, 'GC=F'), dxy = ci(s, 'DX-Y.NYB');
      $('#cxMain').outerHTML = `${panel(`${esc(s)} · where it stands`, `<div class="kvgrid c4">${kv('Price', U.fmtPx(last))}${kv('24h / 7d / 30d', [1, 7, 30].map(n => pc(ret(n), 1)).join(' · '))}${kv('90d / 1y', pc(ret(90), 0) + ' · ' + pc(ret(365), 0))}${kv('From the all-time high in this data', pc(last / ath - 1, 1) + ' (high ' + athDay + ')', 'down')}
        ${kv('Mayer multiple (price ÷ 200-day average)', U.isNum(my) ? my.toFixed(2) : '—')}${kv('Trend stretch (z-score vs its own history)', U.isNum(z) ? (z >= 0 ? '+' : '') + z.toFixed(1) + 'σ' : '—')}${kv('Max drawdown in this data', pc(dd.maxDD, 0), 'down')}${kv('30-day realised vol (annual)', hv ? pu(hv.now, 0) + ' · ' + pu(hv.pct, 0) + ' pctile' : '—')}
        ${hv2 ? kv('Days since the April 2024 halving', String(hv2.daysSince)) + kv('Next halving (estimate)', hv2.nextEstimate + ' · ' + hv2.daysToNext + ' days') : ''}</div>
        <p class="note">${U.isNum(my) ? `Price is <b>${band}</b> (Mayer ${my.toFixed(2)}); its distance from the 200-day average is <b>${stretch}</b> compared with its own history.` : ''} ${isBtc ? `The halving cycle is about 4 years (210,000 blocks); the position in the cycle is context, and past cycles are four data points.` : ''} These are descriptive measures, not signals: trend-following works until it doesn't.</p>`)}
        <div class="grid g2">${panel('Price and 200-day average (log scale)', '<div class="cv tall"><canvas id="cxPx"></canvas></div>')}${panel('Drawdown from the running high', '<div class="cv tall"><canvas id="cxDd"></canvas></div>')}</div>
        <div class="grid g2">${panel('Volatility cone (365-day year)', '<div class="cv"><canvas id="cxCone"></canvas></div><p class="hint">Crypto trades every day, so volatility uses 365 periods a year, not 252.</p>')}${panel('How it behaves next to other markets', `<div class="kvgrid c2">${kv('Correlation with S&P 500, 90d', U.isNum(spx) ? spx.toFixed(2) : '—')}${kv('… and 1y', U.isNum(spx1) ? spx1.toFixed(2) : '—')}${kv('With gold, 90d', U.isNum(gold) ? gold.toFixed(2) : '—')}${kv('With the dollar index, 90d', U.isNum(dxy) ? dxy.toFixed(2) : '—')}</div>
          <p class="hint">${U.isNum(spx) ? (spx > 0.4 ? `It has moved with stocks lately: it has behaved as a risk asset, not a hedge.` : spx < 0.1 ? 'It has moved mostly on its own lately.' : 'Mild co-movement with stocks lately.') : ''} Correlations change fast, and rise toward 1 in sell-offs. Date-matched daily returns; crypto weekends are ignored for the stock columns.</p>`)}</div>
        ${keys.length > 3 ? panel('90-day correlation matrix', '<div class="cv tall"><canvas id="cxCm"></canvas></div>') : ''}
        <div class="row"><button class="btn ghost" data-open="FUT">Funding, open interest, basis (FUT)</button><button class="btn ghost" data-open="RISK">Beta and VaR (RISK)</button><button class="btn ghost" data-open="LAB">Backtest a strategy (LAB)</button><button class="btn ghost" data-open="DESK">Ask the desk</button></div>`;
      root.addEventListener('click', e => { const b = e.target.closest('[data-open]'); if (b) { if (b.dataset.open === 'FUT') U.store.set('futTab', 'perps'); APP.open(b.dataset.open, s); } });
      const ma = R.sma ? null : null, sma200 = bars.map((_, i) => i >= 199 ? U.mean(c.slice(i - 199, i + 1)) : null);
      CK.xy($('#cxPx'), { series: [{ name: s, data: bars.map(b => [b.t, Math.log10(b.c)]), color: cols.key, width: 1.6 }, { name: '200-day average', data: bars.map((b, i) => sma200[i] ? [b.t, Math.log10(sma200[i])] : null), color: cols.accent, width: 1.4, dash: [5, 3] }], xFmt: t => new Date(t).toISOString().slice(0, 7), yFmt: v => U.fmtPx(Math.pow(10, v)) });
      CK.xy($('#cxDd'), { series: [{ name: 'Drawdown %', data: bars.map((b, i) => [b.t, dd.dd[i] * 100]), color: cols.down, fill: true, width: 1.3 }], xFmt: t => new Date(t).toISOString().slice(0, 7), yFmt: v => v.toFixed(0) + '%', legend: false });
      CK.xy($('#cxCone'), { series: [{ name: '95th pct', data: cone.map(x => [x.n, x.p95 * 100]), color: cols.down, dash: [4, 4] }, { name: 'median', data: cone.map(x => [x.n, x.p50 * 100]), color: cols.dim }, { name: '5th pct', data: cone.map(x => [x.n, x.p5 * 100]), color: cols.up, dash: [4, 4] }, { name: 'now', data: cone.map(x => [x.n, x.now * 100]), color: cols.key, width: 2.4, points: true }], xFmt: v => Math.round(v) + 'd', yFmt: v => v.toFixed(0) + '%' });
      const el = $('#cxCm'); if (el) CK.heatmap(el, { rows: cm.keys.map(k => CORR_SET.find(x => x[0] === k)[1]), cols: cm.keys.map(k => CORR_SET.find(x => x[0] === k)[1]), values: cm.m, color: v => U.isNum(v) ? CK.divergingColor(v, 1, 0.85) : 'transparent', fmt: v => U.isNum(v) ? v.toFixed(2) : '—', padL: 70 });
    },
  });
})();
