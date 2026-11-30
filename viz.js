/* ============================================================================
   Agula Terminal — VIZ: multi-dimensional visuals (canvas, no dependencies)
   3D causal network with time scrub · 3D response surface · fan chart ·
   tornado · radar · causal river (Sankey) · long timeline with event markers
   ========================================================================== */
'use strict';

const VIZ = (() => {
  const MONO_S = '10px "JetBrains Mono", ui-monospace, Menlo, Consolas, monospace';
  const hexA = (col, a) => { // '#rrggbb' or 'rgb(..)' -> rgba with alpha a
    if (col[0] === '#') { const h = col.length === 4 ? col.slice(1).split('').map(x => x + x).join('') : col.slice(1); return `rgba(${parseInt(h.slice(0, 2), 16)},${parseInt(h.slice(2, 4), 16)},${parseInt(h.slice(4, 6), 16)},${a})`; }
    return col.replace(/rgba?\(([^)]+)\)/, (_, m) => `rgba(${m.split(',').slice(0, 3).join(',')},${a})`);
  };
  const mix = (a, b, k) => a.map((x, i) => Math.round(x + (b[i] - x) * k));
  const rgb = h => { h = h.replace('#', ''); if (h.length === 3) h = h.split('').map(x => x + x).join(''); return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16)); };
  // signed value in [-1, 1] -> colour (down red ← neutral grey → up green)
  function signedColor(v, alpha = 1) {
    const c = CK.colors(), n = rgb('#6c7a8a'), t = Math.max(-1, Math.min(1, v));
    const m = t >= 0 ? mix(n, rgb(c.up), Math.pow(t, 0.7)) : mix(n, rgb(c.down), Math.pow(-t, 0.7));
    return `rgba(${m.join(',')},${alpha})`;
  }
  // heat colour for surfaces: blue (low) → amber → red (high)
  function heat(t) {
    const stops = [[0, [56, 117, 214]], [0.35, [94, 196, 242]], [0.6, [243, 177, 74]], [1, [255, 99, 120]]];
    t = Math.max(0, Math.min(1, t));
    for (let i = 1; i < stops.length; i++) if (t <= stops[i][0]) { const [a, ca] = stops[i - 1], [b, cb] = stops[i]; return mix(ca, cb, (t - a) / (b - a)); }
    return stops[3][1];
  }

  // ---------------------------------------------------------------- 3D camera shared by the network and the surface
  function camera(el, st, redraw, init = {}) {
    st.yaw = init.yaw ?? -0.6; st.pitch = init.pitch ?? 0.45; st.zoom = init.zoom ?? 1; st.auto = init.auto ?? false;
    if (st.camWired) return; st.camWired = true;
    let drag = null;
    el.style.touchAction = 'none'; el.style.cursor = 'grab';
    el.addEventListener('pointerdown', e => { drag = { x: e.clientX, y: e.clientY, yaw: st.yaw, pitch: st.pitch, moved: false }; st.auto = false; try { el.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ } el.style.cursor = 'grabbing'; });
    el.addEventListener('pointermove', e => {
      const r = el.getBoundingClientRect(); st.hover = { x: e.clientX - r.left, y: e.clientY - r.top };
      if (drag) { const dx = e.clientX - drag.x, dy = e.clientY - drag.y; if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true; st.yaw = drag.yaw + dx * 0.008; st.pitch = U.clamp(drag.pitch + dy * 0.008, -1.45, 1.45); }
      redraw();
    });
    const up = () => { if (drag && !drag.moved && st.onClick) st.onClick(); drag = null; el.style.cursor = 'grab'; };
    el.addEventListener('pointerup', up); el.addEventListener('pointercancel', () => { drag = null; });
    el.addEventListener('pointerleave', () => { st.hover = null; redraw(); });
    el.addEventListener('wheel', e => { e.preventDefault(); st.zoom = U.clamp(st.zoom * (e.deltaY > 0 ? 0.92 : 1.09), 0.45, 3); redraw(); }, { passive: false });
    el.addEventListener('dblclick', () => { st.yaw = init.yaw ?? -0.6; st.pitch = init.pitch ?? 0.45; st.zoom = init.zoom ?? 1; redraw(); });
    // keyboard: arrows rotate, +/- zoom (the canvas is focusable)
    el.tabIndex = 0;
    el.addEventListener('keydown', e => {
      const k = e.key; let used = true;
      if (k === 'ArrowLeft') st.yaw -= 0.12; else if (k === 'ArrowRight') st.yaw += 0.12; else if (k === 'ArrowUp') st.pitch = U.clamp(st.pitch - 0.1, -1.45, 1.45); else if (k === 'ArrowDown') st.pitch = U.clamp(st.pitch + 0.1, -1.45, 1.45);
      else if (k === '+' || k === '=') st.zoom = Math.min(3, st.zoom * 1.1); else if (k === '-') st.zoom = Math.max(0.45, st.zoom / 1.1); else used = false;
      if (used) { e.preventDefault(); redraw(); }
    });
  }
  function projector(st, w, h, span) {
    const cy = Math.cos(st.yaw), sy = Math.sin(st.yaw), cp = Math.cos(st.pitch), sp = Math.sin(st.pitch);
    const f = Math.min(w, h) * 0.5 * st.zoom / span, dist = 3.2 * span;
    return (x, y, z) => {
      const x1 = x * cy + z * sy, z1 = -x * sy + z * cy;       // yaw around the vertical axis
      const y2 = y * cp - z1 * sp, z2 = y * sp + z1 * cp;      // pitch
      const k = dist / (dist + z2);
      return { x: w / 2 + x1 * f * k, y: h / 2 - y2 * f * k, d: z2, k };
    };
  }

  // ================================================================ 3D causal network
  // nodes: [{id,label,layer(0..2),idx,n,v(-1..1),text}]   edges: [{a,b,s(-1..1 signed effect),w,lag}]
  function network3d(el, opt) {
    if (!el) return;
    el._viz = el._viz || {}; const st = el._viz; st.opt = opt;
    if (!st.init) {
      st.init = true; st.auto = true;
      camera(el, st, () => st.draw(), { yaw: -0.75, pitch: 0.38, auto: true });
      st.onClick = () => { if (st.pick && st.opt.onPick) st.opt.onPick(st.pick); };
      st.timer = setInterval(() => {   // one animation clock per canvas: slow spin until the user touches it, moving dots on active edges
        if (!el.isConnected) { clearInterval(st.timer); return; } if (document.hidden || !el.offsetParent) return;
        const live = st.opt.flow !== false && st.opt.edges.some(e => Math.abs(e.s || 0) > 0.02);
        if (st.auto && st.opt.spin !== false) st.yaw += 0.0045;
        if (live || (st.auto && st.opt.spin !== false)) st.draw();
      }, 40);
    }
    st.draw = () => draw();
    function layout() {
      const key = opt.nodes.map(n => n.id).join();
      if (st.key === key) return; st.key = key;
      const layers = [[], [], []]; opt.nodes.forEach(n => layers[n.layer].push(n));
      const X = [-1.8, 0, 1.8], R = [0.8, 1.25, 1.4];
      st.pos = {};
      layers.forEach((L, li) => L.forEach((n, i) => {
        const a = (i / L.length) * Math.PI * 2 + (li === 1 ? 0.3 : 0), k = R[li] * (L.length > 14 ? 1.15 : 1);
        st.pos[n.id] = { x: X[li], y: Math.cos(a) * k, z: Math.sin(a) * k };
      }));
    }
    function draw() {
      layout();
      const { ctx, w, h } = CK.setup(el), c = CK.colors(), P = projector(st, w, h, 2.8);
      const pn = {}, byId = {}; opt.nodes.forEach(n => { const q = st.pos[n.id]; pn[n.id] = P(q.x, q.y, q.z); byId[n.id] = n; });
      // layer plates and captions
      const caps = ['CHANNELS', 'FACTORS', 'MARKETS'];
      [-1.8, 0, 1.8].forEach((x, i) => {
        const R = [0.95, 1.4, 1.55][i]; ctx.beginPath();
        for (let a = 0; a <= 48; a++) { const t = a / 48 * Math.PI * 2, p = P(x, Math.cos(t) * R, Math.sin(t) * R); a ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y); }
        ctx.strokeStyle = hexA(c.line, 0.9); ctx.lineWidth = 1; ctx.stroke();
        const p = P(x, R + 0.18, 0); ctx.font = MONO_S; ctx.fillStyle = c.dim; ctx.textAlign = 'center'; ctx.fillText(caps[i], p.x, p.y);
      });
      // edges (back to front would be nicer; transparency makes order matter little)
      const act = opt.edges.filter(e => pn[e.a] && pn[e.b]);
      act.sort((p, q) => (pn[q.a].d + pn[q.b].d) - (pn[p.a].d + pn[p.b].d));
      const sel = st.sel || opt.selected;
      act.forEach(e => {
        const A = pn[e.a], B = pn[e.b], s = e.s || 0, on = Math.abs(s) > 0.02, hot = sel && (e.a === sel || e.b === sel);
        if (!on && !hot && !opt.showAll) return;
        const al = hot ? 0.95 : on ? 0.18 + 0.6 * Math.min(1, Math.abs(s)) : 0.07;
        ctx.beginPath(); ctx.moveTo(A.x, A.y);
        const mx = (A.x + B.x) / 2, my = (A.y + B.y) / 2 - 8 * (A.k + B.k); ctx.quadraticCurveTo(mx, my, B.x, B.y);
        ctx.strokeStyle = on || hot ? signedColor(s >= 0 ? Math.max(0.5, s) : Math.min(-0.5, s), al) : hexA(c.dim, al); ctx.lineWidth = (hot ? 2 : 0.8) + 2.2 * Math.min(1, Math.abs(s)); ctx.setLineDash(e.lag > 0 ? [4, 3] : []); ctx.stroke(); ctx.setLineDash([]);
        if (on && opt.flow !== false) {   // a moving dot: effect travelling from cause to consequence
          const t = ((performance.now() / 1400) + (e.a.length * 0.13)) % 1, q = 1 - t, dx = q * q * A.x + 2 * q * t * mx + t * t * B.x, dy = q * q * A.y + 2 * q * t * my + t * t * B.y;
          ctx.beginPath(); ctx.arc(dx, dy, 1.8, 0, 7); ctx.fillStyle = signedColor(s >= 0 ? 1 : -1, 0.9); ctx.fill();
        }
      });
      // nodes, far to near
      const order = [...opt.nodes].sort((p, q) => pn[q.id].d - pn[p.id].d);
      let best = null, bd = 18;
      order.forEach(n => {
        const p = pn[n.id], r = (4 + 9 * Math.min(1, Math.abs(n.v || 0))) * p.k * Math.min(1.3, st.zoom + 0.2), hov = st.hover && Math.hypot(st.hover.x - p.x, st.hover.y - p.y);
        if (hov != null && hov < bd) { bd = hov; best = n.id; }
        ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fillStyle = signedColor(n.v || 0, 0.25 + 0.7 * Math.min(1, 0.35 + Math.abs(n.v || 0))); ctx.fill();
        ctx.strokeStyle = n.id === sel ? c.key : hexA(c.text, 0.35); ctx.lineWidth = n.id === sel ? 2.2 : 1; ctx.stroke();
        if (n.id === sel || Math.abs(n.v || 0) > 0.3) { ctx.font = MONO_S; ctx.fillStyle = hexA(c.text, Math.min(1, 0.45 + 0.5 * p.k * Math.abs(n.v || 0.4))); ctx.textAlign = 'center'; ctx.fillText(n.label, p.x, p.y + r + 9); }
      });
      st.pick = best;
      if (best) {
        const n = byId[best], p = pn[best], rows = [n.label + (n.text ? '  ' + n.text : ''), ...(n.tip ? [n.tip] : [])];
        ctx.font = MONO_S; const tw = Math.max(...rows.map(r => ctx.measureText(r).width)) + 14, th = rows.length * 14 + 8, bx = Math.min(w - tw - 4, Math.max(4, p.x + 12)), by = Math.min(h - th - 4, Math.max(4, p.y - th - 8));
        ctx.fillStyle = hexA(c.bg, 0.95); ctx.strokeStyle = c.line; CK.roundRect(ctx, bx, by, tw, th, 3); ctx.fill(); ctx.stroke();
        rows.forEach((r, i) => { ctx.fillStyle = i ? c.muted : c.text; ctx.textAlign = 'left'; ctx.fillText(r, bx + 7, by + 11 + i * 14); }); el.style.cursor = 'pointer';
      } else el.style.cursor = 'grab';
      ctx.font = MONO_S; ctx.fillStyle = c.dim; ctx.textAlign = 'left'; ctx.fillText('drag to rotate · wheel to zoom · double-click to reset · click a node', 8, h - 8);
    }
    CK.bind(el, st.draw);
  }

  // ================================================================ 3D response surface
  // z[i][j] over xs (i) and ys (j); marks the current setting
  function surface3d(el, opt) {
    if (!el) return;
    el._viz = el._viz || {}; const st = el._viz; st.opt = opt;
    if (!st.init) { st.init = true; camera(el, st, () => st.draw(), { yaw: -0.85, pitch: 0.62 }); }
    st.draw = () => {
      const { ctx, w, h } = CK.setup(el), c = CK.colors(), o = st.opt, P = projector(st, w, h, 1.7);
      const nx = o.xs.length, ny = o.ys.length; let lo = Infinity, hi = -Infinity;
      o.z.forEach(r => r.forEach(v => { if (isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); } }));
      if (!isFinite(lo)) return; if (hi - lo < 1e-9) { hi += 1; lo -= 1; }
      const zero = lo < 0 && hi > 0 ? (0 - lo) / (hi - lo) : null;
      const X = i => (i / (nx - 1) - 0.5) * 2, Y = j => (j / (ny - 1) - 0.5) * 2, Z = v => ((v - lo) / (hi - lo) - 0.5) * 1.5;
      // floor grid and axes
      ctx.strokeStyle = hexA(c.line, 0.8); ctx.lineWidth = 1;
      for (let k = 0; k <= 4; k++) { const t = (k / 4 - 0.5) * 2; [[[-1, t], [1, t]], [[t, -1], [t, 1]]].forEach(([a, b]) => { const p = P(a[0], -0.76, a[1]), q = P(b[0], -0.76, b[1]); ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.stroke(); }); }
      if (zero != null) { const zz = Z(0); ctx.strokeStyle = hexA(c.key, 0.5); ctx.setLineDash([4, 3]); ctx.beginPath(); [[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]].forEach(([a, b], k) => { const p = P(a, zz, b); k ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y); }); ctx.stroke(); ctx.setLineDash([]); }
      // quads, painter's algorithm
      const quads = [];
      for (let i = 0; i < nx - 1; i++) for (let j = 0; j < ny - 1; j++) {
        const zs = [o.z[i][j], o.z[i + 1][j], o.z[i + 1][j + 1], o.z[i][j + 1]]; if (zs.some(v => !isFinite(v))) continue;
        const pts = [P(X(i), Z(zs[0]), Y(j)), P(X(i + 1), Z(zs[1]), Y(j)), P(X(i + 1), Z(zs[2]), Y(j + 1)), P(X(i), Z(zs[3]), Y(j + 1))];
        quads.push({ pts, d: (pts[0].d + pts[1].d + pts[2].d + pts[3].d) / 4, v: (zs[0] + zs[1] + zs[2] + zs[3]) / 4 });
      }
      quads.sort((p, q) => q.d - p.d);
      quads.forEach(q => {
        const m = heat((q.v - lo) / (hi - lo)); ctx.beginPath(); q.pts.forEach((p, k) => k ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)); ctx.closePath();
        ctx.fillStyle = `rgba(${m.join(',')},0.86)`; ctx.fill(); ctx.strokeStyle = 'rgba(8,11,15,0.45)'; ctx.lineWidth = 0.6; ctx.stroke();
      });
      // axis labels at the corners
      ctx.font = MONO_S; ctx.fillStyle = c.muted; ctx.textAlign = 'center';
      const lab = (txt, a, b, dy = 0) => { const p = P(a, -0.76, b); ctx.fillText(txt, p.x, p.y + 12 + dy); };
      lab(o.xFmt(o.xs[0]), -1, 1.18); lab(o.xFmt(o.xs[nx - 1]), 1, 1.18); lab(o.xLabel, 0, 1.28);
      const ly = (txt, a, b) => { const p = P(a, -0.76, b); ctx.textAlign = 'left'; ctx.fillText(txt, p.x + 8, p.y); };
      ly(o.yFmt(o.ys[0]), 1.12, -1); ly(o.yFmt(o.ys[ny - 1]), 1.12, 1); ly(o.yLabel, 1.2, 0);
      ctx.textAlign = 'left'; ctx.fillStyle = c.text; ctx.fillText(`${o.zLabel}: ${o.zFmt(lo)} … ${o.zFmt(hi)}`, 8, 14);
      // current setting (interpolated) as a pin
      if (o.current) {
        const fi = U.clamp(((o.current.x - o.xs[0]) / (o.xs[nx - 1] - o.xs[0] || 1)) * (nx - 1), 0, nx - 1), fj = U.clamp(((o.current.y - o.ys[0]) / (o.ys[ny - 1] - o.ys[0] || 1)) * (ny - 1), 0, ny - 1);
        const i0 = Math.min(nx - 2, Math.floor(fi)), j0 = Math.min(ny - 2, Math.floor(fj)), a = fi - i0, b = fj - j0;
        const v = (1 - a) * (1 - b) * o.z[i0][j0] + a * (1 - b) * o.z[i0 + 1][j0] + (1 - a) * b * o.z[i0][j0 + 1] + a * b * o.z[i0 + 1][j0 + 1];
        const top = P(X(fi), Z(v), Y(fj)), base = P(X(fi), -0.76, Y(fj));
        ctx.strokeStyle = c.key; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.moveTo(base.x, base.y); ctx.lineTo(top.x, top.y); ctx.stroke();
        ctx.beginPath(); ctx.arc(top.x, top.y, 5, 0, 7); ctx.fillStyle = c.key; ctx.fill(); ctx.strokeStyle = c.bg; ctx.lineWidth = 1.5; ctx.stroke();
        CK.label(ctx, `you are here ${o.zFmt(v)}`, top.x + 8, top.y - 12, hexA(c.bg, 0.92), c.key);
      }
      ctx.fillStyle = c.dim; ctx.textAlign = 'left'; ctx.fillText('drag to rotate · wheel to zoom · double-click to reset', 8, h - 8);
    };
    CK.bind(el, st.draw);
  }

  // ================================================================ fan chart (Monte-Carlo percentile bands)
  // {x:[day], bands:{p5,p25,p50,p75,p95:[...]}, det:[...], fmt, xFmt, marks:[{x,label}], zeroLine}
  function fan(el, opt) {
    if (!el) return;
    el._viz = el._viz || {}; const st = el._viz; st.opt = opt;
    if (!st.init) { st.init = true; el.addEventListener('pointermove', e => { const r = el.getBoundingClientRect(); st.hover = { x: e.clientX - r.left }; st.draw(); }); el.addEventListener('pointerleave', () => { st.hover = null; st.draw(); }); }
    st.draw = () => {
      const { ctx, w, h } = CK.setup(el), c = CK.colors(), o = st.opt, B = o.bands, n = o.x.length;
      const padL = 54, padR = 12, padT = 22, padB = 24, pw = w - padL - padR, ph = h - padT - padB;
      let lo = Math.min(...B.p5, ...(o.det || []), 0), hi = Math.max(...B.p95, ...(o.det || []), 0); const pad = (hi - lo) * 0.08 || 1; lo -= pad; hi += pad;
      const xmin = o.x[0], xmax = o.x[n - 1], X = v => padL + (v - xmin) / (xmax - xmin || 1) * pw, Y = v => padT + (1 - (v - lo) / (hi - lo)) * ph;
      ctx.font = MONO_S; ctx.strokeStyle = c.grid; ctx.fillStyle = c.muted; ctx.lineWidth = 1;
      CK.niceTicks(lo, hi, Math.max(3, Math.floor(ph / 38))).forEach(t => { const y = Math.round(Y(t)) + 0.5; ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + pw, y); ctx.stroke(); ctx.textAlign = 'right'; ctx.fillText(o.fmt(t), padL - 6, y); });
      CK.niceTicks(xmin, xmax, Math.max(3, Math.floor(pw / 90))).forEach(t => { const x = Math.round(X(t)) + 0.5; ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, padT + ph); ctx.stroke(); ctx.textAlign = 'center'; ctx.fillText(o.xFmt ? o.xFmt(t) : 'd' + t, x, h - 10); });
      const band = (a, b, col) => { ctx.beginPath(); o.x.forEach((v, i) => i ? ctx.lineTo(X(v), Y(a[i])) : ctx.moveTo(X(v), Y(a[i]))); for (let i = n - 1; i >= 0; i--) ctx.lineTo(X(o.x[i]), Y(b[i])); ctx.closePath(); ctx.fillStyle = col; ctx.fill(); };
      band(B.p5, B.p95, hexA(c.accent, 0.13)); band(B.p25, B.p75, hexA(c.accent, 0.27));
      const line = (arr, col, wd, dash) => { ctx.beginPath(); o.x.forEach((v, i) => i ? ctx.lineTo(X(v), Y(arr[i])) : ctx.moveTo(X(v), Y(arr[i]))); ctx.setLineDash(dash || []); ctx.strokeStyle = col; ctx.lineWidth = wd; ctx.stroke(); ctx.setLineDash([]); };
      const zy = Math.round(Y(0)) + 0.5; ctx.strokeStyle = c.dim; ctx.setLineDash([3, 3]); ctx.beginPath(); ctx.moveTo(padL, zy); ctx.lineTo(padL + pw, zy); ctx.stroke(); ctx.setLineDash([]);
      line(B.p50, c.accent, 2); if (o.det) line(o.det, c.key, 1.6, [5, 3]);
      (o.marks || []).forEach(m => { const x = Math.round(X(m.x)) + 0.5; ctx.strokeStyle = hexA(c.warn, 0.55); ctx.setLineDash([2, 3]); ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, padT + ph); ctx.stroke(); ctx.setLineDash([]); ctx.fillStyle = c.warn; ctx.textAlign = 'left'; ctx.fillText(m.label, x + 4, padT + 8); });
      // legend
      let lx = padL; [['5–95%', hexA(c.accent, 0.25)], ['25–75%', hexA(c.accent, 0.5)], ['median', c.accent], ['base case', c.key]].forEach(([t, col]) => { if (t === 'base case' && !o.det) return; ctx.fillStyle = col; ctx.fillRect(lx, 8, 10, 4); ctx.fillStyle = c.muted; ctx.textAlign = 'left'; ctx.fillText(t, lx + 14, 10); lx += ctx.measureText(t).width + 30; });
      if (st.hover && st.hover.x >= padL && st.hover.x <= padL + pw) {
        const xv = xmin + (st.hover.x - padL) / pw * (xmax - xmin); let k = 0; for (let i = 0; i < n; i++) if (Math.abs(o.x[i] - xv) < Math.abs(o.x[k] - xv)) k = i;
        const x = X(o.x[k]); ctx.strokeStyle = hexA(c.muted, 0.5); ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, padT + ph); ctx.stroke();
        const rows = [(o.xFmt ? o.xFmt(o.x[k]) : 'day ' + o.x[k]), `95th  ${o.fmt(B.p95[k])}`, `75th  ${o.fmt(B.p75[k])}`, `median ${o.fmt(B.p50[k])}`, `25th  ${o.fmt(B.p25[k])}`, `5th   ${o.fmt(B.p5[k])}`, ...(o.det ? [`base   ${o.fmt(o.det[k])}`] : [])];
        const tw = Math.max(...rows.map(r => ctx.measureText(r).width)) + 12, th = rows.length * 13 + 8, bx = x + tw + 14 > w ? x - tw - 8 : x + 8, by = padT + 4;
        ctx.fillStyle = hexA(c.bg, 0.95); ctx.strokeStyle = c.line; CK.roundRect(ctx, bx, by, tw, th, 3); ctx.fill(); ctx.stroke();
        rows.forEach((r, i) => { ctx.fillStyle = i ? c.text : c.muted; ctx.textAlign = 'left'; ctx.fillText(r, bx + 6, by + 11 + i * 13); });
      }
    };
    CK.bind(el, st.draw);
  }

  // ================================================================ tornado: which assumptions move the answer most
  // rows [{label, lo, hi, note}], base value
  function tornado(el, opt) {
    if (!el) return;
    CK.bind(el, () => {
      const { ctx, w, h } = CK.setup(el), c = CK.colors(), rows = opt.rows, n = rows.length; if (!n) return;
      const padL = Math.min(240, w * 0.44), padR = 16, padT = 20, rowH = (h - padT - 8) / n;
      let lo = Math.min(opt.base, ...rows.map(r => Math.min(r.lo, r.hi))), hi = Math.max(opt.base, ...rows.map(r => Math.max(r.lo, r.hi))); const pad = (hi - lo) * 0.06 || 1; lo -= pad; hi += pad;
      const X = v => padL + (v - lo) / (hi - lo) * (w - padL - padR), bx = X(opt.base);
      ctx.font = MONO_S;
      rows.forEach((r, i) => {
        const y = padT + i * rowH, bh = Math.min(16, rowH * 0.62), yy = y + (rowH - bh) / 2;
        const a = Math.min(r.lo, r.hi), b = Math.max(r.lo, r.hi);
        if (a < opt.base) { ctx.fillStyle = c.down; ctx.fillRect(X(a), yy, Math.max(1, bx - X(a)), bh); }
        if (b > opt.base) { ctx.fillStyle = c.up; ctx.fillRect(bx, yy, Math.max(1, X(b) - bx), bh); }
        ctx.fillStyle = c.text; ctx.textAlign = 'right'; ctx.fillText(r.label.length > 38 ? r.label.slice(0, 37) + '…' : r.label, padL - 8, y + rowH / 2);
        ctx.fillStyle = c.muted; ctx.textAlign = 'right'; ctx.fillText(opt.fmt(a), X(a) - 4, y + rowH / 2); ctx.textAlign = 'left'; ctx.fillText(opt.fmt(b), X(b) + 4, y + rowH / 2);
      });
      ctx.strokeStyle = c.key; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.moveTo(bx + 0.5, padT - 4); ctx.lineTo(bx + 0.5, h - 4); ctx.stroke();
      ctx.fillStyle = c.key; ctx.textAlign = 'center'; ctx.fillText('base ' + opt.fmt(opt.base), bx, 9);
    });
  }

  // ================================================================ radar: one polygon per scenario over several markets
  // axes [{label, max}], series [{name, color, values:[0..1 normalised magnitude], raw:[...]}]
  function radar(el, opt) {
    if (!el) return;
    el._viz = el._viz || {}; const st = el._viz; st.opt = opt;
    if (!st.init) { st.init = true; el.addEventListener('pointermove', e => { const r = el.getBoundingClientRect(); st.hover = { x: e.clientX - r.left, y: e.clientY - r.top }; st.draw(); }); el.addEventListener('pointerleave', () => { st.hover = null; st.draw(); }); }
    st.draw = () => {
      const { ctx, w, h } = CK.setup(el), c = CK.colors(), o = st.opt, n = o.axes.length; if (n < 3) return;
      const cx = w / 2, cy = h / 2 + 4, R = Math.min(w, h) / 2 - 34;
      const P = (i, r) => { const a = -Math.PI / 2 + i / n * Math.PI * 2; return [cx + Math.cos(a) * R * r, cy + Math.sin(a) * R * r]; };
      ctx.font = MONO_S; ctx.strokeStyle = c.grid; ctx.lineWidth = 1;
      [0.25, 0.5, 0.75, 1].forEach(r => { ctx.beginPath(); for (let i = 0; i < n; i++) { const p = P(i, r); i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]); } ctx.closePath(); ctx.stroke(); });
      for (let i = 0; i < n; i++) { const p = P(i, 1), q = P(i, 1.13); ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(p[0], p[1]); ctx.stroke(); ctx.fillStyle = c.muted; ctx.textAlign = Math.abs(q[0] - cx) < 6 ? 'center' : q[0] > cx ? 'left' : 'right'; ctx.fillText(o.axes[i].label, q[0], q[1]); }
      o.series.forEach((s, k) => {
        const col = s.color || c.series[k % 8]; ctx.beginPath(); s.values.forEach((v, i) => { const p = P(i, Math.max(0.02, Math.min(1, v))); i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]); }); ctx.closePath();
        ctx.fillStyle = hexA(col, 0.14); ctx.fill(); ctx.strokeStyle = col; ctx.lineWidth = 1.7; ctx.stroke();
        s.values.forEach((v, i) => { const p = P(i, Math.max(0.02, Math.min(1, v))); ctx.beginPath(); ctx.arc(p[0], p[1], 2.8, 0, 7); ctx.fillStyle = s.raw && s.raw[i] < 0 ? c.down : s.raw ? c.up : col; ctx.fill(); });
      });
      let lx = 8; o.series.forEach((s, k) => { const col = s.color || c.series[k % 8]; ctx.fillStyle = col; ctx.fillRect(lx, 8, 10, 4); ctx.fillStyle = c.muted; ctx.textAlign = 'left'; ctx.fillText(s.name, lx + 14, 10); lx += ctx.measureText(s.name).width + 30; });
      if (st.hover) { // nearest point readout
        let best = null, bd = 16; o.series.forEach(s => s.values.forEach((v, i) => { const p = P(i, Math.max(0.02, Math.min(1, v))), d = Math.hypot(p[0] - st.hover.x, p[1] - st.hover.y); if (d < bd) { bd = d; best = { s, i, p }; } }));
        if (best) { const t = `${best.s.name} · ${o.axes[best.i].label}: ${best.s.raw ? o.fmt(best.s.raw[best.i]) : o.fmt(best.s.values[best.i])}`; CK.label(ctx, t, Math.min(w - 8, best.p[0] + 10), best.p[1] - 12, hexA(c.bg, 0.95), c.text, best.p[0] + 10 + ctx.measureText(t).width > w - 8 ? 'right' : 'left'); }
      }
    };
    CK.bind(el, st.draw);
  }

  // ================================================================ causal river: flows channel → factor → market
  // paths [{nodes:[ids], value}], labels(id) -> text, layerOf(id) -> 0/1/2 ; ribbons coloured by sign of the end effect
  function river(el, opt) {
    if (!el) return;
    CK.bind(el, () => {
      const { ctx, w, h } = CK.setup(el), c = CK.colors(), paths = opt.paths.filter(p => isFinite(p.value) && Math.abs(p.value) > 0); if (!paths.length) return;
      const cols = [[], [], []], seen = [new Set(), new Set(), new Set()];
      paths.forEach(p => p.nodes.forEach(id => { const L = opt.layerOf(id); if (!seen[L].has(id)) { seen[L].add(id); cols[L].push(id); } }));
      const mag = id => paths.filter(p => p.nodes.includes(id)).reduce((s, p) => s + Math.abs(p.value), 0);
      cols.forEach(col => col.sort((a, b) => mag(b) - mag(a)));
      const colX = [16, w / 2 - 55, w - 126], bw = 110, padT = 18, total = Math.max(...cols.map(col => col.reduce((s, id) => s + mag(id), 0))) || 1;
      const scale = (h - padT - 10 - 8 * Math.max(...cols.map(c2 => c2.length))) / total * 0.96;
      const slot = {}; // y cursor per node and side
      cols.forEach((col, li) => { let y = padT; col.forEach(id => { const hgt = Math.max(10, mag(id) * scale); slot[id] = { x: colX[li], y, h: hgt, inY: y, outY: y }; y += hgt + 8; }); });
      ctx.font = MONO_S;
      // ribbons: a path of 3 nodes draws two segments; a longer path is shown as its first, middle and last nodes
      const seq = p => { const L = p.nodes.map(id => ({ id, l: opt.layerOf(id) })); const pick = [L[0]]; for (let l = 1; l <= 2; l++) { const f = L.find(x => x.l === l); if (f) pick.push(f); } return [...new Map(pick.map(x => [x.id, x])).values()]; };
      paths.slice().sort((a, b) => Math.abs(b.value) - Math.abs(a.value)).forEach(p => {
        const s = seq(p), th = Math.max(1.5, Math.abs(p.value) * scale), col = p.value >= 0 ? c.up : c.down;
        for (let k = 0; k < s.length - 1; k++) {
          const A = slot[s[k].id], B = slot[s[k + 1].id]; if (!A || !B) continue;
          const y0 = A.outY, y1 = B.inY; A.outY += th; B.inY += th;
          const x0 = A.x + bw, x1 = B.x, mx = (x0 + x1) / 2;
          ctx.beginPath(); ctx.moveTo(x0, y0); ctx.bezierCurveTo(mx, y0, mx, y1, x1, y1); ctx.lineTo(x1, y1 + th); ctx.bezierCurveTo(mx, y1 + th, mx, y0 + th, x0, y0 + th); ctx.closePath();
          ctx.fillStyle = hexA(col, 0.32); ctx.fill();
        }
      });
      cols.forEach((col, li) => col.forEach(id => {
        const s = slot[id]; ctx.fillStyle = hexA(c.text, 0.12); ctx.fillRect(s.x, s.y, bw, s.h); ctx.fillStyle = li === 0 ? c.key : li === 1 ? c.accent : c.text; ctx.fillRect(li === 2 ? s.x + bw - 3 : s.x, s.y, 3, s.h);
        ctx.fillStyle = c.text; ctx.textAlign = li === 2 ? 'right' : 'left'; ctx.fillText(opt.label(id), li === 2 ? s.x + bw - 8 : s.x + 8, s.y + Math.min(s.h / 2, 8));
      }));
      ctx.fillStyle = c.dim; ctx.textAlign = 'left'; ['WHAT HAPPENS', 'WHAT IT MOVES', 'WHAT YOU OWN'].forEach((t, i) => { ctx.textAlign = i === 2 ? 'right' : 'left'; ctx.fillText(t, i === 2 ? colX[2] + bw : colX[i], 8); });
    });
  }

  // ================================================================ long timeline with event markers
  // points [[t, value]] (optional line), events [{t, label, cat, color, sev}], onPick(event)
  function timeline(el, opt) {
    if (!el) return;
    el._viz = el._viz || {}; const st = el._viz; st.opt = opt;
    if (!st.init) {
      st.init = true;
      el.addEventListener('pointermove', e => { const r = el.getBoundingClientRect(); st.hover = { x: e.clientX - r.left, y: e.clientY - r.top }; st.draw(); });
      el.addEventListener('pointerleave', () => { st.hover = null; st.draw(); });
      el.addEventListener('click', () => { if (st.pickEv && st.opt.onPick) st.opt.onPick(st.pickEv); });
    }
    st.draw = () => {
      const { ctx, w, h } = CK.setup(el), c = CK.colors(), o = st.opt, pts = o.points || [], evs = o.events;
      const padL = 52, padR = 12, padT = 12, laneH = 14, lanes = o.lanes || 4, evH = lanes * laneH + 8, padB = 22, ph = h - padT - padB - evH, pw = w - padL - padR;
      let t0 = o.t0, t1 = o.t1;
      if (t0 == null) { t0 = Math.min(...evs.map(e => e.t), ...(pts.length ? [pts[0][0]] : [])); t1 = Math.max(...evs.map(e => e.t), ...(pts.length ? [U.last(pts)[0]] : [])); }
      const X = t => padL + (t - t0) / (t1 - t0 || 1) * pw; ctx.font = MONO_S;
      // year grid
      const y0 = new Date(t0).getUTCFullYear(), y1 = new Date(t1).getUTCFullYear(), step = (y1 - y0) > 60 ? 10 : (y1 - y0) > 25 ? 5 : (y1 - y0) > 10 ? 2 : 1;
      ctx.strokeStyle = c.grid; ctx.fillStyle = c.muted; ctx.textAlign = 'center';
      for (let y = Math.ceil(y0 / step) * step; y <= y1; y += step) { const x = Math.round(X(Date.UTC(y, 0, 1))) + 0.5; if (x < padL || x > padL + pw) continue; ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, h - padB); ctx.stroke(); ctx.fillText(y, x, h - 8); }
      let lo = 0, hi = 1;
      if (pts.length) {
        const vis = pts.filter(p => p[0] >= t0 && p[0] <= t1); lo = Math.min(...vis.map(p => p[1])); hi = Math.max(...vis.map(p => p[1])); const lg = o.log && lo > 0; const f = v => lg ? Math.log(v) : v; const a = f(lo), b = f(hi), pad = (b - a) * 0.06 || 1;
        const Y = v => padT + (1 - (f(v) - (a - pad)) / (b - a + 2 * pad)) * ph; st.Y = Y;
        ctx.textAlign = 'right'; ctx.fillStyle = c.muted; (lg ? [lo, Math.sqrt(lo * hi), hi] : CK.niceTicks(lo, hi, 4)).forEach(t => { const y = Math.round(Y(t)) + 0.5; ctx.strokeStyle = c.grid; ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + pw, y); ctx.stroke(); ctx.fillText(U.fmt(t, hi > 1000 ? 0 : hi > 20 ? 1 : 2), padL - 6, y); });
        ctx.beginPath(); let s = false; vis.forEach(p => { const x = X(p[0]), y = Y(p[1]); s ? ctx.lineTo(x, y) : (ctx.moveTo(x, y), s = true); }); ctx.strokeStyle = c.accent; ctx.lineWidth = 1.4; ctx.stroke();
      }
      // event lanes
      const base = h - padB - evH; ctx.strokeStyle = c.line; ctx.beginPath(); ctx.moveTo(padL, base + 0.5); ctx.lineTo(padL + pw, base + 0.5); ctx.stroke();
      const laneEnd = new Array(lanes).fill(-1e9); let best = null, bd = 9;
      evs.slice().sort((p, q) => p.t - q.t).forEach(e => {
        if (e.t < t0 || e.t > t1) return; const x = X(e.t); let ln = laneEnd.findIndex(v => x - v > 7); if (ln < 0) ln = laneEnd.indexOf(Math.min(...laneEnd)); laneEnd[ln] = x;
        const y = base + 8 + ln * laneH, col = e.color || c.key, r = 2.5 + (e.sev || 1) * 0.9;
        if (pts.length && o.drop !== false && st.Y) { ctx.strokeStyle = hexA(col, 0.09); ctx.beginPath(); ctx.moveTo(x + 0.5, padT); ctx.lineTo(x + 0.5, base); ctx.stroke(); }
        ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fillStyle = col; ctx.fill();
        const d = st.hover ? Math.hypot(st.hover.x - x, st.hover.y - y) : 1e9; if (d < bd) { bd = d; best = { e, x, y }; }
        e._x = x; e._y = y;
      });
      st.pickEv = best ? best.e : null; el.style.cursor = best ? 'pointer' : 'default';
      if (o.selected) { const e = evs.find(q => q.id === o.selected); if (e && e._x != null) { ctx.strokeStyle = c.key; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(e._x, e._y, 8, 0, 7); ctx.stroke(); } }
      if (best) { const t = `${new Date(best.e.t).getUTCFullYear()} · ${best.e.label}`; ctx.font = MONO_S; const tw = ctx.measureText(t).width + 12, bx = Math.min(w - tw - 4, Math.max(4, best.x - tw / 2)), by = Math.max(4, best.y - 30); ctx.fillStyle = hexA(c.bg, 0.96); ctx.strokeStyle = c.line; CK.roundRect(ctx, bx, by, tw, 18, 3); ctx.fill(); ctx.stroke(); ctx.fillStyle = c.text; ctx.textAlign = 'left'; ctx.fillText(t, bx + 6, by + 9); }
    };
    CK.bind(el, st.draw);
  }

  return { network3d, surface3d, fan, tornado, radar, river, timeline, signedColor, heat, hexA };
})();
