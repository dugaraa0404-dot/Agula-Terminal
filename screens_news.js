/* ============================================================================
   Agula Terminal — NEWS: market news by theme, next to the prices each theme moves
   ========================================================================== */
'use strict';

(() => {
  const { panel, kv, $, $$ } = APP;
  const esc = U.esc;

  // Names in headlines -> symbols (shown as clickable chips under each headline)
  const ENTITIES = [
    [/\bApple\b/i, 'AAPL'], [/\bMicrosoft\b/i, 'MSFT'], [/\bNvidia\b/i, 'NVDA'], [/\bAmazon\b/i, 'AMZN'], [/\b(Alphabet|Google)\b/i, 'GOOGL'],
    [/\bMeta\b/, 'META'], [/\bTesla\b/i, 'TSLA'], [/\bJPMorgan\b/i, 'JPM'], [/\bGoldman\b/i, 'GS'], [/\bMorgan Stanley\b/i, 'MS'], [/\bBank of America\b/i, 'BAC'],
    [/\bExxon/i, 'XOM'], [/\bChevron\b/i, 'CVX'], [/\bBerkshire\b/i, 'BRK-B'], [/\bOracle\b/i, 'ORCL'], [/\bNetflix\b/i, 'NFLX'], [/\bBroadcom\b/i, 'AVGO'],
    [/\bAMD\b/, 'AMD'], [/\bIntel\b/i, 'INTC'], [/\bTSMC\b|\bTaiwan Semiconductor\b/i, 'TSM'], [/\bWalmart\b/i, 'WMT'], [/\bBoeing\b/i, 'BA'],
    [/\bEli Lilly\b|\bLilly\b/i, 'LLY'], [/\bUnitedHealth\b/i, 'UNH'], [/\bRio Tinto\b/i, 'RIO'], [/\bBitcoin\b/i, 'BTC-USD'], [/\bEther(eum)?\b/i, 'ETH-USD'],
    [/\bgold\b/i, 'GC=F'], [/\b(oil|crude|OPEC)\b/i, 'CL=F'], [/\bcopper\b/i, 'HG=F'], [/\bnatural gas\b/i, 'NG=F'], [/\b(Treasur(y|ies)|bond yields?)\b/i, '^TNX'],
    [/\bdollar\b/i, 'DX-Y.NYB'], [/\byen\b/i, 'JPY=X'], [/\byuan\b/i, 'CNY=X'], [/\btugrik\b|\btögrög\b/i, 'MNT=X'], [/\beuro\b/i, 'EURUSD=X'],
    [/\bS&P 500\b/i, '^GSPC'], [/\bNasdaq\b/i, '^NDX'], [/\bDow\b/, '^DJI'], [/\bNikkei\b/i, '^N225'], [/\bHang Seng\b/i, '^HSI'], [/\bVIX\b/, '^VIX'],
  ];
  const tickersIn = title => [...new Set(ENTITIES.filter(([re]) => re.test(title)).map(([, s]) => s))].slice(0, 4);

  // A "normal" daily move per asset class, to compare today's move against.
  const TYPICAL = { IDX: 0.01, EQ: 0.018, ETF: 0.012, FX: 0.005, CMDTY: 0.015, CRYPTO: 0.03, RATE: 0.05 };
  const moveOf = sym => {
    const q = HUB.quote(sym); if (!q || !isFinite(q.chgPct)) return null;
    const cls = HUB.cls(sym), rate = HUB.RATE.has(sym);
    const typical = sym === '^VIX' ? 0.05 : sym === 'DX-Y.NYB' ? 0.004 : TYPICAL[cls] || 0.015;
    return { q, rate, size: (rate ? Math.abs(q.chg) : Math.abs(q.chgPct)) / typical, txt: rate ? U.fmtBp(q.chg / 100) : U.fmtPct(q.chgPct, 2) };
  };
  const ago = ts => { if (!ts) return ''; const m = Math.round((Date.now() - ts) / 60e3); return m < 1 ? 'now' : m < 60 ? m + 'm ago' : m < 1440 ? Math.round(m / 60) + 'h ago' : Math.round(m / 1440) + 'd ago'; };
  const NE = typeof NEWSE !== 'undefined' ? NEWSE : null;
  const tsOf = x => x.ts || (typeof x.date === 'number' ? x.date * 1000 : Date.parse(x.date));
  const keyOf = x => String(x.title || '').toLowerCase().replace(/\s[-–|]\s[^-–|]{2,40}$/, '').replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 90);
  const toneOf = x => NE ? NE.scoreText(x.title || '') : { score: 0, hits: 0, words: [] };
  const WINDOWS = [['6h', '6H', 6], ['24h', '24H', 24], ['3d', '3D', 72], ['all', 'ALL', Infinity]];
  const heatLabel = h => h == null ? '—' : h < 0.6 ? 'calm' : h < 1.2 ? 'normal' : h < 2 ? 'active' : 'hot';

  APP.register('NEWS', {
    title: 'Market news by theme · filters, story detail, market reaction', global: true,
    themeFor(text) {   // "FED", "mongolia", "energy & commodities" -> theme key
      const t = String(text).toLowerCase().trim(); if (!t) return null;
      const list = this.data ? this.data.themes : KEYS.map(k => ({ key: k, label: k }));
      const hit = list.find(x => x.key === t) || list.find(x => x.label.toLowerCase().startsWith(t)) || list.find(x => x.key.startsWith(t.slice(0, 3)));
      return hit ? hit.key : null;
    },
    async render(root, { sym }) {
      this.sym = sym; this.filter = '';
      root.innerHTML = `<div class="grid g3 newsgrid">
        <div class="stack">
          ${panel('Themes · how hard each is moving its markets today', '<div id="nThemes"><div class="muted small">Loading headlines…</div></div><div class="hint">Heat compares today\'s moves in each theme\'s markets with a normal day for that asset class: 1.0 is a typical day, 2.0 is twice as big.</div>')}
          ${panel('Story detail', '<div id="nDet"><div class="muted small">Click <b>Details</b> under any headline: its tone and the words behind it, every outlet carrying the same story, and how the markets it names have moved since it was published.</div></div>', { badge: 'CLICK A HEADLINE' })}
          ${panel('Market reaction', '<div id="nReact"></div>', { badge: 'YAHOO' })}
        </div>
        <div class="stack span2">
          ${panel('<span id="nTitle">Headlines</span>', `<div class="row wrap nfilt"><input class="txt wide" id="nFilter" placeholder="Filter: words, e.g. tariff, Powell, Nvidia"><div class="seg" id="nWin" title="Only headlines this recent">${WINDOWS.map(([v, l]) => `<button data-v="${v}" class="${v === NF.win ? 'on' : ''}">${l}</button>`).join('')}</div><div class="seg" id="nTone" title="Headline tone (keyword-based)"><button data-v="all" class="${NF.tone === 'all' ? 'on' : ''}">ALL</button><button data-v="pos" class="${NF.tone === 'pos' ? 'on' : ''}">▲ POSITIVE</button><button data-v="neg" class="${NF.tone === 'neg' ? 'on' : ''}">▼ NEGATIVE</button></div><label class="chk" title="Headlines naming your watchlist or the current security"><input type="checkbox" id="nMine" ${NF.mine ? 'checked' : ''}> My symbols</label><select id="nSrc" aria-label="Source"><option value="">All sources</option></select><label class="chk" title="Show one line per story, with how many outlets carry it"><input type="checkbox" id="nGroup" ${NF.group ? 'checked' : ''}> Group stories</label></div><div id="nSum" class="mt"></div><div id="nList" class="mt"></div>`, { badge: 'GOOGLE NEWS' })}
          ${panel('Latest across all themes', '<div id="nLatest"></div>')}
          ${panel(`${esc(sym)} · company news`, '<div id="nCo"><div class="muted small">Loading…</div></div>', { badge: 'YAHOO' })}
        </div></div>`;
      $('#nFilter').addEventListener('input', e => { this.filter = e.target.value.trim().toLowerCase(); this.drawList(); });
      const seg = (id, key) => $(id).addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; NF[key] = b.dataset.v; $$(id + ' button').forEach(x => x.classList.toggle('on', x === b)); U.store.set('newsFilt', NF); this.drawList(); });
      seg('#nWin', 'win'); seg('#nTone', 'tone');
      $('#nMine').addEventListener('change', e => { NF.mine = e.target.checked; U.store.set('newsFilt', NF); this.drawList(); });
      $('#nGroup').addEventListener('change', e => { NF.group = e.target.checked; U.store.set('newsFilt', NF); this.drawList(); });
      $('#nSrc').addEventListener('change', e => { this.src = e.target.value; this.drawList(); });
      root.addEventListener('click', e => {
        const t = e.target.closest('button.theme[data-theme]'); if (t) { this.theme = t.dataset.theme; this.drawThemes(); this.drawList(); this.drawReaction(); return; }
        const d = e.target.closest('[data-det]'); if (d) { e.preventDefault(); this.detail(d.dataset.det); return; }
        const s = e.target.closest('[data-s]'); if (s) { e.preventDefault(); APP.open('DES', s.dataset.s); }
      });
      HUB.news(sym).then(n => { (n || []).forEach(x => this.remember(x, 'Company news')); if ($('#nCo')) $('#nCo').innerHTML = n && n.length ? n.slice(0, 10).map(x => this.item(x)).join('') : '<div class="muted small">No recent company news.</div>'; })
        .catch(e => { if ($('#nCo')) $('#nCo').innerHTML = `<div class="muted small">${esc(e.message)}</div>`; });
      try { this.data = await HUB.headlines(); } catch (e) { $('#nThemes').innerHTML = `<div class="empty err">${esc(e.message)}</div>`; return; }
      if (!this.theme || !this.data.themes.some(t => t.key === this.theme)) this.theme = this.data.themes[0].key;
      this.data.themes.forEach(t => t.items.forEach(x => this.remember(x, t.label)));
      this.stories = NE ? NE.cluster([...this.byKey.values()].map(v => v.x)) : [];
      const all = [...new Set(this.data.themes.flatMap(t => t.watch))];
      HUB.track('screen', all); HUB.ensureMeta(all);
      await Promise.all(all.filter(s => !HUB.quote(s)).map(s => HUB.refreshQuote(s).catch(() => null)));
      HUB.sparks(all).then(sp => { this.sparks = sp; this.drawReaction(); }).catch(() => {});
      this.drawThemes(); this.drawList(); this.drawReaction(); this.drawLatest();
    },
    cur() { return this.data && this.data.themes.find(t => t.key === this.theme); },
    heat(t) { const m = t.watch.map(moveOf).filter(Boolean); return m.length ? U.mean(m.map(x => x.size)) : null; },
    item(x, tag) {
      const ts = x.ts || (typeof x.date === 'number' ? x.date * 1000 : Date.parse(x.date));
      const chips = tickersIn(x.title || '').map(s => { const m = moveOf(s); return `<a href="#" class="symchip" data-s="${esc(s)}" title="${esc(HUB.meta(s).name)}">${esc(s)}${m ? ` <span class="${U.cls(m.q.chg)}">${m.txt}</span>` : ''}</a>`; }).join('');
      const tn = toneOf(x), k = keyOf(x), st = this.storyOf(x), more = st && st.sites > 1 ? `<span class="pill" title="Outlets carrying the same story">${st.sites} outlets</span>` : '';
      const badge = tn.hits ? `<span class="ntone ${tn.score > 0.15 ? 'up' : tn.score < -0.15 ? 'down' : 'flat'}" title="Tone from the words: ${esc(tn.words.join(', '))}">${tn.score > 0.15 ? '▲' : tn.score < -0.15 ? '▼' : '■'} ${(tn.score * 100).toFixed(0)}</span>` : '';
      return `<div class="nw"><a class="nwt" href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.title)}</a>
        <div class="nwm">${badge}${tag ? `<span class="pill">${esc(tag)}</span> ` : ''}<span>${esc(x.site || '')}</span>${isFinite(ts) ? `<span title="${esc(new Date(ts).toLocaleString())}">${ago(ts)}</span>` : ''}${more}${chips}<a href="#" class="ndet" data-det="${esc(k)}">Details</a></div></div>`;
    },
    drawThemes() {
      const el = $('#nThemes'); if (!el || !this.data) return;
      el.innerHTML = this.data.themes.map(t => {
        const h = this.heat(t), day = t.items.filter(x => x.ts && Date.now() - x.ts < 864e5).length;
        const top = t.watch.map(s => [s, moveOf(s)]).filter(x => x[1]).sort((a, b) => b[1].size - a[1].size)[0];
        return `<button class="theme ${t.key === this.theme ? 'on' : ''}" data-theme="${t.key}">
          <span class="tl"><b>${esc(t.label)}</b><small>${day} in 24h${t.error && !t.items.length ? ' · offline' : ''}</small></span>
          <span class="heat"><i style="width:${Math.min(100, (h || 0) / 2.5 * 100)}%" class="${h >= 2 ? 'hot' : h >= 1.2 ? 'act' : ''}"></i></span>
          <span class="hv">${h == null ? '—' : U.fmt(h, 1)} <small>${heatLabel(h)}</small></span>
          <span class="tm">${top ? `${esc(top[0])} <span class="${U.cls(top[1].q.chg)}">${top[1].txt}</span>` : ''}</span></button>`;
      }).join('');
    },
    remember(x, theme) {
      this.byKey = this.byKey || new Map(); const k = keyOf(x); if (!k) return;
      const v = this.byKey.get(k); if (v) { if (!v.themes.includes(theme)) v.themes.push(theme); } else this.byKey.set(k, { x, themes: [theme] });
    },
    storyOf(x) { const k = keyOf(x); return (this.stories || []).find(g => g.items.some(y => keyOf(y) === k)); },
    mySyms() { return new Set([...(APP.state.watch || []), APP.state.sym].filter(Boolean)); },
    passes(x) {
      const ts = tsOf(x), win = WINDOWS.find(w => w[0] === NF.win)[2];
      if (win !== Infinity && !(isFinite(ts) && Date.now() - ts <= win * 3600e3)) return false;
      if (this.filter && !(x.title + ' ' + (x.site || '')).toLowerCase().includes(this.filter)) return false;
      if (this.src && (x.site || '') !== this.src) return false;
      if (NF.tone !== 'all') { const t = toneOf(x).score; if (NF.tone === 'pos' ? !(t > 0.15) : !(t < -0.15)) return false; }
      if (NF.mine) { const mine = this.mySyms(), name = (HUB.meta(APP.state.sym).name || '').split(/[\s,.]+/)[0]; if (!tickersIn(x.title || '').some(s => mine.has(s)) && !(name && name.length > 2 && new RegExp('\\b' + name.replace(/[^A-Za-z0-9]/g, '') + '\\b', 'i').test(x.title || ''))) return false; }
      return true;
    },
    drawList() {
      const t = this.cur(), el = $('#nList'); if (!t || !el) return;
      $('#nTitle').textContent = `Headlines · ${t.label}`;
      const srcSel = $('#nSrc'); if (srcSel) { const sites = [...new Set(t.items.map(x => x.site).filter(Boolean))].sort(); if (this.src && !sites.includes(this.src)) this.src = ''; srcSel.innerHTML = '<option value="">All sources</option>' + sites.map(x => `<option ${x === this.src ? 'selected' : ''}>${esc(x)}</option>`).join(''); }
      let rows = t.items.filter(x => this.passes(x));
      this.drawSummary(t, rows);
      if (NF.group && NE) {
        const groups = NE.cluster(rows);
        el.innerHTML = (t.error ? `<div class="warnbox">${esc(t.error)}</div>` : '') + (groups.length ? groups.map(g => { const lead = g.items.slice().sort((a, b) => (tsOf(a) || 0) - (tsOf(b) || 0))[0]; return this.item(lead, g.items.length > 1 ? `${g.items.length} headlines` : ''); }).join('') : `<div class="muted small">No headlines pass the filters.</div>`);
        return;
      }
      el.innerHTML = (t.error ? `<div class="warnbox">${esc(t.error)}</div>` : '') +
        (rows.length ? rows.map(x => this.item(x)).join('') : `<div class="muted small">${t.items.length ? 'No headlines pass the filters (' + t.items.length + ' in this theme).' : 'No headlines.'}</div>`);
    },
    // what the filtered headlines of this theme say, in numbers
    drawSummary(t, rows) {
      const el = $('#nSum'); if (!el) return; if (!rows.length || !NE) { el.innerHTML = ''; return; }
      const sm = NE.sentiment(rows), kw = NE.keywords(rows, 8), st = NE.cluster(rows), big = st.filter(g => g.sites > 1).slice(0, 3), sites = new Set(rows.map(x => x.site)).size;
      const moved = t.watch.map(s => [s, moveOf(s)]).filter(x => x[1]).sort((a, b) => b[1].size - a[1].size)[0];
      el.innerHTML = `<div class="ndig"><div class="kvgrid c4">
          <div class="kv"><span>Headlines · stories</span><b>${rows.length} · ${st.length}</b></div>
          <div class="kv"><span>Tone (recent weigh more)</span><b class="${sm.score > 0.1 ? 'up' : sm.score < -0.1 ? 'down' : 'flat'}">${sm.score >= 0 ? '+' : ''}${(sm.score * 100).toFixed(0)} · ▲${sm.pos} ▼${sm.neg}</b></div>
          <div class="kv"><span>Sources</span><b>${sites}</b></div>
          <div class="kv"><span>Biggest market move</span><b>${moved ? `${esc(moved[0])} <span class="${U.cls(moved[1].q.chg)}">${moved[1].txt}</span>` : '—'}</b></div></div>
        ${kw.length ? `<div class="nkw"><span class="muted small">Talked about:</span> ${kw.map(k => `<button class="chip" data-kw="${esc(k.w)}" title="${k.n} headlines">${esc(k.w)} <small>${k.n}</small></button>`).join('')}</div>` : ''}
        ${big.length ? `<div class="nkw"><span class="muted small">Widest coverage:</span> ${big.map(g => `<a href="#" data-det="${esc(keyOf(g.items[0]))}">${esc(g.items[0].title.replace(/\s[-–|]\s[^-–|]{2,40}$/, '').slice(0, 70))}… <small class="muted">${g.sites} outlets</small></a>`).join(' · ')}</div>` : ''}</div>`;
      el.querySelectorAll('[data-kw]').forEach(b => b.addEventListener('click', () => { const f = $('#nFilter'); f.value = b.dataset.kw; this.filter = b.dataset.kw; this.drawList(); }));
    },
    // one story in depth: tone and its words, every outlet carrying it, the themes it sits in, and how the markets it names moved since
    async detail(k) {
      const el = $('#nDet'), v = this.byKey && this.byKey.get(k); if (!el || !v) return;
      const x = v.x, ts = tsOf(x), tn = toneOf(x), st = this.storyOf(x), my = this._det = (this._det || 0) + 1;
      const theme = this.data && this.data.themes.find(t => v.themes.includes(t.label));
      const syms = [...new Set([...tickersIn(x.title || ''), ...(theme ? theme.watch.slice(0, 4) : [])])].slice(0, 6);
      const others = st ? st.items.filter(y => keyOf(y) !== k).sort((a, b) => (tsOf(a) || 0) - (tsOf(b) || 0)) : [];
      el.innerHTML = `<div class="ndet-h"><a href="${esc(x.url)}" target="_blank" rel="noopener"><b>${esc(x.title)}</b></a></div>
        <div class="kvgrid c2 mt">${kv('Source', esc(x.site || '—'))}${kv('Published', isFinite(ts) ? `${new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })} · ${ago(ts)}` : '—')}
          ${kv('Tone', tn.hits ? `<span class="${tn.score > 0.15 ? 'up' : tn.score < -0.15 ? 'down' : 'flat'}">${tn.score >= 0 ? '+' : ''}${(tn.score * 100).toFixed(0)}</span>` : 'neutral')}${kv('Words behind the tone', tn.words.length ? esc(tn.words.join(', ')) : 'none matched')}
          ${kv('Themes', esc(v.themes.join(', ')))}${kv('Coverage', st ? `${st.items.length} headline${st.items.length > 1 ? 's' : ''} · ${st.sites} outlet${st.sites > 1 ? 's' : ''}${isFinite(st.first) ? ' · first seen ' + ago(st.first) : ''}` : '1 headline')}</div>
        <div class="subh mt">Markets since it was published</div><div id="nDetMk"><div class="muted small"><span class="spin"></span> Loading prices…</div></div>
        ${others.length ? `<div class="subh mt">Same story elsewhere</div>${others.slice(0, 8).map(y => `<div class="nw"><a class="nwt" href="${esc(y.url)}" target="_blank" rel="noopener">${esc(y.title)}</a><div class="nwm"><span>${esc(y.site || '')}</span><span>${ago(tsOf(y))}</span></div></div>`).join('')}` : ''}
        <p class="hint">Tone is a keyword count, not language understanding: “rate cuts” reads as negative even when markets cheer it, so read the words above. A move since publication includes everything else that happened in that time.</p>`;
      const rows = await Promise.all(syms.map(async s => {
        try {
          const recent = isFinite(ts) && Date.now() - ts < 25 * 864e5, b = await HUB.history(s, recent ? '5m' : '1D'), i = isFinite(ts) ? b.findIndex(z => z.t >= ts) : -1;
          const p0 = i > 0 ? b[i - 1].c : i === 0 ? b[0].o : null, last = b.length ? b[b.length - 1].c : null, m = moveOf(s);
          return { s, p0, last, since: p0 && last ? last / p0 - 1 : null, today: m, before: i < 0 };
        } catch (e) { return { s, err: e.message }; }
      }));
      if (my !== this._det || !$('#nDetMk')) return;
      $('#nDetMk').innerHTML = `<div class="tblwrap"><table class="tbl small"><thead><tr><th>Market</th><th class="r">At publication</th><th class="r">Now</th><th class="r">Since</th><th class="r">Today</th></tr></thead><tbody>${rows.map(r => r.err ? `<tr><td class="key">${esc(r.s)}</td><td colspan="4" class="muted small">${esc(r.err)}</td></tr>`
        : `<tr class="clk" data-s="${esc(r.s)}"><td><b class="key">${esc(r.s)}</b> <span class="muted small">${esc(HUB.meta(r.s).name || '')}</span></td><td class="r">${r.p0 ? U.fmtPx(r.p0) : r.before ? '<span class="muted small">after last bar</span>' : '—'}</td><td class="r">${r.last ? U.fmtPx(r.last) : '—'}</td><td class="r ${U.cls(r.since)}"><b>${U.isNum(r.since) ? U.fmtPct(r.since, 2) : '—'}</b></td><td class="r ${r.today ? U.cls(r.today.q.chg) : ''}">${r.today ? r.today.txt : '—'}</td></tr>`).join('')}</tbody></table></div>`;
    },
    drawReaction() {
      const t = this.cur(), el = $('#nReact'); if (!t || !el) return;
      el.innerHTML = `<table class="tbl"><tbody>${t.watch.map((s, i) => { const m = moveOf(s), q = m && m.q;
        return `<tr class="clk" data-s="${esc(s)}"><td><b class="key">${esc(s)}</b><div class="muted small">${esc(HUB.meta(s).name)}</div></td>
          <td class="r">${q ? U.fmtPx(q.last) : '—'}</td><td class="r ${q ? U.cls(q.chg) : ''}">${m ? m.txt : '—'}</td><td class="sp"><canvas class="spk" id="nsp-${i}"></canvas></td></tr>`; }).join('')}</tbody></table>
        <div class="hint">The markets this theme usually moves. Click one for its overview.</div>`;
      if (this.sparks) t.watch.forEach((s, i) => { const v = this.sparks[s], c = document.getElementById('nsp-' + i); if (v && v.length > 2 && c) CK.spark(c, v); });
    },
    drawLatest() {
      const el = $('#nLatest'); if (!el || !this.data) return;
      const seen = new Set(), all = [];
      this.data.themes.forEach(t => t.items.forEach(x => { const k = x.title.toLowerCase().slice(0, 60); if (!seen.has(k)) { seen.add(k); all.push([x, t.label]); } }));
      all.sort((a, b) => (b[0].ts || 0) - (a[0].ts || 0));
      el.innerHTML = all.length ? all.slice(0, 15).map(([x, l]) => this.item(x, l)).join('') : '<div class="muted small">No headlines yet.</div>';
    },
    onTick(syms) {
      if (!this.data || this._t) return;
      this._t = setTimeout(() => { this._t = null; if (APP.state.screen === 'NEWS') { this.drawThemes(); this.drawReaction(); } }, 1500);
    },
  });
  const NF = { win: 'all', tone: 'all', mine: false, group: false, ...U.store.get('newsFilt', {}) };
  const KEYS = ['markets', 'fed', 'economy', 'geopolitics', 'energy', 'asia', 'tech', 'earnings', 'crypto', 'mongolia'];
})();
