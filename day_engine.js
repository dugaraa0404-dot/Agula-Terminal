/* ============================================================================
   Agula Terminal — DAY engine: an intraday playbook measured on the security's own sessions
   Splits intraday bars into sessions, then measures what a day trader asks every morning:
   session VWAP and its bands · the opening range and how often a break of it followed through
   (an honest backtest: signal on a closed bar, fill at the next open, stop checked inside each bar,
   costs on both sides, results in R) · how often opening gaps filled, by size · relative volume
   against the same time of day · which half-hours have tended to rise or fall · how much of the
   usual daily range is already used. No DOM, no network: also loads in Node for tests.
   It describes the last few weeks of one security; it does not predict the next session.
   ========================================================================== */
'use strict';

const DAYE = (() => {
  const isNum = x => typeof x === 'number' && isFinite(x);
  const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN;
  const std = a => { if (a.length < 2) return NaN; const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) * (x - m), 0) / (a.length - 1)); };
  const median = a => { if (!a.length) return NaN; const s = a.slice().sort((x, y) => x - y), k = s.length >> 1; return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2; };
  const utcDay = t => new Date(t).toISOString().slice(0, 10);

  // median spacing of the bars in minutes (5 for 5-minute bars)
  function barMinutes(bars) {
    const d = []; for (let i = 1; i < bars.length; i++) { const x = (bars[i].t - bars[i - 1].t) / 60e3; if (x > 0 && x < 240) d.push(x); }
    return d.length ? Math.round(median(d)) : 5;
  }

  // ------------------------------------------------------------- sessions
  // Exchange-traded markets: a new session starts after a pause longer than gapMin minutes (overnight; lunch breaks in
  // Tokyo, Hong Kong and Shanghai are 60–90 minutes, so the default is 150). Markets that trade around the clock
  // (crypto, FX) have no pause, so their sessions are UTC calendar days.
  function sessions(bars, opt = {}) {
    const clock = opt.cls === 'CRYPTO' || opt.cls === 'FX', gapMin = opt.gapMin || 150, out = [];
    let cur = null;
    for (const b of bars) {
      if (!(b.o > 0 && b.h > 0 && b.l > 0 && b.c > 0)) continue;
      const prev = cur && cur.bars[cur.bars.length - 1];
      const fresh = !cur || (clock ? utcDay(b.t) !== cur.day : (b.t - prev.t) / 60e3 > gapMin);
      if (fresh) { cur = { day: utcDay(b.t), bars: [] }; out.push(cur); }
      cur.bars.push(b);
    }
    for (const s of out) {
      const B = s.bars; s.o = B[0].o; s.c = B[B.length - 1].c; s.h = Math.max(...B.map(x => x.h)); s.l = Math.min(...B.map(x => x.l));
      s.v = B.reduce((a, x) => a + (x.v || 0), 0); s.t0 = B[0].t; s.t1 = B[B.length - 1].t;
    }
    return out;
  }

  // ------------------------------------------------------------- session VWAP with volume-weighted standard-deviation bands
  // Typical price (h+l+c)/3 weighted by volume. Where the feed has no volume (indices, FX) every bar weighs the same,
  // which makes it a time-weighted average price; `weighted` says which one it is.
  function vwap(B) {
    const weighted = B.some(b => b.v > 0), vw = [], sd = [];
    let pv = 0, v = 0, p2v = 0;
    for (const b of B) {
      const tp = (b.h + b.l + b.c) / 3, w = weighted ? (b.v || 0) : 1;
      pv += tp * w; p2v += tp * tp * w; v += w;
      const m = v > 0 ? pv / v : tp; vw.push(m); sd.push(v > 0 ? Math.sqrt(Math.max(p2v / v - m * m, 0)) : 0);
    }
    return { vwap: vw, sd, weighted };
  }

  // ------------------------------------------------------------- opening range
  // The high and low of the first `minutes` of the session; `end` is the index of the last bar inside it.
  function openingRange(s, minutes, bm) {
    const n = Math.max(1, Math.round(minutes / bm)); if (s.bars.length <= n) return null;
    const R = s.bars.slice(0, n);
    return { hi: Math.max(...R.map(b => b.h)), lo: Math.min(...R.map(b => b.l)), end: n - 1 };
  }

  // ------------------------------------------------------------- opening-range breakout, tested honestly
  // One trade a session at most: the first bar after the range that CLOSES beyond it is the signal; the trade fills at the
  // next bar's open. Stop: the other side of the range ('opposite') or its middle ('mid'). Optional target in R.
  // Exit at the last bar's close of the session. If the stop and the target are both inside one bar, the stop is assumed
  // to come first (the pessimistic reading). Costs are charged on entry and exit. R = profit ÷ the planned risk.
  function orbTrades(sess, o = {}) {
    const minutes = o.minutes || 30, stopMode = o.stop || 'opposite', target = o.target || 0, cost = (o.costBps ?? 2) / 1e4, dir = o.dir || 'both';
    const bm = o.bm || barMinutes(sess.flatMap(s => s.bars)), out = [];
    for (const s of sess) {
      const r = openingRange(s, minutes, bm); if (!r || r.hi <= r.lo) continue;
      const B = s.bars, mid = (r.hi + r.lo) / 2;
      for (let i = r.end + 1; i < B.length - 1; i++) {
        const up = B[i].c > r.hi, dn = B[i].c < r.lo; if (!up && !dn) continue;
        const side = up ? 1 : -1; if ((dir === 'long' && side < 0) || (dir === 'short' && side > 0)) break;
        const entry = B[i + 1].o, stop = stopMode === 'mid' ? mid : side > 0 ? r.lo : r.hi, risk = (entry - stop) * side;
        if (!(risk > 0)) break;   // gapped through the stop before the fill: no trade
        const tgt = target > 0 ? entry + side * target * risk : null;
        let exit = B[B.length - 1].c, why = 'close', j = i + 1, mfe = 0;
        for (; j < B.length; j++) {
          const b = B[j], adverse = side > 0 ? b.l : b.h, fav = side > 0 ? b.h : b.l;
          if ((adverse - stop) * side <= 0) { exit = (b.o - stop) * side > 0 ? stop : b.o; why = 'stop'; break; }   // a gap through the stop fills at the open
          mfe = Math.max(mfe, (fav - entry) * side / risk);
          if (tgt != null && (fav - tgt) * side >= 0) { exit = (b.o - tgt) * side > 0 ? b.o : tgt; why = 'target'; break; }
        }
        const gross = (exit - entry) * side, costPx = cost * (entry + exit), R = (gross - costPx) / risk;
        out.push({ day: s.day, side, entry, stop, exit, why, risk, riskPct: risk / entry, R, ret: (gross - costPx) / entry, mfe, tIn: B[i + 1].t, tOut: B[Math.min(j, B.length - 1)].t, orHi: r.hi, orLo: r.lo });
        break;
      }
    }
    return out;
  }
  function summarizeR(trades) {
    const R = trades.map(t => t.R), n = R.length; if (!n) return { n: 0 };
    const w = R.filter(x => x > 0), l = R.filter(x => x <= 0), sw = w.reduce((a, x) => a + x, 0), sl = -l.reduce((a, x) => a + x, 0);
    const m = mean(R), s = std(R), eq = []; let c = 0, pk = 0, dd = 0; for (const x of R) { c += x; pk = Math.max(pk, c); dd = Math.min(dd, c - pk); eq.push(c); }
    return { n, win: w.length / n, avgR: m, t: n > 1 && s > 0 ? m / (s / Math.sqrt(n)) : NaN, pf: sl > 0 ? sw / sl : (sw > 0 ? Infinity : NaN), avgWin: w.length ? sw / w.length : NaN, avgLoss: l.length ? -sl / l.length : NaN, totalR: c, maxDDR: dd, equity: eq, longs: trades.filter(t => t.side > 0).length };
  }

  // what happened after the opening range, whether or not anyone traded it
  function orbProfile(sess, minutes, bm) {
    let n = 0, upFirst = 0, dnFirst = 0, none = 0, both = 0, followUp = 0, followDn = 0; const ext = [];
    for (const s of sess) {
      const r = openingRange(s, minutes, bm); if (!r || r.hi <= r.lo) continue; n++;
      const rest = s.bars.slice(r.end + 1); let first = 0, hiBroke = false, loBroke = false;
      for (const b of rest) { const u = b.h > r.hi, d = b.l < r.lo; if (!first && (u || d)) first = u && d ? (b.c >= b.o ? 1 : -1) : u ? 1 : -1; hiBroke = hiBroke || u; loBroke = loBroke || d; }
      if (!first) { none++; continue; }
      if (hiBroke && loBroke) both++;
      if (first > 0) { upFirst++; if (s.c > r.hi) followUp++; } else { dnFirst++; if (s.c < r.lo) followDn++; }
      const w = r.hi - r.lo; ext.push(first > 0 ? (Math.max(...rest.map(b => b.h)) - r.hi) / w : (r.lo - Math.min(...rest.map(b => b.l))) / w);
    }
    return { n, upFirst, dnFirst, none, both, followUp: upFirst ? followUp / upFirst : NaN, followDn: dnFirst ? followDn / dnFirst : NaN, medExt: median(ext) };
  }

  // ------------------------------------------------------------- opening gaps and whether they filled the same session
  const GAP_BUCKETS = [[0, 0.0025, 'under 0.25%'], [0.0025, 0.0075, '0.25–0.75%'], [0.0075, 0.015, '0.75–1.5%'], [0.015, Infinity, 'over 1.5%']];
  function gaps(sess, bm) {
    const rows = [];
    for (let k = 1; k < sess.length; k++) {
      const p = sess[k - 1].c, s = sess[k], g = s.o / p - 1; if (!isNum(g)) continue;
      let filled = false, mins = null;
      for (let i = 0; i < s.bars.length; i++) { const b = s.bars[i]; if (g > 0 ? b.l <= p : b.h >= p) { filled = true; mins = i * bm; break; } }
      rows.push({ day: s.day, gap: g, filled, mins, dayRet: s.c / s.o - 1 });
    }
    const buckets = GAP_BUCKETS.map(([lo, hi, label]) => {
      const r = rows.filter(x => Math.abs(x.gap) >= lo && Math.abs(x.gap) < hi), f = r.filter(x => x.filled);
      const cont = r.filter(x => Math.sign(x.dayRet) === Math.sign(x.gap) && x.gap !== 0);
      return { lo, hi, label, n: r.length, fill: r.length ? f.length / r.length : NaN, medMins: median(f.map(x => x.mins)), cont: r.length ? cont.length / r.length : NaN, up: r.filter(x => x.gap > 0).length };
    });
    return { rows, buckets };
  }

  // ------------------------------------------------------------- relative volume against the same time of day
  // Cumulative volume from the open to minute m of today ÷ the average of the past sessions' cumulative volume to minute m.
  function rvol(sess, live, bm) {
    const hist = sess.filter(s => s !== live && s.v > 0); if (!live || !hist.length || !(live.v > 0)) return null;
    const cum = s => { let c = 0; return s.bars.map(b => (c += b.v || 0)); };
    const H = hist.map(cum), L = cum(live), curve = [];
    for (let i = 0; i < L.length; i++) { const ref = H.filter(h => h.length > i).map(h => h[i]); if (ref.length >= 3) curve.push({ m: i * bm, today: L[i], avg: mean(ref), rv: L[i] / mean(ref) }); }
    const fullAvg = mean(H.map(h => h[h.length - 1]));
    return { curve, now: curve.length ? curve[curve.length - 1].rv : NaN, fullAvg, projected: curve.length ? curve[curve.length - 1].rv * fullAvg : NaN };
  }

  // ------------------------------------------------------------- time-of-day returns
  function timeOfDay(sess, bucketMin, bm) {
    const map = new Map();
    for (const s of sess) {
      const B = s.bars; let prevC = B[0].o;
      for (let i = 0; i < B.length; i++) {
        const k = Math.floor(i * bm / bucketMin), r = Math.log(B[i].c / prevC); prevC = B[i].c;
        if (!map.has(k)) map.set(k, new Map());
        const d = map.get(k); d.set(s.day, (d.get(s.day) || 0) + r);
      }
    }
    return [...map.entries()].sort((a, b) => a[0] - b[0]).map(([k, d]) => {
      const r = [...d.values()], m = mean(r), sd = std(r);
      return { k, from: k * bucketMin, n: r.length, mean: m, hit: r.filter(x => x > 0).length / r.length, t: r.length > 1 && sd > 0 ? m / (sd / Math.sqrt(r.length)) : NaN, vol: sd };
    }).filter(x => x.n >= 5);
  }

  // ------------------------------------------------------------- levels and the morning read
  function isLive(s, now, bm) { return !!s && now - s.t1 < Math.max(30, 3 * bm) * 60e3; }
  function analyse(bars, o = {}) {
    const bm = barMinutes(bars), sess = sessions(bars, o), now = o.now || Date.now();
    if (sess.length < 6) throw new Error(`Only ${sess.length} intraday sessions; at least 6 are needed.`);
    const last = sess[sess.length - 1], live = isLive(last, now, bm) ? last : null, done = live ? sess.slice(0, -1) : sess;
    const today = last, prev = sess[sess.length - 2], minutes = o.minutes || 30;
    const vw = vwap(today.bars), k = today.bars.length - 1, px = today.bars[k].c, or = openingRange(today, minutes, bm);
    const ranges = done.slice(-20).map(s => (s.h - s.l) / s.o), adr = mean(ranges), used = (today.h - today.l) / today.o / adr;
    const trades = orbTrades(done, { ...o, minutes, bm }), sum = summarizeR(trades), prof = orbProfile(done, minutes, bm);
    const half = Math.floor(trades.length / 2), early = summarizeR(trades.slice(0, half)), late = summarizeR(trades.slice(half));
    const gp = gaps(sess, bm), tod = timeOfDay(done, o.bucketMin || 30, bm), rv = rvol(sess, live, bm);
    const g = today.o / prev.c - 1, sdNow = vw.sd[k], z = sdNow > 0 ? (px - vw.vwap[k]) / sdNow : NaN;
    const levels = [
      ['Prior high', prev.h], ['Prior close', prev.c], ['Prior low', prev.l], ['Session open', today.o], ['Session high', today.h], ['Session low', today.l],
      ...(or ? [[`Opening range high (${minutes}m)`, or.hi], [`Opening range low (${minutes}m)`, or.lo]] : []),
      [vw.weighted ? 'VWAP' : 'TWAP (no volume in feed)', vw.vwap[k]], ['VWAP +1σ', vw.vwap[k] + sdNow], ['VWAP −1σ', vw.vwap[k] - sdNow], ['VWAP +2σ', vw.vwap[k] + 2 * sdNow], ['VWAP −2σ', vw.vwap[k] - 2 * sdNow],
    ].filter(x => isNum(x[1])).map(([name, v]) => ({ name, v, dist: v / px - 1 })).sort((a, b) => b.v - a.v);
    const read = playbook({ sum, early, late, prof, g, gp, rv, used, z, px, vw: vw.vwap[k], live, or, today, weighted: vw.weighted });
    return { bm, sess, done, live, today, prev, px, vw, or, adr, used, gap: g, z, levels, trades, sum, early, late, prof, gp, tod, rv, read, minutes };
  }

  // plain-language read, each line tied to a number above
  function playbook(x) {
    const out = [], P = v => (v * 100).toFixed(0) + '%', add = (tone, t) => out.push({ tone, t });
    const { sum, early, late, prof } = x;
    if (sum.n >= 8) {
      const sig = isNum(sum.t) && Math.abs(sum.t) >= 2, same = isNum(early.avgR) && isNum(late.avgR) && Math.sign(early.avgR) === Math.sign(late.avgR);
      if (sum.avgR > 0 && sig && same) add(1, `Opening-range breakouts have paid here: ${sum.n} trades, ${sum.avgR >= 0 ? '+' : ''}${sum.avgR.toFixed(2)}R each on average (t ${sum.t.toFixed(1)}), positive in both halves of the sample. Favour trading WITH the first break.`);
      else if (sum.avgR < 0 && sig && same) add(-1, `Opening-range breakouts have failed here: ${sum.avgR.toFixed(2)}R per trade over ${sum.n} trades, negative in both halves. Breaks have tended to reverse; chasing them has lost money.`);
      else add(0, `Opening-range breakouts show no reliable edge (${sum.n} trades, ${sum.avgR >= 0 ? '+' : ''}${sum.avgR.toFixed(2)}R, t ${isNum(sum.t) ? sum.t.toFixed(1) : '—'}${same ? '' : ', and the two halves disagree'}). Treat a break as information, not a signal.`);
    } else add(0, `Only ${sum.n || 0} opening-range trades in the sample: too few to judge.`);
    if (prof.n >= 8 && prof.both / prof.n > 0.5) add(-1, `On ${P(prof.both / prof.n)} of sessions price broke BOTH sides of the opening range: a choppy name for breakout traders.`);
    const b = x.gp.buckets.find(k => Math.abs(x.gap) >= k.lo && Math.abs(x.gap) < k.hi);
    if (Math.abs(x.gap) >= 0.0025 && b && b.n >= 4) add(0, `Today opened with a ${x.gap > 0 ? 'gap up' : 'gap down'} of ${(Math.abs(x.gap) * 100).toFixed(2)}%. Gaps of ${b.label} filled the same day ${P(b.fill)} of the time (${b.n} cases)${isNum(b.medMins) ? `, typically within ${Math.round(b.medMins)} minutes` : ''}.`);
    if (x.rv && isNum(x.rv.now)) { const r = x.rv.now; if (r >= 1.5) add(1, `Relative volume ${r.toFixed(1)}× the usual for this time of day: the name is "in play", so moves are more likely to carry.`); else if (r <= 0.7) add(-1, `Relative volume only ${r.toFixed(1)}× normal: thin participation, breakouts are less trustworthy.`); }
    if (isNum(x.used)) { if (x.used >= 1) add(-1, `Today's range already ${P(x.used)} of the 20-session average: the usual move is spent, new extremes are harder to extend.`); else if (x.live && x.used < 0.5) add(0, `Only ${P(x.used)} of the average daily range used so far: room to move.`); }
    if (isNum(x.z)) { if (x.z >= 2) add(-1, `Price is ${x.z.toFixed(1)}σ above ${x.weighted ? 'VWAP' : 'TWAP'}: stretched, a reversion toward it is the base case for faders.`); else if (x.z <= -2) add(1, `Price is ${(-x.z).toFixed(1)}σ below ${x.weighted ? 'VWAP' : 'TWAP'}: stretched to the downside.`); else add(0, `Price is ${x.px >= x.vw ? 'above' : 'below'} ${x.weighted ? 'VWAP' : 'TWAP'} (${x.z >= 0 ? '+' : ''}${x.z.toFixed(1)}σ): ${x.px >= x.vw ? 'buyers' : 'sellers'} control the session average.`); }
    if (!x.live) add(0, 'The market is closed (or the feed is delayed): levels are for the next session, measured from the last one.');
    return out;
  }

  // position size for a day trade: whole units whose loss at the stop equals the risk budget, capped by buying power
  function size(account, riskPct, entry, stop, maxPosPct = 100) {
    const per = Math.abs(entry - stop); if (!(per > 0) || !(entry > 0)) return null;
    const byRisk = Math.floor(account * riskPct / 100 / per), byCap = Math.floor(account * maxPosPct / 100 / entry), q = Math.max(0, Math.min(byRisk, byCap));
    return { qty: q, notional: q * entry, risk: q * per, capped: byCap < byRisk };
  }

  return { barMinutes, sessions, vwap, openingRange, orbTrades, summarizeR, orbProfile, gaps, rvol, timeOfDay, analyse, playbook, size, isLive };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = DAYE;
