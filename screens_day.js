/* ============================================================================
   Agula Terminal — DAY: intraday playbook for one security
   Today's session with VWAP bands, the opening range and the prior day's levels · the morning read ·
   an honest opening-range-breakout backtest in R on this security's own recent sessions · gap fills ·
   relative volume against the same time of day · time-of-day returns · a day-trade position sizer.
   Data: Yahoo intraday bars (5-minute for about a month, 1-minute for about a week), usually delayed.
   Engine: day_engine.js. A description of recent sessions, not a forecast and not advice.
   ========================================================================== */
'use strict';

(() => {
  const { panel, kv, $, $$ } = APP;
  const esc = U.esc, D = DAYE;
  const errBox = e => `<div class="empty err">${esc(e.message || e)}</div>`;
  const pc = (v, d = 1) => U.isNum(v) ? (v >= 0 ? '+' : '−') + (Math.abs(v) * 100).toFixed(d) + '%' : '—';
  const pu = (v, d = 0) => U.isNum(v) ? (v * 100).toFixed(d) + '%' : '—';
  const r2 = v => U.isNum(v) ? (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(2) + 'R' : '—';
  const f2 = v => U.isNum(v) ? v.toFixed(2) : v === Infinity ? '∞' : '—';
  const px = v => U.isNum(v) ? U.fmtPx(v) : '—';
  const hm = t => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const mm = m => `+${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
  const DEF = { tf: '5m', minutes: 30, stop: 'opposite', target: 0, dir: 'both', costBps: 2, account: 25000, riskPct: 0.5 };
  const cfgGet = () => ({ ...DEF, ...U.store.get('dayCfg', {}) });
  const seg = (id, key, opts, cfg) => `<div class="seg" id="${id}">${opts.map(([v, l, t]) => `<button data-v="${v}" class="${String(cfg[key]) === String(v) ? 'on' : ''}"${t ? ` title="${esc(t)}"` : ''}>${l}</button>`).join('')}</div>`;
  let seq = 0, S = null;

  APP.register('DAY', {
    title: 'Day trading playbook · VWAP, opening range, gaps, relative volume, time of day',
    async render(root, { sym }) {
      const my = ++seq, m = HUB.meta(sym), cfg = cfgGet();
      root.innerHTML = `<div class="toolbar">
        <span class="muted small">Bars</span>${seg('dyTf', 'tf', [['5m', '5 MIN', 'About one month of sessions'], ['1m', '1 MIN', 'About one week: fewer sessions, finer detail']], cfg)}
        <span class="muted small">Opening range</span>${seg('dyOr', 'minutes', [[5, '5m'], [15, '15m'], [30, '30m'], [60, '60m']], cfg)}
        <span class="muted small">Stop</span>${seg('dyStop', 'stop', [['opposite', 'OTHER SIDE'], ['mid', 'MIDDLE']], cfg)}
        <span class="muted small">Target</span>${seg('dyTgt', 'target', [[0, 'CLOSE', 'Hold to the session close'], [1, '1R'], [2, '2R'], [3, '3R']], cfg)}
        <span class="muted small">Side</span>${seg('dyDir', 'dir', [['both', 'BOTH'], ['long', 'LONG'], ['short', 'SHORT']], cfg)}
        <span class="muted small">Costs/side</span><input class="num" type="number" id="dyCost" min="0" max="50" step="0.5" value="${cfg.costBps}" style="width:58px"><span class="muted small">bp</span>
        <button class="btn ghost sm" id="dyGo">Refresh</button></div><div id="dyBody">${panel('Day trading playbook', '<div class="muted small">Loading intraday bars…</div>')}</div>`;
      const go = async () => {
        cfg.costBps = U.clamp(+$('#dyCost').value || 0, 0, 50); U.store.set('dayCfg', cfg);
        $('#dyBody').innerHTML = panel('Day trading playbook', '<div class="muted small">Loading intraday bars…</div>');
        try {
          const bars = (await HUB.history(sym, cfg.tf)).filter(b => b.o > 0 && b.c > 0); if (my !== seq) return;
          const a = D.analyse(bars, { cls: m.cls, minutes: cfg.minutes, stop: cfg.stop, target: cfg.target, dir: cfg.dir, costBps: cfg.costBps });
          S = { sym, cls: m.cls, cfg, a }; this.paint();
        } catch (e) { if (my === seq) $('#dyBody').innerHTML = panel('Day trading playbook', errBox(e)); }
      };
      const wire = (id, key, num) => $('#' + id).addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; cfg[key] = num ? +b.dataset.v : b.dataset.v; $$('#' + id + ' button').forEach(x => x.classList.toggle('on', x === b)); go(); });
      wire('dyTf', 'tf'); wire('dyOr', 'minutes', true); wire('dyStop', 'stop'); wire('dyTgt', 'target', true); wire('dyDir', 'dir');
      $('#dyGo').addEventListener('click', go); $('#dyCost').addEventListener('change', go);
      go();
    },
    onSym() { APP.open('DAY'); },
    destroy() { seq++; },

    paint() {
      const { sym, cfg, a } = S, cols = CK.colors(), T = a.today, k = T.bars.length - 1, body = $('#dyBody');
      const tone = t => t > 0 ? 'up' : t < 0 ? 'down' : '';
      const sum = a.sum, prof = a.prof, last = a.trades.slice(-12).reverse();
      const status = a.live ? `<span class="up">LIVE SESSION</span> · ${T.bars.length} bars since ${hm(T.t0)}` : `<span class="muted">LAST SESSION ${esc(T.day)}</span> · market closed or feed delayed`;
      body.innerHTML = `
      <div class="grid g2">
        ${panel(`${esc(sym)} · today's session`, `<p class="muted small" style="margin:0 0 6px">${status} · ${a.bm}-minute bars · ${a.done.length} completed sessions in the sample</p>
          <div class="cv xl"><canvas id="dyPx"></canvas></div>
          <div class="kvgrid c4 mt">${kv('Last', px(a.px))}${kv('vs prior close', pc(a.px / a.prev.c - 1, 2), U.cls(a.px / a.prev.c - 1))}${kv('Opening gap', pc(a.gap, 2), U.cls(a.gap))}${kv(a.vw.weighted ? 'vs VWAP' : 'vs TWAP', U.isNum(a.z) ? (a.z >= 0 ? '+' : '') + a.z.toFixed(1) + 'σ' : '—', U.cls(a.z))}
          ${kv('Avg daily range', pu(a.adr, 2))}${kv('Range used', pu(a.used, 0), a.used >= 1 ? 'down' : '')}${kv('Rel. volume', a.rv && U.isNum(a.rv.now) ? a.rv.now.toFixed(2) + '×' : '—', a.rv && a.rv.now >= 1.5 ? 'up' : '')}${kv('Proj. volume', a.rv && U.isNum(a.rv.projected) ? U.fmtBig(a.rv.projected, 1) : '—')}</div>`)}
        ${panel('Morning read', `<ul class="dyread">${a.read.map(r => `<li class="${tone(r.tone)}">${esc(r.t)}</li>`).join('')}</ul>
          <h4 class="subh">Key levels</h4><div class="tblwrap"><table class="tbl"><thead><tr><th>Level</th><th class="r">Price</th><th class="r">From last</th></tr></thead><tbody>
          ${a.levels.map(l => `<tr${Math.abs(l.dist) < 0.0015 ? ' class="hl"' : ''}><td class="key">${esc(l.name)}</td><td class="r">${px(l.v)}</td><td class="r ${U.cls(l.dist)}">${pc(l.dist, 2)}</td></tr>`).join('')}</tbody></table></div>`)}
      </div>
      <div class="grid g2">
        ${panel(`Opening-range breakout · ${cfg.minutes}-minute range`, `<div class="kvgrid c3">${kv('Trades', String(sum.n || 0))}${kv('Win rate', pu(sum.win))}${kv('Avg per trade', r2(sum.avgR), U.cls(sum.avgR))}${kv('t-statistic', U.isNum(sum.t) ? sum.t.toFixed(2) : '—', Math.abs(sum.t) >= 2 ? U.cls(sum.t) : '')}
          ${kv('Profit factor', f2(sum.pf))}${kv('Avg win / loss', r2(sum.avgWin) + ' / ' + r2(sum.avgLoss))}${kv('Total', r2(sum.totalR), U.cls(sum.totalR))}${kv('Drawdown', r2(sum.maxDDR), 'down')}
          ${kv('1st half', r2(a.early.avgR), U.cls(a.early.avgR))}${kv('2nd half', r2(a.late.avgR), U.cls(a.late.avgR))}${kv('Up / down first', `${prof.upFirst} / ${prof.dnFirst}`)}${kv('Broke both', prof.n ? pu(prof.both / prof.n) : '—')}
          ${kv('Up-breaks held', pu(prof.followUp))}${kv('Down-breaks held', pu(prof.followDn))}${kv('Median run', U.isNum(prof.medExt) ? prof.medExt.toFixed(2) + '× range' : '—')}${kv('No break', String(prof.none))}</div>
          <div class="cv"><canvas id="dyEq"></canvas></div>
          <p class="hint">Rule: the first bar after the range that <b>closes</b> beyond it is the signal; the trade fills at the <b>next bar's open</b>; "held" = the session closed beyond the side that broke first; "median run" = how far past the range price went, in range widths; the stop (${cfg.stop === 'mid' ? 'middle of the range' : 'other side of the range'}) is checked inside every bar and assumed hit first when a bar touches both stop and target; exit ${cfg.target ? `at ${cfg.target}R or ` : ''}at the session close; ${cfg.costBps} bp charged on each side. R = profit ÷ the risk planned at entry. With ${sum.n || 0} trades, an average under about ±0.2R is noise.</p>`)}
        ${panel('Recent trades', last.length ? `<div class="tblwrap"><table class="tbl"><thead><tr><th>Day</th><th>Side</th><th class="r">Entry</th><th class="r">Stop</th><th class="r">Exit</th><th>Why</th><th class="r">R</th></tr></thead><tbody>
          ${last.map(t => `<tr><td>${esc(t.day)} ${hm(t.tIn)}</td><td class="${t.side > 0 ? 'up' : 'down'}">${t.side > 0 ? 'LONG' : 'SHORT'}</td><td class="r">${px(t.entry)}</td><td class="r">${px(t.stop)}</td><td class="r">${px(t.exit)}</td><td class="muted">${t.why}</td><td class="r ${U.cls(t.R)}">${r2(t.R)}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty small">No opening-range trades with these settings.</div>')}
      </div>
      <div class="grid g2">
        ${panel('Relative volume · today vs the same time on past sessions', a.rv ? '<div class="cv"><canvas id="dyRv"></canvas></div><p class="hint">Cumulative volume since the open against the average of past sessions at the same minute. Above 1.5× the stock is "in play": news or flows are moving it and trends carry further. Below 0.7× moves tend to stall.</p>' : '<div class="empty small">No live session with volume (closed market, or a feed without volume such as indices and FX).</div>')}
        ${panel('Opening gaps · how often they filled the same session', `<div class="tblwrap"><table class="tbl"><thead><tr><th>Gap size</th><th class="r">Cases</th><th class="r">Gap-ups</th><th class="r">Filled</th><th class="r">Median time to fill</th><th class="r">Day kept going the gap's way</th></tr></thead><tbody>
          ${a.gp.buckets.map(b => `<tr${U.isNum(a.gap) && Math.abs(a.gap) >= b.lo && Math.abs(a.gap) < b.hi ? ' class="hl"' : ''}><td class="key">${b.label}</td><td class="r">${b.n}</td><td class="r">${b.up}</td><td class="r">${pu(b.fill)}</td><td class="r">${U.isNum(b.medMins) ? Math.round(b.medMins) + ' min' : '—'}</td><td class="r">${pu(b.cont)}</td></tr>`).join('')}</tbody></table></div>
          <p class="hint">Filled = price traded back to the prior session's close before this session ended. The highlighted row is today's gap. Small gaps usually fill; large gaps on news often do not.</p>`)}
      </div>
      ${panel('Time of day · average return by half-hour from the open', `<div class="cv"><canvas id="dyTod"></canvas></div>
        <div class="tblwrap"><table class="tbl"><thead><tr><th>From the open</th>${a.tod.map(x => `<th class="r">${mm(x.from)}</th>`).join('')}</tr></thead><tbody>
        <tr><td class="key">Hit rate (up)</td>${a.tod.map(x => `<td class="r">${pu(x.hit)}</td>`).join('')}</tr>
        <tr><td class="key">t-stat</td>${a.tod.map(x => `<td class="r ${Math.abs(x.t) >= 2 ? U.cls(x.t) : 'muted'}">${U.isNum(x.t) ? x.t.toFixed(1) : '—'}</td>`).join('')}</tr>
        <tr><td class="key">Volatility</td>${a.tod.map(x => `<td class="r">${pu(x.vol, 2)}</td>`).join('')}</tr></tbody></table></div>
        <p class="hint">With ${a.done.length} sessions and ${a.tod.length} half-hours, about ${(a.tod.length * 0.05).toFixed(1)} of them would show |t| ≥ 2 by luck alone. Use this to see WHEN the stock moves (volatility row) more than which way.</p>`)}
      ${panel('Size a day trade', `<div class="fields"><div class="field"><label>Account ($)</label><input class="num" type="number" id="dyAcct" step="1000" value="${cfg.account}"></div><div class="field"><label>Risk per trade (%)</label><input class="num" type="number" id="dyRisk" step="0.1" min="0.05" max="2" value="${cfg.riskPct}"></div>
        <div class="field"><label>Entry</label><input class="num" type="number" id="dyEntry" step="any" value="${a.or ? +(a.px >= (a.or.hi + a.or.lo) / 2 ? a.or.hi : a.or.lo).toPrecision(6) : +a.px.toPrecision(6)}"></div><div class="field"><label>Stop</label><input class="num" type="number" id="dyStopPx" step="any" value="${a.or ? +(a.px >= (a.or.hi + a.or.lo) / 2 ? (cfg.stop === 'mid' ? (a.or.hi + a.or.lo) / 2 : a.or.lo) : (cfg.stop === 'mid' ? (a.or.hi + a.or.lo) / 2 : a.or.hi)).toPrecision(6) : ''}"></div></div><div id="dySize"></div>
        <p class="hint">Pre-filled with today's opening-range break on the side price is on. Risk is capped at 2% of the account; the size is also capped by the account value (no margin). Slippage on a stop in a fast market can exceed the planned risk.</p>`)}
      <p class="hint">Yahoo intraday bars are usually delayed about 15 minutes and cover only the regular session; one month of 5-minute bars is roughly 20 sessions, which is a small sample. These are measurements of recent behaviour, not forecasts.</p>`;

      // today's chart: price, VWAP and bands, opening range and prior-day levels
      const B = T.bars, vw = a.vw, ser = (f, name, color, o = {}) => ({ name, data: B.map((b, i) => [b.t, f(i)]).filter(p => U.isNum(p[1])), color, ...o });
      const hl = [{ y: a.prev.h, color: cols.dim, label: 'prior high' }, { y: a.prev.l, color: cols.dim, label: 'prior low' }, { y: a.prev.c, color: cols.muted, label: 'prior close' }];
      if (a.or) hl.push({ y: a.or.hi, color: cols.key, label: 'OR high', dash: [2, 3] }, { y: a.or.lo, color: cols.key, label: 'OR low', dash: [2, 3] });
      const pad = (T.h - T.l) * 0.6, near = hl.filter(l => l.y >= T.l - pad && l.y <= T.h + pad);   // levels far from today's range would squash the chart; they stay in the table
      const vl = a.or ? [{ x: B[a.or.end].t, color: cols.key, label: `${cfg.minutes}m` }] : [];
      CK.xy($('#dyPx'), { series: [ser(i => B[i].c, 'Price', cols.text, { width: 1.8 }), ser(i => vw.vwap[i], vw.weighted ? 'VWAP' : 'TWAP', cols.accent, { width: 1.6 }),
        ser(i => vw.vwap[i] + vw.sd[i], '±1σ', cols.up, { dash: [4, 4], width: 1 }), ser(i => vw.vwap[i] - vw.sd[i], '', cols.up, { dash: [4, 4], width: 1 }),
        ser(i => vw.vwap[i] + 2 * vw.sd[i], '±2σ', cols.down, { dash: [2, 4], width: 1 }), ser(i => vw.vwap[i] - 2 * vw.sd[i], '', cols.down, { dash: [2, 4], width: 1 })],
        hlines: near, vlines: vl, xFmt: hm, yFmt: v => U.fmtPx(v), legend: true });
      if (sum.n) CK.xy($('#dyEq'), { series: [{ name: 'Cumulative R', data: sum.equity.map((v, i) => [i + 1, v]), color: sum.totalR >= 0 ? cols.up : cols.down, width: 2, fill: true }], hlines: [{ y: 0, color: cols.dim }], xFmt: v => '#' + Math.round(v), yFmt: v => v.toFixed(1) + 'R', legend: false });
      if (a.rv) CK.xy($('#dyRv'), { series: [{ name: 'Relative volume', data: a.rv.curve.map(p => [p.m, p.rv]), color: cols.key, width: 2 }], hlines: [{ y: 1, color: cols.dim, label: 'normal' }, { y: 1.5, color: cols.up, label: 'in play' }], xFmt: v => mm(Math.round(v)), yFmt: v => v.toFixed(1) + '×', legend: false });
      CK.bars($('#dyTod'), { values: a.tod.map(x => x.mean * 1e4), labels: a.tod.map(x => mm(x.from)), fmt: v => v.toFixed(1) + 'bp', colors: a.tod.map(x => Math.abs(x.t) >= 2 ? (x.mean >= 0 ? cols.up : cols.down) : cols.dim) });

      const sz = () => {
        const acct = +$('#dyAcct').value || 0, risk = U.clamp(+$('#dyRisk').value || 0, 0, 2), e = +$('#dyEntry').value, s = +$('#dyStopPx').value;
        cfg.account = acct; cfg.riskPct = risk; U.store.set('dayCfg', cfg);
        const p = D.size(acct, risk, e, s), side = e >= s ? 1 : -1;
        $('#dySize').innerHTML = p ? `<div class="kvgrid c4">${kv('Side', side > 0 ? 'LONG' : 'SHORT', side > 0 ? 'up' : 'down')}${kv('Quantity', U.fmt(p.qty, 0) + (p.capped ? ' (capped by account)' : ''))}${kv('Position value', '$' + U.fmt(p.notional, 0))}${kv('Loss at stop', '−$' + U.fmt(p.risk, 0), 'down')}
          ${kv('1R target', px(e + side * Math.abs(e - s)))}${kv('2R target', px(e + side * 2 * Math.abs(e - s)))}${kv('Stop distance', pu(Math.abs(e - s) / e, 2))}${kv('Stop vs daily range', U.isNum(a.adr) ? (Math.abs(e - s) / e / a.adr).toFixed(2) + '× ADR' : '—')}</div>` : '<div class="empty small">Enter an entry and a different stop price.</div>';
      };
      ['#dyAcct', '#dyRisk', '#dyEntry', '#dyStopPx'].forEach(id => $(id).addEventListener('input', sz)); sz();
    },
  });
})();
