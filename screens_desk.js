/* ============================================================================
   Agula Terminal — DESK: the trading floor for one security (replaces BOT)
   COMMITTEE  seven analysts (technical, fundamental, news, macro and geopolitics, options, crypto, risk) score the
              security; the Bull and the Bear argue from their evidence; a weighted vote, three risk desks and the
              trader's tested plan become one FINAL CALL with a size the arithmetic allows; the desk then critiques itself.
   JOURNAL    every call is recorded and graded against what the price did next, analyst by analyst; with LEARN on,
              analysts with a track record are weighted by it.
   STRATEGY & PAPER  the former BOT: server backtests, parameter sweeps, paper-trading bots and their blotter.
   Rule-based: no AI model is called and no money is real. Engines: desk_agents.js, desk_engine.js.
   ========================================================================== */
'use strict';

(() => {
  const { panel, kv, $, $$ } = APP;
  const esc = U.esc, E = DeskEngine, AG = AGENTS;
  const errBox = e => `<div class="empty err">${esc(e.message || e)}</div>`;
  const VCLS = { 'GO': 'go', 'GO SMALLER': 'small', 'NO-GO': 'no' };
  const FCLS = { BUY: 'go', SELL: 'no', REDUCE: 'no', WAIT: 'small', 'STAND ASIDE': 'idle' };
  const EVERY = { off: 0, '1h': 3600e3, '4h': 4 * 3600e3, '1d': 24 * 3600e3 };
  const DEF_CFG = { account: 100000, riskPct: 1, maxPosPct: 25, stopAtr: 2, shorts: false, dry: false, every: 'off', scope: 'sym', profile: 'neutral', learn: true };
  const STEPS = [
    ['DATA', 'Daily history for the security and for the S&P 500, VIX, 10-year yield and dollar; company statements and profile; headlines; the geopolitical radar; the option chain or perpetual-futures data where they exist; the earnings calendar.', 'GET /api/history, /api/statements, /api/profile, /api/news, /api/news/geo, /api/options, /api/crypto/derivs, /api/earnings'],
    ['ANALYSTS', 'Seven analysts each score the security from −100 to +100 and list the evidence behind the score. An analyst with no data abstains instead of guessing.', 'none (runs in your browser)'],
    ['TRADER · BACKTESTER', 'Looks for a trend breakout or pullback on the last completed bar and replays that exact plan on all past occurrences, judging it only on the half of history it was not chosen on.', 'none'],
    ['BULL · BEAR', 'Each side argues from the strongest signed evidence the analysts produced.', 'none'],
    ['VOTE', 'Analyst scores are weighted by asset class, by each analyst\'s confidence and, with LEARN on, by its graded track record in the journal.', 'none'],
    ['RISK DESKS', 'Aggressive, neutral and conservative desks read the same vote with different bars for conviction and agreement.', 'none'],
    ['FINAL CALL', 'BUY / SELL only when the trader\'s tested setup, the vote and your chosen desk all point the same way. Otherwise WAIT, REDUCE or STAND ASIDE.', 'none'],
    ['RISK CAP', 'Plain arithmetic: account × risk % × verdict × volatility multipliers ÷ stop distance, capped by position size and a hard 2% risk limit.', 'none'],
    ['SELF-REVIEW · JOURNAL', 'The desk lists its own weak spots and what would change its mind, then records the call so it can be graded later.', 'none (stored in this browser)'],
  ];
  const TABS = [['committee', 'COMMITTEE'], ['journal', 'JOURNAL'], ['paper', 'STRATEGY & PAPER BOTS']];

  const cfgGet = () => ({ ...DEF_CFG, ...U.store.get('deskCfg', {}) });
  const cfgSet = c => U.store.set('deskCfg', c);
  const killed = () => U.store.get('deskKill', false);
  const day = t => new Date(t).toISOString().slice(0, 10);
  const px = v => U.isNum(v) ? U.fmtPx(v) : '—';
  const money = v => U.isNum(v) ? '$' + U.fmt(v, Math.abs(v) >= 1000 ? 0 : 2) : '—';
  const lotOf = cls => cls === 'EQ' || cls === 'ETF' ? 'whole' : cls === 'CRYPTO' ? 'crypto' : 'fx';
  const soft = (p, ms = 12000) => Promise.race([Promise.resolve(p).catch(() => null), new Promise(r => setTimeout(() => r(null), ms))]);
  const sc = v => v == null ? '—' : (v > 0 ? '+' : '') + v;
  const scCls = v => v == null ? 'muted' : v >= 20 ? 'up' : v <= -20 ? 'down' : '';

  // A daily bar that may still be forming is dropped, so a signal is only ever read off a closed bar.
  function dropOpenBar(bars, cls) {
    if (!bars.length) return { bars, dropped: null };
    const window = cls === 'CRYPTO' || cls === 'FX' || cls === 'CMDTY' ? 22 * 3600e3 : 9 * 3600e3, lastBar = bars[bars.length - 1];
    return Date.now() - lastBar.t < window ? { bars: bars.slice(0, -1), dropped: lastBar } : { bars, dropped: null };
  }

  // ---------------------------------------------------------------- which market node of the GSIM causal model stands for this security
  // the geopolitical model's node for this security (shared with GSIM's "your market" view)
  function nodeFor(sym, m, info) {
    if (typeof CAUSAL === 'undefined') return null;
    const r = CAUSAL.nodeFor(sym, m.cls, ((info && info.sector) || m.sector || '') + ' ' + ((info && info.industry) || m.industry || '')); return r ? r.id : null;
  }
  let geoMatrix = null;
  const matrix21 = () => geoMatrix || (geoMatrix = typeof CAUSAL !== 'undefined' ? CAUSAL.matrix(21) : []);

  // ---------------------------------------------------------------- inputs for each analyst
  const seriesChg = (bars, n) => { if (!bars || bars.length <= n) return null; const c = bars.map(b => b.c); return { last: c[c.length - 1], prev: c[c.length - 1 - n], c }; };
  async function macroInputs() {
    const [spx, vix, tnx, dxy] = await Promise.all(['^GSPC', '^VIX', '^TNX', 'DX-Y.NYB'].map(s => soft(HUB.history(s, '1D'))));
    const out = {};
    const s = seriesChg(spx, 63); if (s && s.c.length >= 200) { const s200 = s.c.slice(-200).reduce((a, b) => a + b, 0) / 200; out.spx = { above200: s.last > s200, ret3m: s.last / s.prev - 1 }; }
    const v = seriesChg(vix, 20); if (v) out.vix = { last: v.last, chg20: v.last - v.prev };
    const y = seriesChg(tnx, 20); if (y) out.y10 = { last: y.last, chg20: y.last - y.prev };
    const d = seriesChg(dxy, 20); if (d) out.dxy = { last: d.last, chg20: d.last / d.prev - 1 };
    return out;
  }
  async function geoInputs(node) {
    const radar = await soft(HUB.geoRadar(), 15000); if (!radar || !radar.items || !radar.items.length || !node) return { hot: [], radar };
    const heat = NEWSE.scenarioHeat(radar.items), rows = matrix21();
    const list = rows.map(r => ({ id: r.id, name: r.name, heat: heat[r.id] ? heat[r.id].heat : 0, tone: heat[r.id] ? heat[r.id].tone : 0, effect: r.vals[node], top: heat[r.id] ? heat[r.id].top : [] })).filter(g => U.isNum(g.effect));
    return { hot: list, radar };
  }
  async function optionsInputs(sym, spot, c) {
    const ex = await soft(HUB.expirations(sym), 10000); if (!ex || ex.status !== 'ok' || !(ex.expirations || []).length) return null;
    const dte = e => (Date.parse(e + 'T20:00:00Z') - Date.now()) / 864e5, exps = ex.expirations.filter(e => dte(e) >= 5);
    const front = exps.find(e => dte(e) >= 20) || exps[0], back = exps.find(e => dte(e) >= 80); if (!front) return null;
    const [fc, bc] = await Promise.all([soft(HUB.chain(sym, front), 12000), back ? soft(HUB.chain(sym, back), 12000) : null]);
    if (!fc || !fc.calls) return null;
    const iv = DERIV.atmIv(fc, spot); if (!U.isNum(iv)) return null;
    const p90 = DERIV.ivAt(fc, spot, 0.9), c110 = DERIV.ivAt(fc, spot, 1.1), ivB = bc && bc.calls ? DERIV.atmIv(bc, spot) : null, vf = E.volForecast(c);
    const rv = []; for (let i = 21; i < c.length; i++) { let s = 0, s2 = 0; for (let k = i - 20; k <= i; k++) { const r = Math.log(c[k] / c[k - 1]); s += r; s2 += r * r; } rv.push(Math.sqrt(Math.max(0, (s2 - s * s / 21) / 20)) * Math.sqrt(252)); }
    return { iv, fc: vf.ok ? vf.annual : null, ivPct: rv.length > 60 ? rv.filter(x => x <= iv).length / rv.length : null, skew: U.isNum(p90) && U.isNum(c110) ? p90 - c110 : null, pcr: DERIV.putCallRatios(fc).oi, term: U.isNum(ivB) ? ivB - iv : null, front, back, maxPain: DERIV.maxPain(fc) };
  }
  async function cryptoInputs(sym, c) {
    const j = await soft(HUB.cryptoDerivs(sym), 12000), dd = RISKE.drawdowns(c);
    const ctx = { mayer: RISKE.mayer(c), stretchZ: RISKE.stretchZ(c), dd: dd.current, isBtc: /^BTC-/.test(sym) };
    if (j) {
      ctx.fundAnnual = DERIV.fundingAnnual(j.funding); const oh = j.oiHist || []; if (oh.length > 7) ctx.oiChg7 = oh[oh.length - 1][1] / oh[oh.length - 8][1] - 1;
      const q = (j.quarterly || []).map(x => ({ ...x, days: (Date.parse(x.expiry + 'T08:00:00Z') - Date.now()) / 864e5 })).filter(x => x.days > 7);
      if (q.length) ctx.basisAnn = DERIV.cryptoBasisAnnual(q[0].mark, q[0].index, q[0].days);
      const ls = j.lsRatio || []; if (ls.length) ctx.ls = ls[ls.length - 1][1]; ctx.src = j.source;
    }
    return ctx;
  }
  async function earningsDays(sym) {
    const j = await soft(HUB.earnings(), 10000); if (!j || !j.rows) return null;
    const r = j.rows.find(x => x.sym === sym && x.date >= j.today); return r ? Math.round((Date.parse(r.date) - Date.parse(j.today)) / 864e5) : null;
  }

  // ---------------------------------------------------------------- the full run for one security
  async function analyseSymbol(sym, cfg, opts = {}) {
    if (killed()) throw new Error('The desk is halted (KILL). Press RESUME to run it again.');
    const m = HUB.meta(sym), cls = m.cls;
    if (cls === 'RATE') throw new Error(`${sym} is a yield, not something you trade directly. Pick a bond ETF such as TLT or IEF.`);
    const raw = await HUB.history(sym, '1D'), cut = dropOpenBar(raw.map(b => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v })), cls), bars = cut.bars;
    const r = E.analyse(bars, { cls, cfg: { stopAtr: cfg.stopAtr, shorts: cfg.shorts } });
    if (!r.ok) throw new Error(r.reason);
    r.sym = sym; r.cls = cls; r.asof = new Date().toISOString().slice(0, 10); r.droppedBar = cut.dropped; r.cfgUsed = { ...cfg };
    const c = r.bars.map(b => b.c), spot = c[c.length - 1], equity = cls === 'EQ';
    // everything else in parallel; any piece that fails or is slow simply leaves its analyst abstaining
    const quick = !!opts.quick;
    const [macro, info, fin, news, earn] = await Promise.all([
      opts.macro ? Promise.resolve(opts.macro) : macroInputs(),
      quick ? null : soft(HUB.profile(sym)),
      quick || !equity || typeof FINCALC === 'undefined' ? null : soft(FINCALC.load(sym, 'annual'), 15000),
      quick ? null : soft(HUB.news(sym)),
      quick || !equity ? null : earningsDays(sym),
    ]);
    const node = nodeFor(sym, m, info);
    const [geo, opt, cry] = await Promise.all([
      quick ? { hot: opts.geoHot ? opts.geoHot(node) : [] } : geoInputs(node),
      quick || !(cls === 'EQ' || cls === 'ETF' || cls === 'IDX') ? null : optionsInputs(sym, spot, c),
      cls === 'CRYPTO' ? (quick ? Promise.resolve({ mayer: RISKE.mayer(c), stretchZ: RISKE.stretchZ(c), dd: RISKE.drawdowns(c).current, isBtc: /^BTC-/.test(sym) }) : cryptoInputs(sym, c)) : null,
    ]);
    let finR = null; if (fin && fin.periods && fin.periods.length) { try { finR = FINCALC.ratios(fin, info); } catch (e) { console.warn('ratios', e); } }
    // the company's Damodaran industry, so the fundamental analyst compares it with its own business rather than with fixed thresholds
    let dam = null;
    if (finR && info && (info.industry || info.sector) && HUB.damodaran) {
      const d = await soft(HUB.damodaran(info.industry, info.sector, info.country), 8000), name = d && d.match && d.match.industry;
      if (name && d.industries && d.industries[name]) dam = { name, row: d.industries[name], how: d.match.how };
    }
    const list = [
      AG.technical(r.bars),
      equity ? AG.fundamental(finR, info, dam) : { id: 'fund', name: 'Fundamental analyst', score: null, conf: 0, ev: [], na: 'Only companies have statements.' },
      quick ? { id: 'sent', name: 'News analyst', score: null, conf: 0, ev: [], na: 'Skipped in the quick scan.' } : AG.sentiment(news || []),
      AG.macro({ cls, sym, ...macro, geo: geo.hot }),
      cls === 'CRYPTO' ? { id: 'deriv', name: 'Derivatives analyst', score: null, conf: 0, ev: [], na: 'See the crypto analyst for perpetual futures.' } : AG.derivatives(opt),
      cls === 'CRYPTO' ? AG.crypto(cry) : { id: 'crypto', name: 'Crypto analyst', score: null, conf: 0, ev: [], na: 'Not a crypto pair.' },
      AG.risk(r.bars, cls),
    ];
    const track = cfg.learn ? (U.store.get('deskTrack', {}) || {}) : {};
    const agg = AG.aggregate(list, cls, track), deb = AG.debate(list), rk = list.find(a => a.id === 'risk'), desks = AG.desks(agg, rk.meta ? rk.meta.sizeMult : 1);
    const desk = desks.find(d => d.id === cfg.profile) || desks[1];
    const fin2 = finalCall(r, agg, desk, cfg);
    let size = null;
    if (fin2.trade) size = E.sizePosition({ account: cfg.account, riskPct: Math.min(cfg.riskPct, desk.riskPct), maxPosPct: Math.min(cfg.maxPosPct, desk.maxPos), entry: r.plan.entry, stop: r.plan.stop, verdictMult: r.verdict.mult, volMult: r.vol.ok ? r.vol.mult : 1, lot: lotOf(cls) });
    const hot = (geo.hot || []).filter(g => g.heat >= 25).sort((a, b) => b.heat - a.heat);
    const rev = AG.review({ agg, list, bt: r.wf, price: px, plan: r.plan, hot, cls, earningsDays: earn });
    Object.assign(r, { list, agg, deb, desks, desk, final: fin2, size, review: rev, node, geo: geo.hot || [], opt, cry, finR, info, macro, earn, quick });
    return r;
  }

  // the trader's plan, the committee's vote and the chosen desk must agree before anything is traded
  function finalCall(r, agg, desk, cfg) {
    const dirC = Math.abs(agg.score) >= 20 ? Math.sign(agg.score) : 0, plan = r.noSetup ? null : r.plan, V = r.verdict.verdict;
    const word = d => d > 0 ? 'bullish' : 'bearish';
    if (plan && V !== 'NO-GO' && dirC === plan.dir && desk.act) return { call: plan.dir > 0 ? 'BUY' : 'SELL', trade: true, why: `The ${plan.setupLabel.toLowerCase()} setup passed its backtest (${V}), the committee is ${word(dirC)} (${sc(agg.score)}), and the ${desk.name.toLowerCase()} is convinced.` };
    if (plan && V !== 'NO-GO' && dirC === plan.dir) return { call: 'WAIT', trade: false, why: `Setup and vote agree (${word(dirC)}), but the ${desk.name.toLowerCase()} is not convinced: ${desk.why}.` };
    if (plan && dirC === -plan.dir) return { call: 'STAND ASIDE', trade: false, why: `The ${plan.dir > 0 ? 'long' : 'short'} setup fights a ${word(dirC)} committee (${sc(agg.score)}). Conflicting evidence is a reason to do nothing.` };
    if (plan && V !== 'NO-GO' && dirC === 0) return { call: 'WAIT', trade: false, why: `A ${plan.dir > 0 ? 'long' : 'short'} setup is live, but the committee has no clear view (${sc(agg.score)}). Wait for the analysts to line up.` };
    if (dirC < 0 && !cfg.shorts && agg.score <= -30) return { call: 'REDUCE', trade: false, why: `The committee is bearish (${sc(agg.score)}) and short setups are off. If you hold it, this argues for less of it; it is not a short signal.` };
    if (dirC !== 0) return { call: 'WAIT', trade: false, why: `The committee leans ${word(dirC)} (${sc(agg.score)}), but there is no tested ${dirC > 0 ? 'long' : 'short'} entry today${plan && V === 'NO-GO' ? ' (the setup failed its backtest)' : ''}. Wait for one.` };
    return { call: 'STAND ASIDE', trade: false, why: `No clear vote (${sc(agg.score)}) and ${plan ? 'a setup that failed its backtest' : 'no setup'}. Nothing to do.` };
  }

  // ---------------------------------------------------------------- the journal (also the verdict log the schedule writes to)
  const logGet = () => U.store.get('deskJournal2', []);
  function logAdd(r) {
    const an = {}; r.list.forEach(a => { if (a.score != null) an[a.id] = a.score; });
    const last = r.bars[r.bars.length - 1];
    const e = { t: Date.now(), bar: last.t, sym: r.sym, cls: r.cls, price: last.c, score: r.agg.score, label: r.agg.label, call: r.final.call, verdict: r.verdict.verdict, setup: r.noSetup ? '—' : r.plan.setupLabel, dir: r.noSetup ? 0 : r.plan.dir,
      entry: r.noSetup ? null : r.plan.entry, stop: r.noSetup ? null : r.plan.stop, t2: r.noSetup ? null : r.plan.t2, qty: r.size ? r.size.qty : 0, analysts: an, agree: +r.agg.agreement.toFixed(2), quick: !!r.quick };
    const prev = logGet(), dup = prev.length && prev[0].sym === e.sym && prev[0].bar === e.bar && prev[0].call === e.call && prev[0].score === e.score;
    const list = dup ? [{ ...e }, ...prev.slice(1)] : [e, ...prev];
    U.store.set('deskJournal2', list.slice(0, 400)); return e;
  }

  // ---------------------------------------------------------------- the optional schedule (runs while the page is open)
  let schedT = null;
  function schedStop() { clearTimeout(schedT); schedT = null; }
  function schedArm(delay) {
    schedStop(); const c = cfgGet(), every = EVERY[c.every]; if (!every || killed()) return;
    const last = U.store.get('deskLastRun', 0), wait = delay != null ? delay : Math.max(15e3, last + every - Date.now());
    schedT = setTimeout(schedRun, wait);
  }
  async function schedRun() {
    const c = cfgGet(); if (!EVERY[c.every] || killed()) return;
    const syms = c.scope === 'watch' ? APP.state.watch.filter(s => HUB.meta(s).cls !== 'RATE').slice(0, 15) : [APP.state.sym];
    const macro = await macroInputs();
    for (const s of syms) {
      if (killed()) break;
      try {
        const prev = logGet().find(x => x.sym === s), r = await analyseSymbol(s, c, { quick: syms.length > 1, macro }), e = logAdd(r);
        if (!prev || prev.call !== e.call) { const msg = `DESK ${s}: ${e.call} (vote ${sc(e.score)})${r.final.trade ? ` · entry ${px(r.plan.entry)} stop ${px(r.plan.stop)}` : ''}`; APP.toast(msg, e.call === 'BUY' || e.call === 'SELL' ? 'ok' : 'info', 12000); APP.alerts.beep('bot'); APP.alerts.notify('Agula desk', msg); }
      } catch (err) { console.error('desk schedule', s, err); }
    }
    U.store.set('deskLastRun', Date.now()); const d = APP.SCREENS.DESK; if (d && APP.state.screen === 'DESK' && d.paintLog) d.paintLog();
    schedArm();
  }
  setTimeout(() => { if (!APP.PANE) schedArm(); }, 8000);

  APP.register('DESK', {
    title: 'Trading Desk · analyst committee, debate, final call, journal, paper bots',
    async render(root) {
      this.cfg = cfgGet(); this.res = null; this.tab = U.store.get('deskTab', 'committee'); if (!TABS.some(t => t[0] === this.tab)) this.tab = 'committee';
      root.innerHTML = `<div class="toolbar dk-tabbar"><div class="seg" id="dkTabs">${TABS.map(([k, l]) => `<button data-t="${k}" class="${k === this.tab ? 'on' : ''}">${l}</button>`).join('')}</div><span class="grow"></span><span class="muted small" id="dkTabNote"></span></div><div id="dkBody"></div>`;
      $('#dkTabs').addEventListener('click', e => { const b = e.target.closest('button'); if (!b || b.dataset.t === this.tab) return; this.leaveTab(); this.tab = b.dataset.t; U.store.set('deskTab', this.tab); $$('#dkTabs button').forEach(x => x.classList.toggle('on', x === b)); this.show(); });
      this.show();
    },
    leaveTab() { if (this.tab === 'paper' && typeof BOTUI !== 'undefined') BOTUI.destroy(); this.seq = (this.seq || 0) + 1; },
    destroy() { this.leaveTab(); },
    onSym() { if (this.tab === 'committee') this.run(); else if (this.tab === 'paper') this.show(); },
    show() {
      const body = $('#dkBody'), note = $('#dkTabNote');
      if (this.tab === 'journal') { note.textContent = 'Every call, graded against what the price did next.'; return this.renderJournal(body); }
      if (this.tab === 'paper') {
        note.textContent = 'Server-side strategy backtests, parameter sweeps and paper-trading bots (the former BOT function).';
        if (typeof BOTUI === 'undefined') { body.innerHTML = '<div class="empty err">The paper-trading module did not load.</div>'; return; }
        return BOTUI.render(body);
      }
      note.textContent = 'Seven analysts, a debate, three risk desks and one call. Rules, not AI.';
      this.renderCommittee(body);
    },

    // ================================================================ COMMITTEE tab
    renderCommittee(body) {
      const c = this.cfg = cfgGet();
      const opt = (v, l, cur) => `<option value="${v}" ${v === cur ? 'selected' : ''}>${l}</option>`;
      body.innerHTML = `<div id="dkBanner"></div>
        <div class="grid dk-top2"><div class="stack">${panel('Desk settings', `<div class="fields">
            <div class="field span2"><label>Risk desk that decides</label><select id="dkProf">${AG.DESKS.map(d => opt(d.id, `${d.name} · conviction ≥ ${d.minScore}, agreement ≥ ${(d.minAgree * 100).toFixed(0)}%, risk ${d.riskPct}%`, c.profile)).join('')}</select></div>
            <div class="field"><label>Account (paper)</label><div class="inwrap"><input class="num" type="number" id="dkAcc" min="1000" step="1000" value="${c.account}"><em>$</em></div></div>
            <div class="field"><label>Risk ceiling per trade</label><div class="inwrap"><input class="num" type="number" id="dkRisk" min="0.1" max="2" step="0.1" value="${c.riskPct}"><em>%</em></div></div>
            <div class="field"><label>Max position</label><div class="inwrap"><input class="num" type="number" id="dkPos" min="1" max="100" step="5" value="${c.maxPosPct}"><em>%</em></div></div>
            <div class="field"><label>Stop distance</label><div class="inwrap"><input class="num" type="number" id="dkAtr" min="1" max="4" step="0.5" value="${c.stopAtr}"><em>ATR</em></div></div>
            <label class="chk span2"><input type="checkbox" id="dkShort" ${c.shorts ? 'checked' : ''}> Look for short setups too</label>
            <label class="chk span2"><input type="checkbox" id="dkLearn" ${c.learn ? 'checked' : ''}> LEARN: weight analysts by their graded record in the journal</label>
            <label class="chk span2"><input type="checkbox" id="dkDry" ${c.dry ? 'checked' : ''}> Dry run: list every step, make no calls</label>
          </div>
          <div class="row mt"><button class="btn" id="dkRun">Run the desk</button><span class="grow"></span><button class="btn danger sm" id="dkKill" title="Halt the desk: no runs, no schedule, no paper orders from here until you resume"></button></div>
          <p class="hint">The chosen desk's risk % is used, never more than your ceiling, and never more than 2% in code. The risk officer can shrink it further when volatility is high.</p>`)}
          ${panel('Schedule', `<div class="fields"><div class="field"><label>Re-run every</label><select id="dkEvery">${[['off', 'Off'], ['1h', '1 hour'], ['4h', '4 hours'], ['1d', '1 day']].map(([k, l]) => opt(k, l, c.every)).join('')}</select></div>
            <div class="field"><label>On</label><select id="dkScope">${opt('sym', 'This security', c.scope)}${opt('watch', 'Whole watchlist (15 max, quick mode)', c.scope)}</select></div></div>
            <p class="hint">Runs only while this browser tab is open, and tells you when a call changes. Every run lands in the JOURNAL.</p>`)}</div>
          <div class="stack" id="dkMain">${panel('Final call', '<div class="empty small">Press <b>Run the desk</b>.</div>')}</div></div>
        <div id="dkRest"></div>`;
      this.paintBanner();
      const read = () => { const n = { ...this.cfg }; n.profile = $('#dkProf').value; n.account = Math.max(1000, +$('#dkAcc').value || DEF_CFG.account); n.riskPct = U.clamp(+$('#dkRisk').value || 1, 0.1, 2); n.maxPosPct = U.clamp(+$('#dkPos').value || 25, 1, 100); n.stopAtr = U.clamp(+$('#dkAtr').value || 2, 1, 4); n.shorts = $('#dkShort').checked; n.learn = $('#dkLearn').checked; n.dry = $('#dkDry').checked; n.every = $('#dkEvery').value; n.scope = $('#dkScope').value; this.cfg = n; cfgSet(n); return n; };
      this.read = read;
      $('#dkRun').addEventListener('click', () => this.run());
      $('#dkProf').addEventListener('change', () => { read(); if (this.res) this.run(); });
      $('#dkKill').addEventListener('click', () => { const k = !killed(); U.store.set('deskKill', k); if (k) schedStop(); else schedArm(); this.paintBanner(); APP.toast(k ? 'Desk halted. Nothing will run until you resume.' : 'Desk resumed.', k ? 'err' : 'ok'); });
      ['dkEvery', 'dkScope'].forEach(id => $('#' + id).addEventListener('change', () => { read(); schedArm(5000); APP.toast(this.cfg.every === 'off' ? 'Schedule off.' : `Scheduled: every ${$('#dkEvery').selectedOptions[0].text} while this tab is open.`, 'ok'); }));
      this.run();
    },
    paintBanner() {
      const k = killed(), b = $('#dkBanner'), btn = $('#dkKill'); if (btn) { btn.textContent = k ? 'RESUME DESK' : 'KILL (HALT DESK)'; btn.classList.toggle('danger', !k); btn.classList.toggle('ghost', k); }
      if (b) b.innerHTML = k ? '<div class="dk-halt">DESK HALTED. No runs, no schedule, no paper orders. Press RESUME DESK to continue.</div>' : '';
    },
    async run() {
      if (this.tab !== 'committee' || !$('#dkMain')) return;
      const cfg = this.read(), sym = APP.state.sym, main = $('#dkMain'), rest = $('#dkRest'); this.seq = (this.seq || 0) + 1; const my = this.seq;
      if (killed()) { this.paintBanner(); main.innerHTML = panel('Final call', '<div class="empty small">The desk is halted.</div>'); rest.innerHTML = ''; return; }
      if (cfg.dry) { main.innerHTML = panel(`Dry run · ${esc(sym)}`, `<p class="note">Nothing was fetched and nothing was calculated. This is every step the desk <i>would</i> take for <b>${esc(sym)}</b>. Calls made: <b>0</b>.</p>`, { badge: 'DRY RUN' }); rest.innerHTML = panel('Steps', this.stepsHTML(sym, false)); return; }
      main.innerHTML = panel(`Convening the desk on ${esc(sym)}`, `<div class="dk-loading">${['Technical', 'Fundamental', 'News', 'Macro + geo', 'Options', 'Crypto', 'Risk', 'Trader'].map((n, i) => `<span style="animation-delay:${i * 0.12}s">${n}</span>`).join('')}</div><div class="muted small">Loading history, statements, headlines, macro series and derivatives data…</div>`); rest.innerHTML = '';
      let r; try { r = await analyseSymbol(sym, cfg); } catch (e) { if (my === this.seq) main.innerHTML = panel('Final call', errBox(e)); return; }
      if (my !== this.seq || APP.state.screen !== 'DESK' || this.tab !== 'committee') return;
      this.res = r; logAdd(r); U.store.set('deskLastRun', Date.now()); U.store.set('deskLastScore', { sym, score: r.agg.score, t: Date.now() }); this.paint(r);
    },
    stepsHTML(sym, done) {
      return `<ol class="dk-steps">${STEPS.map(([n, d, call]) => `<li><b>${n}</b>${done ? '<em class="up">✓</em>' : '<em class="muted">would run</em>'}<span>${esc(d)}</span><code>${esc(call.replace('SYMBOL', sym))}</code></li>`).join('')}</ol>`;
    },

    // ---------------------------------------------------------------- paint
    paint(r) {
      const main = $('#dkMain'), rest = $('#dkRest'), f = r.final, fc = FCLS[f.call], a = r.agg, last = r.last, p = r.plan, s = r.size;
      const lastNote = `Based on the last completed daily bar (${day(last.t)}, close ${px(last.c)}).${r.droppedBar ? ' Today\'s unfinished bar was left out on purpose.' : ''}`;
      const gauge = `<div class="dk-gauge" title="Committee vote from −100 (strong sell) to +100 (strong buy)"><div class="dk-gtrack"><i class="dk-gmark" style="left:${(a.score + 100) / 2}%"></i></div><div class="dk-gl"><span>STRONG SELL</span><span>HOLD</span><span>STRONG BUY</span></div></div>`;
      const lv = (lab, val, cls) => `<div class="dk-lvl ${cls}"><span>${lab}</span><b>${px(val)}</b><em>${U.fmtPct((val - p.entry) / p.entry, 1)}</em></div>`;
      const q = HUB.quote(r.sym), moved = p && q ? Math.abs(q.last - p.entry) / p.atr : 0, canSend = f.trade && s && s.qty > 0 && !killed();
      main.innerHTML = `<section class="dk-verdict dk-final ${fc}">
          <div class="dk-head"><div><div class="dk-kicker">FINAL CALL · ${esc(r.desk.name.toUpperCase())}</div><div class="dk-word ${fc}">${esc(f.call)}</div></div>
            <div class="dk-vote"><div class="dk-kicker">COMMITTEE VOTE</div><div class="dk-score ${scCls(a.score)}">${sc(a.score)}<small>${esc(a.label)}</small></div>${gauge}</div>
            <div class="dk-conf" title="Share of the weighted analysts that agree with the vote's direction"><span>AGREEMENT ${(a.agreement * 100).toFixed(0)}% · ${a.n} VOICES</span><div><i style="width:${(a.agreement * 100).toFixed(0)}%"></i></div><span>TRADER: ${r.noSetup ? 'NO SETUP' : esc(r.verdict.verdict)}</span></div></div>
          <p class="dk-sub">${esc(f.why)}</p>
          ${p && f.trade ? `<div class="dk-lvls">${lv('Entry', p.entry, 'e')}${lv('Stop', p.stop, 's')}${lv('Target 1 · sell half, stop to entry', p.t1, 't')}${lv('Target 2 · sell the rest', p.t2, 't')}</div>
            ${moved > 0.5 ? `<p class="warnbox small">Price is ${moved.toFixed(1)} ATR away from the entry level (${px(q.last)} now). The plan was drawn from the last close, so re-run before acting.</p>` : ''}
            <div class="dk-size"><div>${kv('Size', s && s.qty ? U.fmt(s.qty, s.qty < 10 ? 4 : 0) + ' units' : '0 (too small)')}${kv('Position value', money(s && s.notional))}</div><div>${kv('Loss if stopped', money(s && s.maxLoss), 'down')}${kv('As % of account', s ? s.maxLossPct.toFixed(2) + '%' : '—', 'down')}</div></div>` : p ? `<p class="muted small">The trader's ${p.dir > 0 ? 'long' : 'short'} plan (${esc(p.setupLabel)}, entry ${px(p.entry)}, stop ${px(p.stop)}) is shown on the chart for reference; it is not traded while the call is ${esc(f.call)}.</p>` : ''}
          <div class="row mt"><button class="btn" id="dkPine" ${p ? '' : 'disabled'}>Download .pine</button><button class="btn ghost" id="dkCopy" ${p ? '' : 'disabled'}>Copy Pine</button><button class="btn ghost" id="dkSend" ${canSend ? '' : 'disabled'} title="Creates a paper bot and places this order with simulated money">Send to paper bot</button>
            <span class="grow"></span><button class="btn ghost sm" data-go="DRV" title="Options strategies for this view">Options for this view</button><button class="btn ghost sm" data-go="LAB" title="Test systematic strategies on this security">Test in LAB</button></div>
          <p class="hint">${lastNote} Entry is the last close; a real fill happens at the next open. Paper orders use simulated money only.</p></section>`;
      rest.innerHTML = `<div class="grid g2 dk-g2">${panel('The analysts', this.analystsHTML(r), { badge: `${r.list.filter(x => x.score != null).length} OF ${r.list.filter(x => x.id !== 'risk').length} VOTED` })}
          ${panel('How the vote adds up', `<div class="cv"><canvas id="dkContrib"></canvas></div>${this.desksHTML(r)}`)}</div>
        ${panel('Debate', this.debateHTML(r), { badge: `BULL ${r.deb.bullPts} · BEAR ${r.deb.bearPts} PTS` })}
        ${this.chartPanel(r)}
        <div class="grid g2">${panel('Self-review', this.reviewHTML(r), { badge: 'FEEDBACK' })}${panel('Risk officer', this.riskHTML(r))}</div>
        ${r.geo.length ? panel('Geopolitical overlay', this.geoHTML(r), { badge: 'NEWS × GSIM' }) : ''}
        ${s ? panel('Risk cap: how the size was set', `<table class="tbl"><tbody>${s.steps.map(([x, y]) => `<tr><td class="key">${esc(x)}</td><td class="wrap">${esc(y)}</td></tr>`).join('')}</tbody></table>`) : ''}
        ${panel('What ran', this.stepsHTML(r.sym, true))}
        ${panel('Watchlist scan', '<div class="row"><button class="btn ghost" id="dkScan">Quick-scan the watchlist</button><span class="muted small" id="dkScanSt"></span></div><div id="dkScanOut"></div><p class="hint">Quick mode: price, macro, geopolitics and risk analysts only (no statements, headlines or option chains), to keep it fast. Click a row to run the full desk on it.</p>')}
        <p class="warnbox small">Rules, not prophecy. Each analyst is a set of plain, published rules over prices, statements and word counts; the debate is a sort of their evidence, not a conversation. No AI model is used, no real order is sent, and nothing here is investment advice.</p>`;
      this.drawCharts(r); this.wireRest(r);
      $('#dkPine').addEventListener('click', () => this.savePine(r)); $('#dkCopy').addEventListener('click', () => this.copyPine(r)); $('#dkSend').addEventListener('click', e => this.sendPaper(r, e.target));
      main.onclick = e => { const b = e.target.closest('[data-go]'); if (!b) return; if (b.dataset.go === 'DRV') U.store.set('drvView', { score: r.agg.score }); APP.open(b.dataset.go); };
    },
    analystsHTML(r) {
      return `<div class="dk-agents">${r.list.filter(a => a.id !== 'risk').map(a => {
        const w = r.agg.used.find(u => u.id === a.id), bar = a.score == null ? '' : `<div class="dk-abar"><i class="${a.score >= 0 ? 'up' : 'dn'}" style="${a.score >= 0 ? 'left:50%' : `left:${50 + a.score / 2}%`};width:${Math.abs(a.score) / 2}%"></i></div>`;
        return `<details class="dk-agent ${a.score == null ? 'na' : ''}"><summary><b>${esc(a.name)}</b><span class="dk-ascore ${scCls(a.score)}">${a.score == null ? 'ABSTAINS' : sc(a.score)}</span>${bar}<em>${a.score == null ? esc(a.na || '') : `confidence ${(a.conf * 100).toFixed(0)}% · ${w ? `weight ${(w.share * 100).toFixed(0)}%` : 'no weight for this asset class'}`}</em></summary>
          ${a.ev.length ? `<ul>${a.ev.map(e => `<li class="${e.w > 0 ? 'up' : e.w < 0 ? 'down' : ''}">${e.url ? `<a href="${esc(e.url)}" target="_blank" rel="noopener">${esc(e.t)}</a>` : esc(e.t)}${e.w ? ` <em>${e.w > 0 ? '+' : ''}${Math.round(e.w)}</em>` : ''}</li>`).join('')}</ul>` : ''}</details>`;
      }).join('')}</div><p class="hint">Click an analyst for its evidence. Numbers in grey are the points each piece of evidence adds or removes; the score is their sum, capped at ±100.</p>`;
    },
    desksHTML(r) {
      return `<div class="dk-desks">${r.desks.map(d => `<div class="dk-desk ${d.act ? (d.dir > 0 ? 'go' : 'no') : 'idle'} ${d.id === r.desk.id ? 'sel' : ''}"><header><b>${esc(d.name)}</b>${d.id === r.desk.id ? '<span class="dk-chip">DECIDES</span>' : ''}</header><div class="dk-dword">${d.act ? (d.dir > 0 ? 'WOULD BUY' : 'WOULD SELL') : 'WOULD WAIT'}</div><p>${esc(d.why)}.</p><small>risk ${d.riskPct}% · max position ${d.maxPos}%</small></div>`).join('')}</div>`;
    },
    debateHTML(r) {
      const col = (arr, side) => arr.length ? `<ol>${arr.map(e => `<li><span>${esc(e.t)}</span><em>${esc(e.who.replace(' analyst', ''))} · ${e.w > 0 ? '+' : ''}${Math.round(e.w)}</em></li>`).join('')}</ol>` : `<p class="muted small">The ${side} found nothing to say.</p>`;
      const d = r.deb, tot = d.bullPts + d.bearPts || 1;
      return `<div class="dk-tug"><i class="up" style="width:${(d.bullPts / tot * 100).toFixed(1)}%"></i><i class="dn" style="width:${(d.bearPts / tot * 100).toFixed(1)}%"></i></div>
        <div class="dk-debate"><div class="bull"><h4>BULL CASE</h4>${col(d.bull, 'bull')}</div><div class="bear"><h4>BEAR CASE</h4>${col(d.bear, 'bear')}</div></div>
        <p class="hint">Each side quotes the strongest points the analysts produced. The tug bar is the raw point total; the vote above weights analysts by asset class and confidence, so the two can differ.</p>`;
    },
    reviewHTML(r) {
      const rv = r.review;
      return `<ul class="dk-review">${rv.notes.map(n => `<li class="${n.k}">${esc(n.t)}</li>`).join('')}</ul>${rv.mind.length ? `<div class="subh">What would change the desk's mind</div><ul class="dk-why">${rv.mind.map(m => `<li>${esc(m)}</li>`).join('')}</ul>` : ''}`;
    },
    riskHTML(r) {
      const rk = r.list.find(a => a.id === 'risk'), m = rk.meta || {}, v = r.vol;
      return `<div class="kvgrid">${kv('Size multiplier', '× ' + (m.sizeMult ?? 1).toFixed(2), m.sizeMult < 1 ? 'down' : '')}${kv('Volatility percentile', U.isNum(m.volPct) ? (m.volPct * 100).toFixed(0) + 'th' : '—')}${kv('Daily VaR 95% / 99%', U.isNum(m.var95) ? `${(m.var95 * 100).toFixed(1)}% / ${(m.var99 * 100).toFixed(1)}%` : '—', 'down')}${kv('Expected shortfall 95%', U.isNum(m.cvar95) ? (m.cvar95 * 100).toFixed(1) + '%' : '—', 'down')}${kv('Max drawdown (2y)', U.isNum(m.maxDD) ? U.fmtPct(m.maxDD, 0) : '—', 'down')}${kv('From 2y high', U.isNum(m.curDD) ? U.fmtPct(m.curDD, 0) : '—')}${v.ok ? kv('Vol forecast (annual)', U.fmtPct(v.annual, 0, false)) + kv('Forecast ÷ long-run', v.ratio.toFixed(2) + '×', v.ratio > 1.4 ? 'down' : '') : ''}</div>
        ${rk.ev.length ? `<ul class="dk-why">${rk.ev.map(e => `<li>${esc(e.t)}</li>`).join('')}</ul>` : ''}<p class="hint">VaR is the daily loss exceeded on 5% (1%) of past days; expected shortfall is the average loss on those days. Open RISK for beta, the volatility cone and stress tests.</p>`;
    },
    geoHTML(r) {
      const rows = r.geo.slice().sort((a, b) => b.heat - a.heat).slice(0, 6), nd = typeof CAUSAL !== 'undefined' && r.node ? CAUSAL.node(r.node) : null;
      return `<div class="tblwrap"><table class="tbl"><thead><tr><th>Scenario</th><th class="r">News heat</th><th>Tone</th><th class="r">Model effect on ${esc(nd ? nd.label : r.sym)} (1M, full strength)</th><th>Latest matching headline</th></tr></thead><tbody>${rows.map(g => `<tr><td class="key">${esc(g.name)}</td><td class="r"><span class="dk-heat" style="--h:${g.heat}">${g.heat}</span></td><td class="${g.tone > 0.25 ? 'down' : g.tone < -0.25 ? 'up' : 'muted'}">${g.heat ? (g.tone > 0.25 ? 'escalating' : g.tone < -0.25 ? 'calming' : 'mixed') : '—'}</td><td class="r ${U.cls(g.effect)}">${g.effect >= 0 ? '+' : '−'}${Math.abs(g.effect).toFixed(1)}%</td><td class="wrap small">${g.top && g.top[0] ? `<a href="${esc(g.top[0].url || '#')}" target="_blank" rel="noopener">${esc(g.top[0].title)}</a>` : '<span class="muted">none in this batch</span>'}</td></tr>`).join('')}</tbody></table></div>
        <p class="hint">Heat counts recent headlines that match each GSIM scenario (0 = none, 100 = dominating the news). The effect column is the GSIM causal model's one-month move for ${esc(nd ? nd.label : 'this market')} if the scenario happened in full; the macro analyst adds a small, heat-scaled share of it to its score. Open GSIM to run the scenario yourself.</p>`;
    },
    chartPanel(r) {
      const chart = panel(`${esc(r.sym)} · daily`, '<div class="cv tall"><canvas id="dkPx"></canvas></div><p class="hint">Amber and blue lines are the 50- and 200-day averages.' + (r.plan ? ' Dashed levels (last 45 bars) are the trader\'s plan.' : '') + ' Wheel to zoom, drag to pan.</p>');
      if (r.noSetup) return chart;
      return chart + panel('The trader\'s plan, tested on the past', `<div class="grid g2"><div><div class="cv"><canvas id="dkCum"></canvas></div><p class="hint">Cumulative result in R (1R = the initial risk) of every past trade of this exact plan, after costs. The line after the dashed divider is the half the setup was <b>not</b> chosen on.</p></div><div id="dkFolds"></div></div>`);
    },
    drawCharts(r) {
      const cols = CK.colors(), bars = r.bars, n = bars.length, ind = r.ind;
      const lvl = (val, color, label) => ({ data: bars.map((_, i) => i >= n - 45 ? val : null), color, label, dash: [6, 4], width: 1.4 });
      const ovl = [{ data: ind.sma50, color: cols.key, label: 'SMA 50' }, { data: ind.sma200, color: cols.accent, label: 'SMA 200' }];
      if (r.plan) ovl.push(lvl(r.plan.entry, cols.text, 'ENTRY'), lvl(r.plan.stop, cols.down, 'STOP'), lvl(r.plan.t1, cols.up, 'T1'), lvl(r.plan.t2, cols.up, 'T2'));
      const el = $('#dkPx'); if (el) CK.price(el, { bars, key: r.sym + 'desk' + (r.plan ? r.plan.setup : 'none'), tf: '1D', overlays: ovl, initialBars: Math.min(n, 170), title: r.sym });
      const used = r.agg.used, cc = $('#dkContrib');
      if (cc && used.length) CK.bars(cc, { horizontal: true, labels: used.map(u => u.name.replace(' analyst', '').replace('Macro and geopolitics', 'Macro + geo')), values: used.map(u => +u.contrib.toFixed(1)), fmt: v => (v > 0 ? '+' : '') + v.toFixed(1), padL: 104 });
      const wf = r.wf; if (!wf) return;
      const cum = [[bars[wf.warm].t, 0]]; let c = 0; wf.trades.forEach(t => { c += t.r; cum.push([bars[t.exitI].t, c]); });
      const cv = $('#dkCum'); if (cv) CK.xy(cv, { series: [{ name: 'Cumulative R', data: cum, color: cols.key, width: 1.8 }], xFmt: t => new Date(t).toISOString().slice(0, 7), yFmt: v => v.toFixed(1) + 'R', vlines: [{ x: bars[wf.splitIndex].t, label: 'not chosen on →' }] });
      const f = $('#dkFolds'); if (f) f.innerHTML = this.foldsHTML(r, wf);
    },
    foldsHTML(r, wf) {
      const row = (lab, s, role) => `<tr><td>${lab}</td><td>${role}</td><td class="r">${s.n}</td><td class="r">${s.n ? U.fmtPct(s.winRate, 0, false) : '—'}</td><td class="r ${U.cls(s.expectancy)}">${s.n ? U.fmt(s.expectancy, 2) + 'R' : '—'}</td><td class="r">${s.profitFactor == null || !isFinite(s.profitFactor) ? (s.profitFactor === Infinity ? '∞' : '—') : U.fmt(s.profitFactor, 2)}</td></tr>`;
      const bars = r.bars, half = Math.floor(wf.byFold.length / 2);
      return `<div class="tblwrap"><table class="tbl"><thead><tr><th>Slice</th><th>Role</th><th class="r">Trades</th><th class="r">Win</th><th class="r">Avg R</th><th class="r">PF</th></tr></thead><tbody>${wf.byFold.map((f, i) => row(`${day(bars[f.from].t).slice(0, 7)} → ${day(bars[Math.min(f.to, bars.length - 1)].t).slice(0, 7)}`, f, i < half ? 'chooses setup' : 'judges')).join('')}
        ${row('<b>First half</b>', wf.insample, '')}${row('<b>Second half</b>', wf.outsample, 'the verdict')}${row('<b>All</b>', wf.all, '')}</tbody></table></div>
        <p class="hint">${esc(E.SETUPS[wf.setup].desc)} Stop ${r.cfg.stopAtr} ATR, targets ${r.cfg.t1R}R and ${r.cfg.t2R}R, ${r.cfg.costBps}bp per side. t-stat of the second half: ${U.isNum(wf.outsample.tstat) && isFinite(wf.outsample.tstat) ? wf.outsample.tstat.toFixed(1) : '—'} (1 or more is needed for full size).</p>`;
    },
    wireRest() { const s = $('#dkScan'); if (s) s.addEventListener('click', () => this.scan()); },

    // ---------------------------------------------------------------- exports
    pineText(r) { return E.pine({ symbol: r.sym, plan: r.plan, verdict: r.final.trade ? r.verdict.verdict : `${r.final.call} (reference only)`, asof: r.asof }); },
    savePine(r) { APP.saveFile(`${r.sym.replace(/[^A-Za-z0-9]/g, '_')}_${r.asof}_${r.final.call.replace(/\s/g, '')}.pine`, new Blob([this.pineText(r)], { type: 'text/plain' })); },
    async copyPine(r) {
      try { await navigator.clipboard.writeText(this.pineText(r)); APP.toast('Pine Script copied. In TradingView: Pine Editor → paste → Add to chart.', 'ok'); }
      catch (e) { APP.toast('Copy was blocked by the browser. Use Download .pine instead.', 'err'); }
    },
    async sendPaper(r, btn) {
      if (killed()) { APP.toast('The desk is halted.', 'err'); return; }
      const p = r.plan, s = r.size; if (!r.final.trade || !s || s.qty <= 0) { APP.toast('Nothing to send: the final call is not a trade, or the size is zero.', 'err'); return; }
      btn.disabled = true;
      try {
        const stopPct = Math.max(0.1, Math.min(90, Math.abs(p.entry - p.stop) / p.entry * 100)), takePct = Math.max(0.1, Math.min(500, Math.abs(p.t2 - p.entry) / p.entry * 100));
        const bot = await HUB.bot.create({ symbol: r.sym, strategy: 'MANUAL', tf: '1D', name: `DESK ${r.sym} ${r.final.call}`, start: true, session_only: false,
          risk: { capital: r.cfgUsed.account, size_pct: 100, fee_bps: 1, slip_bps: 2, stop_pct: +stopPct.toFixed(2), take_pct: +takePct.toFixed(2), allow_short: p.dir < 0 } });
        await HUB.bot.action(bot.id, 'order', { side: p.dir > 0 ? 'BUY' : 'SELL', qty: s.qty });
        APP.toast(`Paper order placed in a new bot: ${p.dir > 0 ? 'BUY' : 'SELL'} ${s.qty} ${r.sym}. Stop ${stopPct.toFixed(1)}%, take-profit ${takePct.toFixed(1)}%. Follow it under DESK › STRATEGY & PAPER BOTS.`, 'ok', 9000);
      } catch (e) { APP.toast(e.message, 'err', 8000); btn.disabled = false; }
    },

    // ---------------------------------------------------------------- quick watchlist scan
    async scan() {
      const st = $('#dkScanSt'), out = $('#dkScanOut'), cfg = this.read(), syms = APP.state.watch.filter(s => HUB.meta(s).cls !== 'RATE').slice(0, 25), rows = [], my = this.seq;
      if (killed()) { st.textContent = 'The desk is halted.'; return; }
      $('#dkScan').disabled = true; st.textContent = 'Loading the macro backdrop and the geopolitical radar…';
      const macro = await macroInputs(), radar = await soft(HUB.geoRadar(), 15000), heat = radar && radar.items ? NEWSE.scenarioHeat(radar.items) : null, mtx = matrix21();
      const geoHot = node => !heat || !node ? [] : mtx.map(x => ({ id: x.id, name: x.name, heat: heat[x.id] ? heat[x.id].heat : 0, tone: 0, effect: x.vals[node] })).filter(g => U.isNum(g.effect));
      for (let i = 0; i < syms.length; i++) {
        if (APP.state.screen !== 'DESK' || my !== this.seq) return; st.textContent = `Running ${syms[i]} (${i + 1} of ${syms.length})…`;
        try { const r = await analyseSymbol(syms[i], cfg, { quick: true, macro, geoHot }); logAdd(r); rows.push(r); } catch (e) { rows.push({ sym: syms[i], error: e.message }); }
        if (out.isConnected) out.innerHTML = this.scanHTML(rows);
      }
      st.textContent = `Done: ${rows.filter(r => !r.error).length} of ${syms.length} ran.`; $('#dkScan').disabled = false;
      out.onclick = e => { const tr = e.target.closest('[data-sym]'); if (tr) APP.setSym(tr.dataset.sym); };
    },
    scanHTML(rows) {
      const order = { BUY: 0, SELL: 1, WAIT: 2, REDUCE: 3, 'STAND ASIDE': 4 };
      const sorted = rows.slice().sort((a, b) => (a.error ? 9 : order[a.final.call]) - (b.error ? 9 : order[b.final.call]) || (b.error ? 0 : Math.abs(b.agg.score)) - (a.error ? 0 : Math.abs(a.agg.score)));
      return `<div class="tblwrap"><table class="tbl"><thead><tr><th>Symbol</th><th>Call</th><th class="r">Vote</th><th class="r">Agree</th><th class="r">Tech</th><th class="r">Macro</th><th>Trader</th><th class="r">Entry</th><th class="r">Stop</th><th class="r">Max loss</th></tr></thead><tbody>${sorted.map(r => {
        if (r.error) return `<tr><td class="key">${esc(r.sym)}</td><td colspan="9" class="muted">${esc(r.error)}</td></tr>`;
        const g = id => { const a = r.list.find(x => x.id === id); return a ? a.score : null; };
        return `<tr class="clk" data-sym="${esc(r.sym)}"><td class="key">${esc(r.sym)}</td><td><span class="dk-chip ${FCLS[r.final.call]}">${esc(r.final.call)}</span></td><td class="r ${scCls(r.agg.score)}">${sc(r.agg.score)}</td><td class="r">${(r.agg.agreement * 100).toFixed(0)}%</td><td class="r ${scCls(g('tech'))}">${sc(g('tech'))}</td><td class="r ${scCls(g('macro'))}">${sc(g('macro'))}</td><td>${r.noSetup ? '<span class="muted">no setup</span>' : `<span class="dk-chip ${VCLS[r.verdict.verdict]}">${esc(r.verdict.verdict)}</span> ${r.plan.dir > 0 ? 'long' : 'short'}`}</td><td class="r">${r.final.trade ? px(r.plan.entry) : '—'}</td><td class="r">${r.final.trade ? px(r.plan.stop) : '—'}</td><td class="r down">${r.size ? money(r.size.maxLoss) : '—'}</td></tr>`;
      }).join('')}</tbody></table></div>`;
    },
    paintLog() { if (this.tab === 'journal') this.renderJournal($('#dkBody')); },

    // ================================================================ JOURNAL tab
    async renderJournal(body) {
      const all = logGet(), my = (this.seq = (this.seq || 0) + 1);
      if (!all.length) { body.innerHTML = panel('Journal', '<div class="empty small">No calls recorded yet. Every desk run, scheduled run and scan is recorded here (in this browser only), then graded once prices move on.</div>'); return; }
      body.innerHTML = panel('Journal', '<div class="muted small">Loading prices to grade past calls…</div>');
      const syms = [...new Set([...all.map(e => e.sym)].slice(0, 20).concat('^GSPC'))], barsBy = {};
      await Promise.all(syms.map(async s => { const b = await soft(HUB.history(s, '1D'), 15000); if (b) barsBy[s] = b; }));
      if (my !== this.seq || this.tab !== 'journal') return;
      const ev = AG.evaluate(all.map(e => ({ ...e, t: e.bar || e.t })), barsBy);
      U.store.set('deskTrack', ev.track);
      const hs = s => s && s.n ? `<b class="${s.hit >= 0.55 ? 'up' : s.hit < 0.45 ? 'down' : ''}">${(s.hit * 100).toFixed(0)}%</b> <span class="muted">of ${s.n}</span>` : '<span class="muted">—</span>';
      const avg = s => s && s.n ? `<span class="${U.cls(s.avg)}">${U.fmtPct(s.avg, 2)}</span>` : '—';
      const names = { tech: 'Technical', fund: 'Fundamental', sent: 'News', macro: 'Macro + geo', deriv: 'Options', crypto: 'Crypto' };
      const lessons = this.lessons(ev, names);
      body.innerHTML = `<div class="grid g3 dk-jsum">${[1, 5, 21].map(h => `<div class="dk-jcard"><span>Committee calls · ${h === 1 ? 'next day' : h === 5 ? 'next week' : 'next month'}</span>${hs(ev.overall[h])}<em>average signed return ${avg(ev.overall[h])}</em></div>`).join('')}</div>
        ${panel('What the journal teaches', `<ul class="dk-review">${lessons.map(l => `<li class="${l.k}">${esc(l.t)}</li>`).join('')}</ul><p class="hint">A call counts as right when the price moved its way over the horizon (votes within ±20 are not graded). Hit rates on fewer than 20 calls are mostly luck. With LEARN on in the committee settings, analysts with 10 or more graded 1-week calls are re-weighted between ×0.6 and ×1.4.</p>`, { badge: 'FEEDBACK LOOP' })}
        <div class="grid g2">${panel('By analyst', `<div class="tblwrap"><table class="tbl"><thead><tr><th>Analyst</th><th class="r">Right · 1 week</th><th class="r">Avg · 1 week</th><th class="r">Right · 1 month</th><th>Graded on</th><th class="r">Right · own horizon</th><th class="r">Avg</th><th class="r">Weight now</th></tr></thead><tbody>${Object.keys(names).map(id => { const b = ev.byAnalyst[id], t = ev.track[id], o = b.own, hz = o.h === 63 ? '3 months' : o.h === 21 ? '1 month' : o.h === 5 ? '1 week' : o.h + ' days'; return `<tr><td class="key">${names[id]}</td><td class="r">${hs(b[5])}</td><td class="r">${avg(b[5])}</td><td class="r">${hs(b[21])}</td><td class="muted small">${hz}${o.ex ? ' vs S&P 500' : ''}</td><td class="r">${hs(o)}</td><td class="r">${avg(o)}</td><td class="r">${t ? '× ' + t.mult.toFixed(2) : '<span class="muted">× 1 (no record)</span>'}</td></tr>`; }).join('')}</tbody></table></div>`)}
          ${panel('Does conviction pay?', `<div class="tblwrap"><table class="tbl"><thead><tr><th>Vote strength</th><th class="r">Right · 1 week</th><th class="r">Avg · 1 week</th><th class="r">Right · 1 month</th></tr></thead><tbody>${ev.buckets.map(b => `<tr><td class="key">${b.a}–${Math.min(b.b, 100)}</td><td class="r">${hs(b[5])}</td><td class="r">${avg(b[5])}</td><td class="r">${hs(b[21])}</td></tr>`).join('')}</tbody></table></div><p class="hint">If stronger votes are not right more often, the score's size carries no information and only its sign matters.</p>`)}</div>
        ${panel('Fundamental analyst · tested on past annual reports', `<div class="toolbar"><input class="txt" id="dkFbSyms" value="${esc(APP.state.sym || '')}" placeholder="AAPL, KO, JPM…" style="width:260px"><button class="btn sm" id="dkFbGo">Test</button><button class="btn ghost sm" id="dkFbWl" title="Every stock in the watchlist">Test the watchlist</button><button class="btn ghost sm" id="dkFbClr">Clear record</button></div><div id="dkFb"></div>`)}
        ${panel('Calls', `<div class="tblwrap"><table class="tbl"><thead><tr><th>When</th><th>Symbol</th><th>Call</th><th class="r">Vote</th><th class="r">Price</th><th class="r">+1D</th><th class="r">+5D</th><th class="r">+21D</th><th>Trader</th></tr></thead><tbody>${ev.rows.slice(0, 80).map(e => { const f = h => U.isNum(e.fwd[h]) ? `<span class="${Math.sign(e.score) * e.fwd[h] > 0 && Math.abs(e.score) >= 20 ? 'up' : Math.abs(e.score) >= 20 ? 'down' : 'muted'}">${U.fmtPct(e.fwd[h], 1)}</span>` : '<span class="muted">…</span>'; return `<tr class="clk" data-sym="${esc(e.sym)}"><td class="small">${new Date(logGet().find(x => x.bar === e.t && x.sym === e.sym)?.t || e.t).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' })}${e.quick ? ' <span class="muted">q</span>' : ''}</td><td class="key">${esc(e.sym)}</td><td><span class="dk-chip ${FCLS[e.call] || ''}">${esc(e.call || e.label)}</span></td><td class="r ${scCls(e.score)}">${sc(e.score)}</td><td class="r">${px(e.price)}</td><td class="r">${f(1)}</td><td class="r">${f(5)}</td><td class="r">${f(21)}</td><td class="small">${esc(e.setup)}${e.verdict ? ' · ' + esc(e.verdict) : ''}</td></tr>`; }).join('')}</tbody></table></div><p class="hint">Green: the price moved the way the vote pointed. "q" marks quick-scan calls. Click a row to open that security.</p>`, { tools: '<button class="btn ghost sm" id="dkJCsv">CSV</button> <button class="btn ghost sm" id="dkJClr">Clear</button>' })}`;
      $('#dkJCsv').addEventListener('click', () => this.journalCsv(ev));
      this.fundTestWire();
      $('#dkJClr').addEventListener('click', e => { const b = e.target; if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Sure? Clear all'; setTimeout(() => { if (b.isConnected) { b.dataset.sure = ''; b.textContent = 'Clear'; } }, 4000); return; } U.store.set('deskJournal2', []); U.store.set('deskTrack', {}); this.renderJournal(body); });
      body.onclick = e => { const tr = e.target.closest('tr[data-sym]'); if (tr) { this.leaveTab(); this.tab = 'committee'; U.store.set('deskTab', 'committee'); $$('#dkTabs button').forEach(x => x.classList.toggle('on', x.dataset.t === 'committee')); if (!APP.setSym(tr.dataset.sym, false)) return; this.show(); } };
    },
    // ---------------------------------------------------------------- fundamental analyst: point-in-time test
    // Results are pooled across every stock tested (kept in this browser), because one stock gives only 3–4 annual reports.
    fundTestWire() {
      const run = async syms => {
        const out = $('#dkFb'); syms = syms.map(s => HUB.resolve(s)).filter(Boolean).slice(0, 25); if (!syms.length) return;
        if (typeof FINCALC === 'undefined') { out.innerHTML = '<div class="empty err">The ratio engine is not loaded.</div>'; return; }
        const bench = await soft(HUB.history('^GSPC', '1D'), 20000); if (!bench) { out.innerHTML = '<div class="empty err">Could not load the S&P 500 history to measure excess returns.</div>'; return; }
        const pool = U.store.get('fundBT', {}), errs = [];
        for (let i = 0; i < syms.length; i++) {
          const s = syms[i]; if (!$('#dkFb')) return; out.innerHTML = `<div class="muted small">Replaying ${esc(s)} (${i + 1} of ${syms.length})…</div>`;
          try {
            const [stm, info, bars] = await Promise.all([FINCALC.load(s, 'annual'), soft(HUB.profile(s), 12000), HUB.history(s, '1D')]);
            const r = AG.fundBacktest({ stm, ratiosFn: FINCALC.ratios, info: info || {}, bars, bench });
            pool[s] = { sector: info && info.sector, rows: r.rows.map(x => ({ period: x.period, date: x.date, score: x.score, pe: x.pe, ex: x.ex, fwd: x.fwd, top: x.top })) };
            if (!r.rows.length) errs.push(`${s}: no gradable report (too little price history after the reports)`);
          } catch (e) { errs.push(`${s}: ${e.message}`); }
        }
        U.store.set('fundBT', pool); this.fundTestPaint(errs);
      };
      $('#dkFbGo').addEventListener('click', () => run($('#dkFbSyms').value.split(/[\s,]+/).filter(Boolean)));
      $('#dkFbSyms').addEventListener('keydown', e => { if (e.key === 'Enter') $('#dkFbGo').click(); });
      $('#dkFbWl').addEventListener('click', () => run((APP.state.watch || U.store.get('watch', []) || []).map(w => typeof w === 'string' ? w : w.sym).filter(s => HUB.meta(s).cls === 'EQ')));
      $('#dkFbClr').addEventListener('click', () => { U.store.set('fundBT', {}); this.fundTestPaint([]); });
      this.fundTestPaint([]);
    },
    fundTestPaint(errs) {
      const out = $('#dkFb'); if (!out) return;
      const pool = U.store.get('fundBT', {}), rows = Object.entries(pool).flatMap(([sym, v]) => (v.rows || []).map(r => ({ ...r, sym, sector: v.sector })));
      if (!rows.length) { out.innerHTML = `<p class="hint">Replays the fundamental analyst at every past annual report of the stocks you pick, using only what was public then (statements published ~75 days after the year end, P/E at that day's price), and grades each score on the next 3, 6 and 12 months against the S&P 500. Start with a handful of stocks from different sectors.</p>${errs.map(e => `<div class="warnbox small">${esc(e)}</div>`).join('')}`; return; }
      const sm = AG.gradeFund(rows), H = [[63, '3 months'], [126, '6 months'], [252, '12 months']], pct = v => U.isNum(v) ? (v * 100).toFixed(0) + '%' : '—';
      const syms = Object.keys(pool).length, s63 = sm[63];
      const verdict = !s63.n ? 'No report is old enough to grade yet.' : s63.n < 30 ? `${s63.n} graded calls across ${syms} stock${syms > 1 ? 's' : ''}: far too few to separate skill from luck (you would need about 100 for a 55% hit rate to mean something). Add more stocks.` : s63.hit >= 0.55 && s63.ic > 0.05 ? 'The analyst\'s scores have lined up with later market-relative returns: positive scores tended to beat the S&P 500.' : s63.hit <= 0.45 || s63.ic < -0.05 ? 'The analyst\'s scores have pointed the WRONG way: high scores tended to lag the market. Weight it down.' : 'No clear relation between the scores and later market-relative returns.';
      out.innerHTML = `<div class="kvgrid c4">${H.map(([h, l]) => kv(`Right · ${l} vs S&P 500`, sm[h].n ? `${pct(sm[h].hit)} of ${sm[h].n}` : '—', sm[h].hit >= 0.55 ? 'up' : sm[h].hit < 0.45 ? 'down' : '')).join('')}${kv('Stocks · reports', `${syms} · ${rows.length}`)}
        ${H.map(([h, l]) => kv(`Avg signed excess · ${l}`, U.isNum(sm[h].avg) ? U.fmtPct(sm[h].avg, 1) : '—', U.cls(sm[h].avg))).join('')}${kv('Rank correlation · 3m', U.isNum(sm[63].ic) ? sm[63].ic.toFixed(2) : '—', U.cls(sm[63].ic))}</div>
        <p class="small" style="margin:8px 0">${esc(verdict)}</p>
        <div class="tblwrap" style="max-height:340px"><table class="tbl"><thead><tr><th>Stock</th><th>Year end</th><th>Scored on</th><th class="r">Score</th><th class="r">P/E then</th><th class="r">3m vs S&P</th><th class="r">6m vs S&P</th><th class="r">12m vs S&P</th><th>Main reasons</th></tr></thead><tbody>
        ${rows.sort((a, b) => b.date.localeCompare(a.date)).map(r => `<tr><td class="key">${esc(r.sym)}</td><td>${esc(r.period.slice(0, 7))}</td><td>${esc(r.date)}</td><td class="r ${U.cls(r.score)}">${r.score > 0 ? '+' : ''}${r.score}</td><td class="r">${U.isNum(r.pe) ? r.pe.toFixed(1) : '—'}</td>${[63, 126, 252].map(h => `<td class="r ${U.isNum(r.ex[h]) ? (Math.sign(r.score) * r.ex[h] > 0 && Math.abs(r.score) >= 10 ? 'up' : Math.abs(r.score) >= 10 ? 'down' : '') : 'muted'}">${U.isNum(r.ex[h]) ? U.fmtPct(r.ex[h], 1) : '…'}</td>`).join('')}<td class="muted small">${esc((r.top || []).join(' · '))}</td></tr>`).join('')}</tbody></table></div>
        ${errs.map(e => `<div class="warnbox small">${esc(e)}</div>`).join('')}
        <p class="hint">Green = the score's sign matched the return relative to the S&P 500 (scores within ±10 are not graded). Rank correlation (Spearman) above about 0.05 across many stocks is what professional quant funds consider a useful signal. Limits: Yahoo keeps only about four annual reports per company, so each stock adds three or four observations; the sector benchmarks are today's, not those of each year; reports of the same year are not independent (one market regime).</p>`;
    },
    lessons(ev, names) {
      const L = [], o5 = ev.overall[5], o21 = ev.overall[21];
      if (!o5.n) L.push({ t: 'No call is old enough to grade yet. Come back after a few trading days.', k: 'info' });
      else {
        L.push({ t: `Committee calls were right ${(o5.hit * 100).toFixed(0)}% of the time over the next week (${o5.n} graded)${o5.n < 20 ? ': too few to mean much yet' : ''}.`, k: o5.hit >= 0.55 ? 'good' : o5.hit < 0.45 ? 'warn' : 'info' });
        if (o21.n >= 10) L.push({ t: `Over a month the hit rate is ${(o21.hit * 100).toFixed(0)}% with an average signed move of ${U.fmtPct(o21.avg, 2)}.`, k: o21.avg > 0 ? 'good' : 'warn' });
      }
      const ranked = Object.keys(names).filter(id => id !== 'fund').map(id => ({ id, s: ev.byAnalyst[id][5] })).filter(x => x.s.n >= 8).sort((a, b) => b.s.hit - a.s.hit);
      if (ranked.length >= 2) { const b = ranked[0], w = ranked[ranked.length - 1]; L.push({ t: `Best so far: the ${names[b.id]} analyst (${(b.s.hit * 100).toFixed(0)}% right over a week, ${b.s.n} calls). Weakest: ${names[w.id]} (${(w.s.hit * 100).toFixed(0)}%, ${w.s.n} calls).`, k: 'info' }); }
      const fo = ev.byAnalyst.fund && ev.byAnalyst.fund.own;
      if (fo && fo.n) L.push({ t: `The fundamental analyst is graded on the next 3 months against the S&P 500: right ${(fo.hit * 100).toFixed(0)}% of ${fo.n} graded calls, average ${U.fmtPct(fo.avg, 2)} vs the market${fo.n < 20 ? ' (too few to judge; see the point-in-time test below for a longer record)' : ''}.`, k: fo.n < 20 ? 'info' : fo.hit >= 0.55 ? 'good' : fo.hit < 0.45 ? 'warn' : 'info' });
      else L.push({ t: 'No fundamental call is 3 months old yet. The point-in-time test below replays the analyst on past annual reports instead of waiting.', k: 'info' });
      const hi = ev.buckets[2][5], lo = ev.buckets[0][5];
      if (hi.n >= 8 && lo.n >= 8) L.push(hi.hit > lo.hit + 0.05 ? { t: `Strong votes (60+) were right ${(hi.hit * 100).toFixed(0)}% vs ${(lo.hit * 100).toFixed(0)}% for weak ones (20–40): conviction has carried information.`, k: 'good' } : { t: `Strong votes were not more accurate than weak ones (${(hi.hit * 100).toFixed(0)}% vs ${(lo.hit * 100).toFixed(0)}%): treat the score's size with suspicion.`, k: 'warn' });
      const syms = new Set(ev.rows.map(r => r.sym)); if (syms.size === 1 && ev.rows.length > 10) L.push({ t: 'Every call is on one security, so the record mostly reflects how that security trended. Run the desk on a varied watchlist for a fairer test.', k: 'warn' });
      L.push({ t: 'Calls on the same security a day apart are not independent: ten calls during one trend are closer to one observation than to ten.', k: 'info' });
      return L;
    },
    journalCsv(ev) {
      const ids = ['tech', 'fund', 'sent', 'macro', 'deriv', 'crypto'], rows = [['time', 'bar_date', 'symbol', 'call', 'vote', 'label', 'agreement', 'price', 'trader_setup', 'trader_verdict', 'entry', 'stop', 'qty', ...ids, 'fwd_1d', 'fwd_5d', 'fwd_21d']];
      ev.rows.forEach(e => { const src = logGet().find(x => x.bar === e.t && x.sym === e.sym) || {}; rows.push([new Date(src.t || e.t).toISOString(), day(e.t), e.sym, e.call, e.score, e.label, e.agree, e.price, e.setup, e.verdict, e.entry ?? '', e.stop ?? '', e.qty, ...ids.map(i => e.analysts && e.analysts[i] != null ? e.analysts[i] : ''), e.fwd[1] ?? '', e.fwd[5] ?? '', e.fwd[21] ?? '']); });
      APP.saveFile('agula_desk_journal.csv', new Blob([rows.map(r => r.map(x => `"${String(x).replace(/"/g, '""')}"`).join(',')).join('\n')], { type: 'text/csv' }));
    },
  });
})();
