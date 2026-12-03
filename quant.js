/* ============================================================================
   Agula Terminal — quantitative engine
   Indicators · risk · options · fixed income · portfolio · DCF · expressions
   ========================================================================== */
'use strict';

// In Node (tests, engines loaded with require) U is not a global yet: load it. In the browser util.js is already in the bundle.
if (typeof U === 'undefined' && typeof require !== 'undefined') globalThis.U = require('./util.js');

const Q = (() => {
  const { mean, std, ncdf, npdf, ninv, quantile, isNum } = U;

  // ======================= technical indicators =======================
  function sma(x, n) { const o = new Array(x.length).fill(null); let s = 0; for (let i = 0; i < x.length; i++) { s += x[i]; if (i >= n) s -= x[i - n]; if (i >= n - 1) o[i] = s / n; } return o; }
  // ONE definition of each indicator for the whole terminal (CHART, DESK, LAB, DAY, screener…). Conventions follow TA-Lib and
  // the server's Python bots: EMA starts from the simple average of its first n values; RSI and ATR use Wilder's smoothing;
  // ATR's first value is the mean true range of bars 1..n; Bollinger bands use the population standard deviation.
  // Leading nulls (e.g. the MACD line before it exists) are skipped; the EMA starts once n real values have arrived.
  function ema(x, n) {
    const o = new Array(x.length).fill(null), k = 2 / (n + 1); let e = null, s = 0, cnt = 0;
    for (let i = 0; i < x.length; i++) {
      if (x[i] == null || !isFinite(x[i])) continue;
      if (e == null) { s += x[i]; if (++cnt === n) { e = s / n; o[i] = e; } }
      else { e = x[i] * k + e * (1 - k); o[i] = e; }
    }
    return o;
  }
  function wilder(x, n) { const o = new Array(x.length).fill(null); let s = 0, e = null; for (let i = 0; i < x.length; i++) { if (e == null) { s += x[i]; if (i === n - 1) { e = s / n; o[i] = e; } } else { e = (e * (n - 1) + x[i]) / n; o[i] = e; } } return o; }
  function rollingStd(x, n, ddof = 0) { const o = new Array(x.length).fill(null); for (let i = n - 1; i < x.length; i++) { let s = 0, s2 = 0; for (let k = i - n + 1; k <= i; k++) { s += x[k]; s2 += x[k] * x[k]; } const m = s / n; o[i] = Math.sqrt(Math.max(s2 / n - m * m, 0) * n / (n - ddof)); } return o; }
  function bbands(c, n = 20, k = 2) { const m = sma(c, n), s = rollingStd(c, n); return { mid: m, up: m.map((v, i) => v == null ? null : v + k * s[i]), lo: m.map((v, i) => v == null ? null : v - k * s[i]) }; }
  function rsi(c, n = 14) {
    const g = [0], l = [0]; for (let i = 1; i < c.length; i++) { const d = c[i] - c[i - 1]; g.push(Math.max(d, 0)); l.push(Math.max(-d, 0)); }
    const ag = wilder(g.slice(1), n), al = wilder(l.slice(1), n);
    return [null, ...ag.map((v, i) => v == null ? null : al[i] === 0 ? 100 : 100 - 100 / (1 + v / al[i]))];
  }
  function macd(c, f = 12, s = 26, sig = 9) {
    const ef = ema(c, f), es = ema(c, s), line = c.map((_, i) => ef[i] == null || es[i] == null ? null : ef[i] - es[i]);
    const start = line.findIndex(v => v != null), sl = new Array(c.length).fill(null);
    if (start >= 0) { const e = ema(line.slice(start), sig); e.forEach((v, i) => sl[start + i] = v); }
    return { line, signal: sl, hist: line.map((v, i) => v == null || sl[i] == null ? null : v - sl[i]) };
  }
  function trueRange(b) { return b.map((x, i) => i === 0 ? x.h - x.l : Math.max(x.h - x.l, Math.abs(x.h - b[i - 1].c), Math.abs(x.l - b[i - 1].c))); }
  const atr = (b, n = 14) => [null, ...wilder(trueRange(b).slice(1), n)];   // TR needs the prior close, so bar 0 has none
  function stoch(b, n = 14, d = 3) {
    const k = b.map((x, i) => { if (i < n - 1) return null; let hh = -Infinity, ll = Infinity; for (let j = i - n + 1; j <= i; j++) { hh = Math.max(hh, b[j].h); ll = Math.min(ll, b[j].l); } return hh === ll ? 50 : 100 * (x.c - ll) / (hh - ll); });
    const ks = k.map((v, i) => i < n - 1 + 2 ? null : (k[i] + k[i - 1] + k[i - 2]) / 3);
    const dd = ks.map((v, i) => i < n - 1 + 2 + d - 1 ? null : U.mean(ks.slice(i - d + 1, i + 1)));
    return { k: ks, d: dd };
  }
  function obv(b) { let s = 0; return b.map((x, i) => { if (i > 0) s += x.c > b[i - 1].c ? x.v : x.c < b[i - 1].c ? -x.v : 0; return s; }); }
  function vwapRolling(b, n = 20) { return b.map((_, i) => { if (i < n - 1) return null; let pv = 0, v = 0; for (let j = i - n + 1; j <= i; j++) { const tp = (b[j].h + b[j].l + b[j].c) / 3; pv += tp * b[j].v; v += b[j].v; } return v ? pv / v : null; }); }
  function keltner(b, n = 20, m = 2) { const c = b.map(x => x.c), e = ema(c, n), a = atr(b, n); return { mid: e, up: e.map((v, i) => v == null || a[i] == null ? null : v + m * a[i]), lo: e.map((v, i) => v == null || a[i] == null ? null : v - m * a[i]) }; }
  function donchian(b, n = 20) { return { up: b.map((_, i) => i < n - 1 ? null : Math.max(...b.slice(i - n + 1, i + 1).map(x => x.h))), lo: b.map((_, i) => i < n - 1 ? null : Math.min(...b.slice(i - n + 1, i + 1).map(x => x.l))) }; }

  // highest high / lowest low of the n bars BEFORE bar i: a breakout is a close beyond a level that was known at the time
  const priorHigh = (b, i, n) => { let m = -Infinity; for (let j = Math.max(0, i - n); j < i; j++) m = Math.max(m, b[j].h ?? b[j]); return m; };
  const priorLow = (b, i, n) => { let m = Infinity; for (let j = Math.max(0, i - n); j < i; j++) m = Math.min(m, b[j].l ?? b[j]); return m; };
  // rolling standard deviation of daily log returns over n bars (not annualised)
  function rollVol(c, n) { const r = c.map((x, i) => i ? Math.log(x / c[i - 1]) : 0), o = new Array(c.length).fill(null); for (let i = n; i < c.length; i++) o[i] = std(r.slice(i - n + 1, i + 1)); return o; }

  // ----- more oscillators and trend tools (used by CHART's technical-analysis panels and the DESK analyst)
  function adx(b, n = 14) {   // Wilder's directional movement: +DI, −DI and ADX
    const len = b.length, pdm = [0], ndm = [0];
    for (let i = 1; i < len; i++) { const up = b[i].h - b[i - 1].h, dn = b[i - 1].l - b[i].l; pdm.push(up > dn && up > 0 ? up : 0); ndm.push(dn > up && dn > 0 ? dn : 0); }
    const tr = atr(b, n), sp = [null, ...wilder(pdm.slice(1), n)], sn = [null, ...wilder(ndm.slice(1), n)];
    const pdi = b.map((_, i) => tr[i] ? 100 * sp[i] / tr[i] : null), ndi = b.map((_, i) => tr[i] ? 100 * sn[i] / tr[i] : null);
    const dx = b.map((_, i) => pdi[i] == null ? null : (pdi[i] + ndi[i]) ? 100 * Math.abs(pdi[i] - ndi[i]) / (pdi[i] + ndi[i]) : 0);
    const first = dx.findIndex(v => v != null), a = new Array(len).fill(null);
    if (first >= 0) wilder(dx.slice(first), n).forEach((v, j) => { a[first + j] = v; });
    return { adx: a, pdi, ndi };
  }
  function cci(b, n = 20) {
    const tp = b.map(x => (x.h + x.l + x.c) / 3), m = sma(tp, n);
    return tp.map((v, i) => { if (m[i] == null) return null; let md = 0; for (let k = i - n + 1; k <= i; k++) md += Math.abs(tp[k] - m[i]); md /= n; return md ? (v - m[i]) / (0.015 * md) : 0; });
  }
  function williamsR(b, n = 14) { return b.map((x, i) => { if (i < n - 1) return null; let hh = -Infinity, ll = Infinity; for (let j = i - n + 1; j <= i; j++) { hh = Math.max(hh, b[j].h); ll = Math.min(ll, b[j].l); } return hh === ll ? -50 : -100 * (hh - x.c) / (hh - ll); }); }
  function mfi(b, n = 14) {
    const tp = b.map(x => (x.h + x.l + x.c) / 3);
    return b.map((_, i) => { if (i < n) return null; let p = 0, q = 0; for (let k = i - n + 1; k <= i; k++) { const f = tp[k] * (b[k].v || 0); if (tp[k] > tp[k - 1]) p += f; else if (tp[k] < tp[k - 1]) q += f; } return p + q === 0 ? null : q === 0 ? 100 : 100 - 100 / (1 + p / q); });
  }
  function roc(c, n = 12) { return c.map((v, i) => i >= n && c[i - n] ? (v / c[i - n] - 1) * 100 : null); }
  function ichimoku(b, t = 9, k = 26, s = 52) {
    const mid = (i, n) => { if (i < n - 1) return null; let hh = -Infinity, ll = Infinity; for (let j = i - n + 1; j <= i; j++) { hh = Math.max(hh, b[j].h); ll = Math.min(ll, b[j].l); } return (hh + ll) / 2; };
    const tenkan = b.map((_, i) => mid(i, t)), kijun = b.map((_, i) => mid(i, k));
    // the cloud is plotted k bars ahead; spanA[i] / spanB[i] here are the values that sit UNDER bar i (computed k bars earlier)
    const spanA = b.map((_, i) => i >= k && tenkan[i - k] != null && kijun[i - k] != null ? (tenkan[i - k] + kijun[i - k]) / 2 : null), spanB = b.map((_, i) => i >= k ? mid(i - k, s) : null);
    return { tenkan, kijun, spanA, spanB };
  }
  function supertrend(b, n = 10, m = 3) {
    const a = atr(b, n), dir = new Array(b.length).fill(null), line = new Array(b.length).fill(null); let up = null, dn = null, d = 1;
    for (let i = 0; i < b.length; i++) {
      if (a[i] == null) continue; const hl2 = (b[i].h + b[i].l) / 2, bu = hl2 + m * a[i], bl = hl2 - m * a[i], pc = b[i - 1] ? b[i - 1].c : b[i].c;
      up = up == null || bu < up || pc > up ? bu : up; dn = dn == null || bl > dn || pc < dn ? bl : dn;
      if (d === 1 && b[i].c < dn) d = -1; else if (d === -1 && b[i].c > up) d = 1;
      dir[i] = d; line[i] = d === 1 ? dn : up;
    }
    return { line, dir };
  }
  function psar(b, step = 0.02, max = 0.2) {
    const o = new Array(b.length).fill(null); if (b.length < 3) return o;
    let up = b[1].c >= b[0].c, sar = up ? b[0].l : b[0].h, ep = up ? b[1].h : b[1].l, af = step;
    for (let i = 1; i < b.length; i++) {
      sar = sar + af * (ep - sar);
      if (up) { sar = Math.min(sar, b[i - 1].l, b[Math.max(0, i - 2)].l); if (b[i].l < sar) { up = false; sar = ep; ep = b[i].l; af = step; } else if (b[i].h > ep) { ep = b[i].h; af = Math.min(af + step, max); } }
      else { sar = Math.max(sar, b[i - 1].h, b[Math.max(0, i - 2)].h); if (b[i].h > sar) { up = true; sar = ep; ep = b[i].h; af = step; } else if (b[i].l < ep) { ep = b[i].l; af = Math.min(af + step, max); } }
      o[i] = sar;
    }
    return o;
  }
  // floor-trader pivots from one completed bar (yesterday for intraday, last week / month for daily)
  function pivots(bar) {
    const { h, l, c } = bar, p = (h + l + c) / 3, r = h - l;
    return {
      classic: { R3: h + 2 * (p - l), R2: p + r, R1: 2 * p - l, P: p, S1: 2 * p - h, S2: p - r, S3: l - 2 * (h - p) },
      fibonacci: { R3: p + r, R2: p + 0.618 * r, R1: p + 0.382 * r, P: p, S1: p - 0.382 * r, S2: p - 0.618 * r, S3: p - r },
      camarilla: { R4: c + r * 1.1 / 2, R3: c + r * 1.1 / 4, R2: c + r * 1.1 / 6, R1: c + r * 1.1 / 12, P: p, S1: c - r * 1.1 / 12, S2: c - r * 1.1 / 6, S3: c - r * 1.1 / 4, S4: c - r * 1.1 / 2 },
    };
  }
  // swing points: bar i is a swing high if its high is the highest of the k bars on each side
  function swings(b, k = 5) {
    const out = [];
    for (let i = k; i < b.length - k; i++) {
      let hi = true, lo = true; for (let j = i - k; j <= i + k; j++) { if (j === i) continue; if (b[j].h >= b[i].h) hi = false; if (b[j].l <= b[i].l) lo = false; }
      if (hi) out.push({ i, t: b[i].t, type: 'H', p: b[i].h }); if (lo) out.push({ i, t: b[i].t, type: 'L', p: b[i].l });
    }
    return out;
  }
  // support and resistance: swing points grouped into zones (within tol × ATR); stronger = more touches, more recent
  function srLevels(b, k = 5, tolAtr = 0.6, maxN = 8) {
    const a = atr(b, 14), A = a[a.length - 1] || (b[b.length - 1].c * 0.02), px = b[b.length - 1].c, sw = swings(b, k), zones = [];
    for (const s of sw) { const z = zones.find(z => Math.abs(z.p - s.p) <= tolAtr * A); if (z) { z.n++; z.p = (z.p * (z.n - 1) + s.p) / z.n; z.last = Math.max(z.last, s.i); } else zones.push({ p: s.p, n: 1, last: s.i }); }
    return zones.map(z => ({ ...z, kind: z.p >= px ? 'resistance' : 'support', score: z.n + 2 * z.last / b.length, dist: z.p / px - 1 }))
      .sort((x, y) => y.score - x.score).slice(0, maxN).sort((x, y) => y.p - x.p);
  }
  // Fibonacci retracements of the biggest swing in the window (from its low to its high, or the other way round)
  function fibLevels(b, lookback = 252) {
    const w = b.slice(-lookback); let hi = 0, lo = 0; w.forEach((x, i) => { if (x.h > w[hi].h) hi = i; if (x.l < w[lo].l) lo = i; });
    const H = w[hi].h, L = w[lo].l, upMove = lo < hi;   // the move ran low → high: retracements are measured down from the high
    return { from: upMove ? L : H, to: upMove ? H : L, up: upMove, levels: [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1].map(f => ({ f, p: upMove ? H - f * (H - L) : L + f * (H - L) })) };
  }
  // candlestick patterns on the last `look` bars; each has a direction and a short meaning
  function candles(b, look = 10) {
    const out = [], a = atr(b, 14), n = b.length;
    for (let i = Math.max(2, n - look); i < n; i++) {
      const x = b[i], p = b[i - 1], body = Math.abs(x.c - x.o), rng = x.h - x.l || 1e-12, up = x.h - Math.max(x.o, x.c), dn = Math.min(x.o, x.c) - x.l, A = a[i] || rng;
      const trendDown = b[i - 1].c < (b[i - 6] || b[0]).c, trendUp = b[i - 1].c > (b[i - 6] || b[0]).c, add = (name, dir, why) => out.push({ i, t: x.t, name, dir, why });
      if (body <= 0.1 * rng) add('Doji', 0, 'Open and close almost equal: indecision');
      if (dn >= 2 * body && up <= 0.3 * body + 0.05 * rng && body > 0.05 * rng) { if (trendDown) add('Hammer', 1, 'Long lower shadow after a decline: buyers rejected lower prices'); else if (trendUp) add('Hanging man', -1, 'Long lower shadow after a rise: selling showed up'); }
      if (up >= 2 * body && dn <= 0.3 * body + 0.05 * rng && body > 0.05 * rng) { if (trendUp) add('Shooting star', -1, 'Long upper shadow after a rise: sellers rejected higher prices'); else if (trendDown) add('Inverted hammer', 1, 'Long upper shadow after a decline'); }
      const pb = Math.abs(p.c - p.o);
      if (x.c > x.o && p.c < p.o && x.c >= p.o && x.o <= p.c && body > pb) add('Bullish engulfing', 1, 'A rising candle swallows the prior falling one');
      if (x.c < x.o && p.c > p.o && x.o >= p.c && x.c <= p.o && body > pb) add('Bearish engulfing', -1, 'A falling candle swallows the prior rising one');
      if (body > 1.5 * A && x.c > x.o && up < 0.1 * rng && dn < 0.1 * rng) add('Bullish marubozu', 1, 'Big rising candle with no shadows: strong buying');
      if (body > 1.5 * A && x.c < x.o && up < 0.1 * rng && dn < 0.1 * rng) add('Bearish marubozu', -1, 'Big falling candle with no shadows: strong selling');
      const pp = b[i - 2];
      if (pp && pp.c < pp.o && Math.abs(p.c - p.o) < 0.3 * Math.abs(pp.c - pp.o) && x.c > x.o && x.c > (pp.o + pp.c) / 2) add('Morning star', 1, 'Fall, small pause, strong rise: a three-candle bottom');
      if (pp && pp.c > pp.o && Math.abs(p.c - p.o) < 0.3 * Math.abs(pp.c - pp.o) && x.c < x.o && x.c < (pp.o + pp.c) / 2) add('Evening star', -1, 'Rise, small pause, strong fall: a three-candle top');
      if (x.h < p.h && x.l > p.l) add('Inside bar', 0, 'Range inside the prior bar: volatility contracting, a breakout often follows');
    }
    return out;
  }

  // ----- technical summary: every indicator above read the conventional way, grouped like a trading-desk summary gauge.
  // Each row: [group, name, vote (+1 buy / 0 neutral / −1 sell / null no data), reading]. Oscillators are read the classic
  // contrarian way (oversold = buy); moving averages and trend tools the trend-following way.
  function taSummary(b) {
    const c = b.map(x => x.c), n = c.length, i = n - 1, px = c[i], L = a => a[i], rows = [], add = (g, name, v, txt) => rows.push([g, name, v, txt]);
    const f = (v, d = 1) => v == null || !isFinite(v) ? '—' : v.toFixed(d), pct = v => v == null || !isFinite(v) ? '—' : (v >= 0 ? '+' : '−') + Math.abs(v * 100).toFixed(1) + '%';
    for (const k of [10, 20, 50, 100, 200]) for (const [nm, fn] of [['SMA', sma], ['EMA', ema]]) { const m = L(fn(c, k)); add('Moving averages', `${nm} ${k}`, m == null ? null : px > m ? 1 : px < m ? -1 : 0, m == null ? 'not enough history' : `${pct(px / m - 1)} from it`); }
    const r = L(rsi(c)); add('Oscillators', 'RSI 14', r == null ? null : r < 30 ? 1 : r > 70 ? -1 : 0, f(r) + (r < 30 ? ' oversold' : r > 70 ? ' overbought' : ''));
    const st = stoch(b), k = L(st.k); add('Oscillators', 'Stochastic %K 14/3', k == null ? null : k < 20 ? 1 : k > 80 ? -1 : 0, f(k, 0));
    const cc = L(cci(b)); add('Oscillators', 'CCI 20', cc == null ? null : cc < -100 ? 1 : cc > 100 ? -1 : 0, f(cc, 0));
    const w = L(williamsR(b)); add('Oscillators', 'Williams %R 14', w == null ? null : w < -80 ? 1 : w > -20 ? -1 : 0, f(w, 0));
    const mf = L(mfi(b)); add('Oscillators', 'Money flow 14', mf == null ? null : mf < 20 ? 1 : mf > 80 ? -1 : 0, mf == null ? 'no volume' : f(mf, 0));
    const m = macd(c), mh = L(m.hist); add('Oscillators', 'MACD 12/26/9', mh == null ? null : mh > 0 ? 1 : -1, mh == null ? '—' : mh > 0 ? 'above its signal line' : 'below its signal line');
    const ro = L(roc(c, 12)); add('Oscillators', 'Momentum (ROC 12)', ro == null ? null : ro > 0 ? 1 : -1, ro == null ? '—' : f(ro) + '%');
    const bb = bbands(c), pb = L(bb.up) != null ? (px - L(bb.lo)) / (L(bb.up) - L(bb.lo)) : null; add('Oscillators', 'Bollinger %B', pb == null ? null : pb < 0 ? 1 : pb > 1 ? -1 : 0, f(pb, 2));
    const ax = adx(b), a = L(ax.adx), pd = L(ax.pdi), nd = L(ax.ndi); add('Trend', 'ADX 14 (+DI / −DI)', a == null ? null : a < 20 ? 0 : pd > nd ? 1 : -1, a == null ? '—' : `${f(a, 0)} ${a < 20 ? 'no trend' : a > 40 ? 'strong trend' : 'trending'} · +DI ${f(pd, 0)} / −DI ${f(nd, 0)}`);
    const su = supertrend(b), sd = L(su.dir); add('Trend', 'SuperTrend 10/3', sd == null ? null : sd, sd == null ? '—' : `${sd > 0 ? 'up' : 'down'}, flips at ${f(L(su.line), 2)}`);
    const sar = L(psar(b)); add('Trend', 'Parabolic SAR', sar == null ? null : sar < px ? 1 : -1, sar == null ? '—' : `${sar < px ? 'below' : 'above'} price at ${f(sar, 2)}`);
    const ic = ichimoku(b), A = L(ic.spanA), B = L(ic.spanB); add('Trend', 'Ichimoku cloud', A == null || B == null ? null : px > Math.max(A, B) ? 1 : px < Math.min(A, B) ? -1 : 0, A == null || B == null ? 'not enough history' : px > Math.max(A, B) ? 'price above the cloud' : px < Math.min(A, B) ? 'price below the cloud' : 'price inside the cloud');
    const s50 = L(sma(c, 50)), s200 = L(sma(c, 200)); add('Trend', '50 / 200 average', s200 == null ? null : s50 > s200 ? 1 : -1, s200 == null ? 'not enough history' : s50 > s200 ? 'golden-cross regime' : 'death-cross regime');
    const groups = {}; for (const [g, , v] of rows) { const G = groups[g] = groups[g] || { buy: 0, neutral: 0, sell: 0, n: 0 }; if (v == null) continue; G.n++; if (v > 0) G.buy++; else if (v < 0) G.sell++; else G.neutral++; }
    const verdict = G => { if (!G || !G.n) return { score: 0, label: 'No data' }; const sc = (G.buy - G.sell) / G.n; return { score: sc, label: sc > 0.5 ? 'Strong buy' : sc > 0.1 ? 'Buy' : sc < -0.5 ? 'Strong sell' : sc < -0.1 ? 'Sell' : 'Neutral' }; };
    for (const g of Object.keys(groups)) Object.assign(groups[g], verdict(groups[g]));
    const all = Object.values(groups).reduce((t, G) => ({ buy: t.buy + G.buy, neutral: t.neutral + G.neutral, sell: t.sell + G.sell, n: t.n + G.n }), { buy: 0, neutral: 0, sell: 0, n: 0 });
    return { rows, groups, overall: { ...all, ...verdict(all) } };
  }
  // the completed bar of the period before the current one, used for pivot points: the prior session for intraday charts,
  // the prior week for daily charts, the prior month for weekly charts
  function priorPeriod(b, tf) {
    if (!b.length) return null;
    const key = tf === '1D' ? t => { const d = new Date(t); const w = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() + 6) % 7))); return w.toISOString().slice(0, 10); }
      : tf === '1W' ? t => new Date(t).toISOString().slice(0, 7)
      : null;
    const groups = []; let cur = null;
    for (let i = 0; i < b.length; i++) {
      const k = key ? key(b[i].t) : (i === 0 || (b[i].t - b[i - 1].t) / 60e3 > 150 || new Date(b[i].t).getUTCDate() !== new Date(b[i - 1].t).getUTCDate() && (b[i].t - b[i - 1].t) / 60e3 > 30 ? b[i].t : cur.k);
      if (!cur || cur.k !== k) { cur = { k, o: b[i].o, h: b[i].h, l: b[i].l, c: b[i].c, t: b[i].t }; groups.push(cur); } else { cur.h = Math.max(cur.h, b[i].h); cur.l = Math.min(cur.l, b[i].l); cur.c = b[i].c; }
    }
    const g = groups.length >= 2 ? groups[groups.length - 2] : null; if (!g) return null;
    return { ...g, label: tf === '1D' ? 'last week' : tf === '1W' ? 'last month' : 'the prior session' };
  }

  // ======================= performance & risk statistics =======================
  function perfStats(bars, benchBars, rf = 0.04, periodsPerYear = 252) {
    const c = bars.map(b => b.c), r = U.returns(c);
    const out = { n: r.length };
    const lastC = c[c.length - 1];
    const ret = k => c.length > k ? lastC / c[c.length - 1 - k] - 1 : null;
    out.r1d = ret(1); out.r1w = ret(5); out.r1m = ret(21); out.r3m = ret(63); out.r6m = ret(126); out.r1y = ret(252);
    const y = new Date(bars[bars.length - 1].t).getUTCFullYear();
    const ytdBase = bars.filter(b => new Date(b.t).getUTCFullYear() < y).pop();
    out.ytd = ytdBase ? lastC / ytdBase.c - 1 : null;
    const r1y = r.slice(-periodsPerYear);
    out.vol = std(r1y) * Math.sqrt(periodsPerYear);
    out.annRet = Math.pow(c[c.length - 1] / c[Math.max(0, c.length - 1 - periodsPerYear)], periodsPerYear / Math.min(periodsPerYear, r.length)) - 1;
    out.sharpe = (out.annRet - rf) / out.vol;
    const dn = r1y.filter(x => x < 0); out.sortino = (out.annRet - rf) / (Math.sqrt(U.mean(dn.map(x => x * x))) * Math.sqrt(periodsPerYear));
    const md = U.maxDrawdown(c.slice(-periodsPerYear)); out.mdd = md.mdd;
    out.skew = U.skew(r1y); out.kurt = U.kurt(r1y);
    out.var95 = -quantile(r1y, 0.05);
    out.hi52 = Math.max(...bars.slice(-periodsPerYear).map(b => b.h)); out.lo52 = Math.min(...bars.slice(-periodsPerYear).map(b => b.l));
    if (benchBars && benchBars.length > 30) {
      const m = new Map(benchBars.map(b => [U.isoDate(b.t), b.c]));
      const xs = [], ys = [];
      for (let i = 1; i < bars.length; i++) {
        const a = m.get(U.isoDate(bars[i].t)), p = m.get(U.isoDate(bars[i - 1].t));
        if (a && p) { xs.push(a / p - 1); ys.push(bars[i].c / bars[i - 1].c - 1); }
      }
      const xs1 = xs.slice(-periodsPerYear), ys1 = ys.slice(-periodsPerYear);
      if (xs1.length > 30) {
        const lr = U.linreg(xs1, ys1);
        out.beta = lr.b; out.alpha = lr.a * periodsPerYear; out.r2 = lr.r2; out.corr = U.corr(xs1, ys1);
        const te = std(ys1.map((v, i) => v - xs1[i])) * Math.sqrt(periodsPerYear);
        out.te = te; out.ir = (U.mean(ys1) - U.mean(xs1)) * periodsPerYear / te;
      }
    }
    return out;
  }
  function realizedVol(c, n = 21, ppy = 252) { const r = U.returns(c, true); return std(r.slice(-n)) * Math.sqrt(ppy); }

  // ======================= options =======================
  function d1d2(S, K, T, r, q, v) { const d1 = (Math.log(S / K) + (r - q + 0.5 * v * v) * T) / (v * Math.sqrt(T)); return [d1, d1 - v * Math.sqrt(T)]; }
  function bs(S, K, T, r, q, v, type = 'C') {
    if (T <= 0 || v <= 0) return Math.max(type === 'C' ? S - K : K - S, 0);
    const [d1, d2] = d1d2(S, K, T, r, q, v);
    return type === 'C' ? S * Math.exp(-q * T) * ncdf(d1) - K * Math.exp(-r * T) * ncdf(d2)
      : K * Math.exp(-r * T) * ncdf(-d2) - S * Math.exp(-q * T) * ncdf(-d1);
  }
  function greeks(S, K, T, r, q, v, type = 'C') {
    T = Math.max(T, 1e-6); v = Math.max(v, 1e-6);
    const [d1, d2] = d1d2(S, K, T, r, q, v), sq = Math.sqrt(T), eq = Math.exp(-q * T), er = Math.exp(-r * T), pd = npdf(d1);
    const call = type === 'C';
    const delta = call ? eq * ncdf(d1) : -eq * ncdf(-d1);
    const gamma = eq * pd / (S * v * sq);
    const vega = S * eq * pd * sq / 100;                       // per 1 vol point
    const theta = (call
      ? -S * eq * pd * v / (2 * sq) - r * K * er * ncdf(d2) + q * S * eq * ncdf(d1)
      : -S * eq * pd * v / (2 * sq) + r * K * er * ncdf(-d2) - q * S * eq * ncdf(-d1)) / 365; // per calendar day
    const rho = (call ? K * T * er * ncdf(d2) : -K * T * er * ncdf(-d2)) / 100; // per 1% rate
    const vanna = -eq * pd * d2 / v / 100;                     // d delta / d vol (per vol pt)
    const volga = vega * d1 * d2 / v / 100;                    // d vega / d vol (per vol pt)
    const charm = (call ? q * eq * ncdf(d1) : -q * eq * ncdf(-d1)) - eq * pd * (2 * (r - q) * T - d2 * v * sq) / (2 * T * v * sq);
    return { price: bs(S, K, T, r, q, v, type), delta, gamma, vega, theta, rho, vanna, volga, charm: charm / 365, d1, d2, probITM: call ? ncdf(d2) : ncdf(-d2) };
  }
  function impliedVol(price, S, K, T, r, q, type = 'C') {
    const intrinsic = Math.max(type === 'C' ? S * Math.exp(-q * T) - K * Math.exp(-r * T) : K * Math.exp(-r * T) - S * Math.exp(-q * T), 0);
    if (!(price > intrinsic)) return NaN;
    let v = Math.sqrt(2 * Math.abs(Math.log(S / K) + (r - q) * T) / T) || 0.3; v = U.clamp(v, 0.05, 2);
    for (let i = 0; i < 50; i++) {
      const p = bs(S, K, T, r, q, v, type), vg = greeks(S, K, T, r, q, v, type).vega * 100;
      const diff = p - price; if (Math.abs(diff) < 1e-8) return v;
      if (vg < 1e-8) break;
      v -= diff / vg; if (v <= 0.001 || v > 5) break;
    }
    return U.bisect(x => bs(S, K, T, r, q, x, type) - price, 0.001, 5, 1e-9);
  }
  function binomial(S, K, T, r, q, v, type = 'C', american = true, N = 300) {
    const dt = T / N, u = Math.exp(v * Math.sqrt(dt)), d = 1 / u, p = (Math.exp((r - q) * dt) - d) / (u - d), disc = Math.exp(-r * dt);
    const vals = new Float64Array(N + 1);
    for (let i = 0; i <= N; i++) { const s = S * Math.pow(u, N - i) * Math.pow(d, i); vals[i] = Math.max(type === 'C' ? s - K : K - s, 0); }
    for (let step = N - 1; step >= 0; step--) {
      for (let i = 0; i <= step; i++) {
        let cont = disc * (p * vals[i] + (1 - p) * vals[i + 1]);
        if (american) { const s = S * Math.pow(u, step - i) * Math.pow(d, i); cont = Math.max(cont, type === 'C' ? s - K : K - s); }
        vals[i] = cont;
      }
    }
    return vals[0];
  }
  function monteCarloOption(S, K, T, r, q, v, type = 'C', paths = 20000, kind = 'european', steps = 50, barrier = null) {
    const g = U.gaussFactory(U.mulberry32(12345));
    let s1 = 0, s2 = 0;
    const dt = T / steps, drift = (r - q - 0.5 * v * v), payoff = (st, avg, hit) => {
      const ref = kind === 'asian' ? avg : st;
      let p = Math.max(type === 'C' ? ref - K : K - ref, 0);
      if (kind === 'barrier-up-out' && hit) p = 0;
      return p;
    };
    const n = paths / 2;
    for (let i = 0; i < n; i++) {
      let sa = S, sb = S, aa = 0, ab = 0, ha = false, hb = false;
      if (kind === 'european') {
        const z = g(); sa = S * Math.exp(drift * T + v * Math.sqrt(T) * z); sb = S * Math.exp(drift * T - v * Math.sqrt(T) * z);
      } else {
        for (let k = 0; k < steps; k++) {
          const z = g();
          sa *= Math.exp(drift * dt + v * Math.sqrt(dt) * z); sb *= Math.exp(drift * dt - v * Math.sqrt(dt) * z);
          aa += sa; ab += sb; if (barrier && sa >= barrier) ha = true; if (barrier && sb >= barrier) hb = true;
        }
        aa /= steps; ab /= steps;
      }
      const x = 0.5 * (payoff(sa, aa, ha) + payoff(sb, ab, hb));
      s1 += x; s2 += x * x;
    }
    const m = s1 / n, se = Math.sqrt(Math.max(s2 / n - m * m, 0) / n);
    return { price: Math.exp(-r * T) * m, se: Math.exp(-r * T) * se };
  }
  // Parametric volatility smile: atm term structure + skew + curvature in log-moneyness
  function smileVol(model, K, F, T) {
    const k = Math.log(K / F), atm = model.atmLong + (model.atmShort - model.atmLong) * Math.exp(-T / model.termDecay);
    const sk = model.skew / Math.sqrt(Math.max(T, 0.02)), cv = model.curv / Math.max(T, 0.05) ** 0.25;
    return Math.max(0.03, atm + sk * k + cv * k * k);
  }
  function strategyPayoff(legs, S, Tshift, r, q, model, spotGrid) {
    // legs: {type:'C'|'P'|'S', K, T, qty, premium}
    return spotGrid.map(x => {
      let atExp = 0, now = 0;
      for (const L of legs) {
        if (L.type === 'S') { atExp += L.qty * (x - L.premium); now += L.qty * (x - L.premium); continue; }
        const intrinsic = Math.max(L.type === 'C' ? x - L.K : L.K - x, 0);
        const minT = Math.min(...legs.filter(l => l.type !== 'S').map(l => l.T));
        const tRem = L.T - minT; // value other legs at first expiry
        const volAt = (t, spot) => model ? smileVol(model, L.K, spot * Math.exp((r - q) * t), t) : L.iv; // real chains: each leg keeps its own implied vol
        const valAtFirst = tRem > 1e-6 ? bs(x, L.K, tRem, r, q, volAt(tRem, x), L.type) : intrinsic;
        atExp += L.qty * 100 * (valAtFirst - L.premium);
        const tNow = Math.max(L.T - Tshift, 1e-6);
        now += L.qty * 100 * (bs(x, L.K, tNow, r, q, volAt(tNow, x), L.type) - L.premium);
      }
      return { x, atExp, now };
    });
  }

  // ======================= fixed income =======================
  function nss(p, t) { // zero rate (decimal) at maturity t (years), Nelson-Siegel-Svensson
    t = Math.max(t, 1e-4);
    const a = t / p.l1, b = t / p.l2, f1 = (1 - Math.exp(-a)) / a, f2 = f1 - Math.exp(-a), f3 = (1 - Math.exp(-b)) / b - Math.exp(-b);
    return p.b0 + p.b1 * f1 + p.b2 * f2 + (p.b3 || 0) * f3;
  }
  function fitNSS(tenors, yields, l1 = 1.6, l2 = 9) {
    // With the decay parameters fixed, Nelson-Siegel-Svensson is linear in its four betas: ordinary least squares.
    const basis = t => { const a = t / l1, b = t / l2, f1 = (1 - Math.exp(-a)) / a; return [1, f1, f1 - Math.exp(-a), (1 - Math.exp(-b)) / b - Math.exp(-b)]; };
    const X = tenors.map(basis), XtX = U.range(4, i => U.range(4, j => U.sum(X.map(x => x[i] * x[j])) + (i === j ? 1e-10 : 0))), Xty = U.range(4, i => U.sum(X.map((x, k) => x[i] * yields[k])));
    const [b0, b1, b2, b3] = U.solveLinear(XtX, Xty), p = { b0, b1, b2, b3, l1, l2 };
    return { p, resid: tenors.map((t, k) => yields[k] - nss(p, t)) };
  }
  function curveFromZeros(tenors, zeros) { // linear interpolation on zero rates, flat extrapolation
    return t => {
      if (t <= tenors[0]) return zeros[0];
      for (let i = 1; i < tenors.length; i++) if (t <= tenors[i]) { const w = (t - tenors[i - 1]) / (tenors[i] - tenors[i - 1]); return zeros[i - 1] + w * (zeros[i] - zeros[i - 1]); }
      return zeros[zeros.length - 1];
    };
  }
  const discount = (zeroFn, t) => Math.exp(-zeroFn(t) * t);
  function parYield(zeroFn, T, freq = 2) {
    const n = Math.max(1, Math.round(T * freq)); let annuity = 0;
    for (let i = 1; i <= n; i++) annuity += discount(zeroFn, i / freq) / freq;
    return (1 - discount(zeroFn, n / freq)) / annuity;
  }
  function forwardRate(zeroFn, t1, t2) { return (zeroFn(t2) * t2 - zeroFn(t1) * t1) / (t2 - t1); }
  function bootstrapPar(tenors, pars, freq = 2) {
    // par yields (decimal, semi-annual bond-equivalent) -> continuously compounded zero curve on a 1/freq grid
    const parAt = curveFromZeros(tenors, pars), maxT = tenors[tenors.length - 1];
    const grid = [], zeros = [], dfs = [];
    for (let i = 1; i <= Math.round(maxT * freq); i++) {
      const t = i / freq, c = parAt(t) / freq;
      if (t <= 1 / freq + 1e-9 || t < 1) { // money-market style at the very short end
        const df = 1 / (1 + parAt(t) * t); dfs.push(df); grid.push(t); zeros.push(-Math.log(df) / t); continue;
      }
      let s = 0; for (let j = 0; j < dfs.length; j++) s += c * dfs[j];
      const df = (1 - s) / (1 + c); dfs.push(df); grid.push(t); zeros.push(-Math.log(df) / t);
    }
    return { grid, zeros, fn: curveFromZeros(grid, zeros) };
  }
  function addMonthsUTC(d, months, day) {
    const y = d.getUTCFullYear(), m = d.getUTCMonth() + months;
    const first = new Date(Date.UTC(y, m, 1)), dim = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
    return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(day, dim)));
  }
  function bondSchedule(settle, maturity, freq) {
    // coupon dates strictly after settlement, rolled back from maturity; plus the previous coupon date
    const dates = [], months = 12 / freq, day = maturity.getUTCDate();
    let k = 0, d = maturity;
    while (d > settle) { dates.unshift(d); k++; d = addMonthsUTC(maturity, -months * k, day); }
    return { dates, prev: d };
  }
  function dayCount(a, b, conv) {
    if (conv === '30/360') {
      let d1 = Math.min(a.getUTCDate(), 30), d2 = b.getUTCDate(); if (d1 === 30 && d2 === 31) d2 = 30;
      return ((b.getUTCFullYear() - a.getUTCFullYear()) * 360 + (b.getUTCMonth() - a.getUTCMonth()) * 30 + (d2 - d1)) / 360;
    }
    return (b - a) / U.DAY / 365; // ACT/365 helper
  }
  function bondAnalytics({ face = 100, coupon, freq = 2, settle, maturity, ytm = null, clean = null, conv = 'ACT/ACT', spread = 0, zeroFn = null }) {
    const { dates, prev } = bondSchedule(settle, maturity, freq);
    if (!dates.length) throw new Error('Maturity must be after settlement');
    const next = dates[0];
    const periodFrac = conv === '30/360' ? dayCount(prev, settle, '30/360') * freq : (settle - prev) / (next - prev);
    const accrued = face * coupon / freq * periodFrac;
    const cpn = face * coupon / freq;
    const flows = dates.map((d, i) => ({ date: d, k: i + (1 - periodFrac), cf: cpn + (i === dates.length - 1 ? face : 0), tYears: (d - settle) / U.DAY / 365.25 }));
    const dirtyFromY = y => flows.reduce((s, f) => s + f.cf / Math.pow(1 + y / freq, f.k), 0);
    if (ytm == null && clean != null) ytm = U.bisect(y => dirtyFromY(y) - (clean + accrued), -0.05, 1.5, 1e-12);
    if (ytm == null && zeroFn) {
      const dirtyCurve = flows.reduce((s, f) => s + f.cf * Math.exp(-(zeroFn(f.tYears) + spread) * f.tYears), 0);
      ytm = U.bisect(y => dirtyFromY(y) - dirtyCurve, -0.05, 1.5, 1e-12);
    }
    const dirty = dirtyFromY(ytm), cleanP = dirty - accrued;
    let mac = 0, cx = 0;
    flows.forEach(f => { const df = Math.pow(1 + ytm / freq, -f.k); mac += f.k / freq * f.cf * df; cx += f.cf * df * f.k * (f.k + 1) / (freq * freq) / Math.pow(1 + ytm / freq, 2); f.pv = f.cf * df; });
    mac /= dirty; cx /= dirty;
    const mod = mac / (1 + ytm / freq);
    const dv01 = mod * dirty / 1e4;
    const currentYield = face * coupon / cleanP;
    return { ytm, dirty, clean: cleanP, accrued, macaulay: mac, modified: mod, convexity: cx, dv01, currentYield, flows, next, prev, dirtyFromY };
  }
  function keyRateDurations(flows, zeroFn, keys = [0.5, 2, 5, 10, 30], bump = 1e-4) {
    const price = fn => flows.reduce((s, f) => s + f.cf * Math.exp(-fn(f.tYears) * f.tYears), 0);
    const p0 = price(zeroFn);
    return keys.map((k, i) => {
      const lo = i ? keys[i - 1] : 0, hi = i < keys.length - 1 ? keys[i + 1] : 100;
      const tri = t => t <= lo || t >= hi ? 0 : t <= k ? (t - lo) / (k - lo) : (hi - t) / (hi - k);
      const up = t => zeroFn(t) + bump * (i === keys.length - 1 && t >= k ? 1 : tri(t));
      const dn = t => zeroFn(t) - bump * (i === keys.length - 1 && t >= k ? 1 : tri(t));
      return { key: k, krd: (price(dn) - price(up)) / (2 * p0 * bump) };
    });
  }

  // ======================= portfolio =======================
  function portfolioReturns(weights, retMatrix) { // retMatrix[asset][t]
    const T = retMatrix[0].length; const out = new Array(T).fill(0);
    weights.forEach((w, i) => { for (let t = 0; t < T; t++) out[t] += w * retMatrix[i][t]; });
    return out;
  }
  function varSuite(weights, retMatrix, value, horizon = 1, conf = [0.95, 0.99], mcPaths = 10000) {
    const pr = portfolioReturns(weights, retMatrix), C = U.covMatrix(retMatrix), mu = retMatrix.map(U.mean);
    const pm = U.dot(weights, mu) * horizon, ps = Math.sqrt(U.quad(weights, C) * horizon);
    const sk = U.skew(pr), ku = U.kurt(pr);
    const L = U.cholesky(C), g = U.gaussFactory(U.mulberry32(99)), sims = new Float64Array(mcPaths);
    for (let p = 0; p < mcPaths; p++) {
      const z = weights.map(() => g()); const x = U.matVec(L, z);
      sims[p] = weights.reduce((s, w, i) => s + w * (mu[i] * horizon + x[i] * Math.sqrt(horizon)), 0);
    }
    const simArr = Array.from(sims);
    const hist = horizon === 1 ? pr : pr.map((_, i) => i + horizon <= pr.length ? pr.slice(i, i + horizon).reduce((a, b) => (1 + a) * (1 + b) - 1, 0) : null).filter(v => v != null);
    const rows = conf.map(c => {
      const z = ninv(1 - c);
      const zcf = z + (z * z - 1) * sk / 6 + (z ** 3 - 3 * z) * ku / 24 - (2 * z ** 3 - 5 * z) * sk * sk / 36; // Cornish-Fisher
      const hq = quantile(hist, 1 - c), mq = quantile(simArr, 1 - c);
      const es = arr => { const q = quantile(arr, 1 - c); const t = arr.filter(x => x <= q); return t.length ? -U.mean(t) : NaN; };
      return {
        conf: c,
        hist: -hq * value, histES: es(hist) * value,
        param: -(pm + z * ps) * value, paramES: (-pm + ps * npdf(z) / (1 - c)) * value,
        cf: -(pm + zcf * ps) * value,
        mc: -mq * value, mcES: es(simArr) * value,
      };
    });
    const z95 = -ninv(0.05), Cw = U.matVec(C, weights), sp = Math.sqrt(U.quad(weights, C));
    const component = weights.map((w, i) => w * Cw[i] / sp * z95 * Math.sqrt(horizon) * value);
    return { rows, component, sigmaDaily: sp, pr, sims: simArr, skew: sk, kurt: ku };
  }
  function optimizeMV(mu, C, lambda, lo = 0, iters = 600) {
    // maximize w'mu - lambda/2 w'Cw on the simplex (projected gradient, adaptive step)
    const n = mu.length; let w = new Array(n).fill(1 / n);
    const L = Math.max(...C.map((r) => r.reduce((s, x) => s + Math.abs(x), 0))) * lambda + 1e-12;
    const step = 1 / L;
    for (let k = 0; k < iters; k++) {
      const Cw = U.matVec(C, w), grad = mu.map((m, i) => m - lambda * Cw[i]);
      const nw = U.projectSimplex(w.map((x, i) => x + step * grad[i]), lo);
      let diff = 0; for (let i = 0; i < n; i++) diff += Math.abs(nw[i] - w[i]);
      w = nw; if (diff < 1e-10) break;
    }
    return w;
  }
  function efficientFrontier(mu, C, rf = 0.04, n = 40) {
    const pts = []; const lams = U.linspace(Math.log(0.3), Math.log(400), n).map(Math.exp);
    for (const lam of lams) {
      const w = optimizeMV(mu, C, lam); const r = U.dot(w, mu), s = Math.sqrt(U.quad(w, C));
      pts.push({ w, ret: r, vol: s, sharpe: (r - rf) / s });
    }
    pts.sort((a, b) => a.vol - b.vol);
    const minVar = pts[0];
    let best = pts.reduce((a, b) => b.sharpe > a.sharpe ? b : a);
    // refine max-Sharpe by projected gradient on the Sharpe ratio
    let w = best.w.slice();
    for (let k = 0; k < 400; k++) {
      const r = U.dot(w, mu) - rf, Cw = U.matVec(C, w), s2 = U.dot(w, Cw), s = Math.sqrt(s2);
      const grad = mu.map((m, i) => (m * s - r * Cw[i] / s) / s2);
      w = U.projectSimplex(w.map((x, i) => x + 0.02 * grad[i]));
    }
    const r = U.dot(w, mu), s = Math.sqrt(U.quad(w, C));
    if ((r - rf) / s > best.sharpe) best = { w, ret: r, vol: s, sharpe: (r - rf) / s };
    return { pts, minVar, maxSharpe: best };
  }
  function randomPortfolios(mu, C, n = 1500, rf = 0.04) {
    const r = U.mulberry32(7), out = [];
    for (let i = 0; i < n; i++) {
      let w = mu.map(() => (-Math.log(r() + 1e-12)) ** 1.5); const s = U.sum(w); w = w.map(x => x / s);
      const ret = U.dot(w, mu), vol = Math.sqrt(U.quad(w, C)); out.push({ ret, vol, sharpe: (ret - rf) / vol });
    }
    return out;
  }
  function riskParity(C, iters = 500) {
    const n = C.length; let w = new Array(n).fill(1 / n);
    for (let k = 0; k < iters; k++) {
      const Cw = U.matVec(C, w), s = Math.sqrt(U.dot(w, Cw));
      const rc = w.map((x, i) => x * Cw[i] / s), target = s / n;
      w = w.map((x, i) => x * Math.pow(target / Math.max(rc[i], 1e-12), 0.5));
      const t = U.sum(w); w = w.map(x => x / t);
    }
    return w;
  }

  // DCF: see dcf_engine.js (DCFM)


  // ======================= expression filter (screener) =======================
  function compileExpr(src, allowed) {
    const toks = []; const re = /\s*(?:(\d+(?:\.\d+)?%?)|([A-Za-z_][A-Za-z0-9_]*)|(<=|>=|==|!=|&&|\|\||[<>()+\-*/!]))/y;
    let m, pos = 0; src = src.trim();
    while (pos < src.length) {
      re.lastIndex = pos; m = re.exec(src);
      if (!m || m.index !== pos) throw new Error(`Unexpected text near "${src.slice(pos, pos + 12)}"`);
      pos = re.lastIndex;
      if (m[1]) toks.push({ t: 'num', v: m[1].endsWith('%') ? parseFloat(m[1]) / 100 : parseFloat(m[1]) });
      else if (m[2]) { const w = m[2].toLowerCase(); if (w === 'and' || w === 'or' || w === 'not') toks.push({ t: 'op', v: w }); else { if (!allowed.includes(w)) throw new Error(`Unknown field "${m[2]}". Fields: ${allowed.join(', ')}`); toks.push({ t: 'id', v: w }); } }
      else toks.push({ t: 'op', v: m[3] === '&&' ? 'and' : m[3] === '||' ? 'or' : m[3] === '!' ? 'not' : m[3] });
      while (pos < src.length && /\s/.test(src[pos])) pos++;
    }
    let i = 0; const peek = () => toks[i], take = () => toks[i++];
    const expect = v => { const t = take(); if (!t || t.v !== v) throw new Error(`Expected "${v}"`); };
    function primary() {
      const t = take(); if (!t) throw new Error('Unexpected end of filter');
      if (t.t === 'num') return () => t.v;
      if (t.t === 'id') return r => r[t.v];
      if (t.v === '(') { const e = or(); expect(')'); return e; }
      if (t.v === '-') { const e = primary(); return r => -e(r); }
      if (t.v === 'not') { const e = cmp(); return r => !e(r); }
      throw new Error(`Unexpected "${t.v}"`);
    }
    function mul() { let l = primary(); while (peek() && (peek().v === '*' || peek().v === '/')) { const o = take().v, r = primary(), a = l; l = o === '*' ? x => a(x) * r(x) : x => a(x) / r(x); } return l; }
    function add() { let l = mul(); while (peek() && (peek().v === '+' || peek().v === '-')) { const o = take().v, r = mul(), a = l; l = o === '+' ? x => a(x) + r(x) : x => a(x) - r(x); } return l; }
    function cmp() {
      if (peek() && peek().v === 'not') { take(); const e = cmp(); return r => !e(r); }
      const l = add(); const o = peek() && ['<', '>', '<=', '>=', '==', '!='].includes(peek().v) ? take().v : null;
      if (!o) return l; const r = add();
      return { '<': x => l(x) < r(x), '>': x => l(x) > r(x), '<=': x => l(x) <= r(x), '>=': x => l(x) >= r(x), '==': x => l(x) === r(x), '!=': x => l(x) !== r(x) }[o];
    }
    function and() { let l = cmp(); while (peek() && peek().v === 'and') { take(); const r = cmp(), a = l; l = x => a(x) && r(x); } return l; }
    function or() { let l = and(); while (peek() && peek().v === 'or') { take(); const r = and(), a = l; l = x => a(x) || r(x); } return l; }
    const fn = or(); if (i < toks.length) throw new Error(`Unexpected "${toks[i].v}"`);
    return row => { try { const v = fn(row); return v === true || (typeof v === 'number' && v !== 0 && isFinite(v)); } catch (e) { return false; } };
  }

  return {
    sma, ema, wilder, rollingStd, bbands, rsi, macd, atr, stoch, obv, vwapRolling, keltner, donchian, trueRange, priorHigh, priorLow, rollVol,
    adx, cci, williamsR, mfi, roc, ichimoku, supertrend, psar, pivots, swings, srLevels, fibLevels, candles, taSummary, priorPeriod,
    perfStats, realizedVol,
    bs, greeks, impliedVol, binomial, monteCarloOption, smileVol, strategyPayoff,
    nss, fitNSS, curveFromZeros, discount, parYield, forwardRate, bootstrapPar, bondAnalytics, keyRateDurations, dayCount,
    portfolioReturns, varSuite, optimizeMV, efficientFrontier, randomPortfolios, riskParity,
    compileExpr,
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = Q;
