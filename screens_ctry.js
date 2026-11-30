/* ============================================================================
   Agula Terminal — CTRY: country macro profile
   World Bank indicators (GDP, inflation, unemployment, debt, reserves, trade, commodity exposure, …),
   trends, cross-country comparison and a rule-of-thumb "shock exposure" radar that links to the scenario simulator.
   Source: World Bank, World Development Indicators (annual; the latest year is often one to two years old).
   ========================================================================== */
'use strict';

(() => {
  const { panel, kv, $, $$ } = APP;
  const esc = U.esc, isN = U.isNum;
  const COUNTRIES = [['USA', 'United States'], ['CHN', 'China'], ['JPN', 'Japan'], ['DEU', 'Germany'], ['GBR', 'United Kingdom'], ['FRA', 'France'], ['ITA', 'Italy'], ['CAN', 'Canada'], ['KOR', 'South Korea'], ['AUS', 'Australia'], ['IND', 'India'], ['BRA', 'Brazil'], ['MEX', 'Mexico'], ['RUS', 'Russia'], ['TUR', 'Türkiye'], ['SAU', 'Saudi Arabia'], ['ARE', 'United Arab Emirates'], ['ISR', 'Israel'], ['IRN', 'Iran'], ['IRQ', 'Iraq'], ['EGY', 'Egypt'], ['ZAF', 'South Africa'], ['NGA', 'Nigeria'], ['IDN', 'Indonesia'], ['THA', 'Thailand'], ['VNM', 'Vietnam'], ['MYS', 'Malaysia'], ['SGP', 'Singapore'], ['PHL', 'Philippines'], ['PAK', 'Pakistan'], ['BGD', 'Bangladesh'], ['KAZ', 'Kazakhstan'], ['UZB', 'Uzbekistan'], ['MNG', 'Mongolia'], ['UKR', 'Ukraine'], ['POL', 'Poland'], ['NLD', 'Netherlands'], ['ESP', 'Spain'], ['CHE', 'Switzerland'], ['SWE', 'Sweden'], ['NOR', 'Norway'], ['ARG', 'Argentina'], ['CHL', 'Chile'], ['COL', 'Colombia'], ['PER', 'Peru'], ['QAT', 'Qatar'], ['KWT', 'Kuwait'], ['OMN', 'Oman'], ['TWN', 'Taiwan'], ['HKG', 'Hong Kong'], ['LKA', 'Sri Lanka'], ['ETH', 'Ethiopia'], ['KEN', 'Kenya'], ['MAR', 'Morocco'], ['DZA', 'Algeria'], ['VEN', 'Venezuela'], ['GRC', 'Greece'], ['NZL', 'New Zealand'], ['IRL', 'Ireland']].sort((a, b) => a[1].localeCompare(b[1]));
  const NAME = Object.fromEntries(COUNTRIES);
  const S = { code: U.store.get('ctry', 'MNG'), data: null, ind: 'NY.GDP.MKTP.KD.ZG', cmp: [], cmpData: {} };
  const FMT = { usd: v => '$' + U.fmtBig(v, 2).replace(/^\$/, ''), pct: v => U.fmt(v, 1) + '%', num: v => U.fmtBig(v, 2) };
  const latest = (d, id) => { const s = d.indicators[id]; if (!s || !s.series.length) return null; const [y, v] = U.last(s.series); return { y, v }; };
  const back = (d, id, n) => { const s = d.indicators[id]; if (!s || s.series.length <= n) return null; const [y, v] = s.series[s.series.length - 1 - n]; return { y, v }; };
  const spark = (series, w = 70, h = 16) => { const a = series.slice(-15).map(x => x[1]); if (a.length < 3) return ''; const lo = Math.min(...a), hi = Math.max(...a), pts = a.map((v, i) => `${(i / (a.length - 1) * w).toFixed(1)},${(h - 2 - (v - lo) / (hi - lo || 1) * (h - 4)).toFixed(1)}`).join(' '); return `<svg class="sprk" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true"><polyline fill="none" stroke="var(--accent)" stroke-width="1.3" points="${pts}"/></svg>`; };
  const fmtInd = (d, id, v) => v == null ? '—' : FMT[d.indicators[id].unit](v);

  // rule-of-thumb exposure scores, 0 (resilient) to 100 (exposed); transparent on purpose
  function exposure(d) {
    const v = id => { const l = latest(d, id); return l ? l.v : null; }, c = x => U.clamp(x, 0, 1);
    const gdp = v('NY.GDP.MKTP.CD'), res = v('FI.RES.TOTL.CD');
    const rows = [
      ['Energy import dependence', v('EG.IMP.CONS.ZS') == null ? null : c(v('EG.IMP.CONS.ZS') / 90), 'Net energy imports as a share of energy use: an oil or gas price rise is a direct cost.'],
      ['Fuel import bill', v('TM.VAL.FUEL.ZS.UN') == null ? null : c(v('TM.VAL.FUEL.ZS.UN') / 30), 'Fuel as a share of goods imports.'],
      ['Trade openness', v('NE.TRD.GNFS.ZS') == null ? null : c(v('NE.TRD.GNFS.ZS') / 150), 'Exports plus imports as a share of GDP: how much a shipping or trade shock reaches the economy.'],
      ['Commodity dependence', ['TX.VAL.FUEL.ZS.UN', 'TX.VAL.MMTL.ZS.UN', 'TX.VAL.FOOD.ZS.UN'].some(i => v(i) != null) ? c(Math.max(...['TX.VAL.FUEL.ZS.UN', 'TX.VAL.MMTL.ZS.UN', 'TX.VAL.FOOD.ZS.UN'].map(i => v(i) || 0)) / 75) : null, 'Largest single commodity group in goods exports: a commodity price fall hits revenue and the currency. (Exporters gain from a rise.)'],
      ['Public debt', v('GC.DOD.TOTL.GD.ZS') == null ? null : c(v('GC.DOD.TOTL.GD.ZS') / 120), 'Central-government debt as a share of GDP.'],
      ['External funding gap', v('BN.CAB.XOKA.GD.ZS') == null ? null : c(-v('BN.CAB.XOKA.GD.ZS') / 8), 'Current-account deficit as a share of GDP (a surplus scores zero).'],
      ['Thin reserves', res != null && gdp ? 1 - c(res / gdp / 0.25) : null, 'Foreign reserves relative to GDP: a buffer against a sudden stop in capital inflows.'],
      ['Inflation', v('FP.CPI.TOTL.ZG') == null ? null : c(v('FP.CPI.TOTL.ZG') / 15), 'Consumer price inflation: little room to absorb a price shock.'],
    ];
    return rows;
  }

  async function fetchCountry(code) { return HUB.country(code); }
  async function draw(root) {
    const top = $('#ctTop'); top.innerHTML = '<div class="empty"><span class="spin"></span> Loading World Bank data…</div>';
    let d; try { d = await fetchCountry(S.code); } catch (e) { top.innerHTML = `<div class="empty err">${esc(e.message)}</div>`; return; }
    if (APP.state.screen !== 'CTRY') return; S.data = d;
    const groups = {}; Object.entries(d.indicators).forEach(([id, x]) => { (groups[x.group] = groups[x.group] || []).push(id); });
    const ord = ['Output', 'Prices & labour', 'Public finance', 'External', 'Trade & commodities'];
    const ex = exposure(d), exs = ex.filter(r => r[1] != null), exAvg = exs.length ? exs.reduce((s, r) => s + r[1], 0) / exs.length : null;
    if (!d.indicators[S.ind]) S.ind = Object.keys(d.indicators)[0];
    const g = latest(d, 'NY.GDP.MKTP.KD.ZG'), inf = latest(d, 'FP.CPI.TOTL.ZG'), gd = latest(d, 'NY.GDP.MKTP.CD'), pc = latest(d, 'NY.GDP.PCAP.CD'), dbt = latest(d, 'GC.DOD.TOTL.GD.ZS'), res = latest(d, 'FI.RES.TOTL.CD');
    top.innerHTML = `<div class="row fatool"><label class="muted small" for="ctSel">Country</label><select id="ctSel">${COUNTRIES.map(([c, n]) => `<option value="${c}" ${c === S.code ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>
      <input class="txt" id="ctCode" placeholder="or ISO code (MNG)" style="max-width:150px" aria-label="ISO country code"><span class="muted small">${esc(d.source)}${d.failed ? ` · ${d.failed} indicator(s) did not load` : ''}</span><span style="flex:1"></span><button class="btn ghost sm" id="ctGeo">Geopolitical map →</button><button class="btn ghost sm" id="ctSim">Shock simulator →</button></div>
      <div class="grid g3 ctkpi">${[['GDP', gd, 'NY.GDP.MKTP.CD'], ['GDP per person', pc, 'NY.GDP.PCAP.CD'], ['GDP growth', g, 'NY.GDP.MKTP.KD.ZG'], ['Inflation', inf, 'FP.CPI.TOTL.ZG'], ['Public debt / GDP', dbt, 'GC.DOD.TOTL.GD.ZS'], ['Reserves', res, 'FI.RES.TOTL.CD']].map(([l, x, id]) => `<div class="pnl"><div class="pb ctk"><span class="muted small">${l}${x ? ' · ' + x.y : ''}</span><b class="mono ${id === 'NY.GDP.MKTP.KD.ZG' && x ? U.cls(x.v) : ''}">${x ? fmtInd(d, id, x.v) : '—'}</b></div></div>`).join('')}</div>
      <div class="grid g2">
        ${panel(`${esc(d.name)}: indicators`, `<div class="tblwrap short tall"><table class="tbl ctab"><thead><tr><th>Indicator</th><th class="r">Latest</th><th class="r">Year</th><th class="r" title="Change versus five years earlier">vs 5 yr ago</th><th>15-yr</th></tr></thead><tbody>
          ${ord.filter(o => groups[o]).map(o => `<tr class="sep"><td colspan="5"><span class="subh" style="margin:6px 0 0">${o}</span></td></tr>${groups[o].map(id => { const x = d.indicators[id], l = latest(d, id), b = back(d, id, 5); const dl = l && b ? l.v - b.v : null;
            return `<tr class="clk ${id === S.ind ? 'self' : ''}" data-i="${id}"><td>${esc(x.label)}</td><td class="r">${fmtInd(d, id, l && l.v)}</td><td class="r muted">${l ? l.y : ''}</td><td class="r ${x.unit === 'pct' ? U.cls(dl) : ''}">${dl == null ? '—' : x.unit === 'pct' ? (dl > 0 ? '+' : '') + U.fmt(dl, 1) + ' pp' : U.fmtPct(b.v ? l.v / b.v - 1 : null, 0)}</td><td>${spark(x.series)}</td></tr>`; }).join('')}`).join('')}</tbody></table></div>`)}
        ${panel('Trend and comparison', `<div class="row"><select id="ctInd" aria-label="Indicator">${ord.filter(o => groups[o]).map(o => `<optgroup label="${o}">${groups[o].map(id => `<option value="${id}" ${id === S.ind ? 'selected' : ''}>${esc(d.indicators[id].label)}</option>`).join('')}</optgroup>`).join('')}</select><input class="txt" id="ctCmp" placeholder="Compare: CHN, RUS, KAZ" style="max-width:190px" aria-label="Countries to compare" value="${esc(S.cmp.join(', '))}"><button class="btn sm" id="ctCmpBtn">Compare</button></div><div class="cv tall"><canvas id="ctCv"></canvas></div><p class="hint" id="ctCmpTxt"></p>`, { id: 'ctTrendP' })}
      </div>
      <div class="grid g2">
        ${panel('Shock exposure (rule of thumb)', `<div class="cv tall"><canvas id="ctRadar"></canvas></div><div class="interp small"><p>Overall score <b class="${exAvg == null ? '' : exAvg > 0.55 ? 'down' : exAvg > 0.35 ? 'key' : 'up'}">${exAvg == null ? '—' : Math.round(exAvg * 100) + ' / 100'}</b> from ${exs.length} of ${ex.length} measures (0 = resilient, 100 = exposed). Higher means oil, trade, funding or inflation shocks are more likely to hurt.</p><p class="hint">These scores are simple transparent scalings of the indicators (see the list). They are not a credit rating or a forecast, and they ignore policy buffers, politics and military risk.</p></div>`)}
        ${panel('How each score is built', `<div class="tblwrap"><table class="tbl"><tbody>${ex.map(r => `<tr title="${esc(r[2])}"><td>${esc(r[0])}</td><td class="r">${r[1] == null ? '—' : Math.round(r[1] * 100)}</td><td class="muted small wrap">${esc(r[2])}</td></tr>`).join('')}</tbody></table></div>`)}
      </div>`;
    VIZ.radar($('#ctRadar'), { axes: exs.map(r => ({ label: r[0] })), series: [{ name: d.name, color: CK.colors().key, values: exs.map(r => r[1]) }], fmt: v => Math.round(v * 100) + '/100' });
    drawTrend();
    $('#ctSel').addEventListener('change', e => { S.code = e.target.value; U.store.set('ctry', S.code); draw(root); });
    $('#ctCode').addEventListener('keydown', e => { if (e.key === 'Enter' && /^[A-Za-z]{2,3}$/.test(e.target.value.trim())) { S.code = e.target.value.trim().toUpperCase(); U.store.set('ctry', S.code); draw(root); } });
    $('#ctInd').addEventListener('change', e => { S.ind = e.target.value; $$('.ctab tr[data-i]').forEach(r => r.classList.toggle('self', r.dataset.i === S.ind)); drawTrend(); });
    $$('.ctab tr[data-i]').forEach(tr => tr.addEventListener('click', () => { S.ind = tr.dataset.i; $('#ctInd').value = S.ind; $$('.ctab tr[data-i]').forEach(r => r.classList.toggle('self', r === tr)); drawTrend(); }));
    $('#ctCmpBtn').addEventListener('click', async () => {
      const list = $('#ctCmp').value.toUpperCase().split(/[\s,;]+/).filter(x => /^[A-Z]{2,3}$/.test(x) && x !== S.code).slice(0, 4); S.cmp = list; $('#ctCmpTxt').innerHTML = '<span class="spin"></span> Loading…';
      await Promise.all(list.map(async c => { if (!S.cmpData[c]) { try { S.cmpData[c] = await fetchCountry(c); } catch (e) { S.cmpData[c] = { err: e.message }; } } }));
      drawTrend();
    });
    $('#ctGeo').addEventListener('click', () => APP.open('GEO'));
    $('#ctSim').addEventListener('click', () => APP.open('GSIM'));
  }
  function drawTrend() {
    const d = S.data, el = $('#ctCv'); if (!d || !el) return; const x = d.indicators[S.ind]; if (!x) return;
    const col = CK.colors(), mk = (name, series, color, w) => ({ name, data: series.map(([y, v]) => [Date.UTC(y, 6, 1), v]), color, width: w, points: series.length < 40 });
    const lines = [mk(d.name, x.series, col.accent, 2.2)], notes = [];
    S.cmp.forEach((c, i) => { const cd = S.cmpData[c]; if (!cd) return; if (cd.err) { notes.push(`${c}: ${esc(cd.err)}`); return; } const s = cd.indicators[S.ind]; if (s) lines.push(mk(cd.name, s.series, col.series[(i + 1) % 8], 1.5)); else notes.push(`${esc(cd.name)}: no data for this indicator`); });
    $('#ctTrendP h3').textContent = `Trend and comparison · ${x.label}`;
    CK.xy(el, { series: lines, xFmt: v => new Date(v).getUTCFullYear(), yFmt: v => x.unit === 'usd' ? '$' + U.fmtBig(v, 0).replace(/^\$/, '') : x.unit === 'pct' ? U.fmt(v, 1) + '%' : U.fmtBig(v, 0), hlines: x.unit === 'pct' ? [{ y: 0 }] : [] });
    const t = $('#ctCmpTxt'); if (t) t.innerHTML = (S.cmp.length ? '' : 'Add up to four countries to compare this indicator. ') + notes.join(' · ') + ' World Bank data are annual; the most recent year is often incomplete.';
  }
  APP.register('CTRY', { title: 'Country macro profile', global: true, render(root) { root.innerHTML = '<div class="grid ct"><div id="ctTop"></div></div>'; return draw(root); } });
})();
