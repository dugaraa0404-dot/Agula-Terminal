/* ============================================================================
   Agula Terminal — DERIV engine: options pricing, strategy payoffs, an honest strategy
   optimizer, and futures arithmetic (carry, basis, roll yield, hedge ratio, crypto basis).
   No DOM, no network: also loads in Node for tests.
   Everything is textbook: Black-Scholes-Merton with a continuous dividend yield, a lognormal
   terminal price for probabilities, and plain algebra for futures. The optimizer ranks
   structures under a VIEW you state; it does not know where the market is going.
   ========================================================================== */
'use strict';

const DERIV = (() => {
  const isNum = x => typeof x === 'number' && isFinite(x);
  const SQ2PI = Math.sqrt(2 * Math.PI);
  const pdf = x => Math.exp(-0.5 * x * x) / SQ2PI;
  // Abramowitz-Stegun 7.1.26 is too coarse for greeks at 1e-7; use the W. J. Cody-style erfc via a high-accuracy rational approximation
  function cdf(x) {
    if (x > 8) return 1; if (x < -8) return 0;
    const t = 1 / (1 + 0.2316419 * Math.abs(x)), d = pdf(x);
    const p = d * t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
    return x >= 0 ? 1 - p : p;
  }
  // inverse normal cdf (Acklam), relative error ~1e-9
  function icdf(p) {
    if (p <= 0) return -Infinity; if (p >= 1) return Infinity;
    const a = [-3.969683028665376e+01, 2.209460984245205e+02, -2.759285104469687e+02, 1.383577518672690e+02, -3.066479806614716e+01, 2.506628277459239e+00],
      b = [-5.447609879822406e+01, 1.615858368580409e+02, -1.556989798598866e+02, 6.680131188771972e+01, -1.328068155288572e+01],
      c = [-7.784894002430293e-03, -3.223964580411365e-01, -2.400758277161838e+00, -2.549732539343734e+00, 4.374664141464968e+00, 2.938163982698783e+00],
      d = [7.784695709041462e-03, 3.224671290700398e-01, 2.445134137142996e+00, 3.754408661907416e+00], pl = 0.02425;
    let q, r;
    if (p < pl) { q = Math.sqrt(-2 * Math.log(p)); return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
    if (p > 1 - pl) { q = Math.sqrt(-2 * Math.log(1 - p)); return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
    q = p - 0.5; r = q * q;
    return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  }

  // ------------------------------------------------------------- Black-Scholes-Merton
  // type 'C' | 'P'; S spot, K strike, T years, r rate, q dividend yield (continuous), v volatility (annual, decimal)
  function d12(S, K, T, r, q, v) { const sd = v * Math.sqrt(T), d1 = (Math.log(S / K) + (r - q + 0.5 * v * v) * T) / sd; return [d1, d1 - sd]; }
  function price(type, S, K, T, r, q, v) {
    const call = type === 'C';
    if (T <= 0 || v <= 0) { const df = Math.exp(-r * Math.max(T, 0)), F = S * Math.exp(-q * Math.max(T, 0)); return call ? Math.max(F - K * df, 0) : Math.max(K * df - F, 0); }
    const [d1, d2] = d12(S, K, T, r, q, v), eq = Math.exp(-q * T), er = Math.exp(-r * T);
    return call ? S * eq * cdf(d1) - K * er * cdf(d2) : K * er * cdf(-d2) - S * eq * cdf(-d1);
  }
  // delta, gamma (per $1), vega (per 1 vol point = 0.01), theta (per calendar day), rho (per 1 rate point)
  function greeks(type, S, K, T, r, q, v) {
    const call = type === 'C';
    if (T <= 0 || v <= 0) { const itm = call ? S > K : S < K; return { delta: itm ? (call ? 1 : -1) : 0, gamma: 0, vega: 0, theta: 0, rho: 0 }; }
    const [d1, d2] = d12(S, K, T, r, q, v), eq = Math.exp(-q * T), er = Math.exp(-r * T), sq = Math.sqrt(T), nd1 = pdf(d1);
    const delta = call ? eq * cdf(d1) : -eq * cdf(-d1), gamma = eq * nd1 / (S * v * sq), vega = S * eq * nd1 * sq / 100;
    const th = -S * eq * nd1 * v / (2 * sq) + (call ? -r * K * er * cdf(d2) + q * S * eq * cdf(d1) : r * K * er * cdf(-d2) - q * S * eq * cdf(-d1));
    const rho = (call ? K * T * er * cdf(d2) : -K * T * er * cdf(-d2)) / 100;
    return { delta, gamma, vega, theta: th / 365, rho };
  }
  // implied volatility by bisection (robust) then a couple of Newton polishes; null when the price is outside no-arbitrage bounds
  function impliedVol(type, mkt, S, K, T, r, q) {
    if (!(mkt > 0) || !(T > 0)) return null;
    const lo0 = price(type, S, K, T, r, q, 1e-4), hi0 = price(type, S, K, T, r, q, 8);
    if (mkt < lo0 - 1e-9 || mkt > hi0) return null;
    let lo = 1e-4, hi = 8;
    for (let i = 0; i < 80; i++) { const mid = 0.5 * (lo + hi); if (price(type, S, K, T, r, q, mid) > mkt) hi = mid; else lo = mid; }
    let v = 0.5 * (lo + hi);
    for (let i = 0; i < 3; i++) { const g = greeks(type, S, K, T, r, q, v), vg = g.vega * 100; if (vg < 1e-8) break; v -= (price(type, S, K, T, r, q, v) - mkt) / vg; if (!(v > 0)) { v = 0.5 * (lo + hi); break; } }
    return v;
  }

  // ------------------------------------------------------------- strategy legs
  // leg: { type: 'C' | 'P' | 'S', side: +1 long / -1 short, K, qty (contracts or shares ratio), prem (price per share paid or received, > 0), T, iv }
  // 'S' is the underlying itself (entry price = prem). All values are per share of the underlying; multiply by the contract size at the end.
  const legPay = (l, ST) => l.qty * l.side * (l.type === 'S' ? ST - l.prem : (l.type === 'C' ? Math.max(ST - l.K, 0) : Math.max(l.K - ST, 0)) - l.prem);
  const payoff = (legs, ST) => legs.reduce((s, l) => s + legPay(l, ST), 0);
  const netCost = legs => legs.reduce((s, l) => s + (l.type === 'S' ? 0 : l.qty * l.side * l.prem), 0);   // + = debit (you pay)
  function stratGreeks(legs, S, r, q, tElapsed = 0) {
    const g = { delta: 0, gamma: 0, vega: 0, theta: 0, rho: 0 };
    for (const l of legs) {
      if (l.type === 'S') { g.delta += l.qty * l.side; continue; }
      const x = greeks(l.type, S, l.K, Math.max(l.T - tElapsed, 0), r, q, l.iv);
      for (const k in g) g[k] += l.qty * l.side * x[k];
    }
    return g;
  }
  // value of the whole position today or after tElapsed years if spot is S2 and every leg keeps its implied vol shifted by dv
  function valueNow(legs, S2, r, q, tElapsed = 0, dv = 0) {
    return legs.reduce((s, l) => {
      if (l.type === 'S') return s + l.qty * l.side * (S2 - l.prem);
      const t = Math.max(l.T - tElapsed, 0), v = Math.max(l.iv + dv, 0.01);
      return s + l.qty * l.side * (price(l.type, S2, l.K, t, r, q, v) - l.prem);
    }, 0);
  }
  // exact payoff curve, breakevens and bounds. Kinks are only at strikes, so piecewise-linear analysis is exact.
  function analyse(legs, S) {
    const ks = [...new Set(legs.filter(l => l.type !== 'S').map(l => l.K))].sort((a, b) => a - b);
    const pts = [0, ...ks, Math.max(S, ...(ks.length ? ks : [S])) * 3];
    const vals = pts.map(p => { const v = payoff(legs, p); return Math.abs(v) < 1e-6 ? 0 : v; });   // floating noise on flat stretches is not a break-even
    const slopeHi = (payoff(legs, pts[pts.length - 1] * 2) - payoff(legs, pts[pts.length - 1])) / pts[pts.length - 1];
    const eps = 1e-9, unlimGain = slopeHi > eps, unlimLoss = slopeHi < -eps;
    const maxV = Math.max(...vals), minV = Math.min(...vals);
    const be = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = vals[i], b = vals[i + 1];
      if (a === 0 && i === 0) continue;
      if ((a < 0 && b > 0) || (a > 0 && b < 0)) { const x = pts[i] + (0 - a) * (pts[i + 1] - pts[i]) / (b - a); if (isNum(x) && x > 0 && x < pts[pts.length - 1]) be.push(x); }
      else if (a === 0 && i > 0) be.push(pts[i]);
    }
    const lastA = vals[vals.length - 1];
    if (slopeHi !== 0 && Math.abs(lastA) > eps) { const x = pts[pts.length - 1] - lastA / slopeHi; if (x > pts[pts.length - 1] && lastA * slopeHi < 0) be.push(x); }
    return { maxProfit: unlimGain ? Infinity : maxV, maxLoss: unlimLoss ? -Infinity : minV, breakevens: [...new Set(be.map(x => +x.toFixed(4)))].sort((a, b) => a - b), cost: netCost(legs), unlimGain, unlimLoss };
  }
  function curve(legs, lo, hi, n = 121) { const out = []; for (let i = 0; i < n; i++) { const x = lo + (hi - lo) * i / (n - 1); out.push([x, payoff(legs, x)]); } return out; }

  // ------------------------------------------------------------- probabilities under a stated view
  // terminal price ~ lognormal: ln(ST/S) ~ N((mu - 0.5 sigma^2) T, sigma^2 T). mu is the annual expected return (real-world drift you believe in).
  function lnParams(S, mu, sigma, T) { return { m: Math.log(S) + (mu - 0.5 * sigma * sigma) * T, s: sigma * Math.sqrt(T) }; }
  function stats(legs, S, mu, sigma, T, n = 1201) {
    const { m, s } = lnParams(S, mu, sigma, T); let ev = 0, pop = 0, w = 0, ev2 = 0, pOver = 0;
    const lo = -6, hi = 6, dz = (hi - lo) / (n - 1), loss = [];
    for (let i = 0; i < n; i++) {
      const z = lo + i * dz, ST = Math.exp(m + s * z), wt = pdf(z) * dz, pay = payoff(legs, ST);
      ev += wt * pay; ev2 += wt * pay * pay; w += wt; if (pay > 0) pop += wt; loss.push([pay, wt]);
    }
    ev /= w; pop /= w; const sd = Math.sqrt(Math.max(ev2 / w - ev * ev, 0));
    loss.sort((a, b) => a[0] - b[0]); let c = 0, cvar5 = 0, wsum = 0;                  // average of the worst 5% of outcomes
    for (const [pay, wt] of loss) { if (c >= 0.05 * w) break; const take = Math.min(wt, 0.05 * w - c); cvar5 += pay * take; wsum += take; c += take; }
    return { ev, pop, sd, cvar5: wsum ? cvar5 / wsum : NaN, pOver };
  }
  // expected move to expiry from an at-the-money implied vol (1 standard deviation) and the straddle rule of thumb (0.8 sd)
  const expectedMove = (S, iv, T) => ({ sd1: S * iv * Math.sqrt(T), straddle: 0.8 * S * iv * Math.sqrt(T) });

  // ------------------------------------------------------------- chains
  // mid price of a quote row {K,bid,ask,last,iv,oi,vol}; falls back to last; null when there is nothing usable
  function mid(row) {
    if (!row) return null;
    const b = row.bid, a = row.ask;
    if (isNum(b) && isNum(a) && b > 0 && a >= b) return { px: (a + b) / 2, spread: a - b, quality: (a - b) / ((a + b) / 2) < 0.25 ? 'ok' : 'wide' };
    if (isNum(row.last) && row.last > 0) return { px: row.last, spread: null, quality: 'stale' };
    return null;
  }
  // a smooth, synthetic chain from a vol and a skew; used when no real chain exists (marked as such everywhere it shows)
  // skew: IV change per 10% of log-moneyness (negative = puts richer); returns { calls, puts } rows like the server's
  function syntheticChain(S, T, r, q, sigma, skew = -0.04, step) {
    const st = step || (S < 20 ? 0.5 : S < 100 ? 1 : S < 400 ? 5 : S < 2000 ? 10 : S < 20000 ? 50 : 250);
    const sd = sigma * Math.sqrt(Math.max(T, 1 / 365)), lo = Math.floor(S * Math.exp(-3 * sd) / st) * st, hi = Math.ceil(S * Math.exp(3 * sd) / st) * st, calls = [], puts = [];
    for (let K = Math.max(lo, st); K <= hi; K += st) {
      const iv = Math.max(0.03, sigma + skew * Math.log(K / S) / 0.1);
      const c = price('C', S, K, T, r, q, iv), p = price('P', S, K, T, r, q, iv);
      calls.push({ K, bid: c * 0.995, ask: c * 1.005, last: c, iv, oi: 0, vol: 0, synthetic: true }); puts.push({ K, bid: p * 0.995, ask: p * 1.005, last: p, iv, oi: 0, vol: 0, synthetic: true });
    }
    return { calls, puts };
  }
  const nearest = (rows, K) => rows.reduce((b, r) => (b == null || Math.abs(r.K - K) < Math.abs(b.K - K) ? r : b), null);
  function atmIv(chain, S) {
    const c = nearest(chain.calls.filter(r => isNum(r.iv) && r.iv > 0.01), S), p = nearest(chain.puts.filter(r => isNum(r.iv) && r.iv > 0.01), S);
    if (c && p) return (c.iv + p.iv) / 2; return (c || p || {}).iv ?? null;
  }
  // IV at a given moneyness (K/S) from the OTM side; used for 25-delta-like skew (0.9 vs 1.1)
  function ivAt(chain, S, m) { const K = S * m, row = m < 1 ? nearest(chain.puts.filter(r => r.iv > 0.01), K) : nearest(chain.calls.filter(r => r.iv > 0.01), K); return row ? row.iv : null; }
  function putCallRatios(chain) {
    const sum = (rows, k) => rows.reduce((s, r) => s + (r[k] || 0), 0), cOI = sum(chain.calls, 'oi'), pOI = sum(chain.puts, 'oi'), cV = sum(chain.calls, 'vol'), pV = sum(chain.puts, 'vol');
    return { oi: cOI ? pOI / cOI : null, vol: cV ? pV / cV : null, callOI: cOI, putOI: pOI, callVol: cV, putVol: pV };
  }
  // the strike where option holders collectively gain the least at expiry (open interest based, a rough pin level)
  function maxPain(chain) {
    const ks = [...new Set([...chain.calls, ...chain.puts].map(r => r.K))].sort((a, b) => a - b); if (!ks.length) return null;
    let best = null;
    for (const K of ks) {
      let pay = 0; for (const r of chain.calls) pay += (r.oi || 0) * Math.max(K - r.K, 0); for (const r of chain.puts) pay += (r.oi || 0) * Math.max(r.K - K, 0);
      if (best == null || pay < best.pay) best = { K, pay };
    }
    return best ? best.K : null;
  }
  // dollar gamma per 1% move, assuming customers are long calls and short puts (a convention, not an observation of dealer books)
  function gammaExposure(chain, S, T, r, q, size = 100) {
    let net = 0; const byK = [];
    for (const row of [...chain.calls.map(x => ({ ...x, t: 'C' })), ...chain.puts.map(x => ({ ...x, t: 'P' }))]) {
      if (!(row.oi > 0) || !(row.iv > 0.01)) continue;
      const g = greeks(row.t, S, row.K, T, r, q, row.iv).gamma * row.oi * size * S * S * 0.01 * (row.t === 'C' ? 1 : -1);
      net += g; byK.push([row.K, g]);
    }
    const agg = new Map(); byK.forEach(([K, g]) => agg.set(K, (agg.get(K) || 0) + g));
    let flip = null, cum = 0; const sorted = [...agg].sort((a, b) => a[0] - b[0]);
    for (const [K, g] of sorted) { const prev = cum; cum += g; if (flip == null && prev < 0 && cum >= 0) flip = K; }
    return { net, byStrike: sorted, flip };
  }

  // ------------------------------------------------------------- strategy catalog + optimizer
  // build the candidate structures for one expiry. Strikes snap to the chain. Returns [{key,name,desc,legs, needs}]
  function candidates(chain, S, T, r, q, opts = {}) {
    const sigma = opts.sigma || atmIv(chain, S) || 0.3, sd = sigma * Math.sqrt(T), contracts = opts.contracts || 1;
    const calls = chain.calls.filter(x => mid(x)), puts = chain.puts.filter(x => mid(x));
    if (!calls.length || !puts.length) return [];
    const K = m => S * Math.exp(m * sd);                      // a strike m standard deviations from spot
    const C = k => nearest(calls, k), P = k => nearest(puts, k);
    const leg = (type, side, row, qty = contracts) => { const m = mid(row); return { type, side, K: row.K, qty, prem: m.px, T, iv: (isNum(row.iv) && row.iv > 0.01) ? row.iv : sigma, q: m.quality }; };
    const stock = qty => ({ type: 'S', side: 1, K: 0, qty, prem: S, T, iv: sigma });
    const out = [], add = (key, name, desc, legs, extra = {}) => { if (legs.every(Boolean) && new Set(legs.filter(l => l.type !== 'S').map(l => l.type + l.K + l.side)).size === legs.filter(l => l.type !== 'S').length) out.push({ key, name, desc, legs, ...extra }); };
    const c0 = C(S), p0 = P(S), c1 = C(K(0.7)), c15 = C(K(1.5)), p1 = P(K(-0.7)), p15 = P(K(-1.5)), c05 = C(K(0.3)), p05 = P(K(-0.3));
    add('LC', 'Long call', 'Pay a premium for the right to buy. Loss is the premium; gain is unlimited.', [leg('C', 1, c0)]);
    add('LP', 'Long put', 'Pay a premium for the right to sell. Loss is the premium.', [leg('P', 1, p0)]);
    add('BCS', 'Bull call spread', 'Buy a call near the money, sell a further one. Cheaper than a call, gain is capped.', [leg('C', 1, c0), leg('C', -1, c15)]);
    add('BPS', 'Bear put spread', 'Buy a put near the money, sell a lower one. Cheaper than a put, gain is capped.', [leg('P', 1, p0), leg('P', -1, p15)]);
    add('PCS', 'Put credit spread', 'Sell a put below the market, buy a lower one as protection. You collect a credit and win if the price stays up.', [leg('P', -1, p05), leg('P', 1, p15)]);
    add('CCS', 'Call credit spread', 'Sell a call above the market, buy a higher one as protection. You collect a credit and win if the price stays down.', [leg('C', -1, c05), leg('C', 1, c15)]);
    add('IC', 'Iron condor', 'Sell a put spread and a call spread. Collect a credit if the price stays inside a range.', [leg('P', -1, p05), leg('P', 1, p15), leg('C', -1, c05), leg('C', 1, c15)]);
    add('LS', 'Long straddle', 'Buy a call and a put at the money. Wins on a big move either way; time decay hurts.', [leg('C', 1, c0), leg('P', 1, p0)]);
    add('LST', 'Long strangle', 'Buy an out-of-the-money call and put. Cheaper than a straddle, needs a bigger move.', [leg('C', 1, c1), leg('P', 1, p1)]);
    add('CSP', 'Cash-secured put', 'Sell a put below the market against cash. Collect the premium; you buy the shares if it falls below the strike.', [leg('P', -1, p1)], { cash: true });
    add('CC', 'Covered call', 'Own the shares and sell a call above. Collect the premium; upside is capped.', [stock(contracts * 100 / 100), leg('C', -1, c1)], { stock: true });
    add('COL', 'Collar', 'Own the shares, buy a put below and sell a call above. A floor and a ceiling.', [stock(contracts), leg('P', 1, p1), leg('C', -1, c1)], { stock: true });
    add('RR', 'Risk reversal (bullish)', 'Sell a put and buy a call. Bullish with a free-ish entry, but you can lose a lot if the price falls.', [leg('P', -1, p05), leg('C', 1, c05)], { naked: true });
    return out;
  }
  // score every candidate under a view {mu, sigma, T}; sorted best first. "score" is expected profit divided by the worst loss (return on risk).
  // Structures with unlimited loss are never recommended. The share-based ones compare on cost of capital: loss floor is worst-case at ST=0 or the strike.
  function optimize(cands, S, view) {
    const res = [];
    for (const c of cands) {
      const a = analyse(c.legs, S), st = stats(c.legs, S, view.mu, view.sigma, view.T);
      const risk = a.unlimLoss ? Infinity : Math.abs(Math.min(a.maxLoss, 0));
      const capital = c.stock ? S * c.legs.find(l => l.type === 'S').qty : c.cash ? Math.abs(c.legs[0].K) * c.legs[0].qty : risk;
      const basis = c.stock || c.cash ? capital : risk;
      res.push({ ...c, a, st, risk, capital, score: isFinite(basis) && basis > 0 ? st.ev / basis : -Infinity, excluded: a.unlimLoss ? 'unlimited loss' : null });
    }
    return res.sort((x, y) => (x.excluded ? 1 : 0) - (y.excluded ? 1 : 0) || y.score - x.score);
  }
  // the view from numbers the desk already has: direction score (-100..100), forecast and implied vol, horizon in years
  // carry = r − q: a NEUTRAL view expects the forward (what option prices already assume), so neutral never makes puts or calls look free
  function viewFrom(score, sigmaFc, ivAtm, T, carry = 0) {
    const sigma = isNum(sigmaFc) && isNum(ivAtm) ? 0.5 * sigmaFc + 0.5 * ivAtm : (sigmaFc || ivAtm || 0.3);
    const tilt = Math.max(-1, Math.min(1, score / 100));
    return { mu: (isNum(carry) ? carry : 0) + tilt * 0.6 * sigma, sigma, T };       // a 100-point conviction means +0.6 sigma of drift per year: modest on purpose
  }

  // ------------------------------------------------------------- futures
  // fair futures price with continuous compounding: F = S exp((r - y + u) T); y = dividend/convenience yield, u = storage cost, both annual
  const fairFutures = (S, r, y, u, T) => S * Math.exp((r - y + u) * T);
  const impliedCarry = (F, S, T) => Math.log(F / S) / T;                                  // r - y + u
  const impliedConvenience = (F, S, T, r, u = 0) => r + u - impliedCarry(F, S, T);        // yield implied by the curve
  const basisAnnual = (F, S, T) => (F / S - 1) / T;                                       // simple, annualised
  const rollYield = (F1, F2, months) => Math.log(F1 / F2) * 12 / months;                  // + = backwardation: rolling earns
  function curveShape(prices) {                                                          // prices: front → back
    if (prices.length < 2) return 'flat';
    const up = prices.slice(1).filter((p, i) => p > prices[i]).length, dn = prices.slice(1).filter((p, i) => p < prices[i]).length;
    if (up === prices.length - 1) return 'contango'; if (dn === prices.length - 1) return 'backwardation'; return up > dn ? 'mostly contango' : dn > up ? 'mostly backwardation' : 'mixed';
  }
  // minimum-variance hedge: h = cov(dS, dF) / var(dF) from aligned returns; contracts = h * exposure / (F * multiplier)
  function hedge(spotR, futR, exposure, F, mult) {
    const n = Math.min(spotR.length, futR.length); if (n < 20) return null;
    const a = spotR.slice(-n), b = futR.slice(-n), ma = a.reduce((s, x) => s + x, 0) / n, mb = b.reduce((s, x) => s + x, 0) / n;
    let cov = 0, vb = 0, va = 0; for (let i = 0; i < n; i++) { cov += (a[i] - ma) * (b[i] - mb); vb += (b[i] - mb) ** 2; va += (a[i] - ma) ** 2; }
    if (vb <= 0 || va <= 0) return null;
    const h = cov / vb, rho = cov / Math.sqrt(va * vb), contractValue = F * mult;
    return { h, rho, r2: rho * rho, contracts: h * exposure / contractValue, exactContracts: Math.round(h * exposure / contractValue), residualVol: Math.sqrt(va / (n - 1)) * Math.sqrt(1 - rho * rho), contractValue };
  }
  // P&L for a futures position: points × multiplier; margin is what you enter (it changes by exchange and by day)
  function futuresPosition({ F0, F1, mult, qty, margin }) {
    const pts = F1 - F0, pnl = pts * mult * qty, notional = F0 * mult * Math.abs(qty);
    return { pts, pnl, notional, leverage: margin > 0 ? notional / (margin * Math.abs(qty)) : null, returnOnMargin: margin > 0 ? pnl / (margin * Math.abs(qty)) : null, pctMove: pts / F0 };
  }
  const SPECS = [
    // root, name, exchange, multiplier, tick size, unit
    ['ES', 'E-mini S&P 500', 'CME', 50, 0.25, 'index pts'], ['MES', 'Micro E-mini S&P 500', 'CME', 5, 0.25, 'index pts'], ['NQ', 'E-mini Nasdaq-100', 'CME', 20, 0.25, 'index pts'], ['MNQ', 'Micro E-mini Nasdaq-100', 'CME', 2, 0.25, 'index pts'],
    ['YM', 'E-mini Dow', 'CBOT', 5, 1, 'index pts'], ['RTY', 'E-mini Russell 2000', 'CME', 50, 0.1, 'index pts'], ['CL', 'WTI crude oil', 'NYMEX', 1000, 0.01, '$/bbl'], ['BZ', 'Brent crude', 'NYMEX', 1000, 0.01, '$/bbl'],
    ['NG', 'Natural gas', 'NYMEX', 10000, 0.001, '$/MMBtu'], ['GC', 'Gold', 'COMEX', 100, 0.1, '$/oz'], ['MGC', 'Micro gold', 'COMEX', 10, 0.1, '$/oz'], ['SI', 'Silver', 'COMEX', 5000, 0.005, '$/oz'], ['HG', 'Copper', 'COMEX', 25000, 0.0005, '$/lb'],
    ['ZC', 'Corn', 'CBOT', 5000, 0.25, '¢/bu'], ['ZW', 'Wheat', 'CBOT', 5000, 0.25, '¢/bu'], ['ZS', 'Soybeans', 'CBOT', 5000, 0.25, '¢/bu'], ['ZN', '10-year T-Note', 'CBOT', 1000, 1 / 64, 'pts (1/64)'], ['ZB', '30-year T-Bond', 'CBOT', 1000, 1 / 32, 'pts (1/32)'],
    ['6E', 'Euro FX', 'CME', 125000, 0.00005, '$/€'], ['6J', 'Japanese yen', 'CME', 12500000, 0.0000005, '$/¥'], ['BTC', 'Bitcoin (CME)', 'CME', 5, 5, '$/BTC'], ['MBT', 'Micro bitcoin', 'CME', 0.1, 5, '$/BTC'], ['ETH', 'Ether (CME)', 'CME', 50, 0.5, '$/ETH'],
  ].map(([root, name, ex, mult, tick, unit]) => ({ root, name, ex, mult, tick, unit, tickValue: mult * tick }));

  // ------------------------------------------------------------- crypto derivatives arithmetic
  const fundingAnnual = rate8h => rate8h * 3 * 365;                         // simple annualisation of an 8-hour funding rate
  const cryptoBasisAnnual = (F, S, days) => (F / S - 1) * 365 / days;
  // cash-and-carry: long spot, short the future (or perp). Net annual yield after round-trip costs spread over the holding days.
  function carryTrade({ spot, fut, days, feeBps = 5, borrowAnnual = 0 }) {
    const gross = (fut / spot - 1), costs = 4 * feeBps / 1e4, net = gross - costs - borrowAnnual * days / 365;
    return { grossPct: gross, netPct: net, netAnnual: net * 365 / days, breakEvenDays: gross > 0 ? Math.ceil(costs / (gross / days)) : null };
  }

  return { pdf, cdf, icdf, price, greeks, impliedVol, payoff, netCost, stratGreeks, valueNow, analyse, curve, stats, expectedMove, mid, syntheticChain, atmIv, ivAt, putCallRatios, maxPain, gammaExposure, candidates, optimize, viewFrom,
    fairFutures, impliedCarry, impliedConvenience, basisAnnual, rollYield, curveShape, hedge, futuresPosition, SPECS, fundingAnnual, cryptoBasisAnnual, carryTrade, nearest };
})();

if (typeof module !== 'undefined') module.exports = DERIV;
