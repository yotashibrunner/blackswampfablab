(function () {
  const G = window.GF;
  const fmt = c => '$' + (c / 100).toFixed(2);
  const val = (form, name) => { const el = form.querySelector(`[name="${name}"]:checked`) || form.querySelector(`[name="${name}"]`); return el ? el.value : ''; };
  const NS = 'http://www.w3.org/2000/svg';
  const el = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };
  const ink = '#1E2A24', moss = '#DCE3D9', body = '#3A403D';

  // ---------- single bins ----------
  const bf = document.getElementById('bin-form');
  const binSvg = document.getElementById('bin-svg');
  function drawBin() {
    const s = G.sizes.find(x => x.size === val(bf, 'size')) || G.sizes[0];
    const color = G.swatches[val(bf, 'color')] || '#8C918D';
    const scoop = val(bf, 'style') === G.styles[0];
    const maxU = Math.max(...G.sizes.map(x => Math.max(x.w, x.d)), 4);
    const cell = 260 / maxU, W = s.w * cell, D = s.d * cell, x = (300 - W) / 2, y = (300 - D) / 2;
    binSvg.innerHTML = '';
    for (let i = 0; i <= maxU; i++) {
      binSvg.appendChild(el('line', { x1: 20 + i * cell, y1: 20, x2: 20 + i * cell, y2: 280, stroke: moss, 'stroke-width': 1 }));
      binSvg.appendChild(el('line', { x1: 20, y1: 20 + i * cell, x2: 280, y2: 20 + i * cell, stroke: moss, 'stroke-width': 1 }));
    }
    binSvg.appendChild(el('rect', { x, y, width: W, height: D, rx: 6, fill: body }));
    binSvg.appendChild(el('rect', { x: x + 3, y: y + 3, width: W - 6, height: D - 6, rx: 4, fill: 'none', stroke: color, 'stroke-width': 6 }));
    binSvg.appendChild(el('rect', { x: x + 9, y: y + 9, width: W - 18, height: D - 18, rx: 3, fill: '#2B302D' }));
    if (scoop) binSvg.appendChild(el('rect', { x: x + 9, y: y + D - 9 - Math.min(26, D * 0.22), width: W - 18, height: Math.min(26, D * 0.22), rx: 3, fill: '#4A514D' }));
    const t = el('text', { x: 150, y: 296, 'text-anchor': 'middle', 'font-size': 12, fill: '#5D6A63', 'font-family': 'inherit' });
    t.textContent = s.size + ' bin, front toward bottom'; binSvg.appendChild(t);
    const qty = Math.max(1, parseInt(val(bf, 'qty'), 10) || 1);
    document.getElementById('bin-total').textContent = fmt(s.price * qty);
  }
  if (bf) {
    bf.addEventListener('input', drawBin); bf.addEventListener('change', drawBin);
    document.getElementById('bin-add').addEventListener('click', () => {
      RRCart.add({ kind: 'bin', size: val(bf, 'size'), color: val(bf, 'color'), style: val(bf, 'style'), qty: Math.max(1, parseInt(val(bf, 'qty'), 10) || 1) });
      document.getElementById('bin-added').hidden = false;
    });
    drawBin();
  }

  // ---------- custom drawer ----------
  const df = document.getElementById('drawer-form');
  const dSvg = document.getElementById('drawer-svg');
  const sum = document.getElementById('drawer-sum');
  const err = document.getElementById('drawer-err');
  const addBtn = document.getElementById('drawer-add');
  const mm = v => v.toFixed(1);
  function drawDrawer() {
    const w = parseFloat(val(df, 'w')), d = parseFloat(val(df, 'd')), h = parseFloat(val(df, 'h'));
    const fill = val(df, 'fill');
    const magEl = df.querySelector('[name=magnets]'), magnets = !!(magEl && magEl.checked);
    df.querySelector('.bins-opts').hidden = fill !== 'full';
    dSvg.innerHTML = ''; err.hidden = true; addBtn.disabled = true;
    const tbl = document.getElementById('drawer-tiles'); if (tbl) tbl.innerHTML = '';
    if (!(w >= 3 && d >= 3)) { sum.innerHTML = '<div><dt>Grid</dt><dd>Enter your drawer size</dd></div>'; document.getElementById('drawer-total').textContent = '-'; return; }
    if (w > 72 || d > 72) { err.hidden = false; err.textContent = 'For drawers over 72 inches, request a quote instead.'; return; }
    // Same layout as the Baseplate Builder: x = width across the front, y = depth.
    const p = GFCore.plan(w * 25.4, d * 25.4, G.plate);
    if (p.error) { sum.innerHTML = ''; err.hidden = false; err.textContent = p.error; document.getElementById('drawer-total').textContent = '-'; return; }
    const m = 14, s = Math.min((400 - 2 * m) / p.L, (300 - 2 * m) / p.W);
    const ox = (400 - p.L * s) / 2, oy = (300 - p.W * s) / 2;
    const X = x => ox + x * s, Y = y => oy + (p.W - y) * s; // front edge at the bottom
    dSvg.appendChild(el('rect', { x: X(0), y: Y(p.W), width: p.L * s, height: p.W * s, fill: '#C9D1C5' })); // solid border
    const rim = G.swatches[val(df, 'color')] || '#8C918D';
    for (let i = 0; i < p.nx; i++) for (let j = 0; j < p.ny; j++) {
      const x = p.padx + i * 42, y = p.pady + j * 42;
      dSvg.appendChild(el('rect', { x: X(x + 3), y: Y(y + 39), width: 36 * s, height: 36 * s, rx: 4 * s,
        fill: fill === 'full' ? '#3A403D' : '#F7F8F5', stroke: fill === 'full' ? rim : '#AEB9AA', 'stroke-width': fill === 'full' ? Math.max(1, 3 * s) : 1 }));
    }
    for (const t of p.tiles) {
      dSvg.appendChild(el('rect', { x: X(t.x), y: Y(t.y + t.h), width: t.w * s, height: t.h * s, fill: 'none', stroke: ink, 'stroke-width': 2 }));
      if (p.tiles.length > 1) {
        const lb = el('text', { x: X(t.x + t.w / 2), y: Y(t.y + t.h / 2) + 5, 'text-anchor': 'middle', 'font-size': Math.max(11, Math.min(15, 14 * s * 3)), 'font-weight': 600, fill: fill === 'full' ? '#fff' : ink, 'paint-order': 'stroke', stroke: fill === 'full' ? '#3A403D' : '#F7F8F5', 'stroke-width': 3 });
        lb.textContent = 'R' + t.row + '-C' + t.col; dSvg.appendChild(lb);
      }
    }
    const tooShallow = fill === 'full' && h > 0 && h < G.minHeightIn;
    const area = (w * d) / 144, rate = (fill === 'plate' ? G.ratePlate : G.rateFull) + (magnets ? G.rateMagnets : 0);
    const each = Math.max(G.min, Math.round(rate * area)), qty = Math.max(1, parseInt(val(df, 'qty'), 10) || 1);
    sum.innerHTML = [
      ['Grid', `${p.nx} x ${p.ny} (${p.nx * p.ny} squares)`],
      ['Edge border', `${mm(p.padx)} mm left and right, ${mm(p.pady)} mm front and back`],
      ['Baseplate', `${p.tiles.length} printed tile${p.tiles.length > 1 ? 's' : ''}, butted together`],
      ['Area', `${area.toFixed(2)} sq ft`],
      ['Price', `${fmt(each)} per drawer${each === G.min && rate * area < G.min ? ' (minimum)' : ''}`],
    ].map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
    if (tbl) tbl.innerHTML = '<tr><th>Tile</th><th>Squares</th><th>Size (mm)</th></tr>' + p.tiles.slice().sort((a, b) => a.row - b.row || a.col - b.col).map(t => `<tr><td>R${t.row}-C${t.col}</td><td>${t.cx} x ${t.cy}</td><td>${mm(t.w)} x ${mm(t.h)}</td></tr>`).join('');
    document.getElementById('drawer-total').textContent = fmt(each * qty);
    if (!(h > 0)) { err.hidden = false; err.textContent = 'Enter the inside height of the drawer.'; return; }
    if (tooShallow) { err.hidden = false; err.textContent = `${h}" is too shallow for 6U bins (needs ${G.minHeightIn}"). Choose baseplate only.`; return; }
    addBtn.disabled = false;
  }
  if (df) {
    df.addEventListener('input', drawDrawer); df.addEventListener('change', drawDrawer);
    addBtn.addEventListener('click', () => {
      RRCart.add({ kind: 'drawer', w: parseFloat(val(df, 'w')), d: parseFloat(val(df, 'd')), h: parseFloat(val(df, 'h')), fill: val(df, 'fill'), magnets: !!(df.querySelector('[name=magnets]') || {}).checked,
        color: val(df, 'color'), style: val(df, 'style'), notes: (df.querySelector('[name=notes]').value || '').trim(), qty: Math.max(1, parseInt(val(df, 'qty'), 10) || 1) });
      document.getElementById('drawer-added').hidden = false;
    });
    drawDrawer();
  }
})();
