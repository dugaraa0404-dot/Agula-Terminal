/* ============================================================================
   Agula Terminal — CAUSAL engine: how a geopolitical shock travels through markets
   A directed graph of channels (physical / political shocks) → macro-market factors → assets.
   Every edge is a transparent, signed elasticity with a lag and a confidence; nothing is hidden
   and nothing is fitted to hide error. The engine is deterministic given its inputs, can be run
   thousands of times with the elasticities and scenario parameters drawn from their uncertainty
   (Monte Carlo), and explains itself (path attribution, tornado, response surface).
   No DOM, no network: also loads in Node for tests.
   These are scenario tools built on stated assumptions, not forecasts.
   ========================================================================== */
'use strict';

const CAUSAL = (() => {
  // ------------------------------------------------------------------ nodes
  // u: display unit class. vol: annualised noise (same units as the node) used for the market-noise band. cap: soft limits [lo, hi].
  const N = (id, label, kind, u, o = {}) => ({ id, label, kind, u, grp: '', dec: 1, ...o });
  const NODES = [
    // channels: the physical / political shocks scenarios are made of (value = size of the shock)
    N('c_oil', 'Crude supply lost', 'ch', 'pp', { unit: 'pp of world oil supply', grp: 'Energy', dec: 1, max: 25 }),
    N('c_gas', 'Gas / LNG supply lost', 'ch', 'pp', { unit: 'pp of traded gas', grp: 'Energy', dec: 1, max: 30 }),
    N('c_ship', 'Seaborne trade disrupted', 'ch', 'pp', { unit: '% of world seaborne trade', grp: 'Trade', dec: 1, max: 40 }),
    N('c_semi', 'Advanced-chip supply lost', 'ch', 'pp', { unit: '% of world leading-edge supply', grp: 'Technology', dec: 0, max: 90 }),
    N('c_trade', 'Tariff / export-control escalation', 'ch', 'pp', { unit: 'pp of average tariff', grp: 'Trade', dec: 1, max: 40 }),
    N('c_sanc', 'Financial-sanctions intensity', 'ch', 'raw', { unit: 'scale 0–10', grp: 'Finance', dec: 1, max: 10 }),
    N('c_food', 'Grain exports disrupted', 'ch', 'pp', { unit: '% of world grain exports', grp: 'Food', dec: 1, max: 40 }),
    N('c_metal', 'Critical-metals supply cut', 'ch', 'pp', { unit: '% of world supply', grp: 'Materials', dec: 1, max: 60 }),
    N('c_cyber', 'Financial-system outage', 'ch', 'raw', { unit: 'scale 0–10', grp: 'Finance', dec: 1, max: 10 }),
    N('c_war', 'Armed-conflict intensity', 'ch', 'raw', { unit: 'scale 0–10', grp: 'Security', dec: 1, max: 10 }),
    N('c_cn', 'China growth shock', 'ch', 'pp', { unit: 'pp of China GDP growth (− = slower)', grp: 'Macro', dec: 1, min: -8, max: 3 }),
    N('c_fear', 'Fear shock', 'ch', 'raw', { unit: 'VIX points at the peak', grp: 'Sentiment', dec: 0, max: 60 }),
    // macro-market factors
    N('oil', 'Brent crude', 'f', 'pct', { grp: 'Commodities', sym: 'BZ=F', vol: 35, cap: [-60, 220] }),
    N('gas', 'European gas (TTF)', 'f', 'pct', { grp: 'Commodities', sym: 'TTF=F', vol: 70, cap: [-70, 400] }),
    N('coal', 'Thermal coal', 'f', 'pct', { grp: 'Commodities', sym: 'MTF=F', vol: 45, cap: [-60, 200] }),
    N('fre', 'Container freight rates', 'f', 'pct', { grp: 'Commodities', vol: 60, cap: [-60, 400] }),
    N('wht', 'Wheat', 'f', 'pct', { grp: 'Commodities', sym: 'ZW=F', vol: 30, cap: [-40, 120] }),
    N('cu', 'Copper', 'f', 'pct', { grp: 'Commodities', sym: 'HG=F', vol: 25, cap: [-45, 80] }),
    N('au', 'Gold', 'f', 'pct', { grp: 'Commodities', sym: 'GC=F', vol: 16, cap: [-20, 60] }),
    N('vix', 'VIX', 'f', 'pts', { grp: 'Rates & risk', sym: '^VIX', cap: [-10, 65] }),
    N('usd', 'US dollar index', 'f', 'pct', { grp: 'FX', sym: 'DX-Y.NYB', vol: 7, cap: [-15, 20] }),
    N('y10', 'US 10-year yield', 'f', 'bp', { grp: 'Rates & risk', sym: '^TNX', vol: 100, cap: [-150, 150] }),
    N('be', '10-year breakeven inflation', 'f', 'bp', { grp: 'Rates & risk', cap: [-80, 120] }),
    N('cs', 'High-yield credit spread', 'f', 'bp', { grp: 'Rates & risk', cap: [-100, 900] }),
    N('fed', 'Fed policy path (12 months)', 'f', 'bp', { grp: 'Rates & risk', cap: [-250, 200] }),
    N('cpi', 'US CPI inflation impulse', 'f', 'pp', { grp: 'Macro', cap: [-3, 6], dec: 2 }),
    N('gdp', 'World GDP growth impulse', 'f', 'pp', { grp: 'Macro', cap: [-8, 2], dec: 2 }),
    // assets
    N('spx', 'S&P 500', 'a', 'pct', { grp: 'US equities', sym: '^GSPC', vol: 16, cap: [-55, 25] }),
    N('ndx', 'Nasdaq 100', 'a', 'pct', { grp: 'US equities', sym: '^NDX', vol: 21, cap: [-60, 30] }),
    N('semis', 'Semiconductors', 'a', 'pct', { grp: 'US equities', sym: 'SOXX', vol: 30, cap: [-70, 40] }),
    N('energy', 'Energy stocks', 'a', 'pct', { grp: 'US equities', sym: 'XLE', vol: 24, cap: [-50, 80] }),
    N('defense', 'Defence stocks', 'a', 'pct', { grp: 'US equities', sym: 'ITA', vol: 20, cap: [-40, 80] }),
    N('airlines', 'Airlines', 'a', 'pct', { grp: 'US equities', sym: 'JETS', vol: 32, cap: [-70, 40] }),
    N('banks', 'US financials', 'a', 'pct', { grp: 'US equities', sym: 'XLF', vol: 20, cap: [-60, 25] }),
    N('stoxx', 'Euro Stoxx 50', 'a', 'pct', { grp: 'World equities', sym: '^STOXX50E', vol: 18, cap: [-50, 25] }),
    N('n225', 'Nikkei 225', 'a', 'pct', { grp: 'World equities', sym: '^N225', vol: 20, cap: [-50, 25] }),
    N('hsi', 'Hang Seng', 'a', 'pct', { grp: 'World equities', sym: '^HSI', vol: 25, cap: [-55, 30] }),
    N('kospi', 'KOSPI', 'a', 'pct', { grp: 'World equities', sym: '^KS11', vol: 22, cap: [-55, 25] }),
    N('twii', 'Taiwan TAIEX', 'a', 'pct', { grp: 'World equities', sym: '^TWII', vol: 22, cap: [-70, 25] }),
    N('em', 'Emerging markets', 'a', 'pct', { grp: 'World equities', sym: 'EEM', vol: 18, cap: [-55, 25] }),
    N('eurusd', 'EUR/USD', 'a', 'pct', { grp: 'FX', sym: 'EURUSD=X', vol: 7, cap: [-20, 20] }),
    N('usdjpy', 'USD/JPY', 'a', 'pct', { grp: 'FX', sym: 'JPY=X', vol: 9, cap: [-25, 20] }),
    N('usdcny', 'USD/CNY', 'a', 'pct', { grp: 'FX', sym: 'CNY=X', vol: 3, cap: [-8, 15] }),
    N('usdkrw', 'USD/KRW', 'a', 'pct', { grp: 'FX', sym: 'KRW=X', vol: 9, cap: [-15, 30] }),
    N('usdmnt', 'USD/MNT', 'a', 'pct', { grp: 'FX', sym: 'MNT=X', vol: 4, cap: [-5, 30] }),
    N('btc', 'Bitcoin', 'a', 'pct', { grp: 'Crypto', sym: 'BTC-USD', vol: 60, cap: [-80, 100] }),
    N('ship', 'Container shipping stocks', 'a', 'pct', { grp: 'US equities', sym: 'ZIM', vol: 55, cap: [-70, 150] }),
  ];
  const IDX = {}; NODES.forEach((n, i) => { IDX[n.id] = i; });
  const node = id => NODES[IDX[id]];

  // ------------------------------------------------------------------ edges: [from, to, elasticity, lag (trading days), confidence 0..1, explanation, flipProbability]
  // elasticity = change in the "to" node (its own unit) per one unit of the "from" node (its own unit)
  const EDGES = [];
  const E = (a, b, w, lag, conf, note, flip = 0) => EDGES.push({ a, b, w, lag, conf, note, flip });
  // channels → factors
  E('c_oil', 'oil', 6.0, 0, 0.55, 'Each 1pp of world crude supply lost lifts Brent about 6% before stock releases and spare capacity answer; short-run demand barely responds.');
  E('c_gas', 'gas', 9.0, 0, 0.5, 'Gas is traded in fewer, less flexible markets than oil: a 1pp loss moves European prices ~9%.');
  E('c_gas', 'coal', 2.0, 5, 0.4, 'Utilities switch from gas to coal when gas spikes.');
  E('c_ship', 'fre', 10, 0, 0.55, 'Rerouting adds weeks and cost: container rates roughly tripled when the Red Sea closed (2023–24).');
  E('c_ship', 'oil', 0.4, 0, 0.35, 'Longer tanker routes raise the delivered price of crude.');
  E('c_ship', 'gdp', -0.035, 20, 0.45, 'Every 1% of seaborne trade disrupted takes ~0.035pp off world growth.');
  E('c_ship', 'cpi', 0.01, 30, 0.5, 'Freight and delays feed goods prices with a lag.');
  E('c_semi', 'gdp', -0.035, 20, 0.4, 'Chips sit inside nearly every manufactured good; shortages halt production lines.');
  E('c_semi', 'semis', -0.55, 0, 0.5, 'Chip-makers and equipment suppliers lose revenue and face asset risk.');
  E('c_semi', 'ndx', -0.18, 0, 0.45, 'Hardware and cloud majors depend on leading-edge chips.');
  E('c_semi', 'twii', -0.5, 0, 0.5, 'Taiwan\'s index is dominated by its foundry sector.');
  E('c_semi', 'cpi', 0.012, 40, 0.3, 'Electronics prices rise when supply is short.');
  E('c_trade', 'gdp', -0.06, 30, 0.5, 'Tariffs cut trade volumes and raise costs; each 1pp of average tariff ≈ −0.06pp growth.');
  E('c_trade', 'cpi', 0.07, 30, 0.55, 'Importers pass a share of tariffs into consumer prices.');
  E('c_trade', 'usd', 0.12, 0, 0.25, 'Dollar usually firms on trade stress, but not always (it fell after the April 2025 tariffs).', 0.2);
  E('c_trade', 'usdcny', 0.3, 0, 0.35, 'Escalation against China tends to weaken the yuan.');
  E('c_trade', 'cu', -0.6, 5, 0.4, 'Industrial metals trade as a growth bet.');
  E('c_sanc', 'usd', 0.12, 5, 0.35, 'Sanctions lean on dollar clearing and push money to dollar assets.');
  E('c_sanc', 'gdp', -0.02, 20, 0.4, 'Sanctions cost the target and its trading partners output.');
  E('c_sanc', 'au', 0.25, 5, 0.4, 'Central banks and investors diversify reserves into gold when assets can be frozen.');
  E('c_sanc', 'cs', 4, 5, 0.4, 'Banks and emerging borrowers face wider spreads.');
  E('c_sanc', 'btc', 1.0, 5, 0.2, 'Capital controls and sanctions evasion lift demand for bearer assets, but forced selling also hits crypto.', 0.35);
  E('c_food', 'wht', 4.0, 0, 0.55, 'Grain is a global price with few large exporters: each 1% of exports lost lifts wheat ~4% (2022: ~25–30% of wheat exports at risk, wheat +50–60%).');
  E('c_metal', 'cu', 0.6, 0, 0.4, 'Rare earths, gallium and germanium are not copper, but industrial metals trade together when supply fears rise.');
  E('c_metal', 'gdp', -0.025, 30, 0.4, 'Shortages of inputs slow industry (batteries, wind, defence, chips).');
  E('c_metal', 'ndx', -0.08, 0, 0.35, 'Technology supply chains lean on rare earths and gallium/germanium.');
  E('c_cyber', 'vix', 1.4, 0, 0.4, 'Loss of trading and payments confidence raises volatility.');
  E('c_cyber', 'banks', -1.5, 0, 0.45, 'Banks carry operational and counterparty risk.');
  E('c_cyber', 'gdp', -0.05, 10, 0.3, 'Days without payments cost activity.');
  E('c_cyber', 'usd', 0.15, 0, 0.4, 'Safe-haven demand for the dollar.');
  E('c_cyber', 'cs', 6, 0, 0.4, 'Funding markets seize up.');
  E('c_war', 'defense', 1.3, 0, 0.5, 'Defence contractors re-rate on higher expected spending and order books.');
  E('c_war', 'au', 0.35, 0, 0.5, 'Gold is the classic war hedge.');
  E('c_war', 'oil', 0.8, 0, 0.4, 'A risk premium for war near producers or routes.');
  E('c_cn', 'gdp', 0.22, 5, 0.5, 'China is ~18% of world output and a larger share of the world\'s incremental growth.');
  E('c_cn', 'cu', 4.0, 0, 0.55, 'China consumes over half the world\'s copper.');
  E('c_cn', 'oil', 1.8, 5, 0.5, 'China is the largest marginal buyer of crude.');
  E('c_cn', 'coal', 4.0, 0, 0.5, 'China burns about half of the world\'s coal.');
  E('c_cn', 'hsi', 3.5, 0, 0.5, 'Hong Kong-listed earnings are tied to the mainland.');
  E('c_cn', 'usdcny', -1.0, 0, 0.4, 'Slower growth weakens the yuan.');
  E('c_cn', 'em', 1.2, 0, 0.5, 'China is the largest weight and key customer in emerging markets.');
  E('c_cn', 'usdmnt', -0.9, 5, 0.4, 'Mongolia sells ~90% of its exports to China; a slowdown weakens the tögrög.');
  E('c_cn', 'n225', 0.6, 0, 0.4, 'Japan\'s exporters sell into China.');
  E('c_cn', 'kospi', 1.0, 0, 0.4, 'Korea\'s largest export market is China.');
  E('c_cn', 'twii', 0.8, 0, 0.4, 'Taiwan\'s supply chains serve China.');
  E('c_cn', 'stoxx', 0.4, 0, 0.4, 'European autos and luxury lean on China.');
  E('c_fear', 'vix', 1.0, 0, 0.9, 'The fear shock is measured directly in VIX points.');
  // factors → factors and assets
  E('oil', 'cpi', 0.025, 30, 0.7, 'Energy is ~7% of the CPI basket and feeds into transport and goods prices.');
  E('oil', 'gdp', -0.012, 45, 0.6, 'Oil is a tax on consumers: +10% costs roughly −0.12pp growth.');
  E('oil', 'be', 0.55, 0, 0.65, 'Breakeven inflation tracks oil closely.');
  E('oil', 'coal', 0.25, 5, 0.5, 'Fuels substitute for one another.');
  E('oil', 'energy', 0.55, 0, 0.8, 'Energy equities have a beta of ~0.5–0.6 to oil.');
  E('oil', 'airlines', -0.32, 0, 0.7, 'Fuel is 20–30% of an airline\'s costs.');
  E('oil', 'usdjpy', 0.05, 5, 0.35, 'Japan imports almost all of its energy: higher oil weakens the yen.');
  E('oil', 'usdkrw', 0.06, 5, 0.35, 'Korea is a large net oil importer.');
  E('oil', 'eurusd', -0.04, 5, 0.4, 'Europe\'s terms of trade deteriorate.');
  E('oil', 'usdmnt', 0.03, 20, 0.25, 'Mongolia imports nearly all of its fuel.');
  E('oil', 'au', 0.08, 5, 0.4, 'Oil spikes lift inflation hedges.');
  E('gas', 'gdp', -0.0025, 45, 0.45, 'Industrial gas users cut output when prices triple.');
  E('gas', 'stoxx', -0.04, 5, 0.45, 'Europe is the gas-import-dependent region.');
  E('gas', 'eurusd', -0.03, 5, 0.45, 'Higher gas bills weaken the euro.');
  E('gas', 'cpi', 0.003, 45, 0.45, 'Some pass-through into US prices through LNG and fertiliser.');
  E('fre', 'cpi', 0.002, 60, 0.5, 'Freight is a small but real part of goods prices.');
  E('fre', 'ship', 0.35, 0, 0.5, 'Container lines earn windfalls when rates spike.');
  E('wht', 'cpi', 0.012, 60, 0.4, 'Food prices pass through to CPI.');
  E('vix', 'spx', -0.5, 0, 0.65, 'Equities fall about half a percent for each VIX point that volatility jumps.');
  E('vix', 'ndx', -0.62, 0, 0.6, 'Growth and tech have higher beta to risk-off.');
  E('vix', 'semis', -0.8, 0, 0.55, 'Semiconductors are the highest-beta large sector.');
  E('vix', 'banks', -0.6, 0, 0.6, 'Banks carry credit and funding risk.');
  E('vix', 'stoxx', -0.5, 0, 0.6, 'European equities sell off with global risk aversion.');
  E('vix', 'n225', -0.5, 0, 0.55, 'Japanese equities sell off with global risk aversion.');
  E('vix', 'hsi', -0.5, 0, 0.55, 'Hong Kong equities sell off with global risk aversion.');
  E('vix', 'em', -0.5, 0, 0.55, 'Emerging-market equities sell off with global risk aversion.');
  E('vix', 'kospi', -0.55, 0, 0.55, 'Foreign investors sell Korean equities in risk-off.');
  E('vix', 'twii', -0.5, 0, 0.55, 'Foreign investors sell Taiwan in risk-off.');
  E('vix', 'airlines', -0.8, 0, 0.55, 'High operating leverage.');
  E('vix', 'btc', -1.2, 0, 0.4, 'Crypto trades as a high-beta risk asset.');
  E('vix', 'energy', -0.3, 0, 0.5, 'Cyclical, but cushioned by the commodity.');
  E('vix', 'defense', -0.2, 0, 0.4, 'Defensive, but still equities.');
  E('vix', 'ship', -0.7, 0, 0.35, 'High-beta shipping equities.');
  E('vix', 'cs', 9, 0, 0.6, 'Credit spreads widen about 9bp for each VIX point.');
  E('vix', 'usd', 0.15, 0, 0.5, 'The dollar is the reserve haven.');
  E('vix', 'au', 0.3, 0, 0.5, 'Gold is a haven.');
  E('vix', 'usdjpy', -0.12, 0, 0.45, 'The yen is a haven: carry trades unwind.');
  E('vix', 'usdkrw', 0.25, 0, 0.5, 'The won weakens in risk-off.');
  E('vix', 'usdcny', 0.04, 0, 0.4, 'Managed, but drifts weaker in stress.');
  E('vix', 'usdmnt', 0.03, 5, 0.3, 'Frontier currencies weaken in stress.');
  E('vix', 'eurusd', -0.05, 0, 0.4, 'The euro weakens against the dollar in stress.');
  E('vix', 'y10', -1.8, 0, 0.5, 'Flight to quality pulls Treasury yields down.');
  E('gdp', 'spx', 4.0, 20, 0.5, 'About 4–5% of earnings per 1pp of growth, partly offset by multiples.');
  E('gdp', 'ndx', 4.5, 20, 0.45, 'Growth and tech earnings carry a high beta to the cycle.');
  E('gdp', 'semis', 6.0, 20, 0.45, 'Cyclical demand for chips.');
  E('gdp', 'banks', 4.5, 20, 0.45, 'Credit losses rise as growth falls.');
  E('gdp', 'stoxx', 4.2, 20, 0.45, 'Europe\'s index is weighted to cyclicals and exporters.');
  E('gdp', 'n225', 4.0, 20, 0.45, 'Japan\'s index is export-heavy and cyclical.');
  E('gdp', 'hsi', 4.5, 20, 0.45, 'Hong Kong-listed earnings are cyclical and China-linked.');
  E('gdp', 'em', 5.0, 20, 0.5, 'Emerging markets are the highest growth beta.');
  E('gdp', 'kospi', 5.0, 20, 0.45, 'Korean earnings follow the global export cycle.');
  E('gdp', 'twii', 4.5, 20, 0.45, 'Taiwanese earnings follow the global electronics cycle.');
  E('gdp', 'airlines', 5.0, 20, 0.45, 'Travel demand follows growth.');
  E('gdp', 'energy', 2.0, 20, 0.45, 'Demand for fuel.');
  E('gdp', 'cu', 3.5, 10, 0.55, 'Copper is the classic growth metal.');
  E('gdp', 'oil', 4.0, 10, 0.5, 'Demand destruction: each −1pp of world growth cuts oil ~4%.');
  E('gdp', 'coal', 3.0, 10, 0.45, 'Power demand.');
  E('gdp', 'usdmnt', -1.0, 10, 0.4, 'Mongolia\'s export revenues follow world industrial demand.');
  E('gdp', 'usdkrw', -0.9, 10, 0.45, 'Export-led currencies weaken when world growth falls.');
  E('gdp', 'usdcny', -0.4, 10, 0.35, 'Managed currency with a growth sensitivity.');
  E('gdp', 'cs', -40, 10, 0.55, 'Spreads price default risk, which rises as growth falls.');
  E('gdp', 'y10', 15, 20, 0.45, 'Weaker growth lowers the real yield.');
  E('gdp', 'fed', 30, 30, 0.4, 'The Fed eases when growth falls.');
  E('gdp', 'btc', 3.0, 10, 0.3, 'Crypto trades as a liquidity- and growth-sensitive asset.');
  E('cpi', 'y10', 22, 20, 0.5, 'Inflation lifts nominal yields.');
  E('cpi', 'fed', 35, 20, 0.5, 'The Fed leans hawkish when inflation rises.');
  E('fed', 'y10', 0.35, 0, 0.5, 'The policy path anchors the 10-year yield.');
  E('fed', 'usd', 0.02, 10, 0.4, 'A tighter Fed supports the dollar.');
  E('be', 'y10', 0.5, 0, 0.5, 'Breakevens are part of the nominal yield.');
  E('y10', 'spx', -0.035, 5, 0.45, 'Valuation effect: +100bp ≈ −3.5%.');
  E('y10', 'ndx', -0.06, 5, 0.45, 'Long-duration equity.');
  E('y10', 'em', -0.04, 5, 0.4, 'Higher US yields tighten global financial conditions.');
  E('y10', 'usd', 0.03, 0, 0.5, 'Higher US yields attract capital.');
  E('y10', 'au', -0.03, 0, 0.4, 'Higher real yields weigh on gold.');
  E('y10', 'usdjpy', 0.04, 0, 0.6, 'The rate differential drives USD/JPY.');
  E('y10', 'eurusd', -0.02, 0, 0.4, 'Higher US yields widen the rate gap in the dollar\'s favour.');
  E('y10', 'btc', -0.08, 0, 0.3, 'Higher yields drain the liquidity crypto depends on.');
  E('cs', 'spx', -0.018, 0, 0.5, 'Wider spreads mean tighter credit and lower valuations.');
  E('cs', 'banks', -0.03, 0, 0.55, 'Banks are the credit transmission channel.');
  E('cs', 'em', -0.02, 0, 0.5, 'Emerging borrowers pay up.');
  E('cs', 'btc', -0.05, 0, 0.3, 'Wider credit spreads signal tighter liquidity.');
  E('usd', 'em', -0.9, 0, 0.6, 'A stronger dollar tightens emerging-market finances.');
  E('usd', 'cu', -0.5, 0, 0.5, 'Commodities are priced in dollars.');
  E('usd', 'oil', -0.4, 1, 0.5, 'Commodities are priced in dollars (one-day lag keeps the dollar–oil loop causal).');
  E('usd', 'au', -0.6, 0, 0.5, 'Gold is priced in dollars.');
  E('usd', 'eurusd', -0.9, 0, 0.85, 'The euro is ~57% of the dollar index.');
  E('usd', 'usdjpy', 0.5, 0, 0.6, 'The yen is ~14% of the index.');
  E('usd', 'usdcny', 0.3, 0, 0.5, 'Managed, but follows the dollar.');
  E('usd', 'usdkrw', 0.6, 0, 0.55, 'The won follows the dollar.');
  E('usd', 'usdmnt', 0.2, 0, 0.45, 'The tögrög is partly managed.');
  E('usd', 'hsi', -0.3, 0, 0.4, 'HKD is pegged to the dollar.');
  E('usd', 'btc', -1.2, 0, 0.3, 'Bitcoin is inversely linked to dollar liquidity.');
  E('usd', 'spx', -0.15, 0, 0.35, 'Translation effect on multinational earnings.');
  E('usdcny', 'hsi', -0.7, 0, 0.35, 'Yuan weakness signals mainland stress.');
  E('usdcny', 'em', -0.3, 0, 0.35, 'The yuan is an emerging-market anchor.');
  E('usdkrw', 'kospi', -0.5, 0, 0.4, 'A weaker won reflects capital outflows.');
  E('usdjpy', 'n225', 0.7, 0, 0.5, 'A weaker yen lifts Japanese exporters.');
  E('cu', 'em', 0.12, 0, 0.4, 'Commodity exporters are a large part of emerging-market indices.');
  E('cu', 'usdmnt', -0.25, 10, 0.45, 'Copper concentrate is a leading Mongolian export.');
  E('coal', 'usdmnt', -0.15, 10, 0.4, 'Coal to China is the largest Mongolian export.');

  // ------------------------------------------------------------------ scenarios
  // ch: shock size at severity 1.0.  onset: days to build · dur: days at full strength · hl: half-life of the fade after it ends (days)
  // p: user-editable 12-month probability assumption (illustrative; used only for the probability-weighted view)
  const SCENARIOS = [
    { id: 'hormuz', name: 'Strait of Hormuz closure', cat: 'Energy', icon: 'energy',
      blurb: 'Mines, missile threats or a blockade cut flows through the strait that carries about a fifth of world oil and a third of seaborne LNG.',
      ch: { c_oil: 12, c_gas: 10, c_ship: 8, c_war: 7, c_sanc: 2, c_fear: 18 }, onset: 7, dur: 45, hl: 40, fearHL: 25, p: 0.03,
      geo: ['Iran', 'Saudi Arabia', 'Oman', 'United Arab Emirates', 'Qatar', 'Iraq', 'Kuwait'], analogs: ['gulf1990', 'abqaiq2019', 'israeliran2025', 'iran2024'] },
    { id: 'taiwan', name: 'Taiwan Strait blockade', cat: 'Technology', icon: 'cyber',
      blurb: 'A blockade or quarantine of Taiwan halts leading-edge chip exports, shuts one of the world\'s busiest lanes and triggers sanctions and export controls.',
      ch: { c_semi: 55, c_ship: 18, c_trade: 12, c_sanc: 7, c_war: 8, c_metal: 15, c_fear: 28, c_cn: -1.5 }, onset: 10, dur: 120, hl: 90, fearHL: 40, p: 0.02,
      geo: ['Taiwan', 'China', 'United States of America', 'Japan'], analogs: ['pelosi2022', 'trade2018', 'tariffs2025'] },
    { id: 'rusnato', name: 'Russia–NATO escalation', cat: 'Security', icon: 'conflict',
      blurb: 'A direct clash on NATO\'s eastern flank: gas and grain flows stop, sanctions widen, cyber attacks on infrastructure follow.',
      ch: { c_gas: 12, c_oil: 4, c_food: 12, c_sanc: 8, c_war: 8, c_cyber: 3, c_metal: 6, c_fear: 20 }, onset: 5, dur: 90, hl: 60, fearHL: 30, p: 0.03,
      direct: { stoxx: -5, eurusd: -2 }, geo: ['Russia', 'Ukraine', 'Poland', 'Germany', 'Belarus'], analogs: ['ukraine2022', 'crimea2014', 'nordstream2022'] },
    { id: 'redsea', name: 'Red Sea / Suez closure', cat: 'Trade', icon: 'shipping',
      blurb: 'Attacks on shipping close the Bab-el-Mandeb: Asia–Europe cargo reroutes around Africa, adding ~10 days and ~30% to voyage cost.',
      ch: { c_ship: 12, c_war: 3, c_fear: 3 }, onset: 10, dur: 180, hl: 90, fearHL: 15, p: 0.15,
      geo: ['Yemen', 'Egypt', 'Saudi Arabia', 'Israel'], analogs: ['redsea2023'] },
    { id: 'ustrade', name: 'US–China trade & tech war', cat: 'Trade', icon: 'sanctions',
      blurb: 'Broad tariffs, export controls and retaliation on rare earths: the supply chain splits into two blocs.',
      ch: { c_trade: 15, c_metal: 20, c_semi: 8, c_sanc: 3, c_fear: 14, c_cn: -0.8 }, onset: 20, dur: 240, hl: 120, fearHL: 25, p: 0.3,
      geo: ['China', 'United States of America', 'Taiwan'], analogs: ['trade2018', 'tariffs2025', 'rareearth2025', 'trump2019'] },
    { id: 'mideast', name: 'Israel–Iran regional war', cat: 'Security', icon: 'conflict',
      blurb: 'Strikes and counter-strikes between Israel and Iran and its proxies, without a sustained closure of the strait.',
      ch: { c_oil: 1.5, c_war: 6, c_ship: 2, c_fear: 7 }, onset: 3, dur: 14, hl: 15, fearHL: 8, p: 0.2,
      geo: ['Israel', 'Iran', 'Lebanon', 'Yemen', 'Syria'], analogs: ['hamas2023', 'iran2024', 'israeliran2025', 'soleimani2020'] },
    { id: 'korea', name: 'Korean peninsula crisis', cat: 'Security', icon: 'conflict',
      blurb: 'A missile or artillery crisis on the peninsula: South Korea\'s memory-chip output and shipping through the region are at risk.',
      ch: { c_semi: 8, c_war: 6, c_ship: 5, c_trade: 2, c_fear: 8 }, direct: { kospi: -8, usdkrw: 4, n225: -3 }, onset: 3, dur: 40, hl: 30, fearHL: 15, p: 0.03,
      geo: ['North Korea', 'South Korea', 'Japan', 'China'], analogs: [] },
    { id: 'cyber', name: 'Systemic cyber attack', cat: 'Technology', icon: 'cyber',
      blurb: 'A state-grade attack disables payments, clearing or exchanges for several days; trust, not capital, is the casualty.',
      ch: { c_cyber: 4, c_fear: 8 }, onset: 1, dur: 5, hl: 10, fearHL: 6, p: 0.05, geo: ['Russia', 'China', 'United States of America'], analogs: [] },
    { id: 'glut', name: 'OPEC+ price war / oil glut', cat: 'Energy', icon: 'energy',
      blurb: 'Producers open the taps to defend market share: supply rises about 4% above demand. Importers gain, producers and energy stocks lose.',
      ch: { c_oil: -4, c_fear: 2 }, onset: 10, dur: 120, hl: 90, fearHL: 10, p: 0.1, geo: ['Saudi Arabia', 'Russia', 'United States of America'], analogs: ['oilwar2020'] },
    { id: 'chinahard', name: 'China hard landing', cat: 'Macro', icon: 'globe',
      blurb: 'The property–credit spiral turns into recession: China\'s growth falls ~3pp, hitting copper, coal, oil and every commodity exporter.',
      ch: { c_cn: -3, c_fear: 12 }, onset: 20, dur: 180, hl: 90, fearHL: 20, p: 0.08, geo: ['China', 'Mongolia', 'Australia'], analogs: ['yuan2015', 'asia1997'] },
    { id: 'ukr22', name: 'Replay: 2022 Ukraine invasion', cat: 'Security', icon: 'conflict',
      blurb: 'Calibration scenario: the shock vector that best matches the 2022 invasion (use it to see how the model compares with what actually happened).',
      ch: { c_gas: 10, c_oil: 4, c_food: 10, c_sanc: 9, c_war: 7, c_metal: 4, c_fear: 8 }, onset: 8, dur: 60, hl: 60, fearHL: 20, p: 0, geo: ['Russia', 'Ukraine'], analogs: ['ukraine2022'] },
    { id: 'nuclear', name: 'Nuclear escalation (tail)', cat: 'Security', icon: 'conflict',
      blurb: 'Tail-risk placeholder: a nuclear-use incident or credible threat. There is no data to calibrate this; treat the output as an order of magnitude only.',
      ch: { c_war: 10, c_fear: 45, c_oil: 3, c_food: 6, c_ship: 5, c_cyber: 2, c_sanc: 6 }, onset: 3, dur: 60, hl: 60, fearHL: 40, p: 0.005, geo: ['Russia', 'United States of America'], analogs: [] },
    { id: 'custom', name: 'Build your own', cat: 'Custom', icon: 'globe',
      blurb: 'Set each shock yourself on the Assumptions tab.', ch: { c_fear: 10 }, onset: 5, dur: 30, hl: 30, fearHL: 15, p: 0, geo: [], analogs: [] },
  ];
  const scenario = id => SCENARIOS.find(s => s.id === id);

  // ------------------------------------------------------------------ graph preparation
  const clampN = (x, a, b) => Math.max(a, Math.min(b, x));
  EDGES.forEach(e => { e.ai = IDX[e.a]; e.bi = IDX[e.b]; if (e.ai == null || e.bi == null) throw new Error('bad edge ' + e.a + '→' + e.b); });
  const INE = NODES.map(() => []); EDGES.forEach((e, k) => { e.k = k; INE[e.bi].push(e); });
  // order for evaluation inside one time step: topological over the lag-0 sub-graph (lagged edges read earlier steps, so loops through lags are fine)
  function topoOrder() {
    const indeg = NODES.map(() => 0), out = NODES.map(() => []);
    EDGES.forEach(e => { if (e.lag === 0) { indeg[e.bi]++; out[e.ai].push(e.bi); } });
    const q = [], order = []; indeg.forEach((d, i) => { if (!d) q.push(i); });
    while (q.length) { const i = q.shift(); order.push(i); out[i].forEach(j => { if (--indeg[j] === 0) q.push(j); }); }
    return order.length === NODES.length ? order : null;
  }
  const ORDER = topoOrder();
  if (!ORDER) throw new Error('lag-0 edges contain a cycle');
  const EVAL = ORDER.filter(i => NODES[i].kind !== 'ch');
  const CH = NODES.map((n, i) => n.kind === 'ch' ? i : -1).filter(i => i >= 0);

  // soft saturation: linear up to 60% of the limit, then a smooth tanh knee towards it
  function soft(x, lo, hi) {
    const lim = x >= 0 ? hi : -lo, k = 0.6 * lim, a = Math.abs(x);
    if (a <= k) return x; const y = k + (lim - k) * Math.tanh((a - k) / (lim - k));
    return x >= 0 ? y : -y;
  }
  const envelope = (t, onset, dur, hl) => t <= 0 ? 0 : t < onset ? t / Math.max(1, onset) : t <= onset + dur ? 1 : Math.pow(0.5, (t - onset - dur) / Math.max(1, hl));
  const spike = (t, hl, ramp = 1) => t < 1 ? 0 : Math.min(1, t / Math.max(1, ramp)) * Math.pow(0.5, Math.max(0, t - ramp) / Math.max(1, hl));
  const params = (sc, o = {}) => ({ sev: o.sev ?? sc.sev ?? 1, onset: o.onset ?? sc.onset ?? 5, dur: o.dur ?? sc.dur ?? 30, hl: o.hl ?? sc.hl ?? 30, fearHL: o.fearHL ?? sc.fearHL ?? 15, T: o.T ?? 252, ch: { ...sc.ch, ...(o.ch || {}) }, direct: { ...(sc.direct || {}), ...(o.direct || {}) } });

  // ------------------------------------------------------------------ one deterministic run
  // mult: optional {w: Float64Array(edge multipliers), ch: {id: multiplier}} for Monte Carlo
  function core(P, mult) {
    const T = P.T, X = NODES.map(() => new Float64Array(T + 1));
    CH.forEach(i => {
      const n = NODES[i], base = (P.ch[n.id] || 0) * P.sev * (mult && mult.ch ? (mult.ch[n.id] ?? 1) : 1);
      if (!base) return;
      for (let t = 1; t <= T; t++) {
        const env = envelope(t, P.onset, P.dur, P.hl);
        X[i][t] = n.id === 'c_fear' ? base * Math.max(0.3 * env, spike(t, P.fearHL, Math.min(P.onset, 5))) : base * env;
      }
    });
    const D = {};
    Object.keys(P.direct).forEach(id => { if (IDX[id] != null && P.direct[id]) D[IDX[id]] = P.direct[id] * P.sev; });
    for (let t = 1; t <= T; t++) {
      const env = envelope(t, P.onset, P.dur, P.hl);
      for (let q = 0; q < EVAL.length; q++) {
        const i = EVAL[q], n = NODES[i], ins = INE[i];
        let s = D[i] ? D[i] * env : 0;
        for (let k = 0; k < ins.length; k++) {
          const e = ins[k], tt = t - e.lag; if (tt < 1) continue;
          s += (mult ? e.w * mult.w[e.k] : e.w) * X[e.ai][tt];
        }
        X[i][t] = n.cap ? soft(s, n.cap[0], n.cap[1]) : s;
      }
    }
    return X;
  }
  function run(sc, o = {}) {
    const P = params(sc, o), X = core(P);
    const out = { P, X, paths: {} }; NODES.forEach((n, i) => { out.paths[n.id] = X[i]; });
    return out;
  }
  const HORIZONS = [1, 5, 21, 63, 126, 252];
  const HLABEL = { 1: '1D', 5: '1W', 21: '1M', 63: '3M', 126: '6M', 252: '12M' };
  // the point of greatest impact over a window, with its day
  function extreme(path, upto) {
    let best = 0, day = 0; const end = Math.min(upto ?? path.length - 1, path.length - 1);
    for (let t = 1; t <= end; t++) if (Math.abs(path[t]) > Math.abs(best)) { best = path[t]; day = t; }
    return { v: best, day };
  }

  // ------------------------------------------------------------------ Monte Carlo
  function rngFactory(seed) {
    let a = seed >>> 0;
    const rand = () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    let spare = null;
    const gauss = () => { if (spare !== null) { const s = spare; spare = null; return s; } let u = 0; while (u === 0) u = rand(); const v = rand(), r = Math.sqrt(-2 * Math.log(u)); spare = r * Math.sin(2 * Math.PI * v); return r * Math.cos(2 * Math.PI * v); };
    return { rand, gauss };
  }
  function pct(sorted, q) { const n = sorted.length; if (!n) return NaN; const pos = (n - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos); return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo); }
  // opts: runs, seed, fan (array of node ids to keep full percentile paths for), noise (add normal market noise), edgeSigma (scale of edge uncertainty), over: parameter overrides
  function monteCarlo(sc, opts = {}) {
    const runs = opts.runs || 600, rg = rngFactory(opts.seed ?? 12345), P0 = params(sc, opts.over || {}), T = P0.T;
    const fan = (opts.fan || []).map(id => IDX[id]), noise = opts.noise !== false, esig = opts.edgeSigma ?? 1;
    const vals = NODES.map(() => HORIZONS.map(() => new Float64Array(runs)));
    const peaks = NODES.map(() => new Float64Array(runs));
    const fanBuf = fan.map(() => new Float32Array(runs * (T + 1)));
    const vi = IDX.vix;
    for (let r = 0; r < runs; r++) {
      const P = { ...P0, sev: P0.sev * Math.exp(0.25 * rg.gauss() - 0.03), onset: Math.max(1, P0.onset * Math.exp(0.3 * rg.gauss())), dur: Math.max(1, P0.dur * Math.exp(0.35 * rg.gauss())), hl: Math.max(1, P0.hl * Math.exp(0.3 * rg.gauss())), fearHL: Math.max(1, P0.fearHL * Math.exp(0.3 * rg.gauss())) };
      const w = new Float64Array(EDGES.length), chm = {};
      EDGES.forEach((e, k) => { const sg = esig * (0.12 + 0.75 * (1 - e.conf)); let m = Math.exp(sg * rg.gauss() - 0.5 * sg * sg); if (e.flip && rg.rand() < e.flip) m = -m; w[k] = m; });
      CH.forEach(i => { chm[NODES[i].id] = Math.exp(0.2 * rg.gauss()); });
      const X = core(P, { w, ch: chm });
      const vixPath = X[vi];
      // normal market noise: variance accumulates day by day and is larger when the scenario has pushed VIX up
      const S = new Float64Array(T + 1); for (let t = 1; t <= T; t++) { const m = 1 + 0.5 * Math.max(0, vixPath[t]) / 10; S[t] = S[t - 1] + m * m / 252; }
      NODES.forEach((n, i) => {
        const x = X[i], vol = n.vol && noise ? n.vol : 0, fi = fan.indexOf(i); let pk = 0;
        for (let t = 1; t <= T; t++) if (Math.abs(x[t]) > Math.abs(pk)) pk = x[t];
        peaks[i][r] = pk;
        HORIZONS.forEach((h, hi) => { vals[i][hi][r] = x[h] + (vol ? vol * Math.sqrt(S[h]) * rg.gauss() : 0); });
        if (fi >= 0) { let walk = 0; for (let t = 0; t <= T; t++) { if (t > 0 && vol) walk += vol / Math.sqrt(252) * (1 + 0.5 * Math.max(0, vixPath[t]) / 10) * rg.gauss(); fanBuf[fi][r * (T + 1) + t] = x[t] + walk; } }
      });
    }
    const stat = a => { const s = Float64Array.from(a).sort(); let m = 0; for (let i = 0; i < s.length; i++) m += s[i]; return { mean: m / s.length, p5: pct(s, .05), p25: pct(s, .25), p50: pct(s, .5), p75: pct(s, .75), p95: pct(s, .95) }; };
    const nodes = {};
    NODES.forEach((n, i) => { nodes[n.id] = { h: {}, peak: stat(peaks[i]) }; HORIZONS.forEach((h, hi) => { nodes[n.id].h[h] = stat(vals[i][hi]); }); });
    const fanOut = {};
    fan.forEach((i, fi) => {
      const o = { p5: [], p25: [], p50: [], p75: [], p95: [] }, col = new Float64Array(runs);
      for (let t = 0; t <= T; t++) { for (let r = 0; r < runs; r++) col[r] = fanBuf[fi][r * (T + 1) + t]; const s = col.slice().sort(); o.p5.push(pct(s, .05)); o.p25.push(pct(s, .25)); o.p50.push(pct(s, .5)); o.p75.push(pct(s, .75)); o.p95.push(pct(s, .95)); }
      fanOut[NODES[i].id] = o;
    });
    // probability that a node ends below / above a level at a horizon (e.g. S&P 500 down more than 10% after 3 months)
    const prob = (id, h, thr, below = true) => { const a = vals[IDX[id]][HORIZONS.indexOf(h)]; let c = 0; for (let r = 0; r < runs; r++) if (below ? a[r] <= thr : a[r] >= thr) c++; return c / runs; };
    return { runs, nodes, fan: fanOut, prob, det: run(sc, opts.over || {}), T };
  }

  // ------------------------------------------------------------------ sensitivity (tornado): what moves the answer most
  function tornado(sc, target, h, o = {}) {
    const ti = IDX[target], base = run(sc, o).X[ti][h], rows = [];
    const at = (over, mutate) => { const saved = []; if (mutate) mutate(saved); const v = run(sc, over).X[ti][h]; saved.forEach(f => f()); return v; };
    const P = params(sc, o);
    const add = (label, kind, lo, hi, note) => rows.push({ label, kind, lo, hi, swing: Math.abs(hi - lo), note });
    add('Severity ±30%', 'scenario', at({ ...o, sev: P.sev * 0.7 }), at({ ...o, sev: P.sev * 1.3 }), 'How big the shock is');
    add('Duration ±50%', 'scenario', at({ ...o, dur: P.dur * 0.5 }), at({ ...o, dur: P.dur * 1.5 }), 'How long it lasts at full strength');
    add('Fade half-life ±50%', 'scenario', at({ ...o, hl: P.hl * 0.5 }), at({ ...o, hl: P.hl * 1.5 }), 'How fast it fades after it ends');
    add('Build-up time ±50%', 'scenario', at({ ...o, onset: Math.max(1, P.onset * 0.5) }), at({ ...o, onset: P.onset * 1.5 }), 'How fast it escalates');
    CH.forEach(i => { const id = NODES[i].id, v = P.ch[id]; if (!v) return; add(NODES[i].label + ' ±50%', 'channel', at({ ...o, ch: { ...o.ch, [id]: v * 0.5 } }), at({ ...o, ch: { ...o.ch, [id]: v * 1.5 } }), NODES[i].unit); });
    EDGES.forEach(e => {
      const w0 = e.w; let lo, hi;
      e.w = w0 * 0.7; lo = run(sc, o).X[ti][h]; e.w = w0 * 1.3; hi = run(sc, o).X[ti][h]; e.w = w0;
      if (Math.abs(hi - lo) > 1e-9) add(`${node(e.a).label} → ${node(e.b).label} ±30%`, 'edge', lo, hi, e.note);
    });
    rows.sort((a, b) => b.swing - a.swing);
    return { base, rows };
  }

  // ------------------------------------------------------------------ first-order path attribution: which causal chains carry the impact to a target
  function topPaths(sc, target, o = {}, maxDepth = 6, topK = 8) {
    const P = params(sc, o), ti = IDX[target], res = [];
    const out = NODES.map(() => []); EDGES.forEach(e => { if (e.ai !== e.bi) out[e.ai].push(e); });
    CH.forEach(ci => {
      const mag = (P.ch[NODES[ci].id] || 0) * P.sev; if (!mag) return;
      const stack = [{ i: ci, prod: mag, path: [ci], edges: [] }];
      while (stack.length) {
        const s = stack.pop();
        if (s.i === ti && s.edges.length) { res.push({ nodes: s.path.map(i => NODES[i].id), edges: s.edges, value: s.prod, src: NODES[ci].id }); continue; }
        if (s.edges.length >= maxDepth) continue;
        out[s.i].forEach(e => { if (!s.path.includes(e.bi) && NODES[e.bi].kind !== 'ch') stack.push({ i: e.bi, prod: s.prod * e.w, path: [...s.path, e.bi], edges: [...s.edges, e] }); });
      }
    });
    res.sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
    const linear = res.reduce((s, p) => s + p.value, 0);
    return { paths: res.slice(0, topK), linear, count: res.length };
  }

  // ------------------------------------------------------------------ response surface: impact as a function of severity and duration
  function surface(sc, target, h, o = {}, n = 13, metric = 'at') {
    const P = params(sc, o), sevs = [], durs = [], z = [];
    for (let i = 0; i < n; i++) sevs.push(0.2 + i * (2.2 / (n - 1)));
    for (let j = 0; j < n; j++) durs.push(Math.max(1, Math.round(5 + j * ((300 - 5) / (n - 1)))));
    const ti = IDX[target];
    for (let i = 0; i < n; i++) { const row = []; for (let j = 0; j < n; j++) { const x = run(sc, { ...o, sev: sevs[i], dur: durs[j], T: Math.max(h, 63) }).X[ti]; row.push(metric === 'peak' ? extreme(x, h).v : x[h]); } z.push(row); }
    return { sevs, durs, z, current: { sev: P.sev, dur: P.dur } };
  }

  // ------------------------------------------------------------------ run every scenario (matrix view, probability-weighted view)
  function matrix(h, probs) {
    return SCENARIOS.filter(s => s.id !== 'custom').map(s => { const r = run(s, { T: Math.max(h, 63) }); return { id: s.id, name: s.name, p: probs && probs[s.id] != null ? probs[s.id] : s.p, vals: Object.fromEntries(NODES.map((n, i) => [n.id, r.X[i][h]])), peak: Object.fromEntries(NODES.map((n, i) => [n.id, extreme(r.X[i], h).v])) }; });
  }
  // narrative size classes
  function describe(id, v) {
    const n = node(id), a = Math.abs(v);
    if (n.u === 'pct') return a < 1 ? 'negligible' : a < 3 ? 'small' : a < 8 ? 'moderate' : a < 20 ? 'large' : 'severe';
    return '';
  }
  const fmtV = (id, v, d) => {
    const n = node(id); if (v == null || !isFinite(v)) return '—'; const dd = d ?? n.dec ?? 1, s = (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(dd);
    return n.u === 'pct' ? s + '%' : n.u === 'bp' ? s + 'bp' : n.u === 'pp' ? s + 'pp' : n.u === 'pts' ? s + ' pts' : s;
  };

  // ------------------------------------------------------------------ calibration: how do the model's priors compare with weekly data?
  const CHECKS = [['oil', 'energy'], ['oil', 'airlines'], ['oil', 'au'], ['vix', 'spx'], ['vix', 'ndx'], ['vix', 'banks'], ['vix', 'em'], ['vix', 'au'], ['vix', 'usd'], ['usd', 'em'], ['usd', 'au'], ['usd', 'oil'], ['usd', 'cu'], ['y10', 'spx'], ['y10', 'usdjpy'], ['y10', 'au'], ['usdjpy', 'n225'], ['usdcny', 'hsi'], ['usdkrw', 'kospi'], ['cu', 'em']];
  // series: {id: [[t, value], ...]} weekly closes (level for vix, yields in %, price for others); returns [{from,to,prior,beta,r2,n,se}]
  function calibrate(series) {
    const prep = {};
    Object.keys(series).forEach(id => {
      const s = series[id], n = node(id); if (!n || !s || s.length < 30) return; const m = new Map();
      for (let i = 1; i < s.length; i++) { const a = s[i - 1][1], b = s[i][1]; if (!isFinite(a) || !isFinite(b) || a === 0) continue; m.set(s[i][0], n.u === 'pct' ? (b / a - 1) * 100 : n.u === 'bp' ? (b - a) * 100 : b - a); }
      prep[id] = m;
    });
    return CHECKS.map(([a, b]) => {
      const A = prep[a], B = prep[b]; const edge = EDGES.find(e => e.a === a && e.b === b);
      if (!A || !B) return { from: a, to: b, prior: edge ? edge.w : null, beta: null, n: 0 };
      const xs = [], ys = []; A.forEach((v, t) => { if (B.has(t)) { xs.push(v); ys.push(B.get(t)); } });
      const n = xs.length; if (n < 30) return { from: a, to: b, prior: edge ? edge.w : null, beta: null, n };
      const mx = xs.reduce((s, x) => s + x, 0) / n, my = ys.reduce((s, x) => s + x, 0) / n; let sxy = 0, sxx = 0, syy = 0;
      for (let i = 0; i < n; i++) { sxy += (xs[i] - mx) * (ys[i] - my); sxx += (xs[i] - mx) ** 2; syy += (ys[i] - my) ** 2; }
      const beta = sxy / sxx, r2 = syy ? (sxy * sxy) / (sxx * syy) : 0, se = Math.sqrt(Math.max(0, (syy - beta * sxy) / Math.max(1, n - 2)) / sxx);
      return { from: a, to: b, prior: edge ? edge.w : null, beta, r2, n, se };
    });
  }
  // ridge regression: betas of one return series on several factor series (for the portfolio stress test)
  function ridge(y, Xs, lambda = 0.05) {
    const k = Xs.length, n = y.length; if (n < k + 8) return null;
    const mean = a => a.reduce((s, x) => s + x, 0) / a.length, mx = Xs.map(mean), my = mean(y);
    const A = Array.from({ length: k }, () => new Array(k).fill(0)), b = new Array(k).fill(0);
    for (let i = 0; i < k; i++) { for (let j = i; j < k; j++) { let s = 0; for (let t = 0; t < n; t++) s += (Xs[i][t] - mx[i]) * (Xs[j][t] - mx[j]); A[i][j] = A[j][i] = s / n; } let s = 0; for (let t = 0; t < n; t++) s += (Xs[i][t] - mx[i]) * (y[t] - my); b[i] = s / n; }
    for (let i = 0; i < k; i++) A[i][i] *= 1 + lambda;
    // Gaussian elimination
    const M = A.map((r, i) => [...r, b[i]]);
    for (let c = 0; c < k; c++) { let p = c; for (let r = c + 1; r < k; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r; [M[c], M[p]] = [M[p], M[c]]; if (Math.abs(M[c][c]) < 1e-12) return null; for (let r = c + 1; r < k; r++) { const f = M[r][c] / M[c][c]; for (let q = c; q <= k; q++) M[r][q] -= f * M[c][q]; } }
    const beta = new Array(k).fill(0); for (let r = k - 1; r >= 0; r--) { let s = M[r][k]; for (let q = r + 1; q < k; q++) s -= M[r][q] * beta[q]; beta[r] = s / M[r][r]; }
    let ssr = 0, sst = 0; for (let t = 0; t < n; t++) { let f = my; for (let i = 0; i < k; i++) f += beta[i] * (Xs[i][t] - mx[i]); ssr += (y[t] - f) ** 2; sst += (y[t] - my) ** 2; }
    return { beta, r2: sst ? 1 - ssr / sst : 0, n };
  }
  // factors used for the portfolio stress test, and the scenario nodes that supply their shock
  const STRESS_FACTORS = [['spx', 'S&P 500'], ['oil', 'Brent'], ['usd', 'US dollar'], ['y10', '10-yr yield'], ['au', 'Gold']];

  // ------------------------------------------------------------------ which model node stands for a tradable symbol
  // Direct matches first (a node's own Yahoo symbol), then common ETFs and futures, then the asset class and, for stocks,
  // the sector and industry text (from the profile) or the exchange suffix. Returns { id, how } or null.
  const NODE_ALIAS = { SPY: 'spx', VOO: 'spx', IVV: 'spx', 'ES=F': 'spx', '^SPX': 'spx', QQQ: 'ndx', 'NQ=F': 'ndx', SMH: 'semis', 'CL=F': 'oil', USO: 'oil', BNO: 'oil', GLD: 'au', IAU: 'au', 'SI=F': 'au',
    EWJ: 'n225', FXI: 'hsi', MCHI: 'hsi', EWT: 'twii', TSM: 'twii', EWY: 'kospi', VGK: 'stoxx', FEZ: 'stoxx', XOP: 'energy', XLE: 'energy', KRE: 'banks', KBE: 'banks', XLF: 'banks', ITA: 'defense', JETS: 'airlines', 'NG=F': 'gas', 'ZW=F': 'wht', COPX: 'cu', 'HG=F': 'cu', EEM: 'em' };
  function nodeFor(sym, cls, sectorText = '') {
    const direct = NODES.find(n => n.sym === sym); if (direct) return { id: direct.id, how: 'the model tracks this symbol directly' };
    if (NODE_ALIAS[sym] && IDX[NODE_ALIAS[sym]] != null) return { id: NODE_ALIAS[sym], how: 'a fund or future that follows this market' };
    if (cls === 'CRYPTO' && IDX.btc != null) return { id: 'btc', how: 'crypto is modelled through Bitcoin' };
    if (cls === 'EQ' || cls === 'ETF') {
      const sec = sectorText || '', pick = (id, how) => IDX[id] != null ? { id, how } : null;
      const bySec = /semiconductor/i.test(sec) ? pick('semis', 'semiconductor company') : /aerospace|defen[cs]e/i.test(sec) ? pick('defense', 'aerospace and defence company') : /airline/i.test(sec) ? pick('airlines', 'airline')
        : /marine shipping|shipping/i.test(sec) ? pick('ship', 'shipping company') : /energy|oil|gas/i.test(sec) ? pick('energy', 'energy company') : /financial|bank|insurance/i.test(sec) ? pick('banks', 'financial company')
        : /technology|communication/i.test(sec) ? pick('ndx', 'technology company: modelled through the Nasdaq 100') : null;
      if (bySec) return bySec;
      const sfx = [[/\.T$/, 'n225', 'Tokyo listing'], [/\.HK$/, 'hsi', 'Hong Kong listing'], [/\.KS$/, 'kospi', 'Seoul listing'], [/\.TW$/, 'twii', 'Taiwan listing'], [/\.(DE|PA|AS|MI|MC)$/, 'stoxx', 'euro-area listing']].find(([re, id]) => re.test(sym) && IDX[id] != null);
      if (sfx) return { id: sfx[1], how: sfx[2] };
      return { id: 'spx', how: 'no closer match: modelled as the broad US market' };
    }
    return null;
  }

  const api = { NODES, EDGES, nodeFor, NODE_ALIAS, SCENARIOS, IDX, node, scenario, params, run, monteCarlo, tornado, topPaths, surface, matrix, extreme, describe, fmtV, calibrate, CHECKS, ridge, STRESS_FACTORS, HORIZONS, HLABEL, envelope, soft };
  return api;
})();
if (typeof module !== 'undefined' && module.exports) module.exports = CAUSAL;
