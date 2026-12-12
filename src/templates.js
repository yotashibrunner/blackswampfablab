// Print template catalog. Each template turns a few text fields into
// print-ready files: a 2-color part (base + raised lettering/border) and,
// for signs, a slotted stand. Output: 3MF (Bambu-ready, parts split by
// color), STLs, PNG-able SVG preview, and a work order.
//
// Add a design: add an entry to TEMPLATES with fields + a build() that
// returns 2D cross-sections. The order pipeline maps Etsy SKUs to `sku`.
const fs = require('fs');
const opentype = require('opentype.js');
const core = require('../public/baseplate-core.js');

// ---------- fonts (all OFL, from @fontsource) ----------
const ab = f => { const b = fs.readFileSync(f); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); };
const loadFont = p => opentype.parse(ab(require.resolve(p)));
const FONTS = {
  block: loadFont('@fontsource/roboto-condensed/files/roboto-condensed-latin-700-normal.woff'),
  serif: loadFont('@fontsource/playfair-display/files/playfair-display-latin-700-normal.woff'),
  script: loadFont('@fontsource/dancing-script/files/dancing-script-latin-700-normal.woff'),
  vibes: loadFont('@fontsource/great-vibes/files/great-vibes-latin-400-normal.woff'),
  garamond: loadFont('@fontsource/cormorant-garamond/files/cormorant-garamond-latin-700-normal.woff'),
};
// Event collection (banquet halls): arch silhouette, fine double rule, diamond divider.
const EV_COLORS = { 'White / Gold': ['#f6f3ec', '#c9a23f'], 'Black / Gold': ['#1d1d1d', '#c9a23f'], 'White / Black': ['#f6f3ec', '#1d1d1d'], 'Sage / Ivory': ['#9bab8f', '#f6f3ec'], 'Blush / Rose gold': ['#f3d9d3', '#b76e79'], 'Navy / Gold': ['#1f2a44', '#c9a23f'], 'Black / White': ['#1d1d1d', '#f6f3ec'] };
const archShape = (k, W, H) => k.poly([...k.arc(0, H / 2 - W / 2, W / 2, 0, 180, 72), [-W / 2, -H / 2], [W / 2, -H / 2]]);
const band = (s, inset, wd) => s.offset(-inset, 'Round').subtract(s.offset(-inset - wd, 'Round'));
const divider = (k, w, y, t = 0.9) => { const d = 2.4; return k.union([k.rrect(w / 2 - d - 2, t, t / 2, -(w / 2 + d + 2) / 2, y), k.rrect(w / 2 - d - 2, t, t / 2, (w / 2 + d + 2) / 2, y), k.poly([[0, y + d], [d, y], [0, y - d], [-d, y]])]); };

let wasmP = null;
const wasm = () => (wasmP ||= import('manifold-3d').then(async m => { const w = await m.default(); w.setup(); return w; }));

// ---------- 2D helpers ----------
function textPolys(txt, font) {
  // glyph by glyph (opentype.js shaping chokes on some GSUB tables)
  const cmds = [], scale = 100 / font.unitsPerEm; let adv = 0, prev = null;
  for (const ch of txt) {
    const g = font.charToGlyph(ch);
    if (prev) adv += font.getKerningValue(prev, g) * scale;
    cmds.push(...g.getPath(adv, 0, 100).commands);
    adv += g.advanceWidth * scale; prev = g;
  }
  const polys = []; let cur = null, x = 0, y = 0;
  const pt = (px, py) => cur.push([px, -py]);
  for (const c of cmds) {
    if (c.type === 'M') { cur = []; polys.push(cur); x = c.x; y = c.y; pt(x, y); }
    else if (c.type === 'L') { x = c.x; y = c.y; pt(x, y); }
    else if (c.type === 'Q') { for (let i = 1; i <= 8; i++) { const t = i / 8, u = 1 - t; pt(u * u * x + 2 * u * t * c.x1 + t * t * c.x, u * u * y + 2 * u * t * c.y1 + t * t * c.y); } x = c.x; y = c.y; }
    else if (c.type === 'C') { for (let i = 1; i <= 10; i++) { const t = i / 10, u = 1 - t; pt(u * u * u * x + 3 * u * u * t * c.x1 + 3 * u * t * t * c.x2 + t * t * t * c.x, u * u * u * y + 3 * u * u * t * c.y1 + 3 * u * t * t * c.y2 + t * t * t * c.y); } x = c.x; y = c.y; }
  }
  return polys.filter(p => p.length >= 3);
}

// Text fitted inside maxW x maxH, centered at (cx, cy). `grow` thickens thin
// strokes (mm) so small script still prints with a 0.4 nozzle.
function makeKit(w) {
  const { CrossSection } = w;
  const text = (txt, font, maxW, maxH, cx, cy, grow = 0) => {
    if (!txt) return null;
    let cs = new CrossSection(textPolys(txt, font), 'NonZero');
    if (cs.isEmpty()) return null;
    const b = cs.bounds(), bw = b.max[0] - b.min[0], bh = b.max[1] - b.min[1];
    const s = Math.min(maxW / bw, maxH / bh);
    cs = cs.translate([-(b.min[0] + b.max[0]) / 2, -(b.min[1] + b.max[1]) / 2]).scale([s, s]);
    if (grow) cs = cs.offset(grow, 'Round');
    return cs.simplify(0.01).translate([cx, cy]);
  };
  const rrect = (W, H, r, cx = 0, cy = 0) => {
    const pts = [], k = 12, hx = W / 2 - r, hy = H / 2 - r;
    for (const [x0, y0, a0] of [[hx, hy, 0], [-hx, hy, 90], [-hx, -hy, 180], [hx, -hy, 270]])
      for (let i = 0; i <= k; i++) { const a = (a0 + 90 * i / k) * Math.PI / 180; pts.push([cx + x0 + r * Math.cos(a), cy + y0 + r * Math.sin(a)]); }
    return new CrossSection([pts]);
  };
  const ring = (W, H, r, inset, width) => rrect(W - 2 * inset, H - 2 * inset, Math.max(r - inset, 0.5))
    .subtract(rrect(W - 2 * (inset + width), H - 2 * (inset + width), Math.max(r - inset - width, 0.5)));
  const circle = (r, cx = 0, cy = 0) => CrossSection.circle(r, 64).translate([cx, cy]);
  const heart = W => {
    const pts = [];
    for (let i = 0; i < 160; i++) {
      const t = i / 160 * 2 * Math.PI;
      pts.push([16 * Math.sin(t) ** 3, 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)]);
    }
    let area = 0; for (let i = 0; i < pts.length; i++) { const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % pts.length]; area += x1 * y2 - x2 * y1; }
    if (area < 0) pts.reverse();
    const cs = new CrossSection([pts]), b = cs.bounds(), s = W / (b.max[0] - b.min[0]);
    return cs.translate([0, -(b.min[1] + b.max[1]) / 2]).scale([s, s]);
  };
  const stroke = (pts, wd) => { // thick polyline -> union of segment capsules
    let out = null;
    for (let i = 0; i < pts.length - 1; i++) {
      const [x1, y1] = pts[i], [x2, y2] = pts[i + 1], dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy) || 1e-6, nx = -dy / L * wd / 2, ny = dx / L * wd / 2;
      let seg = new CrossSection([[[x1 + nx, y1 + ny], [x1 - nx, y1 - ny], [x2 - nx, y2 - ny], [x2 + nx, y2 + ny]]]); // CCW
      seg = seg.add(CrossSection.circle(wd / 2, 16).translate([x2, y2]));
      if (i === 0) seg = seg.add(CrossSection.circle(wd / 2, 16).translate([x1, y1]));
      out = out ? out.add(seg) : seg;
    }
    return out;
  };
  const arc = (cx, cy, r, a0, a1, n = 40) => Array.from({ length: n + 1 }, (_, i) => { const a = (a0 + (a1 - a0) * i / n) * Math.PI / 180; return [cx + r * Math.cos(a), cy + r * Math.sin(a)]; });
  const ellipse = (rx, ry, cx = 0, cy = 0) => new CrossSection([Array.from({ length: 96 }, (_, i) => { const a = i / 96 * 2 * Math.PI; return [cx + rx * Math.cos(a), cy + ry * Math.sin(a)]; })]);
  const poly = pts => { let a = 0; for (let i = 0; i < pts.length; i++) { const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % pts.length]; a += x1 * y2 - x2 * y1; } return new CrossSection([a < 0 ? [...pts].reverse() : pts]); };
  const union = list => list.filter(Boolean).reduce((a, c) => (a ? a.add(c) : c), null);
  return { text, rrect, ring, circle, heart, union, stroke, arc, ellipse, poly, CS: CrossSection };
}

// Slotted stand for signs: wedge block, slot tilted back 8 degrees.
// Tall signs (>= 130 mm): taller block with a deeper slot and gentler lean,
// slot moved forward so the sign's weight sits over the middle, plus two
// low outrigger feet at the ends running front-to-back (~36% of sign height)
// so it can't tip forward or back.
const FOOT = h => Math.min(80, Math.round(h * 0.36));
function stand(w, len, thick, signH = 0) {
  const { Manifold, CrossSection } = w;
  const tall = signH >= 130;
  const D = tall ? 32 : 34, H = tall ? 19 : 15, top = tall ? 20 : 18;
  const tilt = tall ? 5 : 8, depth = tall ? 11 : 7;
  const fwd = tall ? -(signH / 2) * Math.sin(tilt * Math.PI / 180) * 0.8 : 0; // -y = front
  const prof = new CrossSection([[[-D / 2, 0], [D / 2, 0], [top / 2, H], [-top / 2, H]]]); // (y,z) profile
  let block = Manifold.extrude(prof, len).rotate([90, 0, 90]).translate([-len / 2, 0, 0]);
  if (tall) {
    const F = FOOT(signH), fw = 10, fh = 5;
    for (const sx of [-1, 1]) block = block.add(Manifold.cube([fw, F, fh], true).translate([sx * (len / 2 - fw / 2), 0, fh / 2]));
  }
  const slotW = thick + 0.4;
  const slot = Manifold.cube([len + 2, slotW, 30], true).translate([0, 0, 15 + H - depth]).rotate([-tilt, 0, 0]).translate([0, fwd, 0]);
  block = block.subtract(slot);
  return block;
}

// Helical thread (eccentric circle extruded with twist). Mates with zero
// interference when phased; P = pitch mm.
const THREAD = { P: 2.5, r: 5.2, e: 0.6, clr: 0.35 };
function thread(w, rad, len) {
  const prof = w.CrossSection.circle(rad, 64).translate([THREAD.e, 0]);
  return w.Manifold.extrude(prof, len, Math.ceil(len / 0.15), -360 * len / THREAD.P);
}
// Face-down two-color part: the design is inlaid flush into the face, which
// prints on the bed (mirrored), so no supports and a smooth or textured face.
function inlaySolid(w, base2d, raised2d, T, inlay = 0.6) {
  const mb = base2d.mirror([1, 0]).simplify(0.01), mr = raised2d.mirror([1, 0]).intersect(mb).simplify(0.01);
  const raised = w.Manifold.extrude(mr, inlay);
  const base = w.Manifold.extrude(mb, T).subtract(raised);
  return { base, raised };
}

const FONT_STYLES = { script: 'Script names', serif: 'Classic serif' };
// paw print about `w` mm wide centered at (cx, cy)
const paw = (k, w, cx, cy) => {
  const u = w / 10;
  return k.union([k.ellipse(3.3 * u, 2.7 * u, cx, cy - 1.6 * u),
    k.ellipse(1.25 * u, 1.55 * u, cx - 3.6 * u, cy + 1.3 * u), k.ellipse(1.25 * u, 1.55 * u, cx - 1.3 * u, cy + 3.3 * u),
    k.ellipse(1.25 * u, 1.55 * u, cx + 1.3 * u, cy + 3.3 * u), k.ellipse(1.25 * u, 1.55 * u, cx + 3.6 * u, cy + 1.3 * u)]);
};

// ---------- catalog ----------
const TEMPLATES = {
  plate: {
    name: 'License plate ornament / keychain', sku: 'BSFL-PLATE',
    fields: [
      { key: 'top', label: 'Top line', max: 16, def: 'NORTH POLE' },
      { key: 'main', label: 'Plate text', max: 10, def: 'ABC 123', req: true },
      { key: 'bottom', label: 'Bottom line', max: 16, def: '2026' },
    ],
    sizes: { ornament: 'Ornament 90 x 45 mm (3.5")', keychain: 'Keychain 60 x 30 mm (2.4")' },
    colors: { 'White / Red': ['#f2f2f2', '#c8102e'], 'White / Navy': ['#f2f2f2', '#1f3a93'], 'Black / Silver': ['#1d1d1d', '#c0c0c0'], 'Yellow / Black': ['#f5c400', '#1d1d1d'], 'Black / Gold': ['#1d1d1d', '#c9a23f'] },
    upper: true,
    build(k, v, size) {
      const S = size === 'keychain' ? { W: 60, H: 30, T: 2.4, R: 0.8, BW: 1.4, CR: 3.5, TAB: 9 } : { W: 90, H: 45, T: 2.4, R: 1.0, BW: 2.0, CR: 5.0, TAB: 11 };
      const tabY = S.H / 2 + S.TAB / 2 - 1.5, fieldW = S.W - 2 * (1.2 + S.BW) - 4;
      const base = k.rrect(S.W, S.H, S.CR).add(k.circle(S.TAB / 2, 0, tabY)).add(k.rrect(S.TAB, 3, 0.5, 0, S.H / 2 - 1.5)).subtract(k.circle(2.25, 0, tabY));
      const raised = k.union([k.ring(S.W, S.H, S.CR, 1.2, S.BW),
        k.text(v.main, FONTS.block, fieldW, S.H * 0.40, 0, -S.H * 0.02),
        k.text(v.top, FONTS.block, fieldW * 0.62, S.H * 0.13, 0, S.H * 0.315),
        k.text(v.bottom, FONTS.block, fieldW * 0.62, S.H * 0.13, 0, -S.H * 0.335)]);
      return { base, raised, T: S.T, R: S.R, W: S.W, H: S.H + S.TAB };
    },
  },

  table_number: {
    fillFirst: 'Table',
    name: 'Wedding table number + stand', sku: 'BSFL-TABLE',
    fields: [
      { key: 'label', label: 'Top word', max: 12, def: 'Table' },
      { key: 'number', label: 'Number / name', max: 10, def: '12', req: true },
      { key: 'names', label: 'Names', max: 28, def: 'Emma & Jake' },
      { key: 'date', label: 'Date', max: 16, def: '06.14.2027' },
    ],
    sizes: { std: '4 x 6 in sign (100 x 150 mm) + stand', small: '3.5 x 5 in sign (88 x 127 mm) + stand' },
    colors: { 'White / Gold': ['#f6f3ec', '#c9a23f'], 'Black / Gold': ['#1d1d1d', '#c9a23f'], 'White / Sage': ['#f6f3ec', '#7d9473'], 'White / Black': ['#f6f3ec', '#1d1d1d'], 'Blush / Rose gold': ['#f3d9d3', '#b76e79'], 'Navy / Silver': ['#1f2a44', '#c0c0c0'] },
    style: true,
    build(k, v, size, style) {
      const W = size === 'small' ? 88 : 100, H = size === 'small' ? 127 : 150, f = H / 150;
      const T = 3.0, R = 1.0, names = style === 'serif' ? FONTS.serif : FONTS.script;
      const base = k.rrect(W, H, 6);
      const isNum = /^\d{1,3}$/.test(v.number);
      const raised = k.union([k.ring(W, H, 6, 4, 1.4), k.ring(W, H, 6, 7, 0.6),
        k.text(v.label, FONTS.serif, W * 0.45, 11 * f, 0, 52 * f, 0.1),
        k.text(v.number, FONTS.serif, W * (isNum ? 0.62 : 0.78), (isNum ? 62 : 26) * f, 0, 10 * f, 0.1),
        k.text(v.names, names, W * 0.74, 15 * f, 0, -38 * f, 0.18),
        k.text(v.date, FONTS.serif, W * 0.42, 6.5 * f, 0, -57 * f, 0.1)]);
      return { base, raised, T, R, W, H, stand: Math.round(W * 0.62) };
    },
  },

  arch_table: {
    fillFirst: 'Table',
    name: 'Arch table number with stand (event collection)', sku: 'BSFL-ARCH',
    fields: [
      { key: 'label', label: 'Script word on top', max: 12, def: 'Table' },
      { key: 'number', label: 'Number or table name', max: 10, def: '12', req: true },
      { key: 'names', label: 'Names or venue', max: 26, def: 'Emma & Jake' },
      { key: 'date', label: 'Date', max: 16, def: '06.14.2027' },
    ],
    sizes: { std: 'Arch 4.3 x 6.5 in (110 x 165 mm) + stand', small: 'Arch 3.5 x 5.2 in (88 x 132 mm) + stand' },
    colors: EV_COLORS,
    build(k, v, size) {
      const sm = size === 'small', W = sm ? 88 : 110, H = sm ? 132 : 165, f = W / 110, T = 3.0, R = 1.0;
      const base = archShape(k, W, H);
      const isNum = /^\d{1,3}$/.test(v.number);
      const raised = k.union([band(base, 3.5 * f, 1.4), band(base, 6.6 * f, 0.6),
        k.text(v.label, FONTS.vibes, W * 0.5, 17 * f, 0, 44 * f, 0.22),
        k.text(v.number, isNum ? FONTS.serif : FONTS.garamond, W * (isNum ? 0.6 : 0.74), (isNum ? 54 : 24) * f, 0, 6 * f, 0.1),
        divider(k, W * 0.5, -32 * f),
        k.text(v.names, FONTS.vibes, W * 0.72, 13 * f, 0, -46 * f, 0.22),
        k.text(v.date && v.date.toUpperCase(), FONTS.garamond, W * 0.38, 5.6 * f, 0, -62 * f, 0.08)].filter(Boolean)).intersect(base.offset(-0.3));
      return { base, raised, T, R, W, H, stand: Math.round(W * 0.66) };
    },
  },
  memorial_sign: {
    name: 'In loving memory sign with stand (event collection)', sku: 'BSFL-MEMORY',
    fields: [
      { key: 'title', label: 'Script title', max: 18, def: 'In Loving Memory', req: true },
      { key: 'names', label: 'Names, separated by commas (up to 4)', max: 80, def: 'Grandpa Joe, Nana Rose' },
      { key: 'sub', label: 'Small line', max: 34, def: 'Always with us' },
    ],
    sizes: { std: 'Arch 5 x 7 in (127 x 178 mm) + stand' },
    colors: EV_COLORS,
    build(k, v) {
      const W = 127, H = 178, T = 3.0, R = 1.0;
      const base = archShape(k, W, H);
      const names = String(v.names || '').split(',').map(x => x.trim()).filter(Boolean).slice(0, 4);
      const lh = names.length > 2 ? 11 : 13, top = -15 + (names.length - 1) * lh / 2;
      const raised = k.union([band(base, 3.5, 1.4), band(base, 6.6, 0.6),
        k.heart(14).translate([0, 50]),
        k.text(v.title, FONTS.vibes, W * 0.76, 20, 0, 28, 0.22),
        divider(k, W * 0.45, 14),
        ...names.map((n, i) => k.text(n.toUpperCase(), FONTS.garamond, W * 0.8, lh * 0.55, 0, top - i * lh, 0.08)),
        divider(k, W * 0.45, -44),
        k.text(v.sub, FONTS.vibes, W * 0.72, 11, 0, -58, 0.2)].filter(Boolean)).intersect(base.offset(-0.3));
      return { base, raised, T, R, W, H, stand: 84 };
    },
  },
  script_sign: {
    name: 'Sweetheart table script sign with stand (event collection)', sku: 'BSFL-SWEET',
    fields: [
      { key: 'top', label: 'Script words', max: 20, def: 'Mr & Mrs', req: true },
      { key: 'sub', label: 'Small line (names, date)', max: 30, def: 'THE MILLERS · 06.14.27' },
    ],
    sizes: { std: 'About 9.5 in (240 mm) wide + stand', small: 'About 7 in (180 mm) wide + stand' },
    colors: EV_COLORS,
    build(k, v, size) {
      const W = size === 'small' ? 180 : 240, sc = W / 240, T = 3.2, R = 1.0;
      const t1 = k.text(v.top, FONTS.vibes, W - 8, 70 * sc, 0, 14 * sc, 0.4);
      const b1 = t1.bounds(), barY = b1.min[1] - 6 * sc;
      const sub = v.sub ? k.text(v.sub.toUpperCase(), FONTS.garamond, W * 0.62, 7.5 * sc, 0, barY - 9 * sc, 0.1) : null;
      const plate = k.rrect(W * 0.7, 18 * sc, 3, 0, barY - 9 * sc);
      let outline = k.union([t1.offset(3 * sc + 0.6, 'Round'), plate]);
      const cl = 6 * sc + 1;
      outline = outline.offset(cl, 'Round').offset(-cl, 'Round');
      const raised = k.union([t1, sub, sub && k.ring(W * 0.7, 18 * sc, 3, 1.6, 0.6).translate([0, barY - 9 * sc])].filter(Boolean));
      const bb = outline.bounds();
      return { base: outline, raised, T, R, W: bb.max[0] - bb.min[0], H: bb.max[1] - bb.min[1], stand: Math.round(W * 0.55),
        note: 'Freestanding script: the stand grips the name plate along the bottom.' };
    },
  },
  event_sign: {
    name: 'Event arch sign with stand: cards & gifts, guest book, drinks, unplugged (event collection)', sku: 'BSFL-EVSIGN',
    fields: [
      { key: 'title', label: 'Script title', max: 22, def: 'Cards & Gifts', req: true },
      { key: 'l1', label: 'Line 1', max: 28, def: '' },
      { key: 'l2', label: 'Line 2', max: 28, def: '' },
      { key: 'l3', label: 'Line 3', max: 28, def: '' },
      { key: 'sub', label: 'Small script line', max: 36, def: 'Thank you for celebrating with us' },
    ],
    sizes: { s57: 'Arch 5 x 7 in (127 x 178 mm) + stand', s810: 'Arch 8 x 10 in (203 x 254 mm) + stand' },
    colors: EV_COLORS,
    build(k, v, size) {
      const big = size === 's810', W = big ? 203 : 127, H = big ? 254 : 178, f = W / 127, T = big ? 3.6 : 3.0, R = 1.0;
      const base = archShape(k, W, H);
      const lines = [v.l1, v.l2, v.l3].filter(Boolean);
      const lh = 12 * f, ly = -12 * f + (lines.length - 1) * lh / 2;
      const titleY = lines.length ? 30 * f : 12 * f;
      const raised = k.union([band(base, 3.5 * f, 1.4 * f), band(base, 6.6 * f, 0.6 * f),
        k.text(v.title, FONTS.vibes, W * 0.78, (lines.length ? 26 : 34) * f, 0, titleY, 0.25),
        divider(k, W * 0.45, titleY - (lines.length ? 20 : 26) * f, 0.9 * f),
        ...lines.map((t, i) => k.text(t.toUpperCase(), FONTS.garamond, W * 0.74, lh * 0.5, 0, ly - i * lh, 0.08)),
        lines.length ? divider(k, W * 0.45, -44 * f, 0.9 * f) : null,
        k.text(v.sub, FONTS.vibes, W * 0.7, 10 * f, 0, (lines.length ? -58 : -34) * f, 0.2)].filter(Boolean)).intersect(base.offset(-0.3));
      return { base, raised, T, R, W, H, stand: Math.round(W * 0.66) };
    },
  },
  rim_card: {
    name: 'Glass rim place card (event collection)', sku: 'BSFL-RIM', sizeLabel: 'Style',
    fields: [
      { key: 'name', label: 'Guest name', max: 18, def: 'Sarah', req: true },
      { key: 'sub', label: 'Table or meal line', max: 14, def: 'Table 4' },
    ],
    sizes: { scallop: 'Scalloped round 52 mm, slips on a glass rim', arch: 'Mini arch 40 x 56 mm, slips on a glass rim' },
    colors: EV_COLORS,
    build(k, v, size) {
      const T = 2.0, R = 0.8;
      let base, H;
      if (size === 'arch') { H = 56; base = archShape(k, 40, H); }
      else { H = 52; const pts = []; for (let i = 0; i < 240; i++) { const a = i / 240 * 2 * Math.PI, r = 24.5 + 1.6 * Math.cos(12 * a); pts.push([r * Math.sin(a), r * Math.cos(a)]); } base = k.poly(pts); }
      const W = size === 'arch' ? 40 : 52, top = H / 2;
      // slot from the bottom edge: the card sits upright on the rim, text reads to the guest
      const sy = -top + 6;
      base = base.subtract(k.rrect(2.8, 16, 1.4, 0, sy));
      const raised = k.union([band(base.add(k.rrect(2.8, 16, 0, 0, sy)), 2.2, 0.7).subtract(k.rrect(7, 19, 2, 0, sy)),
        k.text(v.name, FONTS.vibes, W * 0.78, 12, 0, size === 'arch' ? 6 : 7, 0.22),
        k.text(v.sub && v.sub.toUpperCase(), FONTS.garamond, W * 0.5, 4.4, 0, size === 'arch' ? -6 : -5, 0.08)].filter(Boolean)).intersect(base.offset(-0.3));
      return { base, raised, T, R, W, H, note: 'The slot at the bottom slips over the rim of a wine or water glass; the card stands up above the rim.' };
    },
  },
  place_card: {
    name: 'Place card / escort card', sku: 'BSFL-PLACE',
    fields: [
      { key: 'name', label: 'Guest name', max: 24, def: 'Sarah Miller', req: true },
      { key: 'sub', label: 'Second line (table, meal)', max: 20, def: 'Table 4' },
    ],
    sizes: { flat: 'Card 90 x 40 mm, lays flat', stand: 'Card 90 x 40 mm + mini stand' },
    colors: { 'White / Gold': ['#f6f3ec', '#c9a23f'], 'Black / Gold': ['#1d1d1d', '#c9a23f'], 'White / Sage': ['#f6f3ec', '#7d9473'], 'White / Black': ['#f6f3ec', '#1d1d1d'], 'Clear / White': ['#dfe7ea', '#ffffff'] },
    style: true,
    build(k, v, size, style) {
      const W = 90, H = 40, T = 2.0, R = 0.8, nf = style === 'serif' ? FONTS.serif : FONTS.script;
      const base = k.rrect(W, H, 4);
      const raised = k.union([k.ring(W, H, 4, 2.5, 0.8),
        k.text(v.name, nf, W * 0.80, v.sub ? 15 : 19, 0, v.sub ? 4 : 0, 0.18),
        k.text(v.sub, FONTS.serif, W * 0.45, 5.2, 0, -12.5, 0.1)]);
      return { base, raised, T, R, W, H, stand: size === 'stand' ? 50 : 0 };
    },
  },

  reserved: {
    name: 'Reserved sign + stand', sku: 'BSFL-RESERVED',
    fields: [
      { key: 'title', label: 'Big word', max: 14, def: 'Reserved', req: true },
      { key: 'sub', label: 'Second line', max: 30, def: 'for the Family of the Bride' },
    ],
    sizes: { std: 'Sign 160 x 65 mm + stand' },
    colors: { 'White / Gold': ['#f6f3ec', '#c9a23f'], 'Black / Gold': ['#1d1d1d', '#c9a23f'], 'White / Black': ['#f6f3ec', '#1d1d1d'], 'Navy / Silver': ['#1f2a44', '#c0c0c0'] },
    style: true,
    build(k, v, size, style) {
      const W = 160, H = 65, T = 3.0, R = 1.0, sf = style === 'serif' ? FONTS.serif : FONTS.script;
      const base = k.rrect(W, H, 6);
      const raised = k.union([k.ring(W, H, 6, 4, 1.2),
        k.text(v.title.toUpperCase(), FONTS.serif, W * 0.72, v.sub ? 18 : 24, 0, v.sub ? 9 : 0, 0.1),
        k.text(v.sub, sf, W * 0.72, 11, 0, -14, 0.18)]);
      return { base, raised, T, R, W, H, stand: 100 };
    },
  },


  bag_charm: {
    name: 'Sports bag charm (screws into tote holes)', sku: 'BSFL-CHARM', sizeLabel: 'Sport',
    fields: [
      { key: 'number', label: 'Number', max: 3, def: '12' },
      { key: 'name', label: 'Name', max: 12, def: 'MADDIE', req: true },
    ],
    sizes: { baseball: 'Baseball', softball: 'Softball', basketball: 'Basketball', football: 'Football', soccer: 'Soccer', volleyball: 'Volleyball', jersey: 'Jersey (any sport)' },
    colors: { 'White / Red': ['#f4f4f2', '#c8102e'], 'Yellow / Red': ['#e8e22a', '#c8102e'], 'Orange / Black': ['#e8731f', '#1d1d1d'], 'Brown / White': ['#7a4a2a', '#f4f4f2'], 'White / Black': ['#f4f4f2', '#1d1d1d'], 'White / Navy': ['#f4f4f2', '#1f3a93'],
      'Navy / Gold': ['#1f2a44', '#e0b43a'], 'Black / Gold': ['#1d1d1d', '#e0b43a'], 'Red / White': ['#c8102e', '#f4f4f2'], 'Royal / White': ['#2554c7', '#f4f4f2'], 'Green / White': ['#1e6b3a', '#f4f4f2'], 'Purple / Gold': ['#5b2a86', '#e0b43a'], 'Pink / White': ['#f08cb4', '#f4f4f2'] },
    upper: true,
    build(k, v, sport) {
      const R = 19, T = 3.2, num = v.number, nm = v.name;
      let base, marks = null, numBox = [26, 15, 0, 1];
      if (sport === 'jersey') {
        const p = [[-9, 21], [-17, 17], [-24, 9], [-19, 2], [-14, 6], [-14, -21], [14, -21], [14, 6], [19, 2], [24, 9], [17, 17], [9, 21], [5, 17.5], [0, 16.5], [-5, 17.5]];
        base = k.poly(p).offset(1.2, 'Round');
        const raised = k.union([k.text(nm, FONTS.block, 24, 6, 0, 9.5, 0.05), k.text(num, FONTS.block, 22, 20, 0, -7, 0.05)]);
        return this._finish(k, base, raised, T, null, 0, -2);
      }
      if (sport === 'football') {
        base = k.ellipse(24, 15);
        marks = k.union([k.stroke([[-7, 9.5], [7, 9.5]], 1.1), ...[-5, -2.5, 0, 2.5, 5].map(x => k.stroke([[x, 8], [x, 11]], 1)),
          k.stroke([[-21, -6], [-21, 6]], 1.3), k.stroke([[21, -6], [21, 6]], 1.3)]).intersect(k.ellipse(22.6, 13.6));
        marks = k.union([marks, k.ellipse(24, 15).subtract(k.ellipse(22.8, 13.8))]);
        numBox = [20, 11, 0, -2];
      } else {
        base = k.circle(R);
        const rim = k.circle(R).subtract(k.circle(R - 1.2));
        if (sport === 'baseball' || sport === 'softball') {
          const st = [];
          for (const sgn of [-1, 1]) {
            const pts = k.arc(sgn * 31, 0, 21, sgn > 0 ? 140 : -40, sgn > 0 ? 220 : 40, 30);
            st.push(k.stroke(pts, 1.1));
            pts.filter((_, i) => i % 3 === 1 && Math.abs(pts[i][1]) < 15).forEach(([x, y]) => st.push(k.stroke([[x - 1.6 * sgn, y + 1.1], [x + 1.6 * sgn, y - 1.1]], 0.8), k.stroke([[x - 1.6 * sgn, y - 1.1], [x + 1.6 * sgn, y + 1.1]], 0.8)));
          }
          marks = k.union([rim, k.union(st).intersect(k.circle(R - 0.6))]); numBox = [17, 14, 0, 0];
        } else if (sport === 'basketball') {
          marks = k.union([rim, k.stroke([[0, -R], [0, R]], 1.1), k.stroke([[-R, 0], [R, 0]], 1.1), k.stroke(k.arc(-R - 6, 0, 17, -62, 62), 1.1), k.stroke(k.arc(R + 6, 0, 17, 118, 242), 1.1)]).intersect(k.circle(R));
          numBox = [17, 11, 0, 0];
        } else if (sport === 'soccer') {
          const pent = (cx, cy, r, rot) => k.poly(Array.from({ length: 5 }, (_, i) => { const a = (rot + i * 72) * Math.PI / 180; return [cx + r * Math.cos(a), cy + r * Math.sin(a)]; }));
          marks = k.union([rim, ...[0, 72, 144, 216, 288].map(a => pent(R * Math.cos((a + 90) * Math.PI / 180) * 0.98, R * Math.sin((a + 90) * Math.PI / 180) * 0.98, 5.2, a + 90 + 36))]).intersect(k.circle(R));
          numBox = [19, 14, 0, -0.5];
        } else if (sport === 'volleyball') {
          const seam = a => { const r = a * Math.PI / 180, ux = Math.cos(r), uy = Math.sin(r); return Array.from({ length: 25 }, (_, i) => { const t = i / 24, bend = 4.5 * Math.sin(Math.PI * t); return [t * R * ux - bend * uy, t * R * uy + bend * ux]; }); };
          marks = k.union([rim, ...[90, 210, 330].map(a => k.stroke(seam(a), 1.1))]).intersect(k.circle(R));
          numBox = [14, 11, 0, -6];
        }
      }
      return this._finish(k, base, marks, T, num ? numBox : null, 0, sport === 'football' ? -15 : -R, num, nm);
    },
    _finish(k, ball, marks, T, numBox, _x, bottomY, num, nm) {
      // name banner under the ball (not for jersey, which carries the name)
      let base = ball, raised = marks, numCS = null;
      if (numBox) {
        numCS = k.text(num, FONTS.block, numBox[0], numBox[1], numBox[2], numBox[3], 0.05);
        if (raised && numCS) { const nb = numCS.bounds(); raised = raised.subtract(numCS.offset(1.2, 'Round')).subtract(k.rrect(nb.max[0] - nb.min[0] + 2.0, nb.max[1] - nb.min[1] + 2.0, 1.5, (nb.min[0] + nb.max[0]) / 2, (nb.min[1] + nb.max[1]) / 2)); }
        raised = k.union([raised, numCS]);
      }
      if (nm !== undefined) {
        const by = bottomY - 4.5;
        base = base.add(k.rrect(46, 12, 4, 0, by));
        raised = k.union([raised, k.text(nm, FONTS.block, 40, 7.2, 0, by, 0.05), k.ring(46, 12, 4, 0.9, 0.8).translate([0, by])]);
        raised = raised.subtract(k.rrect(44, 0.01, 0.004, 0, by + 6)); // keep banner border separate from ball rim
      }
      const g = { base, raised, T, R: 0.6, W: 48, H: 52, extraName: 'backer_cap',
        note: 'Bag charm prints FACE DOWN (design is inlaid flush into the face, mirrored in the file - correct when viewed from the front). Use a smooth or textured plate for the face finish. Print the backer cap separately, head down; both have a 2.5 mm pitch thread. Push the post through a bag hole from outside and screw the cap on from inside.' };
      g.solid = w => {
        const { base: b, raised: r } = inlaySolid(w, base, raised, T);
        const post = thread(w, THREAD.r, 11).translate([0, 0, T - 0.01]);
        const cap = w.Manifold.cylinder(2.4, 14, 14, 96).add(w.Manifold.cylinder(8.4, 8, 8, 96))
          .subtract(thread(w, THREAD.r + THREAD.clr, 8.42).translate([0, 0, -0.01])).translate([0, -45, 0]);
        return { base: b.add(post), raised: r, extra: cap };
      };
      return g;
    },
  },

  badge_buddy: {
    name: 'Badge buddy (nurse / teacher ID card)', sku: 'BSFL-BADGE', sizeLabel: 'Layout',
    fields: [
      { key: 'title', label: 'Big title (RN, ICU, MATH)', max: 10, def: 'RN', req: true },
      { key: 'sub', label: 'Second line (name, unit)', max: 24, def: 'Labor & Delivery' },
    ],
    sizes: { horizontal: 'Horizontal (3.375 x 2.125 in)', vertical: 'Vertical (2.125 x 3.375 in)' },
    colors: { 'White / Navy': ['#f4f4f2', '#1f3a93'], 'White / Teal': ['#f4f4f2', '#0f8b8d'], 'Navy / White': ['#1f2a44', '#f4f4f2'], 'Teal / White': ['#0f8b8d', '#f4f4f2'], 'Red / White': ['#c8102e', '#f4f4f2'], 'Pink / White': ['#f08cb4', '#f4f4f2'],
      'Purple / White': ['#5b2a86', '#f4f4f2'], 'Black / White': ['#1d1d1d', '#f4f4f2'], 'Yellow / Black': ['#f5c400', '#1d1d1d'], 'Green / White': ['#1e6b3a', '#f4f4f2'], 'Orange / White': ['#e8731f', '#f4f4f2'], 'Royal / White': ['#2554c7', '#f4f4f2'], 'Black / Gold': ['#1d1d1d', '#c9a23f'] },
    build(k, v, layout) {
      const vert = layout === 'vertical', W = vert ? 54 : 85.6, H = vert ? 85.6 : 54, T = 1.6, R = 0.6;
      const slotY = H / 2 - 6;
      const base = k.rrect(W, H, 3.2).subtract(k.rrect(15, 3.6, 1.8, 0, slotY));
      const fw = W - 10;
      const raised = k.union([k.ring(W, H, 3.2, 1.6, 1.1),
        k.text(v.title.toUpperCase(), FONTS.block, fw, v.sub ? H * (vert ? 0.42 : 0.46) : H * 0.56, 0, v.sub ? (vert ? 4 : -1) : -3, 0.05),
        k.text(v.sub, FONTS.block, fw * 0.92, vert ? 6 : 6.5, 0, -H / 2 + (vert ? 12 : 8.5), 0.05)]);
      return { base, raised, T, R, W, H };
    },
  },

  node_case: {
    name: 'Meshtastic node case (Heltec V4 + GPS + battery)', sku: 'BSFL-NODE', sizeLabel: 'Battery',
    fields: [{ key: 'name', label: 'Callsign / name on lid', max: 12, def: 'NODE 01' }],
    sizes: { b3000: '3000 mAh (up to 69 x 37 x 12 mm)', b2000: '2000 mAh 103450 (50 x 34 x 10 mm)', b3000ip: 'Sealed / IP65 design, 3000 mAh (gaskets, window, no buttons)' },
    colors: { 'Black / Orange': ['#1d1d1d', '#e8731f'], 'Black / Green': ['#1d1d1d', '#3fbf4f'], 'OD Green / Black': ['#4b5320', '#1d1d1d'], 'Tan / Black': ['#c2a878', '#1d1d1d'],
      'Gray / Orange': ['#6b6e70', '#e8731f'], 'White / Black': ['#f4f4f2', '#1d1d1d'], 'Orange / Black': ['#e8731f', '#1d1d1d'], 'Blue / White': ['#2554c7', '#f4f4f2'], 'Red / Black': ['#c8102e', '#1d1d1d'], 'Black / White': ['#1d1d1d', '#f4f4f2'] },
    upper: true,
    // Heltec WiFi LoRa 32 V4 (datasheet sec. 5): 51.69 x 25.40, PCB 1.6, top stack 5.5 (OLED
    // bracket), bottom parts 3.6, USB-C + PRG/RST at x=0 end, LoRa IPEX at the tapered end.
    D: { Wt: 2.4, L: 80, Wi: 39, Ro: 4, floor: 1.6, deckT: 1.2, under: 3.9, pcb: 1.6, top: 5.5, lidT: 1.6, bx: 1.2, BL: 51.69, BW: 25.4 },
    Z(size) {
      const d = this.D, ip = /ip$/.test(size), z = { ip, g: ip ? 0.7 : 0, lidT: ip ? 2.4 : d.lidT, bay: (size === 'b2000' ? 10.6 : 12.6) + (ip ? 0.7 : 0) };
      z.deck0 = d.floor + z.bay; z.deck1 = z.deck0 + d.deckT; z.pcb0 = z.deck1 + d.under; z.pcb1 = z.pcb0 + d.pcb;
      z.br = z.pcb1 + d.top; z.li = z.br + 0.2; z.top = z.li + z.lidT; return z;
    },
    build(k, v, size) {
      const d = this.D, L = d.L, cx = L / 2;
      const win = k.rrect(24.4, 13.6, 1, d.bx + 31.35, 1.4);
      const btn = [7.95, -7.95];
      const tongue = y => k.rrect(12.8, 7.6, 0.8, 7.0, y).subtract(k.rrect(12.6, 6.0, 0.6, 7.7, y));
      const ip = /ip$/.test(size);
      let base = k.rrect(L + 2 * d.Wt, d.Wi + 2 * d.Wt, d.Ro, cx, 0).subtract(win);
      if (!ip) base = base.subtract(k.union(btn.map(tongue)));
      const raised = k.union([...(ip ? [] : btn.map(y => k.circle(1.4, d.bx + 3.1, y))), k.text(v.name, FONTS.block, 42, 7.5, 37, -13.4, 0.05) || k.circle(0.01, 37, -13.4)]);
      const g = { base, raised, T: 1.6, R: 0.6, W: L + 2 * d.Wt, H: d.Wi + 2 * d.Wt, partNames: ['lid', 'lid_inlay'],
        note: 'Three prints + lid inlay. LID prints top-face DOWN (callsign inlaid flush; 3MF already flipped). TRAY prints floor down. DECK prints flat side down - run it in the accent color for a stripe. No supports.\nHardware: 4x M3x16 socket head, 4x M3 heat-set inserts (5.7 mm, OD 4.6) melted into the tray posts, SMA female bulkhead + IPEX(U.FL) pigtail ~10 cm, 915 MHz SMA antenna.\nAssembly: battery in tray -> lead up through deck slot -> board on deck rails (USB toward the cut-out end) -> GPS in deck pocket -> SMA nut in lid end wall -> lid on -> 4 screws.' + (ip ? '\nSEALED BUILD: print both GASKET rings + the USB PLUG in TPU 95A. Gasket A goes tray->deck, gasket B deck->lid. Glue a 29 x 19 x 1.0 mm clear acrylic window into the pocket under the OLED opening (UV glue or clear silicone, full bead). Use an SMA bulkhead with its O-ring. Print shells with 4+ walls, PETG/ASA a bit hot; brush thin epoxy inside for real dunk-proofing. No buttons on this build: in the app set screen carousel/auto-rotate. Leak-test (dunk 30 s) before selling as waterproof.' : '') };
      g.solid = w => this._solid(w, k, base, raised, size);
      return g;
    },
    _solid(w, k, top2d, text2d, size) {
      const { Manifold: M, CrossSection: CS } = w, d = this.D, z = this.Z(size), L = d.L, cx = L / 2, Wi = d.Wi;
      const ex = (cs, z0, z1) => M.extrude(cs, z1 - z0).translate([0, 0, z0]);
      const outer = k.rrect(L + 2 * d.Wt, Wi + 2 * d.Wt, d.Ro, cx, 0), inner = k.rrect(L, Wi, 1.2, cx, 0);
      const posts = [[1.2, 1], [L - 1.2, 1], [1.2, -1], [L - 1.2, -1]].map(([x, s]) => [x, s * (Wi / 2 - 1.2)]);
      const postCS = k.union(posts.map(([x, y]) => k.circle(3.4, x, y)));
      const holeCS = r => k.union(posts.map(([x, y]) => k.circle(r, x, y)));
      // BASE: battery tray
      const tz = z.deck0 - z.g; // sealed: tray top sits a gasket lower
      let base = ex(outer, 0, tz).subtract(ex(inner.subtract(postCS), d.floor, tz + 1))
        .subtract(ex(holeCS(2.0), tz - 6.5, tz + 1));
      const lug = ex(k.rrect(9, 10, 2, -d.Wt - 3.5, -12), 0, 6).subtract(ex(k.rrect(3.2, 6, 1, -d.Wt - 4.2, -12), -1, 7));
      base = base.add(lug);
      // DECK: plate + board rails + GPS pocket
      const bx0 = d.bx, bx1 = d.bx + d.BL, hw = d.BW / 2;
      let deck = ex(outer.subtract(holeCS(1.7)).subtract(k.rrect(10.5, 18, 1.5, 6.8, 0)), z.deck0, z.deck1);
      const rails = k.union([1, -1].map(s => k.rrect(44, 1.5, 0.2, bx0 + 24.5, s * (hw - 0.65))));
      const lips = k.union([1, -1].map(s => k.rrect(46, 1.2, 0.2, bx0 + 24.5, s * (hw + 0.2 + 0.6))));
      const tipStop = k.union([1, -1].map(s => k.rrect(1.6, 3, 0.3, bx1 + 0.15 + 0.8, s * 7)));
      const usbStop = k.union([1, -1].map(s => k.rrect(1.05, 3.2, 0.2, 0.525, s * 11.2)));
      deck = deck.add(ex(rails, z.deck1, z.pcb0)).add(ex(lips, z.deck1, z.pcb0 + 1.2))
        .add(ex(tipStop, z.deck1, z.pcb1)).add(ex(usbStop, z.deck1, z.pcb0));
      const gx = 65.3, gy = -5.9, gps = k.rrect(21, 19, 1.5, gx, gy).subtract(k.rrect(18.6, 16.6, 0.5, gx, gy)).subtract(k.rrect(3, 7, 0.1, gx - 10, gy));
      deck = deck.add(ex(gps, z.deck1, z.deck1 + 2));
      // LID
      let lid = ex(outer, z.deck1 + z.g, z.top).subtract(ex(inner.subtract(postCS), z.deck1 - 1, z.li))
        .subtract(ex(outer.subtract(top2d).intersect(inner), z.li - 1, z.top + 1));
      lid = lid.subtract(ex(holeCS(1.7), z.deck1 - 1, z.top + 1)).subtract(ex(holeCS(3.1), z.top - 3, z.top + 1));
      // OLED window chamfer (wider at the outer face)
      lid = lid.subtract(M.extrude(k.rrect(24.4, 13.6, 1), z.lidT + 0.02, 1, 0, [26.0 / 24.4, 15.2 / 13.6]).translate([d.bx + 31.35, 1.4, z.li - 0.01]));
      if (z.ip) lid = lid.subtract(ex(k.rrect(29.4, 19.4, 1.5, d.bx + 31.35, 1.4), z.li - 0.01, z.li + 1.2)); // window pocket
      // bracket press frame
      else lid = lid.add(ex(k.rrect(30, 17.5, 1.5, d.bx + 31.35, 0.6).subtract(k.rrect(26.4, 15.6, 1.2, d.bx + 31.35, 1.4)), z.br - 0.05, z.li + 0.01));
      // button flexures: thin the tongues from below, add nubs down to the switches
      if (!z.ip) for (const y of [7.95, -7.95]) {
        lid = lid.subtract(ex(k.rrect(12.0, 6.0, 0.6, 7.4, y), z.li - 0.01, z.li + 0.6));
        lid = lid.add(ex(k.circle(1.6, d.bx + 3.1, y), z.pcb1 + 2.3, z.li + 0.61));
      }
      // USB-C opening + plug recess (lid wall at x=0 end)
      const uz = z.pcb1 + 2.0;
      const usb = M.extrude(k.rrect(4.4, 9.6, 1.6), 10).rotate([0, 90, 0]).translate([-6, 0, uz]);
      const usbRec = M.extrude(k.rrect(7.4, 12.8, 3), 2).rotate([0, 90, 0]).translate([-d.Wt - 1, 0, uz]);
      lid = lid.subtract(usb).subtract(usbRec.translate([0.4 + 0.01, 0, 0]));
      // SMA bulkhead hole (far end wall)
      lid = lid.subtract(M.cylinder(10, 3.3, 3.3, 48).rotate([0, 90, 0]).translate([L - 3, 9, (z.deck1 + z.li) / 2]));
      // inlay: text/dots recessed 0.6 into the top face
      const inl = ex(text2d, z.top - 0.6, z.top + 0.01).intersect(ex(top2d, z.top - 1, z.top + 1));
      lid = lid.subtract(inl);
      const raisedM = inl.intersect(ex(outer, z.top - 0.6, z.top));
      // print orientation: lid flipped (top on bed), shells laid out beside it
      const flip = m => m.rotate([180, 0, 0]).translate([0, 0, z.top]);
      const H = Wi + 2 * d.Wt + 6;
      const extras = [{ name: 'tray', m: base.translate([0, H, 0]) }, { name: 'deck', m: deck.translate([0, 2 * H, -z.deck0]) }];
      if (z.ip) {
        const ring = outer.offset(-0.3).subtract(inner.subtract(postCS).offset(0.4)).subtract(holeCS(1.8));
        extras.push({ name: 'gasket_A_TPU', m: ex(ring, 0, 1.0).translate([0, -H, 0]) }, { name: 'gasket_B_TPU', m: ex(ring, 0, 1.0).translate([0, -2 * H, 0]) });
        const plug = ex(k.rrect(12.6, 7.2, 2.9), 0, 1.2).add(ex(k.rrect(9.8, 4.6, 1.6), 1.19, 4.0)).add(ex(k.rrect(5, 10, 2.5, 0, -7.5).subtract(k.circle(1.2, 0, -10)), 0, 1.0));
        extras.push({ name: 'usb_plug_TPU', m: plug.translate([-25, -H * 0.5, 0]) });
      }
      return { base: flip(lid), raised: flip(raisedM), extras };
    },
  },

  tdeck_case: {
    name: 'T-Deck rugged case (big battery, GPS, SMA antenna)', sku: 'BSFL-TDECK', sizeLabel: 'Battery',
    fields: [{ key: 'name', label: 'Callsign / name on back', max: 12, def: 'NODE 01' }],
    sizes: { b10: 'Up to 5000 mAh flat pack (50 x 80 x 10 mm max)' },
    colors: { 'Black / Orange': ['#1d1d1d', '#e8731f'], 'OD Green / Black': ['#4b5320', '#1d1d1d'], 'Tan / Black': ['#c2a878', '#1d1d1d'], 'Black / Green': ['#1d1d1d', '#3fbf4f'],
      'Gray / Orange': ['#6b6e70', '#e8731f'], 'Black / White': ['#1d1d1d', '#f4f4f2'], 'Orange / Black': ['#e8731f', '#1d1d1d'], 'Blue / White': ['#2554c7', '#f4f4f2'] },
    upper: true,
    // LilyGO T-Deck (base board) in its own STEP frame: PCB z 0..1.2, display top 7.5,
    // trackball 7.8, underside parts to -6.8. Outline + openings from LilyGO's published 3D.
    PCB: [[103.19,80.44],[103.2,164.55],[103.24,164.75],[103.52,165.03],[169.94,165.07],[170.24,164.89],[170.39,80.41],[170.03,79.7],[170.03,78.36],[168.5,74.2],[165.93,71.5],[162.25,69.47],[157.42,68.07],[150.18,66.93],[137.1,66.16],[127.19,66.67],[119.32,67.43],[112.97,68.83],[108.78,70.74],[105.99,73.02],[104.21,76.2],[103.58,79.7]],
    Z: { bot: -19.3, floor: -17.7, split: 1.2, lip: 7.6, top: 8.8 },
    X0: 136.79, Y0: 118.8,
    outer(k) {
      const box = k.rrect(72.3, 110.4, 6, 136.79, 118.8).add(k.rrect(72.3, 20, 8, 136.79, 73.6)).intersect(k.rrect(72.3, 110.4, 8, 136.79, 118.8));
      return box.add(k.rrect(11, 18.5, 3, 97.6, 149.75));
    },
    build(k, v) {
      const cx = this.X0, back = this.outer(k).translate([-cx, 0]).mirror([1, 0]).translate([cx, 0]);
      const raised = k.union([k.text(v.name, FONTS.block, 48, 9.5, cx, 118, 0.05) || k.circle(0.01, cx, 118), k.ring(56, 18, 4, 0, 1.0).translate([cx, 118])]);
      const g = { base: back, raised, T: 2, R: 0.6, W: 82, H: 111, partNames: ['tub', 'tub_inlay'],
        note: 'Two prints + back inlay. TUB prints back-face DOWN (callsign inlaid flush in the back). BEZEL prints front-face DOWN (already flipped in the 3MF). No supports.\nHardware: 4x M2.5x10 socket head + 4x M2.5 heat-set inserts (OD 3.5, 4 mm) in the tub posts; SMA female bulkhead + IPEX(U.FL) pigtail ~10 cm to the LoRa module; 915 MHz SMA antenna; LiPo up to 50x80x10 mm with JST plug; L76K/ATGM GPS on a Grove (HY2.0-4P) lead.\nAssembly: SMA nut in top wall -> GPS in pocket (patch facing the back) -> battery in bay -> Grove lead up the left pod into the side port -> board onto the ledge (USB to the bottom opening) -> bezel -> 4 screws from the front.' };
      g.solid = w => this._solid(w, k, raised);
      return g;
    },
    _solid(w, k, text2d) {
      const { Manifold: M, CrossSection: CS } = w, Z = this.Z, cx = this.X0;
      const ex = (cs, z0, z1) => M.extrude(cs, z1 - z0).translate([0, 0, z0]);
      const pcb = k.poly(this.PCB), outer = this.outer(k);
      const inner = k.rrect(67.9, 106.0, 4, 136.79, 118.8);
      const posts = [[107.0, 169.0, 3.3], [166.58, 169.0, 3.3], [106.0, 68.5, 3.0], [167.58, 68.5, 3.0]];
      const postCS = (r) => k.union(posts.map(([x, y, pr]) => k.circle(r === 'post' ? pr : r, x, y)));
      // ---- TUB (z bot..split)
      let tub = ex(outer, Z.bot, Z.split).subtract(ex(inner.subtract(postCS('post')), Z.floor, Z.split + 1));
      tub = tub.subtract(ex(postCS(1.7), Z.split - 6.5, Z.split + 1));
      // ledge ribs under the PCB edge (full height, hugging the walls), clear of underside parts
      const allow = k.union([k.rrect(4, 11, 0.1, 104, 89.5), k.rrect(4, 5, 0.1, 104, 126.5), k.rrect(4, 11, 0.1, 169.6, 89.5), k.rrect(4, 12, 0.1, 169.6, 130.5),
        k.rrect(6, 4, 0.1, 106.8, 165), k.rrect(8, 4, 0.1, 166, 165), k.rrect(9, 14, 0.1, 106.5, 74), k.rrect(5, 14, 0.1, 168.2, 74)]);
      const ledge = inner.subtract(pcb.offset(-1.5, 'Miter')).intersect(allow);
      tub = tub.add(ex(ledge, Z.floor - 0.01, 0));
      // GPS pocket fence + battery divider
      const gx = 122, gy = 160;
      tub = tub.add(ex(k.rrect(21, 19, 1.5, gx, gy).subtract(k.rrect(18.6, 16.6, 0.5, gx, gy)).subtract(k.rrect(3, 6, 0.1, gx - 10, gy - 3)), Z.floor - 0.01, Z.floor + 3));
      tub = tub.add(ex(k.rrect(30, 1.2, 0.3, 147, 150.6), Z.floor - 0.01, Z.floor + 4));
      // Grove pod (left): pocket for the plug + cable channel down to the GPS
      tub = tub.subtract(ex(k.rrect(9.4, 15.5, 1.5, 98.2, 149.75), -6.5, Z.split + 1)).subtract(ex(k.rrect(6, 5.5, 1, 99.9, 154.5), Z.floor, -6));
      // openings
      const boxCut = (x0, x1, y0, y1, z0, z1) => M.cube([x1 - x0, y1 - y0, z1 - z0]).translate([x0, y0, z0]);
      const cyl = (axis, r, len, x, y, z) => { let c = M.cylinder(len, r, r, 40, true); if (axis === 'x') c = c.rotate([0, 90, 0]); if (axis === 'y') c = c.rotate([90, 0, 0]); return c.translate([x, y, z]); };
      const slotX = (y0, y1, z0, z1, x0, x1, r) => { const w = y1 - y0, h = z1 - z0; return M.extrude(k.rrect(h, w, Math.min(r, h / 2 - 0.01, w / 2 - 0.01), 0, 0), x1 - x0).rotate([0, 90, 0]).translate([x0, (y0 + y1) / 2, (z0 + z1) / 2]); };
      const slotY = (x0, x1, z0, z1, y0, y1, r) => { const w = x1 - x0, h = z1 - z0; return M.extrude(k.rrect(w, h, Math.min(r, h / 2 - 0.01, w / 2 - 0.01), 0, 0), y1 - y0).rotate([-90, 0, 0]).translate([(x0 + x1) / 2, y0, (z0 + z1) / 2]); };
      // bottom end: USB-C + recess, speaker holes
      tub = tub.subtract(slotY(132.5, 142.1, -3.6, 0.4, 60, 68, 1.6)).subtract(slotY(131, 143.6, -5.3, 2.1, 60, 64.8, 3));
      for (const x of [118.6, 122.6, 126.6, 148, 152, 156]) tub = tub.subtract(cyl('y', 0.8, 8, x, 64.5, -2.0));
      // right side: power switch window + finger scallop, microSD slot, mic hole
      tub = tub.subtract(slotX(110, 117.4, -4.0, 0.4, 169, 176, 1.0)).subtract(cyl('x', 5.5, 3, 175.6, 113.7, -1.8).intersect(boxCut(170, 180, 100, 125, -9, Z.split)));
      tub = tub.subtract(slotX(139.8, 152.8, -2.2, 0.0, 169, 176, 0.8)).subtract(cyl('x', 0.9, 8, 172, 122, -1.0));
      // left side: mic hole, button window
      tub = tub.subtract(cyl('x', 0.9, 8, 101.5, 121.75, -1.0)).subtract(slotX(129.8, 136.4, -3.0, 0.9, 97, 104, 1.0));
      // SMA bulkhead (top end, battery layer)
      tub = tub.subtract(cyl('y', 3.3, 10, 156, 172, -11.5));
      // lanyard lug (bottom-left corner)
      const lug = ex(k.rrect(9, 11, 2.5, 99.2, 69.5), Z.bot, Z.bot + 6).subtract(ex(k.rrect(3.4, 6, 1.2, 98.2, 69.5), Z.bot - 1, Z.bot + 7));
      tub = tub.add(lug);
      // back inlay (text drawn for viewing from the back -> mirrored in model coords)
      const t2 = text2d.translate([-cx, 0]).mirror([1, 0]).translate([cx, 0]);
      const inl = ex(t2, Z.bot - 0.01, Z.bot + 0.6).intersect(ex(outer, Z.bot - 1, Z.bot + 1));
      tub = tub.subtract(inl);
      const inlay = inl.intersect(ex(outer, Z.bot, Z.bot + 0.6));
      // ---- BEZEL (z split..top)
      const open = pcb.offset(-1.15, 'Round').add(pcb.offset(0.35, 'Round').intersect(k.rrect(80, 14, 0.1, cx, 72)));
      let bez = ex(outer, Z.split, Z.top).subtract(ex(inner.subtract(postCS('post')), Z.split - 1, Z.lip)).subtract(ex(open, Z.lip - 0.5, Z.top + 1));
      bez = bez.subtract(ex(k.rrect(9.4, 15.5, 1.5, 98.2, 149.75), Z.split - 1, Z.split + 2)); // pod headroom for the plug
      // keyboard zone sits low (thumb clearance): bezel top drops to the lip level below the trackball row
      bez = bez.subtract(ex(k.rrect(100, 50, 0.1, cx, 79), Z.lip, Z.top + 1));
      bez = bez.subtract(ex(postCS(1.4), Z.split - 1, Z.top + 1));
      for (const [x, y] of posts) bez = bez.subtract(ex(k.circle(2.6, x, y), (y > 118 ? Z.top : Z.lip) - 1.8, Z.top + 1));
      // final placement: tub on bed at origin; bezel flipped face-down beside it
      const T = m => m.translate([-cx, -this.Y0, -Z.bot]);
      const bezel = bez.translate([-cx, -this.Y0, 0]).rotate([0, 180, 0]).translate([90, 0, Z.top]);
      return { base: T(tub), raised: T(inlay), extras: [{ name: 'bezel', m: bezel }] };
    },
  },

  solar_node: {
    name: 'Solar relay node, sealed (Heltec V4 + 18650 + 5V panel)', sku: 'BSFL-SOLAR', sizeLabel: 'Panel',
    fields: [{ key: 'name', label: 'Node name on lid', max: 12, def: 'MESH RELAY' }],
    sizes: { p110: '5V 1W panel 110 x 60 mm, 2x 18650', p136: '5V 2W panel 136 x 110 mm, 4x 18650' },
    colors: { 'Black / Orange': ['#1d1d1d', '#e8731f'], 'OD Green / Black': ['#4b5320', '#1d1d1d'], 'Tan / Black': ['#c2a878', '#1d1d1d'], 'White / Black': ['#f4f4f2', '#1d1d1d'], 'Gray / Orange': ['#6b6e70', '#e8731f'], 'Black / White': ['#1d1d1d', '#f4f4f2'] },
    upper: true,
    S(size) {
      const big = size === 'p136', P = big ? [136, 110] : [110, 60], rim = 9, AL = 20;
      const s = { P, big, rim, AL, Lx: P[0] + 0.6 + 2 * rim + AL, Ly: P[1] + 0.6 + 2 * rim, wall: 3, floor: 4, D: 22, lidT: 4, R: 7, bay: big ? [74, 78] : [72, 40] };
      s.Hb = s.floor + s.D; s.top = s.Hb + s.lidT;
      s.px = -s.Lx / 2 + rim + (P[0] + 0.6) / 2; // panel centre x
      s.ax = s.Lx / 2 - rim / 2 - AL / 2 - 1;  // antenna x
      const ix = s.Lx / 2 - 4.5, iy = s.Ly / 2 - 4.5;
      s.screws = [[-ix, -iy], [ix, -iy], [-ix, iy], [ix, iy], [0, -iy], [0, iy]];
      return s;
    },
    build(k, v, size) {
      const s = this.S(size);
      const lid2d = k.rrect(s.Lx, s.Ly, s.R).subtract(k.rrect(s.P[0] + 0.6, s.P[1] + 0.6, 2, s.px, 0)).subtract(k.circle(3.3, s.ax, 0));
      const tx = -s.Lx / 4 - 2, ty = -s.Ly / 2 + 4.5;
      const raised = k.union([k.text(v.name, FONTS.block, s.Lx / 2 - 22, 5.2, tx, ty, 0.05) || k.circle(0.01, tx, ty), k.ring(12, 12, 6, 0, 0.9).translate([s.ax, 0])]);
      const g = { base: lid2d, raised, T: s.lidT, R: 0.6, W: s.Lx, H: s.Ly, partNames: ['lid', 'lid_inlay'],
        note: `Four prints. LID prints top-face DOWN (name inlaid). BOX prints floor down. GASKET prints in TPU 95A (1.6 mm flat ring). No supports.\nHardware: 6x M3x10 socket head + 6x M3 heat-set inserts (5.7 mm) in the box posts; SMA female bulkhead with O-ring + IPEX(U.FL) pigtail; 915 MHz antenna (5 dBi whip or N-type via adapter); ${s.big ? '4' : '2'}x 18650 in a 1S${s.big ? '4' : '2'}P pack with protection + JST 1.25 plug (check polarity); ${s.big ? '5V 2W 136x110' : '5V 1W 110x60'} panel to the Heltec SOLAR plug (keep panel open-circuit under 6 V; use a 5V panel, not 6V); 4x 20x3 mm magnets (glue in the base pockets) or 12 mm straps through the side lugs.\nSeal: silicone the panel into its pocket and the panel lead through the centre hole. Board config: role ROUTER_LATE or CLIENT_BASE, screen off, power saving on.` };
      g.solid = w => this._solid(w, k, lid2d, raised, s);
      return g;
    },
    _solid(w, k, lid2d, text2d, s) {
      const { Manifold: M } = w, D = TEMPLATES.node_case.D;
      const ex = (cs, z0, z1) => M.extrude(cs, z1 - z0).translate([0, 0, z0]);
      const outer = k.rrect(s.Lx, s.Ly, s.R), inner = k.rrect(s.Lx - 2 * s.wall, s.Ly - 2 * s.wall, s.R - s.wall);
      const at = (r) => k.union(s.screws.map(([x, y]) => k.circle(r, x, y)));
      // ---- BOX
      let box = ex(outer, 0, s.Hb).subtract(ex(inner.subtract(at(4.2)), s.floor, s.Hb + 1)).subtract(ex(at(2.0), s.Hb - 7, s.Hb + 1));
      // magnets (from the bottom; floor stays closed)
      const mx = s.Lx / 2 - 20, my = s.Ly / 2 - 16;
      for (const [x, y] of [[-mx, -my], [mx, -my], [-mx, my], [mx, my]]) box = box.subtract(ex(k.circle(10.2, x, y), -1, 3.2));
      // strap lugs (12 mm straps / hose clamps, or zip ties)
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
        const lx = sx * (s.Lx / 2 - 32), ly = sy * (s.Ly / 2 + 3.5);
        box = box.add(ex(k.rrect(20, 9, 2.5, lx, ly), 0, 12).subtract(ex(k.rrect(14, 3.6, 1.2, lx, ly + sy * 0.8), -1, 13)));
      }
      // battery bay fence (cells end), board rails (Heltec V4, USB end toward the cells), GPS pocket
      const ix0 = -s.Lx / 2 + s.wall, bay = s.bay, bx = ix0 + 1 + bay[0] / 2;
      box = box.add(ex(k.rrect(bay[0] + 2.4, bay[1] + 2.4, 1.5, bx, 0).subtract(k.rrect(bay[0], bay[1], 1, bx, 0)).subtract(k.rrect(8, bay[1] + 4, 0.1, bx + bay[0] / 2, 0)), s.floor - 0.01, s.floor + 6));
      const b0 = ix0 + bay[0] + 6, yb = s.big ? -20 : -(s.Ly / 2 - s.wall) + D.BW / 2 + 4, hw = D.BW / 2, zr = s.floor + 4.0;
      const rails = k.union([1, -1].map(q => k.rrect(44, 1.5, 0.2, b0 + 24.5, yb + q * (hw - 0.65))));
      const lips = k.union([1, -1].map(q => k.rrect(46, 1.2, 0.2, b0 + 24.5, yb + q * (hw + 0.8))));
      const stops = k.union([...[1, -1].map(q => k.rrect(1.6, 3, 0.3, b0 + D.BL + 0.95, yb + q * 7)), ...[1, -1].map(q => k.rrect(1.2, 3.2, 0.2, b0 - 0.75, yb + q * 11.2))]);
      box = box.add(ex(rails, s.floor - 0.01, zr)).add(ex(lips, s.floor - 0.01, zr + 1.2)).add(ex(stops, s.floor - 0.01, zr + 1.6));
      const gx = b0 + 14, gy = yb + hw + 12.5;
      if (gy + 9.5 < s.Ly / 2 - s.wall - 4.5) box = box.add(ex(k.rrect(21, 19, 1.5, gx, gy).subtract(k.rrect(18.6, 16.6, 0.5, gx, gy)).subtract(k.rrect(7, 3, 0.1, gx, gy - 9)), s.floor - 0.01, s.floor + 2.5));
      // ---- LID (box frame: z Hb..top), locating skirt below
      let lid = ex(outer, s.Hb, s.top).subtract(ex(k.rrect(s.P[0] + 0.6, s.P[1] + 0.6, 2, s.px, 0), s.top - 2.0, s.top + 1));
      const skirt = inner.offset(-0.5).subtract(inner.offset(-2.5)).subtract(at(5.4));
      lid = lid.add(ex(skirt, s.Hb - 3, s.Hb + 0.01));
      // compression bead over the wall midline
      const bead = outer.offset(-0.9).subtract(outer.offset(-2.1)).subtract(at(2.6));
      lid = lid.add(ex(bead, s.Hb - 0.6, s.Hb + 0.01));
      lid = lid.subtract(ex(at(1.7), s.Hb - 4, s.top + 1)).subtract(ex(at(3.1), s.top - 2.6, s.top + 1));
      lid = lid.subtract(ex(k.circle(3.0, s.px, 0), s.Hb - 4, s.top + 1)); // panel lead
      lid = lid.subtract(ex(k.circle(3.3, s.ax, 0), s.Hb - 4, s.top + 1)).subtract(ex(k.circle(5.6, s.ax, 0), s.top - 0.6, s.top + 1)); // SMA + O-ring seat
      const inl = ex(text2d, s.top - 0.6, s.top + 0.01).intersect(ex(lid2d, s.top - 1, s.top + 1)).subtract(ex(k.circle(5.7, s.ax, 0), s.top - 2, s.top + 2));
      lid = lid.subtract(inl);
      const inlay = inl.intersect(ex(outer, s.top - 0.6, s.top));
      // ---- GASKET (TPU, flat 1.6)
      const gasket = ex(outer.offset(-0.3).subtract(inner.offset(0.4)).add(at(4.0).intersect(outer.offset(-0.3))).subtract(at(1.8)), 0, 1.6);
      // layout: lid flipped face-down, box and gasket beside
      const flip = m => m.rotate([180, 0, 0]).translate([0, 0, s.top]);
      const gap = s.Ly + 14;
      return { base: flip(lid), raised: flip(inlay), extras: [{ name: 'box', m: box.translate([0, gap, 0]) }, { name: 'gasket_TPU', m: gasket.translate([0, -gap, 0]) }] };
    },
  },

  roof_node: {
    name: 'Vehicle roof-mount node, sealed (Heltec V4, 12V/USB powered + 18650 buffer)', sku: 'BSFL-ROOF', sizeLabel: 'Mount',
    fields: [{ key: 'name', label: 'Name on top', max: 10, def: 'RIG 01' }],
    sizes: { std: 'Magnets + rack bolt slots (M6 / 1/4-20)' },
    colors: { 'Black / Orange': ['#1d1d1d', '#e8731f'], 'Black / White': ['#1d1d1d', '#f4f4f2'], 'OD Green / Black': ['#4b5320', '#1d1d1d'], 'Tan / Black': ['#c2a878', '#1d1d1d'], 'Gray / Orange': ['#6b6e70', '#e8731f'], 'White / Black': ['#f4f4f2', '#1d1d1d'] },
    upper: true,
    R: { Hs: 30, t: 2.6, sTop: 0.88, plate: 5 },
    plan(k, w) { return w.CrossSection.hull([k.circle(38, 22, 0), k.rrect(64, 76, 8, -28, 0)]); },
    screws: [[-52.5, -31], [-52.5, 31], [12, -32], [12, 32], [44, -20], [44, 20]],
    build(k, v) {
      const raised = k.text(v.name, FONTS.block, 46, 8, 14, 0, 0.05) || k.circle(0.01, 14, 0);
      const g = { base: null, raised, T: 2, R: 0.6, W: 150, H: 76, partNames: ['shell', 'shell_inlay'],
        note: 'Three prints + top inlay. SHELL prints top DOWN (name inlaid; 3MF already flipped). PLATE prints bottom down. GASKET in TPU 95A. No supports.\nHardware: 6x M3x12 socket head from underneath + 6x M3 heat-set inserts in the shell bosses; SMA female bulkhead with O-ring + IPEX(U.FL) pigtail; 915 MHz whip (5-6 dBi, roof is a great ground plane); PG7 cable gland (rear) for a USB-C lead from a 12V->5V/USB socket; 1x 18650 + holder with JST 1.25 to the Heltec battery plug (buffer so it keeps relaying parked); optional L76K GPS; 4x 20x3 mm rubber-coated or plain magnets glued in the plate, and/or 2x M6 or 1/4-20 bolts through the end slots into rack slats / T-track.\nSeal: gland nut tight on the cable, O-ring on the SMA, gasket under the shell rim. Role: CLIENT (mobile), screen off, GPS on.' };
      g.prep = w => { g.base = this.plan(k, w); };
      g.solid = w => this._solid(w, k, raised);
      return g;
    },
    _solid(w, k, text2d) {
      const { Manifold: M, CrossSection: CS } = w, R = this.R, D = TEMPLATES.node_case.D;
      const ex = (cs, z0, z1) => M.extrude(cs, z1 - z0).translate([0, 0, z0]);
      const P = this.plan(k, w), zb = R.plate, H = R.Hs, s2 = (R.sTop * 52 - R.t) / (52 - R.t);
      const at = r => k.union(this.screws.map(([x, y]) => k.circle(r, x, y)));
      const drafted = (cs, h, sc) => M.extrude(cs, h, 0, 0, [sc, sc]);
      // ---- SHELL (z zb .. zb+H), drafted walls
      const outerS = drafted(P, H, R.sTop), innerS = drafted(P.offset(-R.t), H - R.t, s2);
      const bosses = ex(at(4.5), 0, H - R.t + 0.01).intersect(drafted(P, H, R.sTop));
      let shell = outerS.subtract(innerS.subtract(bosses)).subtract(ex(at(2.0), -1, 7)).translate([0, 0, zb]);
      // SMA on top (vertical) + O-ring seat, PG7 gland in the rear wall
      const sx = -36, sy = -4;
      shell = shell.subtract(ex(k.circle(3.3, sx, sy), zb + H - 5, zb + H + 1)).subtract(ex(k.circle(5.6, sx, sy), zb + H - 0.6, zb + H + 1));
      shell = shell.subtract(M.cylinder(14, 6.35, 6.35, 48).rotate([0, 90, 0]).translate([-66, 12, zb + 11]));
      // top inlay (name)
      const topFace = drafted(P, H, R.sTop).translate([0, 0, zb]);
      const inl = ex(text2d, zb + H - 0.6, zb + H + 0.01).intersect(topFace);
      shell = shell.subtract(inl);
      // ---- BASE PLATE: footprint + bolt flanges, magnets underneath, locating lip, board rails, bays
      const flange = k.rrect(152, 30, 8, -1, 0);
      let plate = ex(P.add(flange), 0, zb);
      for (const x of [-68, 66]) plate = plate.subtract(ex(k.rrect(16, 6.6, 3.3, x, 0), -1, zb + 1));
      for (const [x, y] of [[-40, -22], [-40, 22], [24, -22], [24, 22]]) plate = plate.subtract(ex(k.circle(10.2, x, y), -1, 3.2));
      plate = plate.subtract(ex(at(1.7), -1, zb + 1)).subtract(ex(at(3.1), -1, 3.0));
      const lip = P.offset(-R.t - 1.0).subtract(P.offset(-R.t - 2.6)).subtract(at(5.2));
      plate = plate.add(ex(lip, zb - 0.01, zb + 2.0));
      // Heltec V4 on rails (USB toward the rear gland), board centre y=-20
      const b0 = -47, yb = -20, hw = D.BW / 2, zr = zb + 4;
      const rails = k.union([1, -1].map(q => k.rrect(44, 1.5, 0.2, b0 + 24.5, yb + q * (hw - 0.65))));
      const lips = k.union([1, -1].map(q => k.rrect(46, 1.2, 0.2, b0 + 24.5, yb + q * (hw + 0.8))));
      const stops = k.union([...[1, -1].map(q => k.rrect(1.6, 3, 0.3, b0 + D.BL + 0.95, yb + q * 7)), ...[1, -1].map(q => k.rrect(1.2, 3.2, 0.2, b0 - 0.75, yb + q * 6))]);
      plate = plate.add(ex(rails, zb - 0.01, zr)).add(ex(lips, zb - 0.01, zr + 1.2)).add(ex(stops, zb - 0.01, zr + 1.6));
      // 18650 holder cradle (77 x 21) and GPS pocket
      const cx = -1.5, cy = 17;
      plate = plate.add(ex(k.rrect(80.4, 24.4, 1.5, cx, cy).subtract(k.rrect(78, 22, 1, cx, cy)).subtract(k.rrect(8, 30, 0.1, cx - 40, cy)).subtract(at(4.9)), zb - 0.01, zb + 4));
      const gx = 20, gy = -16;
      plate = plate.add(ex(k.rrect(21, 19, 1.5, gx, gy).subtract(k.rrect(18.6, 16.6, 0.5, gx, gy)).subtract(k.rrect(3, 7, 0.1, gx - 10, gy)), zb - 0.01, zb + 2.5));
      // ---- GASKET (TPU flat ring under the shell rim)
      const gasket = ex(P.offset(-0.3).subtract(P.offset(-R.t - 0.3)).add(at(4.0).intersect(P.offset(-0.3))).subtract(at(1.8)), 0, 1.6);
      // layout: shell flipped (top on bed), plate + gasket beside
      const top = zb + H, flip = m => m.rotate([180, 0, 0]).translate([0, 0, top]);
      const raisedM = inl.intersect(topFace);
      return { base: flip(shell), raised: flip(raisedM), extras: [{ name: 'plate', m: plate.translate([0, 90, 0]) }, { name: 'gasket_TPU', m: gasket.translate([0, -90, 0]) }] };
    },
  },

  gi_ornament: {
    name: 'Martial arts gi with belt - ornament / keychain', sku: 'BSFL-GI', sizeLabel: 'Style',
    fields: [{ key: 'name', label: 'Name', max: 10, def: 'MADDIE', req: true }, { key: 'stripes', label: 'Stripes (0-4)', max: 1, def: '' }],
    opts: [{ key: 'belt', label: 'Belt', choices: { white: 'White', yellow: 'Yellow', orange: 'Orange', green: 'Green', blue: 'Blue', purple: 'Purple', red: 'Red', brown: 'Brown', black: 'Black', gray: 'Gray' } }],
    BELT: { white: '#f7f7f5', yellow: '#f5c400', orange: '#e8731f', green: '#2e9e44', blue: '#2554c7', purple: '#6a3fa0', red: '#c8102e', brown: '#6b4423', black: '#1d1d1d', gray: '#8a8d90' },
    sizes: { ornament: 'Ornament 75 x 70 mm (3")', keychain: 'Keychain 52 x 48 mm (2")' },
    colors: { 'White gi': ['#f4f4f2', '#1d1d1d'], 'Blue gi': ['#2554c7', '#f4f4f2'], 'Black gi': ['#1d1d1d', '#f4f4f2'], 'Purple gi': ['#a98bdc', '#1f2a44'] },
    upper: true,
    build(k, v, size) {
      const sc = size === 'keychain' ? 0.68 : 1, T = size === 'keychain' ? 3.0 : 3.2;
      const P = pts => k.poly(pts.map(([x, y]) => [x * sc, y * sc]));
      const mir = pts => pts.map(([x, y]) => [-x, y]);
      const half = [[0, 27.5], [-6.5, 29.6], [-21, 26.2], [-35.5, 15.8], [-29, 6.6], [-19.6, 12.6], [-20.6, -28.6], [-18.6, -31]];
      let gi = P([...half, ...mir(half).reverse()]);
      // hanging loop / keyring
      // solid neck so the loop is fused into the collar, not touching it at two points
      const ro = 4.8, ri = size === 'keychain' ? 2.4 : 2.1, ly = 32.4 * sc;
      gi = gi.add(k.circle(ro, 0, ly)).add(k.rrect(2 * ro, ly - 24 * sc, 1, 0, (ly + 24 * sc) / 2)).subtract(k.circle(ri, 0, ly));
      const lw = 0.75, S = (pts) => k.stroke(pts.map(([x, y]) => [x * sc, y * sc]), lw);
      // lapels: wearer's left over right
      const lapA = P([[-7.2, 29.4], [-2.4, 29.4], [12.5, -2.6], [7.6, -2.6]]);
      const lapB = P([[2.4, 29.4], [7.2, 29.4], [-7.6, -2.6], [-12.5, -2.6]]).subtract(lapA);
      const outline = cs => cs.offset(lw / 2, 'Round').subtract(cs.offset(-lw / 2, 'Round'));
      // belt: waist band, knot, two tails
      const band = P([[-21.5, -3.2], [21.5, -3.2], [21.5, -9.6], [-21.5, -9.6]]).intersect(gi);
      const knot = k.rrect(10.2 * sc, 9.4 * sc, 2.2 * sc, 2.2 * sc, -6.4 * sc);
      const tail1 = P([[-1.6, -9.4], [3.4, -9.4], [-2.6, -19.2], [-7.6, -18.4]]);
      const tail2 = P([[2.6, -9.4], [7.6, -9.4], [10.6, -19.6], [5.4, -20.2]]);
      const belt = k.union([band, knot, tail1, tail2]);
      let accent = belt.offset(-lw / 2, 'Round');
      const n = Math.max(0, Math.min(4, parseInt(v.stripes, 10) || 0));
      for (let i = 0; i < n; i++) { // rank stripes as gaps near the end of tail 2 (base color shows)
        const t = 0.72 - i * 0.13, ax = (4.2 + (8.0 - 4.2) * t), ay = (-9.4 + (-19.9 + 9.4) * t);
        accent = accent.subtract(P([[ax - 3.4, ay + 0.55], [ax + 3.4, ay + 1.5], [ax + 3.4, ay + 0.3], [ax - 3.4, ay - 0.65]]).intersect(tail2));
      }
      const text = k.text(v.name, FONTS.block, 36 * sc, 7.2 * sc, 0, -24.4 * sc, 0.04);
      const raised = k.union([outline(lapA), outline(lapB).subtract(lapA.offset(-0.01)), S([[-32.4, 18.0], [-25.9, 8.8]]), S([[32.4, 18.0], [25.9, 8.8]]), outline(belt), text]).intersect(gi).subtract(accent);
      const beltName = this.opts[0].choices[v.belt] || v.belt;
      const g = { base: gi, raised, accent, accentColor: this.BELT[v.belt] || '#888', accentName: `the ${beltName.toLowerCase()} belt color`, T, R: 0.6, W: 72 * sc, H: 66 * sc,
        partNames: ['gi', 'name_lines', 'belt'],
        note: `Three-color face-down print: part 1 gi color, part 2 name + lines color, part 3 belt = ${beltName}. Inlays are 0.6 mm, flush. ${n ? n + ' rank stripe(s) show through in the gi color.' : ''}` };
      g.solid = w => {
        const { Manifold: M } = w, m = cs => cs.mirror([1, 0]);
        const mb = m(gi), mr = m(raised).intersect(mb), ma = m(accent).intersect(mb);
        const R = M.extrude(mr, 0.6), A = M.extrude(ma, 0.6);
        return { base: M.extrude(mb, T).subtract(M.extrude(mr.add(ma), 0.6)), raised: R, accent: A };
      };
      return g;
    },
  },

  light_box: {
    name: 'LED name light box (glowing letters, USB)', sku: 'BSFL-LIGHT', sizeLabel: 'Size',
    fields: [{ key: 'name', label: 'Name / text', max: 12, def: 'MADDIE', req: true }, { key: 'sub', label: 'Small second line', max: 22, def: '' }],
    opts: [
      { key: 'icon', label: 'Icon', choices: { none: 'None', heart: 'Heart', star: 'Star', bolt: 'Lightning', crown: 'Crown', paw: 'Paw', game: 'Game controller' } },
      { key: 'font', label: 'Font', choices: { block: 'Bold block', script: 'Script', serif: 'Classic serif' } },
    ],
    sizes: { small: 'Small 165 x 69 mm face (6.5 in)', large: 'Large 235 x 95 mm face (9.3 in)' },
    colors: { 'Black frame': ['#1d1d1d', '#f4f4f2'], 'Charcoal frame': ['#3a3d40', '#f4f4f2'], 'White frame': ['#f4f4f2', '#1d1d1d'] },
    upper: false,
    icon(k, w, kind, size, cx, cy) {
      const s = size / 2, P = pts => k.poly(pts.map(([x, y]) => [cx + x * s, cy + y * s]));
      if (kind === 'heart') return k.heart(size).translate([cx, cy]);
      if (kind === 'star') { const pts = []; for (let i = 0; i < 10; i++) { const a = Math.PI / 2 + i * Math.PI / 5, r = i % 2 ? 0.42 : 1; pts.push([r * Math.cos(a), r * Math.sin(a)]); } return P(pts); }
      if (kind === 'bolt') return P([[0.25, 1], [-0.55, -0.05], [-0.05, -0.05], [-0.3, -1], [0.55, 0.15], [0.05, 0.15], [0.45, 1]]);
      if (kind === 'crown') return P([[-0.95, -0.7], [0.95, -0.7], [1, 0.55], [0.5, 0.05], [0, 0.85], [-0.5, 0.05], [-1, 0.55]]).add(k.circle(0.13 * s, cx, cy + 0.92 * s)).add(k.circle(0.11 * s, cx - 0.98 * s, cy + 0.6 * s)).add(k.circle(0.11 * s, cx + 0.98 * s, cy + 0.6 * s));
      if (kind === 'paw') return k.union([k.ellipse(0.48 * s, 0.4 * s, cx, cy - 0.38 * s), ...[[-0.62, 0.18, 0.2, 0.26], [-0.22, 0.6, 0.2, 0.27], [0.22, 0.6, 0.2, 0.27], [0.62, 0.18, 0.2, 0.26]].map(([x, y, rx, ry]) => k.ellipse(rx * s, ry * s, cx + x * s, cy + y * s))]);
      if (kind === 'game') {
        let g = k.rrect(1.9 * s, 1.05 * s, 0.5 * s, cx, cy).add(k.circle(0.42 * s, cx - 0.62 * s, cy - 0.3 * s)).add(k.circle(0.42 * s, cx + 0.62 * s, cy - 0.3 * s));
        const dp = k.rrect(0.42 * s, 0.13 * s, 0.03 * s, cx - 0.55 * s, cy + 0.05 * s).add(k.rrect(0.13 * s, 0.42 * s, 0.03 * s, cx - 0.55 * s, cy + 0.05 * s));
        const bt = k.union([[0.45, 0.13], [0.65, -0.05], [0.65, 0.31], [0.85, 0.13]].map(([x, y]) => k.circle(0.08 * s, cx + x * s, cy + y * s)));
        return g.subtract(dp).subtract(bt);
      }
      return null;
    },
    build(k, v, size) {
      const big = size === 'large', W = big ? 235 : 165, H = big ? 95 : 69, T = 1.4, wall = 2.6;
      const font = { block: FONTS.block, script: FONTS.script, serif: FONTS.serif }[v.font] || FONTS.block;
      const face = k.rrect(W, H, 5);
      const hasSub = !!v.sub, isz = H * (hasSub ? 0.48 : 0.56), iconOn = v.icon && v.icon !== 'none';
      const ix = -W / 2 + 12 + isz / 2, top = hasSub ? H * 0.1 : 0;
      const textX0 = iconOn ? -W / 2 + 12 + isz + 7 : -W / 2 + 12, textX1 = W / 2 - 12;
      const name = k.text(v.name, font, textX1 - textX0, H * (hasSub ? 0.46 : 0.56), (textX0 + textX1) / 2, top, 0.05);
      const sub = hasSub ? k.text(v.sub.toUpperCase(), FONTS.block, (textX1 - textX0) * 0.9, H * 0.13, (textX0 + textX1) / 2, -H * 0.32, 0.05) : null;
      const g = { base: face, raised: null, T, R: T, W: W + 2 * wall, H: H + 2 * wall, partNames: ['face_opaque', 'face_glow'], accentName: 'n/a',
        note: `Face prints DOWN in two colors, BOTH full ${T} mm thick: part 1 opaque (frame color), part 2 = letters in WHITE / natural PLA (the light shows through these). BOX prints back-down in the frame color, no supports.\nAssembly: stick a 5V USB COB LED strip (about ${big ? '60' : '45'} cm, RGB with remote or warm white) around the inside of the box walls, LEDs facing the center; feed the USB plug out through the slot low on the right side; press the face into the front rebate (dab of CA glue at the 4 corners). Keyholes on the back for wall hanging; it also stands on a desk.` };
      g.prep = w => {
        const ic = iconOn ? this.icon(k, w, v.icon, isz, ix, top) : null;
        g.raised = k.union([name, sub, ic, v.border === false ? null : k.ring(W, H, 5, 3.2, 1.5)]).intersect(face.offset(-0.5));
      };
      g.solid = w => {
        const { Manifold: M } = w, ex = (cs, z0, z1) => M.extrude(cs, z1 - z0).translate([0, 0, z0]);
        // face (printed face-down: mirror so text reads right from the front)
        const mf = face.mirror([1, 0]), mr = g.raised.mirror([1, 0]).intersect(mf);
        const glow = M.extrude(mr, T), opaque = M.extrude(mf.subtract(mr), T);
        // box: back 2.0, depth D, front rebate for the face
        const D = big ? 30 : 26, back = 2.0, outer = k.rrect(W + 2 * wall, H + 2 * wall, 7), cav = k.rrect(W - 3, H - 3, 3.5);
        let box = ex(outer, 0, D).subtract(ex(cav, back, D + 1)).subtract(ex(k.rrect(W + 0.4, H + 0.4, 5.2), D - T - 0.2, D + 1));
        // keyholes (back), USB lead slot (bottom wall, right side)
        for (const x of [-W / 4, W / 4]) box = box.subtract(ex(k.circle(4.2, x, H * 0.12), -1, back + 1)).subtract(ex(k.rrect(3.4, 9, 1.7, x, H * 0.12 + 4.5), -1, back + 1))
          .add(ex(k.rrect(14, 20, 3, x, H * 0.12 + 2.5).subtract(k.rrect(11, 17, 2, x, H * 0.12 + 2.5)), back - 0.01, back + 3.2));
        box = box.subtract(M.extrude(k.rrect(13.5, 7, 3), 12).rotate([0, 90, 0]).translate([W / 2 - 4, -H / 2 + 9, back + 7])); // USB lead out the right side, low
        // little feet ridges so it stands steady
        const lay = W + 2 * wall + 8;
        return { base: opaque, raised: glow, extras: [{ name: 'box', m: box.translate([0, H + 2 * wall + 8, 0]) }] };
      };
      return g;
    },
  },

  xmas_ornament: {
    name: 'Christmas name ornament (bauble, tree, star, stocking)', sku: 'BSFL-XMAS', sizeLabel: 'Shape',
    fields: [
      { key: 'name', label: 'Name', max: 12, def: 'Olivia', req: true },
      { key: 'year', label: 'Year / line 2', max: 10, def: '2026' },
    ],
    sizes: { bauble: 'Round bauble 75 mm (3")', tree: 'Tree 72 x 82 mm', star: 'Star 80 mm', stocking: 'Stocking 58 x 78 mm' },
    colors: { 'Red / White': ['#c8102e', '#f6f6f4'], 'Green / White': ['#1f6b3a', '#f6f6f4'], 'White / Red': ['#f6f6f4', '#c8102e'], 'White / Gold': ['#f6f3ec', '#c9a23f'], 'Black / Gold': ['#1d1d1d', '#c9a23f'] },
    style: true,
    build(k, v, size, style) {
      const T = 2.6, R = 0.8, nf = style === 'serif' ? FONTS.serif : FONTS.script, g = nf === FONTS.script ? 0.22 : 0.12;
      let shape, lx, ly, nb, yb; // nb/yb: [w, h, cx, cy] text boxes
      if (size === 'tree') {
        shape = k.poly([[0, 40], [14, 22], [8, 22], [24, 2], [16, 2], [35, -26], [6, -26], [6, -36], [-6, -36], [-6, -26], [-35, -26], [-16, 2], [-24, 2], [-8, 22], [-14, 22]]);
        lx = 0; ly = 39; nb = [44, 11, 0, -14]; yb = [22, 6, 0, 7];
      } else if (size === 'star') {
        const pts = []; for (let i = 0; i < 10; i++) { const a = (90 + 36 * i) * Math.PI / 180, r = i % 2 ? 18 : 41; pts.push([r * Math.cos(a), r * Math.sin(a)]); }
        shape = k.poly(pts).offset(1.5, 'Round').offset(-1.5, 'Round');
        lx = 0; ly = 40; nb = [33, 9.5, 0, 5]; yb = [16, 5, 0, -8];
      } else if (size === 'stocking') {
        shape = k.union([k.rrect(30, 52, 4, -4, 6), k.ellipse(23, 13, 7, -18), k.rrect(38, 16, 3.5, -4, 33)]).offset(-1, 'Round').offset(1, 'Round');
        lx = -19; ly = 41; nb = [32, 9, -4, 33]; yb = [18, 6, -4, 2];
      } else {
        shape = k.union([k.circle(36, 0, 0), k.rrect(15, 8, 1.5, 0, 37)]);
        lx = 0; ly = 42.5; nb = [56, 17, 0, 7]; yb = [26, 7, 0, -18];
      }
      const neck = (size === 'tree' || size === 'star') ? k.rrect(7, 9, 1, lx, ly - 4).intersect(shape.offset(2.5)) : k.circle(0.1, lx, ly);
      const base = shape.add(neck).add(k.circle(4.6, lx, ly)).subtract(k.circle(2.1, lx, ly));
      let border = shape.offset(-1.6, 'Round').subtract(shape.offset(-2.8, 'Round'));
      if (size === 'stocking') border = border.add(k.rrect(38, 16, 3.5, -4, 33).offset(-1.6, 'Round').subtract(k.rrect(38, 16, 3.5, -4, 33).offset(-2.8, 'Round')));
      if (size === 'bauble') border = border.add(k.rrect(66, 1.2, 0.6, 0, -9).intersect(shape.offset(-2.8)));
      const inner = shape.offset(-3.6, 'Round');
      const txt = (s, f, b, gr) => { const c = k.text(s, f, b[0], b[1], b[2], b[3], gr); return c && c.intersect(inner); };
      const raised = k.union([border.subtract(k.circle(5.4, lx, ly)), txt(v.name, nf, nb, g), txt(v.year, FONTS.serif, yb, 0.1)]);
      const bb = base.bounds();
      return { base, raised, T, R, W: bb.max[0] - bb.min[0], H: bb.max[1] - bb.min[1] };
    },
  },

  pet_tag: {
    name: 'Pet ID tag (bone, round, heart)', sku: 'BSFL-PET', sizeLabel: 'Shape',
    fields: [
      { key: 'name', label: 'Pet name', max: 10, def: 'BISCUIT', req: true },
      { key: 'phone', label: 'Phone / line 2', max: 14, def: '419-555-0142' },
    ],
    sizes: { bone: 'Bone 44 x 26 mm', round: 'Round 38 mm', heart: 'Heart 40 mm' },
    colors: { 'Black / Red': ['#1d1d1d', '#c8102e'], 'Red / Black': ['#c8102e', '#1d1d1d'], 'Navy / White': ['#1f2a44', '#f6f6f4'], 'Blue / White': ['#2554c7', '#f6f6f4'], 'Lavender / Navy': ['#b9a7e0', '#1f2a44'], 'Orange / Black': ['#e8731f', '#1d1d1d'], 'White / Black': ['#f6f6f4', '#1d1d1d'] },
    upper: true,
    build(k, v, size) {
      const T = 2.4, R = 0.8;
      let shape, lx, ly, nb, pb;
      if (size === 'bone') {
        shape = k.union([k.rrect(32, 18, 2), k.circle(6.3, -16, 6.2), k.circle(6.3, -16, -6.2), k.circle(6.3, 16, 6.2), k.circle(6.3, 16, -6.2)]).offset(-1.2, 'Round').offset(1.2, 'Round');
        lx = -24.5; ly = 0; nb = [27, 6.8, 0, 2.6]; pb = [25, 3.3, 0, -4.4];
      } else if (size === 'heart') {
        shape = k.heart(40); const b = shape.bounds();
        lx = 0; ly = b.max[1] - 1; nb = [23, 7.5, 0, 4.5]; pb = [16, 3.2, 0, -4.2];
      } else {
        shape = k.circle(19); lx = 0; ly = 21; nb = [28, 9, 0, 3]; pb = [27, 4, 0, -7];
      }
      const base = shape.add(k.circle(4.4, lx, ly)).add(size === 'heart' ? k.rrect(6, 12, 1, 0, ly - 6).intersect(shape.offset(1)) : k.circle(0.1, lx, ly)).subtract(k.circle(2.0, lx, ly));
      const border = shape.offset(-1.1, 'Round').subtract(shape.offset(-1.9, 'Round'))  .subtract(size === 'heart' ? k.rrect(13, 22, 2, 0, ly - 9) : k.circle(5.0, lx, ly));
      const inner = shape.offset(-2.4, 'Round');
      const t = (s, b) => { const c = k.text(s, FONTS.block, b[0], b[1], b[2], b[3], 0.05); return c && c.intersect(inner); };
      const raised = k.union([border, t(v.name, nb), t(v.phone, v.phone ? pb : pb)]);
      const bb = base.bounds();
      return { base, raised, T, R, W: bb.max[0] - bb.min[0], H: bb.max[1] - bb.min[1] };
    },
  },

  name_keychain: {
    name: 'Name keychain (outlined name, 2-color)', sku: 'BSFL-KEY',
    fields: [{ key: 'name', label: 'Name', max: 12, def: 'Sophia', req: true }, { key: 'sub', label: 'Small line under name (optional, e.g. grandkids)', max: 24, def: '' }],
    sizes: { std: 'Standard about 65 mm wide', large: 'Large about 85 mm wide' },
    colors: { 'White / Red': ['#f6f6f4', '#c8102e'], 'Black / Red': ['#1d1d1d', '#c8102e'], 'Red / Black': ['#c8102e', '#1d1d1d'], 'Navy / White': ['#1f2a44', '#f6f6f4'], 'Lavender / Navy': ['#b9a7e0', '#1f2a44'], 'Blue / White': ['#2554c7', '#f6f6f4'], 'Orange / Black': ['#e8731f', '#1d1d1d'], 'Black / Gold': ['#1d1d1d', '#c9a23f'], 'White / Black': ['#f6f6f4', '#1d1d1d'] },
    style: true,
    build(k, v, size, style) {
      const L = size === 'large' ? 85 : 65, Hm = size === 'large' ? 22 : 17, T = 2.4, R = 1.0;
      const f = style === 'serif' ? FONTS.serif : FONTS.script, g = style === 'serif' ? 0.12 : 0.25;
      let txt = k.text(v.name, f, L - 12, Hm, 0, 0, g);
      const nb = txt.bounds();
      if (v.sub) { const sh = Hm * 0.3; txt = txt.add(k.text(v.sub.toUpperCase(), FONTS.block, L - 14, sh, 0, nb.min[1] - sh / 2 - 2.4, 0.08)); }
      // ring sits beside the name line; a wide bar runs well into the outline so the tab can't hang by a thread
      const b = txt.bounds(), lx = Math.min(nb.min[0], b.min[0] + 3) - 4.6, ly = (nb.min[1] + nb.max[1]) / 2;
      let outline = txt.offset(2.6, 'Round');
      if (v.sub) outline = outline.offset(2.5, 'Round').offset(-2.5, 'Round'); // close the gap between the lines
      outline = outline.offset(-0.8, 'Round').offset(0.8, 'Round');
      const reach = nb.min[0] + 8 - lx;
      const base = outline.add(k.circle(5.2, lx, ly)).add(k.rrect(reach, 7, 1.5, lx + reach / 2, ly)).subtract(k.circle(2.3, lx, ly));
      const bb = base.bounds();
      return { base, raised: txt, T, R, W: bb.max[0] - bb.min[0], H: bb.max[1] - bb.min[1] };
    },
  },

  desk_plate: {
    name: 'Desk name plate + stand', sku: 'BSFL-DESK',
    fields: [
      { key: 'name', label: 'Name', max: 22, def: 'Ms. Johnson', req: true },
      { key: 'title', label: 'Title / line 2', max: 30, def: '3rd Grade Teacher' },
    ],
    sizes: { std: '8 inch plate (200 x 50 mm) + stand', small: '6 inch plate (150 x 40 mm) + stand', door: 'Door / wall sign 8 inch (200 x 50 mm), flat back for adhesive' },
    colors: { 'Black / Gold': ['#1d1d1d', '#c9a23f'], 'Navy / White': ['#1f2a44', '#f6f6f4'], 'White / Black': ['#f6f6f4', '#1d1d1d'], 'Black / Red': ['#1d1d1d', '#c8102e'], 'Lavender / Navy': ['#b9a7e0', '#1f2a44'], 'Blue / White': ['#2554c7', '#f6f6f4'] },
    style: true,
    build(k, v, size, style) {
      const S = size === 'small' ? { W: 150, H: 40 } : { W: 200, H: 50 }, T = 3.0, R = 1.0;
      const nf = style === 'serif' ? FONTS.serif : FONTS.script, W = S.W, H = S.H;
      const base = k.rrect(W, H, 4);
      const raised = k.union([k.ring(W, H, 4, 3, 1.2),
        k.text(v.name, nf, W * 0.82, v.title ? H * 0.40 : H * 0.5, 0, v.title ? H * 0.15 : H * 0.06, nf === FONTS.script ? 0.22 : 0.12),
        k.text(v.title.toUpperCase(), FONTS.block, W * 0.7, H * 0.15, 0, -H * 0.2, 0.05)]);
      return size === 'door' ? { base, raised, T, R, W, H, note: 'Flat back: mount with removable adhesive strips. Print face up.' } : { base, raised, T, R, W, H, stand: Math.round(W * 0.55) };
    },
  },

  couples_keychain: {
    name: 'Couples split-heart keychains (set of 2)', sku: 'BSFL-COUPLE',
    fields: [
      { key: 'left', label: 'Name 1', max: 10, def: 'Emma', req: true },
      { key: 'right', label: 'Name 2', max: 10, def: 'Jake', req: true },
      { key: 'date', label: 'Date (optional)', max: 10, def: '02.14.27' },
    ],
    sizes: { std: 'Heart 60 mm, splits into 2 keychains' },
    colors: { 'Red / White': ['#c8102e', '#f6f6f4'], 'Black / Red': ['#1d1d1d', '#c8102e'], 'Pink / White': ['#f29bb7', '#f6f6f4'], 'White / Red': ['#f6f6f4', '#c8102e'], 'Lavender / Navy': ['#b9a7e0', '#1f2a44'], 'Navy / White': ['#1f2a44', '#f6f6f4'], 'Black / Gold': ['#1d1d1d', '#c9a23f'] },
    style: true,
    build(k, v, size, style) {
      const W = 62, T = 2.6, R = 0.8, nf = style === 'serif' ? FONTS.serif : FONTS.script, g = nf === FONTS.script ? 0.2 : 0.1;
      const h = k.heart(W), b = h.bounds(), top = b.max[1], bot = b.min[1];
      // zigzag seam down the middle (from the top dip to the tip)
      const zig = []; const y0 = top - 9, y1 = bot + 4, n = 7;
      zig.push([0, top + 2]); for (let i = 0; i <= n; i++) zig.push([(i % 2 ? 2.6 : -2.6) * (i === n ? 0 : 1), y0 - (y0 - y1) * i / n]); zig.push([0, bot - 2]);
      const cut = k.stroke(zig, 0.7);
      const hx = W * 0.27, hy = top - 7.5;
      let base = h.subtract(cut).subtract(k.circle(2.1, -hx, hy)).subtract(k.circle(2.1, hx, hy));
      // drop slivers the seam can leave at the top dip / tip (they print as loose floaters)
      base = k.union(base.decompose().filter(c => c.area() > 40));
      const halfL = base.intersect(k.rrect(W + 4, W + 4, 0, -(W + 4) / 2 - 0.01, (top + bot) / 2)), halfR = base.subtract(halfL);
      const rim = hs => hs.offset(-1.4, 'Round').subtract(hs.offset(-2.3, 'Round'));
      const keep = k.circle(4.3, -hx, hy).add(k.circle(4.3, hx, hy));
      const inL = halfL.offset(-3.2, 'Round'), inR = halfR.offset(-3.2, 'Round');
      const t = (s, f, bx, inner, gr) => { const c = k.text(s, f, bx[0], bx[1], bx[2], bx[3], gr); return c && c.intersect(inner); };
      const raised = k.union([rim(halfL).add(rim(halfR)).subtract(keep),
        t(v.left, nf, [17, 7, -15.5, 4.5], inL, g), t(v.right, nf, [17, 7, 15.5, 4.5], inR, g),
        t(v.date, FONTS.block, [10.5, 3.8, -10.6, -4.6], inL, 0.12)]);
      return { base, raised, T, R, W, H: top - bot };
    },
  },

  cake_topper: {
    name: 'Custom cake topper (2-color, any text)', sku: 'BSFL-TOPPER',
    fields: [
      { key: 'top', label: 'Top line (script)', max: 22, def: 'Happy New Year', req: true },
      { key: 'big', label: 'Big line', max: 10, def: '2027' },
    ],
    sizes: { std: 'Standard 150 mm (6") wide', small: 'Small 115 mm (4.5") wide' },
    colors: { 'White / Red': ['#f6f6f4', '#c8102e'], 'Black / Gold': ['#1d1d1d', '#c9a23f'], 'White / Gold': ['#f6f3ec', '#c9a23f'], 'Black / Silver': ['#1d1d1d', '#c0c0c0'], 'Navy / Gold': ['#1f2a44', '#c9a23f'], 'Black / Red': ['#1d1d1d', '#c8102e'], 'Pink / White': ['#f29bb7', '#f6f6f4'], 'Lavender / Navy': ['#b9a7e0', '#1f2a44'], 'Blue / White': ['#2554c7', '#f6f6f4'] },
    build(k, v, size) {
      const W = size === 'small' ? 115 : 150, T = 2.4, R = 1.0, sc = W / 150;
      const t1 = k.text(v.top, FONTS.script, W, (v.big ? 26 : 36) * sc, 0, v.big ? 30 * sc : 8 * sc, 0.35);
      const t2 = v.big ? k.text(v.big, FONTS.serif, W * 0.72, 30 * sc, 0, 0, 0.2) : null;
      const parts = [t1, t2].filter(Boolean);
      let outline = k.union(parts.map(p => p.offset(2.4 * sc + 0.6, 'Round')));
      const ob = outline.bounds();
      // spine joining the lines, crossbar and two stakes
      const sx = W * 0.22, barY = ob.min[1] + 2.5, stakeL = 72 * sc;
      const stake = x => k.poly([[x - 2.6, barY], [x + 2.6, barY], [x + 1.4, barY - stakeL], [x, barY - stakeL - 6], [x - 1.4, barY - stakeL]]);
      outline = k.union([outline, k.rrect(2 * sx + 10, 5, 2, 0, barY), stake(-sx), stake(sx), t2 ? k.rrect(8, ob.max[1] - ob.min[1] - 6, 2, 0, (ob.max[1] + ob.min[1]) / 2) : null]);
      // close the gaps between words and between the two lines so nothing floats ("Happy" was an island)
      const cl = 5.5 * sc + 1;
      outline = outline.offset(cl, 'Round').offset(-cl, 'Round').offset(-1, 'Round').offset(1, 'Round');
      const bb = outline.bounds();
      return { base: outline, raised: k.union(parts), T, R, W: bb.max[0] - bb.min[0], H: bb.max[1] - bb.min[1] };
    },
  },

  door_sign: {
    name: 'Kids door / room name sign', sku: 'BSFL-DOOR',
    fields: [{ key: 'name', label: 'Name', max: 12, def: 'Ava', req: true }],
    opts: [
      { key: 'icon', label: 'Icon', choices: { none: 'None', star: 'Star', heart: 'Heart', crown: 'Crown', bolt: 'Lightning', paw: 'Paw', game: 'Game controller' } },
      { key: 'font', label: 'Font', choices: { script: 'Script', block: 'Bold block', serif: 'Classic serif' } },
    ],
    sizes: { small: 'Small 8 inch (200 x 70 mm)', large: 'Large 11 inch (280 x 95 mm)' },
    colors: { 'White / Pink': ['#f6f6f4', '#f29bb7'], 'Pink / White': ['#f29bb7', '#f6f6f4'], 'Lavender / Navy': ['#b9a7e0', '#1f2a44'], 'Navy / White': ['#1f2a44', '#f6f6f4'], 'Blue / White': ['#2554c7', '#f6f6f4'], 'Black / Red': ['#1d1d1d', '#c8102e'], 'Orange / Black': ['#e8731f', '#1d1d1d'], 'White / Black': ['#f6f6f4', '#1d1d1d'] },
    build(k, v, size) {
      const S = size === 'large' ? { W: 280, H: 95 } : { W: 200, H: 70 }, W = S.W, H = S.H, T = 3, R = 1.2;
      const f = v.font === 'block' ? FONTS.block : v.font === 'serif' ? FONTS.serif : FONTS.script, g = f === FONTS.script ? 0.3 : 0.15;
      const ic = v.icon && v.icon !== 'none', isz = H * 0.52;
      const tx = ic ? isz * 0.62 : 0, tw = W * 0.84 - (ic ? isz * 1.2 : 0);
      const base = k.rrect(W, H, H * 0.22);
      const parts = [k.ring(W, H, H * 0.22, 4, 1.8), k.text(v.name, f, tw, H * (f === FONTS.script ? 0.6 : 0.5), tx, 0, g)];
      if (ic) parts.push(TEMPLATES.light_box.icon(k, null, v.icon, isz, -W / 2 + H * 0.2 + isz * 0.62, 0));
      return { base, raised: k.union(parts.filter(Boolean)), T, R, W, H,
        note: 'Flat back: mount with removable adhesive strips. Print face up.' };
    },
  },

  bookmark: {
    name: 'Personalized bookmark', sku: 'BSFL-BOOK',
    fields: [{ key: 'name', label: 'Name / word', max: 14, def: 'Olivia', req: true }, { key: 'sub', label: 'Small line (optional)', max: 24, def: '' }],
    opts: [{ key: 'icon', label: 'Icon', choices: { none: 'None', star: 'Star', heart: 'Heart', crown: 'Crown', bolt: 'Lightning', paw: 'Paw', game: 'Game controller' } }],
    sizes: { std: 'Bookmark 150 x 45 mm (6 x 1.8 in)' },
    colors: { 'Black / Gold': ['#1d1d1d', '#c9a23f'], 'Navy / White': ['#1f2a44', '#f6f6f4'], 'Lavender / Navy': ['#b9a7e0', '#1f2a44'], 'Pink / White': ['#f29bb7', '#f6f6f4'], 'Red / White': ['#c8102e', '#f6f6f4'], 'Blue / White': ['#2554c7', '#f6f6f4'], 'White / Black': ['#f6f6f4', '#1d1d1d'], 'Orange / Black': ['#e8731f', '#1d1d1d'] },
    style: true,
    build(k, v, size, style) {
      const L = 150, Wd = 45, T = 1.8, R = 0.6, f = style === 'serif' ? FONTS.serif : FONTS.script;
      // laid out lengthwise along X; hole at the left end
      const hx = -L / 2 + 8;
      const base = k.rrect(L, Wd, 6).subtract(k.circle(2.6, hx, 0));
      const ic = v.icon && v.icon !== 'none';
      const x0 = -L / 2 + 18, x1 = L / 2 - (ic ? 30 : 8), cx = (x0 + x1) / 2, tw = x1 - x0;
      const parts = [k.ring(L, Wd, 6, 2.6, 1.2).subtract(k.circle(5.5, hx, 0)),
        k.text(v.name, f, tw, v.sub ? 17 : 26, cx, v.sub ? 5 : 0, f === FONTS.script ? 0.25 : 0.12),
        v.sub ? k.text(v.sub, FONTS.serif, tw * 0.9, 6.5, cx, -12, 0.08) : null,
        ic ? TEMPLATES.light_box.icon(k, null, v.icon, 17, L / 2 - 17, 0) : null];
      return { base, raised: k.union(parts.filter(Boolean)), T, R, W: L, H: Wd };
    },
  },

  plant_markers: {
    name: 'Plant markers / garden stakes (set, custom names)', sku: 'BSFL-PLANT', sizeLabel: 'Set', list: true,
    fields: Array.from({ length: 10 }, (_, i) => ({ key: 'p' + (i + 1), label: 'Plant ' + (i + 1), max: 14, def: ['Basil', 'Thyme', 'Rosemary', 'Mint', 'Sage', 'Garlic', 'Tomato', 'Parsley', 'Oregano', 'Chives'][i], req: i === 0 })),
    sizes: { set5: 'Set of 5 markers (130 mm / 5 in)', set10: 'Set of 10 markers (130 mm / 5 in)', big5: 'Set of 5 large garden stakes (200 mm / 8 in)' },
    colors: { 'Black / White': ['#1d1d1d', '#f6f6f4'], 'Green / White': ['#2f7d3a', '#f6f6f4'], 'White / Green': ['#f6f6f4', '#2f7d3a'], 'Navy / White': ['#1f2a44', '#f6f6f4'], 'Black / Gold': ['#1d1d1d', '#c9a23f'], 'Terracotta / White': ['#c0643f', '#f6f6f4'], 'Lavender / Navy': ['#b9a7e0', '#1f2a44'], 'Orange / Black': ['#e8731f', '#1d1d1d'] },
    style: true,
    build(k, v, size, style) {
      const big = size === 'big5', n = size === 'set10' ? 10 : 5, T = big ? 3.2 : 2.6, R = 0.8;
      const f = style === 'serif' ? FONTS.serif : FONTS.script, g = f === FONTS.script ? 0.22 : 0.12;
      const pw = big ? 84 : 58, ph = big ? 28 : 19, sl = big ? 116 : 72, sw = big ? 8 : 6, gap = big ? 34 : 23;
      const names = Array.from({ length: 10 }, (_, i) => v['p' + (i + 1)]).filter(Boolean);
      const list = Array.from({ length: n }, (_, i) => names[i % Math.max(names.length, 1)] || '');
      const L = pw + sl, x0 = -L / 2;
      const bases = [], raised = [];
      list.forEach((nm, i) => {
        const y = (i - (n - 1) / 2) * gap, pcx = x0 + pw / 2;
        const sx = x0 + pw - 2;
        const stake = k.poly([[sx, y - sw / 2], [sx + sl - 10, y - sw * 0.35], [sx + sl, y], [sx + sl - 10, y + sw * 0.35], [sx, y + sw / 2]]);
        bases.push(k.rrect(pw, ph, ph * 0.3, pcx, y).add(stake));
        raised.push(k.ring(pw, ph, ph * 0.3, 2.2, 1.0).translate([pcx, y]));
        const t = k.text(nm, f, pw - 12, ph * (f === FONTS.script ? 0.56 : 0.46), pcx, y, g); if (t) raised.push(t);
      });
      return { base: k.union(bases), raised: k.union(raised), T, R, W: L, H: n * gap,
        note: 'Prints as a full set on one plate, face up. PETG or ASA lasts longest outdoors; PLA is fine for indoor pots.' };
    },
  },

  neon_keychain: {
    name: '80s neon name keychain (3-color)', sku: 'BSFL-NEON',
    fields: [{ key: 'name', label: 'Name / gamer tag', max: 12, def: 'Jessie', req: true }],
    opts: [{ key: 'font', label: 'Font', choices: { script: 'Neon script', block: 'Bold block' } }],
    sizes: { std: 'Standard about 70 mm wide', large: 'Large about 90 mm wide' },
    // backer / letters / glow line
    colors: { 'Black / Pink / Teal': ['#141414', '#ff3ea5', '#22e0d6'], 'Black / Teal / Pink': ['#141414', '#22e0d6', '#ff3ea5'], 'Purple / Pink / Teal': ['#3b1e6e', '#ff3ea5', '#22e0d6'],
      'Black/Orange/Lilac': ['#141414', '#ff7a1a', '#b9a7e0'], 'Navy/Lilac/Orange': ['#1f2a44', '#b9a7e0', '#ff7a1a'], 'Black / Red / Blue': ['#141414', '#e0202e', '#2f6bff'] },
    build(k, v, size) {
      const L = size === 'large' ? 90 : 70, Hm = size === 'large' ? 22 : 17, T = 2.4, R = 1.0;
      const block = v.font === 'block', f = block ? FONTS.block : FONTS.script;
      const txt = k.text(block ? v.name.toUpperCase() : v.name, f, L - 16, Hm, 0, 0, block ? 0.12 : 0.3);
      // neon "tube": a thin line traced around the letters, with a dark gap so it reads as a separate glow
      let glow = txt.offset(1.9, 'Round').subtract(txt.offset(1.0, 'Round'));
      glow = k.union(glow.decompose().filter(c => c.area() > 2.5)); // drop specks inside letter loops
      const outline = txt.offset(3.4, 'Round').offset(-1, 'Round').offset(1, 'Round');
      const b = outline.bounds(), lx = b.min[0] - 1.8, ly = (b.min[1] + b.max[1]) / 2;
      const base = outline.add(k.circle(5.2, lx, ly)).add(k.rrect(9, 6.5, 1, lx + 4.5, ly)).subtract(k.circle(2.3, lx, ly));
      const g = { base, raised: txt, accent: glow, T, R, W: b.max[0] - lx + 5.2, H: b.max[1] - b.min[1], partNames: ['backer', 'letters', 'glow'],
        accentName: 'the glow-line color (3rd color in the name)',
        note: 'Three colors, face up: part 1 backer, part 2 letters, part 3 glow line. 0.16 mm layers keep the thin glow line crisp.' };
      g.solid = w => {
        const { Manifold: M } = w;
        return { base: M.extrude(base, T), raised: M.extrude(txt, R).translate([0, 0, T]), accent: M.extrude(glow.intersect(base), R).translate([0, 0, T]) };
      };
      return g;
    },
  },

  gamer_hook: {
    name: 'Under-desk gamer hook: headset or controller (personalized)', sku: 'BSFL-HOOK', sizeLabel: 'Holds',
    fields: [{ key: 'name', label: 'Name / gamer tag', max: 12, def: 'PLAYER 1', req: true }],
    opts: [{ key: 'font', label: 'Font', choices: { script: 'Neon script', block: 'Bold block' } }],
    sizes: { headset: 'Headset hook', controller: 'Controller hook' },
    colors: { 'Black / Pink / Teal': ['#141414', '#ff3ea5', '#22e0d6'], 'Black / Teal / Pink': ['#141414', '#22e0d6', '#ff3ea5'], 'Black / Red / Blue': ['#141414', '#e0202e', '#2f6bff'],
      'Black/Orange/Lilac': ['#141414', '#ff7a1a', '#b9a7e0'], 'Navy/Lilac/Orange': ['#1f2a44', '#b9a7e0', '#ff7a1a'], 'White / Black / Red': ['#f2f2f0', '#141414', '#e0202e'] },
    build(k, v, size) {
      const ctrl = size === 'controller', T = 20, R = 1.0;
      // side profile, desk underside at y = 0. The flange runs back past the spine (x < -10) and the
      // screw holes sit there, with nothing under them, so a driver reaches them from below.
      // Name panel hangs off the spine above the arm; the controller arm sits lower so the controller
      // body clears the panel.
      const armL = ctrl ? 62 : 46, armY = ctrl ? -88 : -74, armH = ctrl ? 9 : 7, lipH = ctrl ? 10 : 12;
      const PY = -21, panel = k.rrect(44, 30, 5, 12, PY);
      const profile = k.union([
        k.rrect(84, 6, 2.5, -8, -3),                     // mounting flange (x -50..34)
        k.rrect(10, -armY + 3, 3, -5, armY / 2),         // spine
        panel,                                           // name panel
        k.rrect(armL, armH, armH / 2, -10 + armL / 2, armY + armH / 2), // arm
        k.rrect(7, lipH, 3.5, -10 + armL - 3.5, armY + lipH / 2),      // retaining lip
      ]).offset(-1.5, 'Round').offset(1.5, 'Round');
      const f = v.font === 'script' ? FONTS.script : FONTS.block;
      const txt = k.text(f === FONTS.block ? v.name.toUpperCase() : v.name, f, 30, 12, 12, PY, f === FONTS.script ? 0.28 : 0.1);
      const glow = txt ? k.union(txt.offset(1.6, 'Round').subtract(txt.offset(0.8, 'Round')).decompose().filter(c => c.area() > 2.5)) : null;
      const ring = panel.offset(-2.2, 'Round').subtract(panel.offset(-3.2, 'Round'));
      const accent = glow ? glow.add(ring) : ring;
      const b = profile.bounds();
      const g = { base: profile, raised: txt, accent, T, R, W: b.max[0] - b.min[0], H: b.max[1] - b.min[1], partNames: ['hook', 'name', 'glow'],
        accentName: 'the glow / border color',
        note: `Prints lying on its side (name up), no supports. Mount the flat flange to the underside of a desk: drive 2 x #8 wood screws up through the holes in the back tab (open underneath, countersunk) or use a strip of VHB tape. ${ctrl ? 'The arm slides between the controller grips.' : 'Hang the headband over the arm.'} PETG is stiffer if you have it; PLA is fine.` };
      g.solid = w => {
        const { Manifold: M } = w;
        let body = M.extrude(profile, T);
        for (const x of [-40, -24]) {
          const hole = M.cylinder(12, 2.2, 2.2, 24).rotate([90, 0, 0]).translate([x, 3, T / 2]);       // shank through the flange
          const csk = M.cylinder(3.2, 2.2, 4.6, 24).rotate([-90, 0, 0]).translate([x, -6.01, T / 2]);    // head recess from below
          body = body.subtract(hole).subtract(csk);
        }
        const raised = txt ? M.extrude(txt.intersect(panel), R).translate([0, 0, T]) : null;
        return { base: body, raised, accent: M.extrude(accent.intersect(panel), R).translate([0, 0, T]) };
      };
      return g;
    },
  },

  phone_stand: {
    name: 'Phone stand with name (flat-pack, slots together)', sku: 'BSFL-PHONE',
    fields: [{ key: 'name', label: 'Name', max: 12, def: 'Ava', req: true }],
    sizes: { std: 'Phone stand (fits all phones, cases up to 13 mm)' },
    colors: { 'Black / Red': ['#1d1d1d', '#c8102e'], 'Red / Black': ['#c8102e', '#1d1d1d'], 'Navy / White': ['#1f2a44', '#f6f6f4'], 'Lavender / Navy': ['#b9a7e0', '#1f2a44'], 'Blue / White': ['#2554c7', '#f6f6f4'], 'Orange / Black': ['#e8731f', '#1d1d1d'], 'Black / Gold': ['#1d1d1d', '#c9a23f'], 'White / Black': ['#f6f6f4', '#1d1d1d'] , 'Navy / Lavender': ['#1f2a44', '#b9a7e0']},
    style: true,
    build(k, v, size, style) {
      // 3 flat parts: a name plate (front lip) + 2 side legs that cross-slot into it.
      // Legs sit 60 mm apart: phones 64-80 mm wide rest on both ledges and the cable drops between them.
      // The leg tabs show on the front at +/-30, so the name sits between them.
      const T = 5, R = 1.0, SW = T + 0.4, PW = 90, PH = 32, LX = 30;
      const f = style === 'serif' ? FONTS.serif : FONTS.script;
      const slotP = x => k.rrect(SW, 16.2, 0.3, x, 8 - 0.1);               // from plate bottom up 16
      const plate = k.rrect(PW, PH, 4, 0, PH / 2).subtract(slotP(-LX)).subtract(slotP(LX));
      const name = k.text(v.name, f, 2 * (LX - T / 2 - 2.5), 19, 0, PH / 2 + 1, f === FONTS.script ? 0.22 : 0.12);
      const bar = x => k.rrect(PW / 2 - LX - T / 2 - 4, 1.2, 0.6, x, PH / 2);            // small accent dashes outside the tabs
      // leg side profile: front lip block, phone ledge at 26 mm (room for a USB-C plug), backrest leaning 20 deg
      const leg = () => {
        let p = k.poly([[0, 0], [88, 0], [88, 8], [66, 110], [57, 110], [26, 26], [13, 26], [13, 32], [2, 32], [0, 30]]);
        const win = k.poly([[22, 8], [76, 8], [61, 80], [36, 30], [22, 22]]).offset(-1, 'Round');
        p = p.subtract(win).offset(-1, 'Round').offset(1, 'Round');
        return p.subtract(k.rrect(SW, 16.2, 0.3, 7.5, 32 - 8 + 0.1));       // from top down 16, matches the plate slot
      };
      const l1 = leg().translate([-95, -122]), l2 = leg().translate([5, -122]);
      const base = k.union([plate, l1, l2]);
      const b = base.bounds();
      return { base, raised: k.union([name, bar(-(PW / 2 + LX + T / 2) / 2), bar((PW / 2 + LX + T / 2) / 2)].filter(Boolean)), T, R, W: b.max[0] - b.min[0], H: b.max[1] - b.min[1], partNames: ['stand', 'name'],
        note: 'Prints as 3 flat parts. Push each leg (slot down) onto a slot in the name plate, ledge facing back. Phone sits on the ledges behind the name, charger cable drops between the legs. PLA or PETG.' };
    },
  },

  cable_labels: {
    name: 'Cable labels, snap-on (set, custom words)', sku: 'BSFL-CABLE', sizeLabel: 'Set', list: true,
    fields: Array.from({ length: 10 }, (_, i) => ({ key: 'c' + (i + 1), label: 'Label ' + (i + 1), max: 10, def: ['PHONE', 'LAPTOP', 'TV', 'ROUTER', 'MONITOR', 'LAMP', 'PRINTER', 'SPEAKER', 'XBOX', 'FAN'][i], req: i === 0 })),
    sizes: { set6: 'Set of 6 (thin cords 3-5 mm: phone, USB)', set10: 'Set of 10 (3-5 mm)', thick6: 'Set of 6 (thick cords 6-8 mm: laptop, power)' },
    colors: { 'Black / Red': ['#1d1d1d', '#c8102e'], 'Red / Black': ['#c8102e', '#1d1d1d'], 'Navy / White': ['#1f2a44', '#f6f6f4'], 'Blue / White': ['#2554c7', '#f6f6f4'], 'Lavender / Navy': ['#b9a7e0', '#1f2a44'], 'Orange / Black': ['#e8731f', '#1d1d1d'], 'White / Black': ['#f6f6f4', '#1d1d1d'] , 'Navy / Lavender': ['#1f2a44', '#b9a7e0']},
    build(k, v, size) {
      const thick = size === 'thick6', n = size === 'set10' ? 10 : 6, T = 3.2, R = 0.8;
      const ri = thick ? 3.7 : 2.3, wall = 1.7, gap = thick ? 5.0 : 3.0, tw = 34, th = 12;
      const words = Array.from({ length: 10 }, (_, i) => v['c' + (i + 1)]).filter(Boolean);
      const list = Array.from({ length: n }, (_, i) => words[i % Math.max(words.length, 1)] || '');
      const cols = 2, dx = tw + 2 * (ri + wall) + 10, dy = th + 9;
      const bases = [], raised = [];
      list.forEach((w, i) => {
        const cx = (i % cols - (cols - 1) / 2) * dx, cy = (Math.floor(i / cols) - (Math.ceil(n / cols) - 1) / 2) * -dy;
        const rx = cx - tw / 2 - ri - wall + 0.6;                            // clip centre, left of the tag
        const clip = k.circle(ri + wall, rx, cy).subtract(k.circle(ri, rx, cy)).subtract(k.rrect(ri + wall + 1, gap, 0.2, rx - (ri + wall) / 2 - 0.5, cy));
        bases.push(k.rrect(tw, th, 3, cx, cy).add(clip));
        raised.push(k.ring(tw, th, 3, 1.4, 0.8).translate([cx, cy]));
        const t = k.text(w.toUpperCase(), FONTS.block, tw - 7, th * 0.5, cx, cy, 0.06); if (t) raised.push(t);
      });
      const base = k.union(bases), b = base.bounds();
      return { base, raised: k.union(raised), T, R, W: b.max[0] - b.min[0], H: b.max[1] - b.min[1],
        note: 'Prints as a full set, face up. The open ring snaps onto the cord near the plug. PETG flexes best; PLA works if you open the ring gently.' };
    },
  },

  wine_charms: {
    name: 'Wine glass charms with names (set)', sku: 'BSFL-WINE', sizeLabel: 'Set', list: true,
    fields: Array.from({ length: 8 }, (_, i) => ({ key: 'n' + (i + 1), label: 'Name ' + (i + 1), max: 9, def: ['Mom', 'Dad', 'Jess', 'Mike', 'Ana', 'Tom', 'Kate', 'Sam'][i], req: i === 0 })),
    sizes: { set4: 'Set of 4', set6: 'Set of 6', set8: 'Set of 8' },
    colors: { 'Black / Red': ['#1d1d1d', '#c8102e'], 'Red / Black': ['#c8102e', '#1d1d1d'], 'Navy / White': ['#1f2a44', '#f6f6f4'], 'Blue / White': ['#2554c7', '#f6f6f4'], 'Lavender / Navy': ['#b9a7e0', '#1f2a44'], 'Orange / Black': ['#e8731f', '#1d1d1d'], 'White / Black': ['#f6f6f4', '#1d1d1d'] , 'Navy / Lavender': ['#1f2a44', '#b9a7e0']},
    style: true,
    build(k, v, size, style) {
      const n = +size.replace('set', ''), T = 2.6, R = 0.8, f = style === 'serif' ? FONTS.serif : FONTS.script;
      const ri = 5.2, wall = 1.5, gap = 3.6, tw = 30, th = 13;
      const names = Array.from({ length: 8 }, (_, i) => v['n' + (i + 1)]).filter(Boolean);
      const list = Array.from({ length: n }, (_, i) => names[i % Math.max(names.length, 1)] || '');
      const cols = 2, dx = 56, dy = 32, bases = [], raised = [];
      list.forEach((nm, i) => {
        const cx = (i % cols - 0.5) * dx, cy = (Math.floor(i / cols) - (Math.ceil(n / cols) - 1) / 2) * -dy;
        const ry = cy + th / 2 + ri + wall - 1.2;                            // stem ring above the tag
        const ring = k.circle(ri + wall, cx, ry).subtract(k.circle(ri, cx, ry)).subtract(k.rrect(gap, ri + wall + 1, 0.2, cx, ry + (ri + wall) / 2 + 0.5));
        bases.push(k.rrect(tw, th, th / 2, cx, cy).add(ring));
        const t = k.text(nm, f, tw - 6, th * (f === FONTS.script ? 0.62 : 0.5), cx, cy, f === FONTS.script ? 0.22 : 0.1); if (t) raised.push(t);
      });
      const base = k.union(bases), b = base.bounds();
      return { base, raised: k.union(raised), T, R, W: b.max[0] - b.min[0], H: b.max[1] - b.min[1],
        note: 'Prints as a full set, face up. The open ring slips around the glass stem. PETG flexes best; PLA is fine. Hand wash.' };
    },
  },

  teacher_apple: {
    name: 'Teacher apple ornament / magnet (personalized)', sku: 'BSFL-APPLE',
    fields: [
      { key: 'name', label: 'Teacher name', max: 14, def: 'Ms. Lopez', req: true },
      { key: 'line', label: 'Small line', max: 18, def: 'Thank you' },
    ],
    sizes: { ornament: 'Ornament with hanging hole (80 mm)', magnet: 'Fridge magnet, no hole (80 mm, recess for a 20 mm magnet)', keychain: 'Keychain (55 mm)' },
    colors: { 'Red / White': ['#c8102e', '#f6f6f4'], 'Red / Black': ['#c8102e', '#1d1d1d'], 'Navy / White': ['#1f2a44', '#f6f6f4'], 'Blue / White': ['#2554c7', '#f6f6f4'], 'Lavender / Navy': ['#b9a7e0', '#1f2a44'], 'Green / White': ['#2f7d3a', '#f6f6f4'], 'White / Black': ['#f6f6f4', '#1d1d1d'] , 'Navy / Lavender': ['#1f2a44', '#b9a7e0']},
    style: true,
    build(k, v, size, style) {
      const sc = size === 'keychain' ? 55 / 80 : 1, T = size === 'keychain' ? 3.0 : 3.6, R = 1.0;
      const f = style === 'serif' ? FONTS.serif : FONTS.script;
      const S = x => x * sc;
      // apple: hull of two wide shoulders + a narrower bottom, top dip for the stem, small dimple at the base
      let apple = k.CS.hull([k.circle(S(19), S(-13), S(3)), k.circle(S(19), S(13), S(3)), k.circle(S(13), S(-10), S(-17)), k.circle(S(13), S(10), S(-17))])
        .subtract(k.ellipse(S(7), S(5), 0, S(23.5))).subtract(k.ellipse(S(4), S(2.6), 0, S(-31)));
      apple = apple.offset(S(-1.5), 'Round').offset(S(1.5), 'Round');
      const stem = k.rrect(S(4.5), S(12), S(1.5), S(1.5), S(22)).rotate(-12);
      const leaf = k.ellipse(S(10), S(4.6), S(11), S(25)).rotate(-20);
      let base = k.union([apple, stem, leaf]);
      if (size !== 'magnet') base = base.subtract(k.circle(S(2.6), S(-14), S(13)));
      const name = k.text(v.name, f, S(52), S(15), 0, S(-4), f === FONTS.script ? 0.2 : 0.1);
      const line = v.line ? k.text(v.line.toUpperCase(), FONTS.block, S(36), S(6), 0, S(-17), 0.05) : null;
      const border = apple.offset(S(-2.2), 'Round').subtract(apple.offset(S(-3.2), 'Round'));
      const raised = k.union([name, line, border, leaf.intersect(base)].filter(Boolean));
      const b = base.bounds();
      const g = { base, raised, T, R, W: b.max[0] - b.min[0], H: b.max[1] - b.min[1],
        note: size === 'magnet' ? 'Prints face up. Glue a 20 x 2 mm round magnet into the recess on the back.' : size === 'keychain' ? 'Prints face up. Add a split ring through the hole.' : 'Prints face up. Add a hanging cord through the hole.' };
      if (size === 'magnet') g.solid = w => {
        const { Manifold: M } = w;
        return { base: M.extrude(base, T).subtract(M.cylinder(2.2, 10.3, 10.3, 64).translate([0, -6, -0.01])), raised: M.extrude(raised.intersect(base), R).translate([0, 0, T]) };
      };
      return g;
    },
  },

  favor_heart: {
    name: 'Wedding favor keychain (heart)', sku: 'BSFL-FAVOR',
    fields: [
      { key: 'names', label: 'Names', max: 28, def: 'Emma & Jake', req: true },
      { key: 'date', label: 'Date', max: 12, def: '06.14.27' },
    ],
    sizes: { std: 'Heart 50 mm keychain' },
    colors: { 'White / Gold': ['#f6f3ec', '#c9a23f'], 'Blush / Rose gold': ['#f3d9d3', '#b76e79'], 'White / Sage': ['#f6f3ec', '#7d9473'], 'Black / Gold': ['#1d1d1d', '#c9a23f'], 'Red / White': ['#c8102e', '#f6f6f4'], 'Red / Black': ['#c8102e', '#1d1d1d'], 'Black / Red': ['#1d1d1d', '#c8102e'], 'Pink / White': ['#f29bb7', '#f6f6f4'], 'Lavender / Navy': ['#b9a7e0', '#1f2a44'] },
    style: true,
    build(k, v, size, style) {
      const W = 50, T = 2.4, R = 0.8, nf = style === 'serif' ? FONTS.serif : FONTS.script;
      const h = k.heart(W), b = h.bounds();
      const hx = -W * 0.25, hy = b.max[1] - 8;
      const base = h.subtract(k.circle(2.1, hx, hy));
      const inner = h.offset(-2.2, 'Round').subtract(h.offset(-3.2, 'Round'));
      const raised = k.union([inner.subtract(k.circle(4.4, hx, hy)),
        k.text(v.names, nf, W * 0.6, 8.5, 0, 3, 0.18),
        k.text(v.date, FONTS.block, W * 0.36, 4.6, 0, -6.4, 0.12)]);
      return { base, raised, T, R, W, H: b.max[1] - b.min[1] };
    },
  },
  jersey: {
    name: 'Sports jersey ornament / keychain (name + number)', sku: 'BSFL-JERSEY',
    fields: [
      { key: 'name', label: 'Name', max: 12, def: 'SMITH', req: true },
      { key: 'number', label: 'Number', max: 3, def: '23', req: true },
    ],
    sizes: { ornament: 'Ornament 70 x 82 mm', keychain: 'Keychain 45 x 53 mm' },
    colors: { 'Red / White': ['#c8102e', '#f6f6f4'], 'Navy / White': ['#1f2a44', '#f6f6f4'], 'Royal / White': ['#2554c7', '#f6f6f4'], 'Black / Gold': ['#1d1d1d', '#e0b43a'], 'Green / White': ['#1e6b3a', '#f6f6f4'], 'Purple / Gold': ['#5b2a86', '#e0b43a'], 'Orange / Black': ['#e8731f', '#1d1d1d'], 'White / Red': ['#f6f6f4', '#c8102e'], 'White / Navy': ['#f6f6f4', '#1f2a44'], 'Pink / White': ['#f08cb4', '#f6f6f4'] },
    upper: true,
    build(k, v, size) {
      const s = size === 'keychain' ? 0.64 : 1, T = 2.6, R = 0.8;
      const P = [[-9, 38], [-20, 38], [-35, 26], [-28, 13], [-22, 17], [-22, -40], [22, -40], [22, 17], [28, 13], [35, 26], [20, 38], [9, 38], [5, 35], [0, 34], [-5, 35]];
      const shape = k.poly(P.map(([x, y]) => [x * s, y * s])).offset(-1, 'Round').offset(1, 'Round');
      const ly = 34 * s + 6.2;
      const base = shape.add(k.rrect(7, 8, 1, 0, ly - 4)).add(k.circle(4.6, 0, ly)).subtract(k.circle(2.1, 0, ly));
      const border = shape.offset(-1.4, 'Round').subtract(shape.offset(-2.5, 'Round')).subtract(k.circle(5.4, 0, ly));
      const inner = shape.offset(-3.2, 'Round');
      const t = (str, bx, g) => { const c = k.text(str, FONTS.block, bx[0] * s, bx[1] * s, 0, bx[2] * s, g); return c && c.intersect(inner); };
      const raised = k.union([border, t(v.name, [38, 8, 15], 0.05), t(v.number, [34, 36, -14], 0.05)]);
      const bb = base.bounds();
      return { base, raised, T, R, W: bb.max[0] - bb.min[0], H: bb.max[1] - bb.min[1] };
    },
  },

  luggage_tag: {
    name: 'Luggage / bag tag (name + contact)', sku: 'BSFL-LUGGAGE',
    fields: [
      { key: 'name', label: 'Name', max: 18, def: 'Sarah Miller', req: true },
      { key: 'line2', label: 'Phone / email (optional)', max: 26, def: '419-555-0142' },
    ],
    sizes: { std: 'Tag 100 x 60 mm with strap slot' },
    colors: { 'Black / Gold': ['#1d1d1d', '#c9a23f'], 'Black / White': ['#1d1d1d', '#f6f6f4'], 'Navy / White': ['#1f2a44', '#f6f6f4'], 'Red / White': ['#c8102e', '#f6f6f4'], 'Orange / Black': ['#e8731f', '#1d1d1d'], 'Teal / White': ['#1f8a8a', '#f6f6f4'], 'Lavender / Navy': ['#b9a7e0', '#1f2a44'], 'Pink / White': ['#f29bb7', '#f6f6f4'], 'Yellow / Black': ['#f5c400', '#1d1d1d'] },
    style: true,
    build(k, v, size, style) {
      const W = 100, H = 60, T = 3.0, R = 1.0, nf = style === 'serif' ? FONTS.serif : FONTS.script;
      const sx = -W / 2 + 9, slot = k.rrect(6, 24, 3, sx, 0);
      const base = k.rrect(W, H, 7).subtract(slot);
      const cx = 6, tw = 72;
      const raised = k.union([k.ring(W, H, 7, 2.6, 1.2).subtract(k.rrect(14, 34, 4, sx, 0)), k.rrect(10, 30, 4, sx, 0).subtract(k.rrect(8, 26, 3.5, sx, 0)),
        k.text(v.name, nf, tw, v.line2 ? 17 : 22, cx, v.line2 ? 7 : 0, nf === FONTS.script ? 0.22 : 0.12),
        k.text(v.line2, FONTS.block, tw * 0.8, 6.5, cx, -15, 0.05)]);
      return { base, raised, T, R, W, H, note: 'Loop a strap or zip tie through the slot.' };
    },
  },

  est_sign: {
    name: 'Family name EST. sign (wedding, housewarming)', sku: 'BSFL-EST',
    fields: [
      { key: 'name', label: 'Family name', max: 18, def: 'The Millers', req: true },
      { key: 'year', label: 'Year', max: 4, def: '2019', req: true },
      { key: 'sub', label: 'Small line (optional)', max: 26, def: '' },
    ],
    sizes: { stand: 'Shelf sign 200 x 90 mm + stand', wall: 'Wall sign 240 x 110 mm' },
    colors: { 'White / Black': ['#f6f6f4', '#1d1d1d'], 'Black / Gold': ['#1d1d1d', '#c9a23f'], 'White / Gold': ['#f6f3ec', '#c9a23f'], 'White / Sage': ['#f6f3ec', '#7d9473'], 'Navy / White': ['#1f2a44', '#f6f6f4'], 'Gray / White': ['#8a8d91', '#f6f6f4'], 'Blush / Rose gold': ['#f3d9d3', '#b76e79'] },
    style: true,
    build(k, v, size, style) {
      const wall = size === 'wall', W = wall ? 240 : 200, H = wall ? 110 : 90, f = H / 90, T = 3.2, R = 1.0;
      const nf = style === 'serif' ? FONTS.serif : FONTS.script;
      const base = k.rrect(W, H, 6);
      const est = k.text(`EST. ${v.year}`, FONTS.serif, W * 0.3, 8 * f, 0, (v.sub ? -18 : -24) * f, 0.1);
      const eb = est.bounds(), ey = (eb.min[1] + eb.max[1]) / 2, ln = W * 0.16;
      const parts = [k.ring(W, H, 6, 4, 1.4),
        k.text(v.name, nf, W * 0.84, 36 * f, 0, (v.sub ? 12 : 8) * f, nf === FONTS.script ? 0.3 : 0.15), est,
        k.rrect(ln, 1.2, 0.6, eb.min[0] - 6 - ln / 2, ey), k.rrect(ln, 1.2, 0.6, eb.max[0] + 6 + ln / 2, ey),
        k.text(v.sub && v.sub.toUpperCase(), FONTS.block, W * 0.5, 5.5 * f, 0, -32 * f, 0.05)];
      return { base, raised: k.union(parts.filter(Boolean)), T, R, W, H, stand: wall ? 0 : 120,
        note: wall ? 'Flat back: hang with adhesive strips or sawtooth hanger.' : '' };
    },
  },

  garage_sign: {
    name: 'Garage / shop sign, license plate style', sku: 'BSFL-GARAGE',
    fields: [
      { key: 'top', label: 'Top line', max: 18, def: 'EST 1998' },
      { key: 'main', label: 'Big text', max: 10, def: "MIKE'S", req: true },
      { key: 'bottom', label: 'Bottom line', max: 18, def: 'GARAGE' },
    ],
    sizes: { std: 'Sign 230 x 115 mm (9 x 4.5 in)', large: 'Full plate size 300 x 150 mm (12 x 6 in)', mini: 'Desk sign 120 x 60 mm + stand' },
    colors: { 'White / Red': ['#f2f2f2', '#c8102e'], 'White / Navy': ['#f2f2f2', '#1f3a93'], 'Black / Silver': ['#1d1d1d', '#c0c0c0'], 'Yellow / Black': ['#f5c400', '#1d1d1d'], 'Black / Red': ['#1d1d1d', '#c8102e'], 'Black / Gold': ['#1d1d1d', '#c9a23f'], 'Orange / Black': ['#e8731f', '#1d1d1d'], 'Green / White': ['#1e6b3a', '#f6f6f4'], 'White / White': ['#f4f4f2', '#ffffff'] },
    upper: true,
    build(k, v, size) {
      const L = size === 'large', mini = size === 'mini', W = L ? 300 : mini ? 120 : 230, H = W / 2, T = mini ? 2.6 : 3.2, R = mini ? 0.8 : 1.2, BW = W / 90 * 1.6;
      const hx = W * 0.40, hy = H * 0.40, hr = 3.4;
      const holes = k.union([[-1, 1], [1, 1], [-1, -1], [1, -1]].map(([a, b]) => k.rrect(hr * 4, hr * 2, hr, a * hx, b * hy)));
      const base = mini ? k.rrect(W, H, W * 0.05) : k.rrect(W, H, W * 0.05).subtract(holes);
      const fieldW = W - 2 * (W * 0.013 + BW) - W * 0.05;
      const raised = k.union([k.ring(W, H, W * 0.05, W * 0.013, BW),
        k.text(v.main, FONTS.block, fieldW * 0.86, H * 0.42, 0, -H * 0.01, 0.05),
        k.text(v.top, FONTS.block, fieldW * 0.5, H * 0.11, 0, H * 0.31, 0.05),
        k.text(v.bottom, FONTS.block, fieldW * 0.5, H * 0.11, 0, -H * 0.325, 0.05)]);
      return mini ? { base, raised, T, R, W, H, stand: 80 } : { base, raised, T, R, W, H, note: 'Four screw slots like a real plate (#10 screws).' };
    },
  },

  baby_stats: {
    joinAt: 2,
    name: 'Baby birth stats sign (name, date, weight, length)', sku: 'BSFL-BABY',
    fields: [
      { key: 'name', label: 'Baby name', max: 14, def: 'Olivia Rose', req: true },
      { key: 'date', label: 'Birth date', max: 18, def: 'March 4, 2027' },
      { key: 'stats', label: 'Weight / length', max: 24, def: '7 lb 4 oz / 20 in' },
      { key: 'time', label: 'Time / place (optional)', max: 24, def: '8:42 AM' },
    ],
    sizes: { std: 'Sign 150 x 100 mm + stand', small: 'Sign 120 x 80 mm + stand' },
    colors: { 'White / Sage': ['#f6f3ec', '#7d9473'], 'White / Pink': ['#f6f6f4', '#f29bb7'], 'White / Blue': ['#f6f6f4', '#6f9fd8'], 'White / Gold': ['#f6f3ec', '#c9a23f'], 'Blush / Rose gold': ['#f3d9d3', '#b76e79'], 'Lavender / White': ['#b9a7e0', '#f6f6f4'], 'White / Black': ['#f6f6f4', '#1d1d1d'] },
    style: true,
    build(k, v, size, style) {
      const sm = size === 'small', W = sm ? 120 : 150, H = sm ? 80 : 100, f = H / 100, T = 3.0, R = 1.0;
      const nf = style === 'serif' ? FONTS.serif : FONTS.script;
      const base = k.rrect(W, H, 8);
      const raised = k.union([k.ring(W, H, 8, 4, 1.2), k.ring(W, H, 8, 6.5, 0.5),
        k.text(v.name, nf, W * 0.8, 26 * f, 0, 20 * f, nf === FONTS.script ? 0.25 : 0.12),
        k.rrect(W * 0.35, 0.9, 0.45, 0, 2 * f),
        k.text(v.date && v.date.toUpperCase(), FONTS.block, W * 0.62, 7 * f, 0, -9 * f, 0.05),
        k.text(v.stats && v.stats.toUpperCase(), FONTS.block, W * 0.62, 7 * f, 0, -22 * f, 0.05),
        k.text(v.time && v.time.toUpperCase(), FONTS.block, W * 0.5, 5.5 * f, 0, -34 * f, 0.05)].filter(Boolean));
      return { base, raised, T, R, W, H, stand: Math.round(W * 0.6) };
    },
  },

  qr_sign: {
    name: 'QR code sign (review, website, payment or Wi-Fi)', sku: 'BSFL-QR', sizeLabel: 'Size',
    split: /\s*(?:\||\n|;)\s*|\s+\/\s+/,
    fields: [
      { key: 'code', label: 'Link (or Wi-Fi network, password)', max: 140, def: 'https://blackswampfablab.com', req: true, raw: true },
      { key: 'title', label: 'Top text', max: 24, def: 'SCAN ME' },
      { key: 'sub', label: 'Bottom text (business name)', max: 30, def: '' },
    ],
    opts: [
      { key: 'kind', label: 'Type', choices: { link: 'Link (review, website, social, payment)', wifi: 'Wi-Fi login' } },
      { key: 'nfc', label: 'NFC tap tag', choices: { no: 'No NFC', yes: 'Add NFC tap tag' } },
    ],
    sizes: { std: 'Counter sign 100 x 130 mm (4 x 5 in) with stand', large: 'Large 130 x 170 mm (5 x 7 in) with stand', wall: 'Wall / door 100 x 130 mm, no stand' },
    colors: { 'White / Black': ['#f6f6f4', '#1d1d1d'], 'Black / White': ['#1d1d1d', '#f6f6f4'], 'Natural / Black': ['#e9dfc9', '#1d1d1d'], 'Sage / Black': ['#b9c7ad', '#1d1d1d'], 'Pink / Black': ['#f3c9d3', '#1d1d1d'], 'Navy / White': ['#1f2a44', '#f6f6f4'] },
    isWifi: v => v.kind === 'wifi' || (!/^(https?:\/\/|www\.)/i.test(v.code) && !/\.[a-z]{2,}\//i.test(v.code) && v.code.includes(',')),
    qrText(v) {
      if (!this.isWifi(v)) return /^[a-z][a-z0-9+.-]*:/i.test(v.code) ? v.code : /^[^\s,]+\.[a-z]{2,}(\/|$)/i.test(v.code) ? 'https://' + v.code : v.code;
      const [ssid, ...pw] = String(v.code).split(','), esc = s => s.trim().replace(/([\;,:"])/g, '\\$1'), p = pw.join(',').trim();
      return `WIFI:T:${p ? 'WPA' : 'nopass'};S:${esc(ssid)};${p ? 'P:' + esc(p) + ';' : ''};`;
    },
    build(k, v, size) {
      const big = size === 'large', W = big ? 130 : 100, H = big ? 170 : 130, T = 3.0, CR = 6;
      // dark-on-light reads best; if the base is the dark color, the code is still raised color = modules
      const q = require('qrcode').create(this.qrText(v), { errorCorrectionLevel: 'M' }), n = q.modules.size;
      const side = W - 2 * 13, m = side / n;
      if (m < 1.4) throw new Error(`Link is too long for a reliable printed code at this size (${m.toFixed(2)} mm squares, need 1.4+). Shorten it (use the short Google review link) or pick Large.`);
      const qy = H / 2 - 8 - (v.title ? H * 0.12 : 0) - side / 2, x0 = -side / 2, y0 = qy + side / 2;
      const rows = [];
      for (let r = 0; r < n; r++) {
        let c = 0;
        while (c < n) {
          if (!q.modules.get(r, c)) { c++; continue; }
          let e = c; while (e < n && q.modules.get(r, e)) e++;
          rows.push([[x0 + c * m, y0 - (r + 1) * m - 0.01], [x0 + e * m, y0 - (r + 1) * m - 0.01], [x0 + e * m, y0 - r * m + 0.01], [x0 + c * m, y0 - r * m + 0.01]]);
          c = e;
        }
      }
      const code = new k.CS(rows, 'NonZero');
      const base = k.rrect(W, H, CR);
      const titleY = H / 2 - 7 - H * 0.06;
      const wifiLine = this.isWifi(v) ? (() => { const [s, ...p] = String(v.code).split(','); return `WI-FI: ${s.trim()}${p.length ? '   PW: ' + p.join(',').trim() : ''}`; })() : '';
      const botTop = qy - side / 2 - 4;
      const raised = k.union([code, k.ring(W, H, CR, 3, 1.6),
        v.title ? k.text(v.title.toUpperCase(), FONTS.block, W - 20, H * 0.085, 0, titleY, 0.05) : null,
        v.sub ? k.text(v.sub, FONTS.serif, W - 20, H * 0.075, 0, botTop - H * 0.05, 0.05) : null,
        wifiLine ? k.text(wifiLine, FONTS.block, W - 20, H * 0.04, 0, -H / 2 + 9, 0.05) : null]).intersect(base.offset(-0.5));
      const g = { base, raised, T, R: 0.6, W, H, stand: size === 'wall' ? 0 : W * 0.7,
        note: `Prints FACE DOWN on the smooth/textured plate (code is inlaid flush, scans better than raised). Module size ${m.toFixed(2)} mm. SCAN-TEST the finished sign with a phone before packing.${v.nfc === 'yes' ? '\nNFC: write the same link to an NTAG215 sticker (NFC Tools app), stick it in the round recess on the back.' : ''}${size === 'wall' ? '\nWall version: 2 keyholes on the back.' : ''}` };
      g.solid = w => {
        const s = inlaySolid(w, base, raised, T, 0.8), M = w.Manifold;
        let b = s.base;
        if (v.nfc === 'yes') b = b.subtract(M.cylinder(1.2, 13.5, 13.5, 64).translate([0, -qy, T - 1.2 + 0.01])); // back is the top face (mirrored x, y unchanged)
        if (size === 'wall') for (const x of [-W / 4, W / 4]) b = b.subtract(M.cylinder(2, 4.2, 4.2, 32).translate([x, H / 2 - 18, T - 2 + 0.01])).subtract(M.cube([3.4, 7, 2], true).translate([x, H / 2 - 18 + 4, T - 1 + 0.01]));
        return { base: b, raised: s.raised };
      };
      return g;
    },
  },

  litho: {
    name: 'Photo lithophane light box (your photo, USB LED)', sku: 'BSFL-LITHO', sizeLabel: 'Size', photo: true,
    fields: [{ key: 'name', label: 'Name / words under the photo', max: 26, def: '' }],
    opts: [
      { key: 'orient', label: 'Orientation', choices: { auto: 'Match the photo', land: 'Landscape (wide)', port: 'Portrait (tall)' } },
      { key: 'font', label: 'Font', choices: { script: 'Script', serif: 'Classic serif', block: 'Bold block' } },
      { key: 'icon', label: 'Icons beside the name', choices: { none: 'None', paw: 'Paw prints', heart: 'Hearts' } },
    ],
    sizes: { s: '4 x 6 in photo light box (USB LED)', l: '5 x 7 in photo light box (USB LED)', panel: '4 x 6 in photo panel only (no light)' },
    colors: { 'Black box': ['#1d1d1d', '#f4f4f2', '#f4f4f2'], 'White box': ['#f4f4f2', '#1d1d1d', '#f4f4f2'], 'Wood tone box': ['#b88a5a', '#1d1d1d', '#f4f4f2'], 'Charcoal box': ['#3a3d40', '#c9a23f', '#f4f4f2'] },
    build(k, v, size) {
      const big = size === 'l', land = v.orient === 'land' || (v.orient !== 'port' && !/_p\.jpg$/.test(v.photo || '')); // auto: photo file is tagged _p when tall
      let PW = big ? 178 : 152, PH = big ? 127 : 102; if (!land) [PW, PH] = [PH, PW];
      const fr = 3, tMin = 0.8, tMax = 3.0, res = big ? 0.32 : 0.28;
      const wall = 2.6, band = v.name ? 20 : 8, D = 32, back = 2.0;
      const BW = PW + 2 * wall, BH = PH + band + 2 * wall, cy = -band / 2; // panel centered at y = 0 in box coords
      const font = { block: FONTS.block, script: FONTS.script, serif: FONTS.serif }[v.font] || FONTS.script;
      const panelOnly = size === 'panel';
      const outer = k.rrect(BW, BH, 6, 0, cy);
      const icon = v.icon && v.icon !== 'none' && v.name && !panelOnly ? v.icon : null, iw = icon ? band * 0.6 : 0;
      let name = v.name && !panelOnly ? k.text(v.name, font, BW - 24 - (icon ? 2 * (iw + 5) : 0), band * 0.62, 0, -PH / 2 - band / 2 - 0.6, font === FONTS.script ? 0.15 : 0.08) : null;
      if (name && icon) { // paw prints or hearts on both sides of the name
        const nb = name.bounds(), y = -PH / 2 - band / 2 - 0.6, mk = cx => icon === 'heart' ? k.heart(iw).translate([cx, y]) : paw(k, iw, cx, y);
        name = name.add(mk(nb.min[0] - 4 - iw / 2)).add(mk(nb.max[0] + 4 + iw / 2));
      }
      const g = { base: panelOnly ? k.rrect(PW, PH, 2) : outer, raised: name || k.circle(0.01), T: tMax, R: 0.8, W: BW, H: BH, partNames: ['box', 'name', 'lithophane'], accentName: 'WHITE PLA (lithophane panel)',
        note: `Lithophane panel = part 3: WHITE PLA only, 100% infill (sparse infill density 100%), 0.12 mm layers or finer, walls 5. Panel prints relief-up, no supports.\n` +
          (panelOnly ? 'Panel only: wrap in tissue, no electronics.' :
          `Box prints back-down in the box color; name is raised on the front lip in color 2.\nAssembly: stick a 5V USB COB LED strip (about ${big ? '55' : '45'} cm, warm white 3000K) around the inside walls, LEDs facing inward; lead out the slot on the right; press the panel (relief side FACING OUT) into the front rebate, dab of CA glue in the corners.`) };
      g.load = async () => {
        const sharp = require('sharp'), nx = Math.round((PW - 2 * fr) / res), ny = Math.round((PH - 2 * fr) / res);
        let src;
        if (v.photo) { const { DATA_DIR } = require('./db'); src = sharp(require('path').join(DATA_DIR, 'photos', v.photo)).rotate(); }
        else { // placeholder: soft radial gradient so previews/tests build without a photo
          const w0 = 200, h0 = Math.round(200 * ny / nx), buf = Buffer.alloc(w0 * h0);
          for (let y = 0; y < h0; y++) for (let x = 0; x < w0; x++) buf[y * w0 + x] = Math.max(0, 235 - 260 * Math.hypot((x - w0 / 2) / w0, (y - h0 / 2) / h0));
          src = sharp(buf, { raw: { width: w0, height: h0, channels: 1 } });
        }
        const prep = src.resize(nx, ny, { fit: 'cover', position: 'attention' }).grayscale().normalise({ lower: 1, upper: 99 }).gamma(1.15);
        const { data } = await prep.clone().raw().toBuffer({ resolveWithObject: true });
        g.img = { nx, ny, data };
        const png = await prep.clone().png().toBuffer();
        // preview: as it looks lit (warm), inside the box
        const W1 = panelOnly ? PW : BW, H1 = panelOnly ? PH : BH, ox = W1 / 2, oy = panelOnly ? PH / 2 : BH / 2 + cy; // svg coords: y down
        const nameSvg = name ? `<path d="${name.toPolygons().map(p => 'M' + p.map(([x, y]) => `${(x + ox).toFixed(2)},${(oy - y).toFixed(2)}`).join('L') + 'Z').join('')}" fill="${v._c2 || '#f4f4f2'}"/>` : '';
        g.previewSvg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="-3 -3 ${W1 + 6} ${H1 + 6}" width="${Math.round((W1 + 6) * 5)}" height="${Math.round((H1 + 6) * 5)}">` +
          `<defs><filter id="w"><feColorMatrix type="matrix" values="1 0 0 0 0.06  0 0.93 0 0 0.02  0 0 0.78 0 0  0 0 0 1 0"/></filter></defs>` +
          (panelOnly ? '' : `<rect x="0" y="0" width="${W1}" height="${H1}" rx="6" fill="${v._c1 || '#1d1d1d'}"/>`) +
          `<rect x="${ox - PW / 2}" y="${oy - PH / 2}" width="${PW}" height="${PH}" rx="2" fill="#efe6d4"/>` +
          `<image x="${ox - PW / 2 + fr}" y="${oy - PH / 2 + fr}" width="${PW - 2 * fr}" height="${PH - 2 * fr}" preserveAspectRatio="none" filter="url(#w)" href="data:image/png;base64,${png.toString('base64')}" xlink:href="data:image/png;base64,${png.toString('base64')}"/>` + nameSvg + '</svg>';
      };
      g.solid = w => {
        const { Manifold: M } = w, ex = (cs, z0, z1) => M.extrude(cs, z1 - z0).translate([0, 0, z0]);
        // ---- lithophane heightfield panel: flat back at z=0, relief on top, 3 mm frame ----
        const { nx, ny, data } = g.img, gx = nx + 2, gy = ny + 2; // +1 ring of frame samples each side
        const xs = i => i === 0 ? -PW / 2 : i === gx - 1 ? PW / 2 : -PW / 2 + fr + (i - 0.5) * res;
        const ys = j => j === 0 ? PH / 2 : j === gy - 1 ? -PH / 2 : PH / 2 - fr - (j - 0.5) * res;
        const th = (i, j) => (i === 0 || j === 0 || i === gx - 1 || j === gy - 1) ? tMax : tMin + (1 - data[(j - 1) * nx + (i - 1)] / 255) * (tMax - tMin);
        const nTop = gx * gy, vp = new Float32Array((nTop + 2 * (gx + gy) + 1) * 3); let nv = 0;
        const addV = (x, y, z) => { vp[nv * 3] = x; vp[nv * 3 + 1] = y; vp[nv * 3 + 2] = z; return nv++; };
        for (let j = 0; j < gy; j++) for (let i = 0; i < gx; i++) addV(xs(i), ys(j), th(i, j));
        const tris = [];
        for (let j = 0; j < gy - 1; j++) for (let i = 0; i < gx - 1; i++) { // CCW seen from +z (y decreases with j)
          const a = j * gx + i, b = a + 1, c = a + gx, d = c + 1;
          tris.push(a, c, b, b, c, d);
        }
        // boundary loop (top verts), CCW from +z: along bottom edge (j=gy-1) left->right, right edge up, top edge right->left, left edge down
        const loop = [];
        for (let i = 0; i < gx; i++) loop.push((gy - 1) * gx + i);
        for (let j = gy - 2; j >= 0; j--) loop.push(j * gx + gx - 1);
        for (let i = gx - 2; i >= 0; i--) loop.push(i);
        for (let j = 1; j < gy - 1; j++) loop.push(j * gx);
        const bot = loop.map(t => addV(vp[t * 3], vp[t * 3 + 1], 0)), ctr = addV(0, 0, 0), L = loop.length;
        for (let s = 0; s < L; s++) {
          const t0 = loop[s], t1 = loop[(s + 1) % L], b0 = bot[s], b1 = bot[(s + 1) % L];
          tris.push(t0, b0, b1, t0, b1, t1); // side wall, outward
          tris.push(ctr, b1, b0); // bottom fan, facing -z
        }
        let panel = new M(new w.Mesh({ numProp: 3, vertProperties: vp.slice(0, nv * 3), triVerts: new Uint32Array(tris) }));
        if (panel.status && panel.status() && panel.status().value !== undefined && panel.status().value !== 0) throw new Error('Lithophane mesh is not watertight.');
        if (panelOnly) {
          return { base: panel, raised: null, accent: null };
        }
        // ---- light box: back-down, open front with rebate for the panel ----
        const cav = k.rrect(PW - 4, PH - 4, 3);
        let box = ex(outer, 0, D).subtract(ex(cav, back, D + 1)).subtract(ex(k.rrect(PW + 0.4, PH + 0.4, 2.2), D - tMax - 0.2, D + 1));
        for (const x of [-BW / 4, BW / 4]) box = box.subtract(ex(k.circle(4.2, x, PH * 0.15), -1, back + 1)).subtract(ex(k.rrect(3.4, 9, 1.7, x, PH * 0.15 + 4.5), -1, back + 1))
          .add(ex(k.rrect(14, 20, 3, x, PH * 0.15 + 2.5).subtract(k.rrect(11, 17, 2, x, PH * 0.15 + 2.5)), back - 0.01, back + 3.2));
        box = box.subtract(M.extrude(k.rrect(13.5, 7, 3), 12).rotate([0, 90, 0]).translate([BW / 2 - 4, -PH / 2 + 8, back + 7]));
        const nm = name ? ex(name, D, D + 0.8) : ex(k.circle(0.3, 0, -PH / 2 - band / 2), D, D + 0.01);
        return { base: box, raised: nm, accent: panel.translate([0, BH / 2 + cy + PH / 2 + 8, 0]) };
      };
      return g;
    },
  },
  pet_litho: null, // filled below from litho (pet memorial listing)
  cutter: {
    name: "Cookie cutter + stamp from a drawing (buyer's photo)", sku: 'BSFL-CUTTER', hidden: true, // parked: not offered yet sizeLabel: 'Size', photo: true,
    fields: [],
    opts: [{ key: 'stamp', label: 'Detail stamp', choices: { auto: 'Add a stamp when the drawing has inside lines', no: 'Cutter only' } }],
    sizes: { s: 'About 3.5 in (90 mm) across', l: 'About 4.5 in (115 mm) across' },
    colors: { 'White': ['#f4f4f2', '#f4f4f2'], 'Pink': ['#f2a7c3', '#f2a7c3'], 'Blue': ['#7fb3e8', '#7fb3e8'], 'Mint': ['#9fdcc0', '#9fdcc0'] },
    build(k, v, size) {
      const L = size === 'l' ? 115 : 90;
      const g = { partNames: ['cutter'], W: L, H: L };
      g.load = async () => {
        let tr;
        if (v.photo) { const { DATA_DIR } = require('./db'); tr = await require('./cutter').trace(require('path').join(DATA_DIR, 'photos', v.photo), L); }
        else { // placeholder so previews/tests build without a photo: heart with a smile
          const hp = k.heart(100).toPolygons()[0].map(([x, y]) => [x + 60, 60 - y]);
          const smile = k.arc(60, 60, 22, 20, 160, 30).map(([x, y]) => [x, y]);
          const sm = k.stroke(smile, 5).toPolygons().map(p => p.map(([x, y]) => [x, y]));
          tr = { outline: hp, details: sm, W: 120, H: 120, notes: [] };
        }
        const xs = tr.outline.map(p => p[0]), ys = tr.outline.map(p => p[1]);
        const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
        const s = L / Math.max(x1 - x0, y1 - y0), cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
        const toMM = pts => pts.map(([x, y]) => [(x - cx) * s, (cy - y) * s]); // y up, as seen on the cookie
        // clean the shape: no slivers a dough cutter can't follow (min ~2.5 mm notch / point)
        let shape = k.poly(toMM(tr.outline)).simplify(0.05).offset(-1.2, 'Round').offset(2.4, 'Round').offset(-1.2, 'Round');
        const parts = shape.decompose ? shape.decompose() : [shape];
        if (parts.length > 1) shape = parts.sort((a, b) => b.area() - a.area())[0];
        let lines = tr.details.length && v.stamp !== 'no' ? new k.CS(tr.details.map(toMM), 'EvenOdd').simplify(0.05) : null;
        { // thin bits (whiskers, tails) were trimmed: rescale so the cookie is the size ordered, centered
          const b0 = shape.bounds(), s2 = L / Math.max(b0.max[0] - b0.min[0], b0.max[1] - b0.min[1]), mx = (b0.min[0] + b0.max[0]) / 2, my = (b0.min[1] + b0.max[1]) / 2;
          const fit = cs => cs.translate([-mx, -my]).scale([s2, s2]);
          shape = fit(shape); if (lines) lines = fit(lines);
        }
        const face = shape.offset(-1.0, 'Round'); // stamp plate: fits inside the cutter
        if (lines) { lines = lines.intersect(face.offset(-1.2, 'Round')); if (lines.isEmpty()) lines = null; }
        g.shape = shape; g.lines = lines; g.face = face;
        const b = shape.bounds();
        g.W = b.max[0] - b.min[0]; g.H = b.max[1] - b.min[1];
        // proof preview: the baked cookie as the customer will see it (not mirrored)
        const d = cs => cs.toPolygons().map(p => 'M' + p.map(([x, y]) => `${x.toFixed(2)},${(-y).toFixed(2)}`).join('L') + 'Z').join('');
        const pad = 8, vx = b.min[0] - pad, vy = -b.max[1] - pad, vw = g.W + 2 * pad, vh = g.H + 2 * pad;
        g.previewSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx.toFixed(1)} ${vy.toFixed(1)} ${vw.toFixed(1)} ${vh.toFixed(1)}" width="${Math.round(vw * 6)}" height="${Math.round(vh * 6)}">` +
          `<rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" fill="#ffffff"/>` +
          `<path d="${d(shape.offset(1.6, 'Round'))}" fill="${v._c1 || '#f4f4f2'}" stroke="#999" stroke-width=".3"/>` +
          `<path d="${d(shape)}" fill="#e9c58f" stroke="#b98a4e" stroke-width=".5"/>` +
          (lines ? `<path d="${d(lines)}" fill="#b98a4e" fill-rule="evenodd" opacity=".85"/>` : '') +
          `<text x="${(vx + 2).toFixed(1)}" y="${(vy + vh - 2).toFixed(1)}" font-family="sans-serif" font-size="4" fill="#666">${(g.W / 25.4).toFixed(1)} x ${(g.H / 25.4).toFixed(1)} in${lines ? ' + stamp' : ''}</text></svg>`;
        g.note = `Food-contact PLA or PETG, 0.2 mm layers, 3 walls, 30% infill. Both pieces print as laid out: cutter flange down (blade up), stamp plate down (lines up). Shapes are mirrored on the bed so they come out right when flipped to use.\n` +
          `Size ${(g.W / 25.4).toFixed(1)} x ${(g.H / 25.4).toFixed(1)} in.${lines ? ' Stamp included.' : ' No inside lines found: cutter only.'}` +
          (tr.notes.length ? '\nCHECK: ' + tr.notes.join(' ') : '') + '\nSend the buyer the preview (proof) before printing.';
      };
      g.solid = w => {
        const { Manifold: M } = w, ex = (cs, z0, z1) => M.extrude(cs, z1 - z0).translate([0, 0, z0]);
        const sh = g.shape.mirror([1, 0]), fc = g.face.mirror([1, 0]);
        const cutter = ex(sh.offset(5, 'Round').subtract(sh), 0, 2.0)        // flange to press on
          .add(ex(sh.offset(1.6, 'Round').subtract(sh), 0, 9))               // stiff wall
          .add(ex(sh.offset(0.8, 'Round').subtract(sh), 9, 14));             // cutting edge
        if (!g.lines) return { base: cutter, raised: null, accent: null };
        const ln = g.lines.mirror([1, 0]), b = sh.bounds(), dx = (b.max[0] - b.min[0]) + 12;
        const stamp = ex(fc, 0, 4).add(ex(ln, 4, 6.5)).translate([dx, 0, 0]);
        return { base: cutter, raised: null, extras: [{ name: 'stamp', m: stamp }] };
      };
      return g;
    },
  },
  airtag: {
    name: 'AirTag holder with name (pet collar or keychain)', sku: 'BSFL-AIRTAG', hidden: true, // parked Dec 6: not offered sizeLabel: 'Style',
    fields: [{ key: 'name', label: 'Name', max: 10, def: 'Biscuit', req: true }],
    opts: [{ key: 'icon', label: 'Icon', choices: { none: 'None', paw: 'Paw', heart: 'Heart', star: 'Star' } }],
    sizes: { collar: 'Pet collar (fits collars up to 1 in / 25 mm)', key: 'Keychain', bag: 'Bag / luggage loop' },
    colors: { 'Black / Red': ['#1d1d1d', '#c8102e'], 'Red / Black': ['#c8102e', '#1d1d1d'], 'Navy / White': ['#1f2a44', '#f6f6f4'], 'Blue / White': ['#2554c7', '#f6f6f4'], 'Lavender / Navy': ['#b9a7e0', '#1f2a44'], 'Navy / Lavender': ['#1f2a44', '#b9a7e0'], 'Black / White': ['#1d1d1d', '#f6f6f4'], 'White / Black': ['#f6f6f4', '#1d1d1d'] },
    style: true,
    build(k, v, size, style) {
      // AirTag: 31.9 mm dia, 8.0 mm thick. Cup holds it; a cap with the name presses over the cup.
      const AT = 32.4, CUPR = AT / 2 + 1.6, H = 8.6, FLOOR = 1.4, CAP = 1.8, SK = 3.2, CL = 0.18;
      const f = style === 'serif' ? FONTS.serif : FONTS.script;
      const capR = CUPR + CL + 1.4;
      const face = k.circle(capR);
      const ic = v.icon && v.icon !== 'none' ? TEMPLATES.light_box.icon(k, null, v.icon, 7.5, 0, 8.4) : null;
      const nm = k.text(v.name, f, capR * 1.62, ic ? 9 : 11, 0, ic ? -2.6 : 0, f === FONTS.script ? 0.16 : 0.1);
      const raised = k.union([nm, ic, k.ring(2 * capR, 2 * capR, capR, 1.1, 0.9)]).intersect(face.offset(-0.4));
      // footprint for preview/layout: cap face
      const g = { base: face, raised, T: CAP, R: 0.6, W: 2 * capR, H: 2 * capR,
        partNames: ['cap', 'name'],
        note: `Two pieces in the base color: the holder (cup) and the name cap, which prints FACE DOWN with the name inlaid flush. Assembly: drop the AirTag in (white side up), press the cap over the cup until it seats; a few dots of CA glue on the cup rim make it permanent.${size === 'collar' ? ' Collar threads through the two back slots.' : size === 'key' ? ' Add a split ring through the tab.' : ' Loop a zip tie or strap through the slot.'}` };
      g.solid = w => {
        const { Manifold: M } = w, ex = (cs, z0, z1) => M.extrude(cs, z1 - z0).translate([0, 0, z0]);
        // ---- cap (face down: mirror x), skirt goes over the cup ----
        const s = inlaySolid(w, face, raised, CAP, 0.6);
        const skirt = ex(k.circle(capR).subtract(k.circle(CUPR + CL)), CAP - 0.01, CAP + SK);
        const capBase = s.base.add(skirt), capName = s.raised;
        // ---- holder ----
        let body = ex(k.circle(CUPR), 0, FLOOR + H).subtract(ex(k.circle(AT / 2), FLOOR, FLOOR + H + 1));
        // small vents in the floor so the speaker isn't muffled
        for (const a of [0, 120, 240]) body = body.subtract(ex(k.circle(1.6, 9 * Math.cos(a * Math.PI / 180), 9 * Math.sin(a * Math.PI / 180)), -1, FLOOR + 0.01));
        if (size === 'collar') {
          const plate = k.rrect(2 * CUPR + 22, 2 * CUPR, 6), slots = k.union([k.rrect(4.2, 27, 2, CUPR + 5.5, 0), k.rrect(4.2, 27, 2, -CUPR - 5.5, 0)]);
          body = body.add(ex(plate.subtract(slots), 0, 2.8));
        } else if (size === 'key') {
          body = body.add(ex(k.rrect(12, 14, 4, 0, CUPR + 3).subtract(k.circle(2.6, 0, CUPR + 5.5)), 0, 3.2));
        } else {
          body = body.add(ex(k.rrect(22, 14, 4, 0, CUPR + 3).subtract(k.rrect(14, 4.5, 2.2, 0, CUPR + 5.2)), 0, 3.2));
        }
        const off = size === 'collar' ? CUPR + 11 + capR + 6 : CUPR + capR + 6;
        return { base: capBase.translate([off, 0, 0]), raised: capName.translate([off, 0, 0]), extras: [{ name: 'holder', m: body }] };
      };
      return g;
    },
  },

  pickle_clip: {
    name: 'Pickleball holder clip with name (2 or 3 balls)', sku: 'BSFL-PICKLE', hidden: true, // parked Dec 6: not offered sizeLabel: 'Holds',
    fields: [{ key: 'name', label: 'Name', max: 12, def: 'DINK QUEEN', req: true }],
    sizes: { two: '2 pickleballs', three: '3 pickleballs' },
    colors: { 'Black / Lime': ['#1d1d1d', '#b5d334'], 'Navy / Lime': ['#1f2a44', '#b5d334'], 'Lavender / Navy': ['#b9a7e0', '#1f2a44'], 'Navy / Lavender': ['#1f2a44', '#b9a7e0'], 'Red / White': ['#c8102e', '#f6f6f4'], 'Blue / White': ['#2554c7', '#f6f6f4'], 'Black / Red': ['#1d1d1d', '#c8102e'], 'White / Black': ['#f6f6f4', '#1d1d1d'] },
    upper: false, style: true,
    build(k, v, size, style) {
      // ball 74 mm. Each holder is a C-ring that snaps around the ball's equator (opening 60 mm).
      const n = size === 'three' ? 3 : 2, Rb = 74 / 2 - 0.4, Wr = 2.8, T = 14, open = 64;
      const f = style === 'serif' ? FONTS.serif : FONTS.block;
      const pitch = 2 * Rb + 2 * Wr + 6;
      const rings = [];
      for (let i = 0; i < n; i++) {
        const cx = (i - (n - 1) / 2) * pitch;
        const half = Math.asin(open / 2 / (Rb + Wr / 2)) * 180 / Math.PI; // gap facing down
        const pts = k.arc(cx, 0, Rb + Wr / 2, -90 + half, 270 - half, 90);
        rings.push(k.stroke(pts, Wr));
      }
      const plateW = (n - 1) * pitch + 30, plateY = Rb + 7; // plate overlaps the ring tops so they fuse solidly
      const plate = k.rrect(plateW, 18, 6, 0, plateY);
      const eye = k.circle(7, plateW / 2 - 9, plateY).subtract(k.circle(4, plateW / 2 - 9, plateY));
      let base = k.union([...rings, plate, eye]).subtract(k.circle(4, plateW / 2 - 9, plateY));
      const nm = k.text(v.name, f, plateW - 34, 10, -7, plateY, 0.12);
      const raised = k.union([nm]).intersect(plate.offset(-1));
      const b = base.bounds();
      return { base, raised, T: 3.0, R: 0.8, W: b.max[0] - b.min[0], H: b.max[1] - b.min[1],
        note: `Prints flat, no supports. Rings are 14 mm tall and grip the ball's equator; balls snap in through the bottom gap. Use PETG for outdoor heat (PLA is OK for bags). Clip a small carabiner through the eye.`,
        solid: w => {
          const { Manifold: M } = w;
          // rings full height for grip, plate + name normal height
          const ringsM = M.extrude(k.union(rings), T), plateM = M.extrude(k.union([plate, eye]).subtract(k.circle(4, plateW / 2 - 9, plateY)), 3.0);
          return { base: ringsM.add(plateM), raised: M.extrude(raised, 0.8).translate([0, 0, 3.0]) };
        } };
    },
  },

  cord_winder: {
    name: 'Paracord / cable winder with name (set of 3)', sku: 'BSFL-WINDER', hidden: true, // parked Dec 6: not offered list: true,
    fields: [
      { key: 'w1', label: 'Winder 1', max: 10, def: 'TENT', req: true },
      { key: 'w2', label: 'Winder 2', max: 10, def: 'TARP' },
      { key: 'w3', label: 'Winder 3', max: 10, def: 'BEAR BAG' },
    ],
    sizes: { std: 'Set of 3, 100 mm (4 in) winders' },
    colors: { 'Black / Red': ['#1d1d1d', '#c8102e'], 'Navy / White': ['#1f2a44', '#f6f6f4'], 'Red / Black': ['#c8102e', '#1d1d1d'], 'Black / Lime': ['#1d1d1d', '#b5d334'], 'Lavender / Navy': ['#b9a7e0', '#1f2a44'], 'Navy / Lavender': ['#1f2a44', '#b9a7e0'], 'White / Black': ['#f6f6f4', '#1d1d1d'] },
    upper: true,
    build(k, v) {
      const L = 100, Wd = 34, T = 4.0;
      const one = (txt, oy) => {
        const outer = k.rrect(L, Wd, 6, 0, oy);
        const notches = k.union([k.rrect(22, 14, 5, -L / 2, oy), k.rrect(22, 14, 5, L / 2, oy)]);
        const slot = k.union([k.rrect(9, 2.2, 1.1, -L / 2 + 15, oy + 9), k.rrect(9, 2.2, 1.1, L / 2 - 15, oy - 9)]); // cord-end locks
        const shape = outer.subtract(notches).subtract(slot);
        const t = txt ? k.text(txt, FONTS.block, L - 46, 11, 0, oy, 0.08) : null;
        return { shape, t };
      };
      const items = [v.w1, v.w2, v.w3].map((t, i) => one(t, (1 - i) * (Wd + 6))).filter((x, i) => i === 0 || [v.w1, v.w2, v.w3][i]);
      const base = k.union(items.map(x => x.shape)), raised = k.union(items.map(x => x.t));
      const b = base.bounds();
      return { base, raised: raised.intersect(base), T, R: 0.8, W: L, H: b.max[1] - b.min[1], note: 'Prints flat. Wrap cord between the end notches; tuck the cord end into the small slot to lock it.' };
    },
  },
  camper_sign: {
    name: 'Retro camper name sign / ornament / keychain', sku: 'BSFL-CAMPER', hidden: true, // parked Dec 6: not offered sizeLabel: 'Size',
    fields: [
      { key: 'name', label: 'Name', max: 16, def: 'The Smiths', req: true },
      { key: 'line', label: 'Small line', max: 22, def: 'Happy Campers' },
    ],
    sizes: { wall: 'Wall / door sign 250 mm (10 in), keyholes on back', mid: 'Hanging sign 160 mm (6.3 in) with hole', orn: 'Ornament 90 mm (3.5 in)', key: 'Keychain 60 mm' },
    colors: { 'White / Teal': ['#f6f6f4', '#1c8c8c'], 'White / Red': ['#f6f6f4', '#c8102e'], 'Teal / White': ['#1c8c8c', '#f6f6f4'], 'Red / White': ['#c8102e', '#f6f6f4'], 'Navy / White': ['#1f2a44', '#f6f6f4'], 'Black / White': ['#1d1d1d', '#f6f6f4'], 'Navy / Lavender': ['#1f2a44', '#b9a7e0'], 'Lavender / Navy': ['#b9a7e0', '#1f2a44'] },
    style: true,
    shape(k, W) { // retro trailer silhouette, W = overall length; returns { body, win, door, wheel, stripe, H }
      const s = W / 100;
      const body = k.union([k.rrect(84 * s, 46 * s, 14 * s, 4 * s, 6 * s), k.ellipse(20 * s, 23 * s, -26 * s, 6 * s)]).intersect(k.rrect(84 * s, 46 * s, 2 * s, 4 * s, 6 * s).add(k.rrect(30 * s, 46 * s, 2 * s, -30 * s, 6 * s)));
      const hitch = k.poly([[-38 * s, -13 * s], [-50 * s, -15 * s], [-50 * s, -17.5 * s], [-36 * s, -16.5 * s]]).add(k.circle(2.4 * s, -50 * s, -16.2 * s));
      const wheel = k.circle(8 * s, 12 * s, -17 * s);
      const outline = k.union([body, hitch, wheel, k.rrect(4 * s, 8 * s, 1 * s, 40 * s, -17 * s)]);
      return { outline, s };
    },
    build(k, v, size, style) {
      const L = { wall: 250, mid: 160, orn: 90, key: 60 }[size] || 160, T = size === 'wall' ? 4 : size === 'mid' ? 3.2 : 2.6, R = size === 'wall' ? 1.2 : 0.9;
      const { outline, s } = this.shape(k, L);
      const f = style === 'serif' ? FONTS.serif : FONTS.script;
      let base = outline;
      if (size === 'mid' || size === 'orn') base = base.subtract(k.circle(2.6 * (size === 'mid' ? 1.3 : 1), 4 * s, 24 * s));
      if (size === 'key') base = base.add(k.circle(5 * s, -44 * s, 22 * s)).subtract(k.circle(3.2 * s, -44 * s, 22 * s));
      const inset = outline.offset(-2.2 * s, 'Round').subtract(outline.offset(-3.6 * s, 'Round'));
      const win1 = k.rrect(12 * s, 9 * s, 2.5 * s, -28 * s, 17 * s), win2 = k.rrect(14 * s, 9 * s, 2.5 * s, 30 * s, 17 * s);
      const door = k.rrect(11 * s, 22 * s, 4 * s, 34 * s, 0).subtract(k.rrect(8 * s, 19 * s, 3 * s, 34 * s, 0));
      const hub = k.circle(8 * s, 12 * s, -17 * s).subtract(k.circle(5.5 * s, 12 * s, -17 * s)).add(k.circle(2 * s, 12 * s, -17 * s));
      const stripe = k.rrect(78 * s, 2.2 * s, 1 * s, 2 * s, -9.5 * s).subtract(k.circle(9 * s, 12 * s, -17 * s));
      const hasLine = !!(v.line && size !== 'key');
      const name = k.text(v.name, f, 56 * s, hasLine ? 10.5 * s : 13 * s, -2 * s, hasLine ? 5 * s : 3 * s, f === FONTS.script ? 0.18 : 0.1);
      const line = hasLine ? k.text(v.line.toUpperCase(), FONTS.block, 44 * s, 4.4 * s, -2 * s, -5.6 * s, 0.06) : null;
      const raised = k.union([inset, win1, win2, door, hub, stripe, name, line].filter(Boolean)).intersect(base.offset(-0.3));
      const b = base.bounds();
      const g = { base, raised, T, R, W: b.max[0] - b.min[0], H: b.max[1] - b.min[1],
        note: size === 'wall' ? 'Prints face up. Two keyholes on the back for nails or screws.' : size === 'key' ? 'Prints face up. Add a split ring.' : 'Prints face up. Add a hanging cord.' };
      if (size === 'wall') g.solid = w => {
        const { Manifold: M } = w, ex = (cs, z0, z1) => M.extrude(cs, z1 - z0).translate([0, 0, z0]);
        let bb = ex(base, 0, T);
        for (const x of [-20 * s, 24 * s]) bb = bb.subtract(ex(k.circle(4.2, x, 12 * s), -1, 2.2)).subtract(ex(k.rrect(3.4, 9, 1.7, x, 12 * s + 4.5), -1, 2.2)).subtract(ex(k.rrect(9, 14, 3, x, 12 * s + 2.5), 1.2, 2.2));
        return { base: bb, raised: ex(raised, T, T + R) };
      };
      return g;
    },
  },

  stake_pusher: {
    name: 'Tent stake pusher / puller with name', sku: 'BSFL-STAKE', hidden: true, // parked Dec 6: not offered sizeLabel: 'Size',
    fields: [{ key: 'name', label: 'Name / camp name', max: 12, def: 'CAMP BROWN', req: true }],
    sizes: { std: 'Palm size 80 x 50 mm' },
    colors: { 'Orange / Black': ['#e8731f', '#1d1d1d'], 'Black / Orange': ['#1d1d1d', '#e8731f'], 'Red / Black': ['#c8102e', '#1d1d1d'], 'Black / Red': ['#1d1d1d', '#c8102e'], 'Navy / White': ['#1f2a44', '#f6f6f4'], 'Lime / Black': ['#b5d334', '#1d1d1d'], 'Navy / Lavender': ['#1f2a44', '#b9a7e0'] },
    upper: true,
    build(k, v) {
      const L = 80, Wd = 50, T = 16, R = 0.8;
      const outline = k.rrect(L, Wd, 18);
      const hole = k.rrect(16, 9, 4.5, L / 2 - 14, 0); // pull hook: loop the stake's hook / cord through this
      const base = outline.subtract(hole);
      const name = k.text(v.name, FONTS.block, L - 38, 13, -8, 0, 0.1);
      const raised = k.union([name, outline.offset(-2.4, 'Round').subtract(outline.offset(-3.6, 'Round')).subtract(hole.offset(1.8))]).intersect(base.offset(-0.3));
      const g = { base, raised, T, R, W: L, H: Wd, note: 'Prints groove-side DOWN (the stake groove bridges, no supports). 5 walls, 30% infill for strength; PETG preferred.' };
      g.solid = w => {
        const { Manifold: M } = w, ex = (cs, z0, z1) => M.extrude(cs, z1 - z0).translate([0, 0, z0]);
        // groove across the bottom to seat stake heads, plus a cross groove for hook stakes
        const groove = ex(k.rrect(L + 2, 6.5, 0.5, 0, 0).subtract(hole.offset(3)), -1, 4.5).add(ex(k.rrect(6.5, Wd + 2, 0.5, -10, 0), -1, 4.5));
        // soft top: chamfer by stacking two offsets
        const body = ex(base, 0, T - 2).add(ex(base.offset(-1.2, 'Round'), T - 2.01, T - 0.8)).add(ex(base.offset(-2.4, 'Round'), T - 0.81, T)).subtract(groove);
        return { base: body, raised: ex(raised.intersect(base.offset(-2.6, 'Round')), T, T + R) };
      };
      return g;
    },
  },

  // ---------- Daily 10, 2026-12-07 ----------
  coach_clipboard: {
    name: 'Coach clipboard plaque with play diagram + stand', sku: 'BSFL-COACH',
    fields: [
      { key: 'name', label: 'Coach name', max: 16, def: 'COACH MIKE', req: true },
      { key: 'team', label: 'Team / sport', max: 22, def: 'Lady Panthers Soccer' },
      { key: 'season', label: 'Season / year', max: 16, def: '2026 Season' },
    ],
    sizes: { std: 'Desk plaque 140 x 196 mm (5.5 x 7.7 in) + stand', mini: 'Mini 90 x 126 mm ornament / team gift (clip is the hanger)' },
    colors: { 'Black / Gold': ['#1d1d1d', '#c9a23f'], 'Navy / White': ['#1f2a44', '#f6f6f4'], 'Red / White': ['#c8102e', '#f6f6f4'], 'Royal / White': ['#2554c7', '#f6f6f4'], 'Green / White': ['#1e6b3a', '#f6f6f4'], 'Purple / Gold': ['#5b2a86', '#e0b43a'], 'Orange / Black': ['#e8731f', '#1d1d1d'], 'Black / White': ['#1d1d1d', '#f6f6f4'] },
    upper: true,
    build(k, v, size) {
      const mini = size === 'mini', s = mini ? 90 / 140 : 1, S = x => x * s, W = S(140), H = S(180), T = mini ? 2.6 : 3.2, R = mini ? 0.8 : 1.0;
      const board = k.rrect(W, H, S(8));
      const clip = k.poly([[S(-32), S(82)], [S(32), S(82)], [S(24), S(106)], [S(-24), S(106)]]).offset(S(-2), 'Round').offset(S(2), 'Round');
      const hole = k.rrect(S(22), S(6.5), S(3.2), 0, S(97));
      const base = board.add(clip).subtract(hole);
      const lw = S(1.6), dot = (x, y) => [S(x), S(y)];
      const O = (x, y) => k.circle(S(5.5), S(x), S(y)).subtract(k.circle(S(5.5) - lw, S(x), S(y)));
      const X = (x, y) => k.stroke([dot(x - 5, y - 5), dot(x + 5, y + 5)], lw).add(k.stroke([dot(x - 5, y + 5), dot(x + 5, y - 5)], lw));
      const arrow = pts => {
        const [x1, y1] = pts[pts.length - 2], [x2, y2] = pts[pts.length - 1], a = Math.atan2(y2 - y1, x2 - x1), L = S(5), Wh = S(3.4);
        const px = -Math.sin(a), py = Math.cos(a);
        return k.stroke(pts, lw).add(k.poly([[x2 + Math.cos(a) * L, y2 + Math.sin(a) * L], [x2 + px * Wh, y2 + py * Wh], [x2 - px * Wh, y2 - py * Wh]]));
      };
      const curve = k.arc(S(4), S(-15), S(33), 0, 62, 24);
      const play = k.union([O(-38, -24), O(0, -28), O(38, -24), X(-32, 30), X(0, 38), X(30, 30),
        arrow([dot(-38, -16), dot(-35, 14)]), arrow([dot(0, -20), dot(0, -4), dot(-6, 8)]), arrow(curve)]);
      const raised = k.union([
        k.ring(W, H, S(8), S(4), S(1.6)).subtract(clip.offset(S(1.5), 'Round')),
        clip.offset(S(-1.4), 'Round').subtract(clip.offset(S(-3), 'Round')).subtract(hole.offset(S(1.2), 'Round')),
        k.text(v.name, FONTS.block, W * 0.8, S(15), 0, S(66), 0.05),
        k.rrect(W * 0.55, S(1.2), S(0.6), 0, S(54)),
        play,
        k.text(v.team, FONTS.block, W * 0.8, S(9), 0, S(-54), 0.05),
        k.text(v.season, FONTS.block, W * 0.55, S(7), 0, S(-70), 0.05)].filter(Boolean)).intersect(base.offset(-0.3));
      const b = base.bounds();
      return { base, raised, T, R, W, H: b.max[1] - b.min[1], stand: mini ? 0 : 100,
        note: mini ? 'Prints face up. Hang by the clip slot with ribbon.' : 'Prints face up with its slotted stand. The clip slot also takes a nail for wall hanging.' };
    },
  },

  pencil: {
    name: 'Teacher pencil magnet / ornament / keychain (name)', sku: 'BSFL-PENCIL',
    fields: [
      { key: 'name', label: 'Teacher name', max: 16, def: 'Mrs. Carter', req: true },
      { key: 'line', label: 'Small line (optional)', max: 20, def: 'Room 12' },
    ],
    sizes: { magnet: 'Magnet 150 mm (6 in), recesses for two 10 x 2 mm magnets', ornament: 'Ornament 120 mm with hanging hole', key: 'Keychain 80 mm' },
    colors: { 'White / Red': ['#f6f6f4', '#c8102e'], 'Yellow / Black': ['#f5c400', '#1d1d1d'], 'Pink / Black': ['#f29bb7', '#1d1d1d'], 'Blue / White': ['#2554c7', '#f6f6f4'], 'Red / White': ['#c8102e', '#f6f6f4'], 'Lavender / Navy': ['#b9a7e0', '#1f2a44'], 'Green / White': ['#2f7d3a', '#f6f6f4'], 'Black / Gold': ['#1d1d1d', '#c9a23f'], 'White / Black': ['#f6f6f4', '#1d1d1d'] },
    style: true,
    build(k, v, size, style) {
      const L = { magnet: 150, ornament: 120, key: 80 }[size] || 150, s = L / 150, S = x => x * s, T = size === 'key' ? 3.0 : 3.6, R = 1.0;
      const f = style === 'serif' ? FONTS.serif : FONTS.script, hh = S(17);
      const eraser = k.rrect(S(20), 2 * hh, S(7), S(-65), 0);
      const ferrule = k.rrect(S(16), 2 * hh + S(1.2), S(1), S(-50), 0);
      const body = k.rrect(S(92), 2 * hh, S(0.5), 0, 0);
      const cone = k.poly([[S(45.5), hh], [S(75), S(1.5)], [S(75), S(-1.5)], [S(45.5), -hh]]);
      let base = k.union([eraser, ferrule, body, cone]).offset(S(-0.6), 'Round').offset(S(0.6), 'Round');
      if (size !== 'magnet') base = base.subtract(k.circle(size === 'key' ? 2.4 : 2.6, S(-66), 0));
      const bands = k.union([-55, -50, -45].map(x => k.rrect(S(1.6), 2 * hh + S(1.2), S(0.3), S(x), 0)));
      const lead = k.poly([[S(65), S(5.9)], [S(76), S(1.5)], [S(76), S(-1.5)], [S(65), S(-5.9)]]);
      const zig = Array.from({ length: 7 }, (_, i) => [S(47.5) + (i % 2 ? S(3.5) : 0), hh - S(1.5) - i * (2 * hh - S(3)) / 6]);
      const facets = k.union([1, -1].map(sg => k.rrect(S(86), S(1.2), S(0.6), 0, sg * S(12))));
      const hasLine = !!(v.line && size !== 'key');
      const parts = [bands, lead, k.stroke(zig, S(1.3)), facets,
        k.text(v.name, f, S(82), hasLine ? S(13) : S(17), 0, hasLine ? S(3) : 0, f === FONTS.script ? 0.2 : 0.1),
        hasLine ? k.text(v.line.toUpperCase(), FONTS.block, S(50), S(4.5), 0, S(-6.6), 0.05) : null];
      const raised = k.union(parts.filter(Boolean)).intersect(base.offset(-0.2));
      const b = base.bounds();
      const g = { base, raised, T, R, W: b.max[0] - b.min[0], H: b.max[1] - b.min[1],
        note: size === 'magnet' ? 'Prints face up. Glue two 10 x 2 mm round magnets into the recesses on the back.' : size === 'key' ? 'Prints face up. Add a split ring through the eraser hole.' : 'Prints face up. Hang with ribbon through the eraser hole.' };
      if (size === 'magnet') g.solid = w => {
        const { Manifold: M } = w;
        let bb = M.extrude(base, T);
        for (const x of [S(-25), S(25)]) bb = bb.subtract(M.cylinder(2.2, 5.15, 5.15, 48).translate([x, 0, -0.01]));
        return { base: bb, raised: M.extrude(raised, R).translate([0, 0, T]) };
      };
      return g;
    },
  },

  pet_bin: {
    name: 'Pet food / treat bin label, bone shape (adhesive)', sku: 'BSFL-PETBIN',
    fields: [
      { key: 'name', label: 'Pet name', max: 12, def: 'BISCUIT', req: true },
      { key: 'line', label: 'Second line (FOOD, TREATS)', max: 14, def: 'FOOD' },
    ],
    sizes: { bin: 'Bin label 150 x 64 mm (6 in)', jar: 'Jar / bowl label 100 x 43 mm (4 in)' },
    colors: { 'White / Red': ['#f6f6f4', '#c8102e'], 'Red / White': ['#c8102e', '#f6f6f4'], 'Black / White': ['#1d1d1d', '#f6f6f4'], 'Navy / White': ['#1f2a44', '#f6f6f4'], 'Blue / White': ['#2554c7', '#f6f6f4'], 'White / Black': ['#f6f6f4', '#1d1d1d'], 'Lavender / Navy': ['#b9a7e0', '#1f2a44'], 'Orange / Black': ['#e8731f', '#1d1d1d'], 'Pink / White': ['#f29bb7', '#f6f6f4'] },
    upper: true,
    build(k, v, size) {
      const s = size === 'jar' ? 100 / 150 : 1, S = x => x * s, T = 2.4, R = 0.8;
      const shape = k.union([k.rrect(S(116), S(40), S(3)), ...[[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([a, c]) => k.circle(S(16), a * S(57), c * S(15)))])
        .offset(S(3), 'Round').offset(S(-3), 'Round').offset(S(-1), 'Round').offset(S(1), 'Round');
      const border = shape.offset(S(-2.2), 'Round').subtract(shape.offset(S(-3.4), 'Round'));
      const paws = k.union([paw(k, S(17), S(-62), 0), paw(k, S(17), S(62), 0)]);
      const hasLine = !!v.line;
      const raised = k.union([border, paws,
        k.text(v.name, FONTS.block, S(82), hasLine ? S(15) : S(19), 0, hasLine ? S(5) : 0, 0.05),
        hasLine ? k.text(v.line, FONTS.block, S(60), S(6.5), 0, S(-11), 0.05) : null].filter(Boolean)).intersect(shape.offset(-0.3));
      const b = shape.bounds();
      return { base: shape, raised, T, R, W: b.max[0] - b.min[0], H: b.max[1] - b.min[1],
        note: 'Prints face up. Flat back: stick to the bin or canister with 3M VHB or double-sided foam tape. Hand wash.' };
    },
  },

  golf_tag: {
    name: 'Golf ball bag tag (name + line)', sku: 'BSFL-GOLF',
    fields: [
      { key: 'name', label: 'Name', max: 14, def: 'J. MILLER', req: true },
      { key: 'line', label: 'Second line (club, phone)', max: 20, def: 'OAK HILLS CC' },
    ],
    sizes: { std: 'Golf ball tag 62 mm with strap slot' },
    colors: { 'White / Navy': ['#f6f6f4', '#1f3a93'], 'White / Black': ['#f6f6f4', '#1d1d1d'], 'White / Red': ['#f6f6f4', '#c8102e'], 'White / Green': ['#f6f6f4', '#1e6b3a'], 'Navy / White': ['#1f2a44', '#f6f6f4'], 'Black / White': ['#1d1d1d', '#f6f6f4'], 'Pink / White': ['#f29bb7', '#f6f6f4'], 'Lime / Black': ['#b5d334', '#1d1d1d'] },
    upper: true,
    build(k, v) {
      const Rb = 31, T = 3.2, R = 0.8;
      const ball = k.circle(Rb), tab = k.rrect(24, 18, 6, 0, Rb + 3), slot = k.rrect(14, 4.2, 2.1, 0, Rb + 6);
      const base = ball.add(tab).offset(2, 'Round').offset(-2, 'Round').subtract(slot);
      const hasLine = !!v.line, band = hasLine ? 12 : 8;
      const dots = [];
      for (let j = -7; j <= 7; j++) for (let i = -7; i <= 7; i++) {
        const y = j * 4.85, x = i * 5.6 + (j % 2 ? 2.8 : 0);
        if (Math.abs(y) - 1.5 < band + 1 || Math.hypot(x, y) + 1.5 > Rb - 4.4) continue;
        dots.push(k.circle(1.5, x, y));
      }
      const raised = k.union([ball.offset(-1.6, 'Round').subtract(ball.offset(-2.8, 'Round')), ...dots,
        k.text(v.name, FONTS.block, 48, hasLine ? 8 : 10, 0, hasLine ? 4.5 : 0, 0.05),
        hasLine ? k.text(v.line, FONTS.block, 42, 4.2, 0, -6.5, 0.05) : null].filter(Boolean));
      const b = base.bounds();
      return { base, raised, T, R, W: b.max[0] - b.min[0], H: b.max[1] - b.min[1],
        note: 'Prints face up. Loop a bag tag strap, zip tie or key ring through the slot.' };
    },
  },

  love_lock: {
    name: 'Love lock padlock sign / ornament (names + date)', sku: 'BSFL-LOCK',
    fields: [
      { key: 'names', label: 'Names', max: 24, def: 'Emma & Jake', req: true },
      { key: 'date', label: 'Date / small line', max: 18, def: '02.14.2027' },
    ],
    sizes: { stand: 'Desk sign 120 x 140 mm + stand', orn: 'Ornament 70 mm (the shackle is the hanger)', key: 'Keychain 50 mm (the shackle takes the key ring)' },
    colors: { 'Red / White': ['#c8102e', '#f6f6f4'], 'White / Red': ['#f6f6f4', '#c8102e'], 'Black / Gold': ['#1d1d1d', '#c9a23f'], 'White / Gold': ['#f6f3ec', '#c9a23f'], 'Pink / White': ['#f29bb7', '#f6f6f4'], 'Blush / Rose gold': ['#f3d9d3', '#b76e79'], 'Black / Red': ['#1d1d1d', '#c8102e'], 'Lavender / Navy': ['#b9a7e0', '#1f2a44'] },
    style: true,
    build(k, v, size, style) {
      const kc = size === 'key', o = size === 'orn' || kc, s = kc ? 50 / 120 : o ? 70 / 120 : 1, S = x => x * s, T = o ? 2.6 : 3.2, R = o ? 0.8 : 1.0;
      const nf = style === 'serif' ? FONTS.serif : FONTS.script;
      const body = k.rrect(S(120), S(96), S(14));
      const shackle = k.stroke([[S(33), S(40)], ...k.arc(0, S(48), S(33), 0, 180, 40), [S(-33), S(40)]], S(11));
      const base = body.add(shackle).offset(S(2), 'Round').offset(S(-2), 'Round');
      const key = k.circle(S(3.6), 0, S(-30)).add(k.poly([[S(-1.8), S(-31)], [S(1.8), S(-31)], [S(3), S(-40)], [S(-3), S(-40)]]));
      const raised = k.union([k.ring(S(120), S(96), S(14), S(4), S(1.6)),
        k.heart(S(13)).translate([0, S(29)]),
        k.text(v.names, nf, S(98), S(22), 0, S(7), kc ? (nf === FONTS.script ? 0.18 : 0.1) : nf === FONTS.script ? 0.25 : 0.12),
        k.text(v.date && v.date.toUpperCase(), FONTS.block, kc ? S(90) : S(70), kc ? S(8.5) : S(6.5), 0, S(-15), kc ? 0.12 : 0.05), key].filter(Boolean)).intersect(body.offset(-0.3));
      const b = base.bounds();
      return { base, raised, T, R, W: b.max[0] - b.min[0], H: b.max[1] - b.min[1], stand: o ? 0 : 90,
        note: kc ? 'Prints face up. Thread a split ring through the shackle.' : o ? 'Prints face up. Hang by the shackle with ribbon.' : 'Prints face up with its slotted stand.' };
    },
  },

  book_sign: {
    name: 'Open book "From the library of" shelf sign', sku: 'BSFL-LIBRARY',
    fields: [
      { key: 'top', label: 'Top line', max: 24, def: 'From the library of' },
      { key: 'name', label: 'Name', max: 18, def: 'Sarah Miller', req: true },
      { key: 'sub', label: 'Small line (optional)', max: 20, def: 'Est. 2026' },
    ],
    sizes: { std: 'Shelf sign 208 x 120 mm + stand', small: 'Small 156 x 90 mm + stand' },
    colors: { 'Black / Gold': ['#1d1d1d', '#c9a23f'], 'White / Black': ['#f6f6f4', '#1d1d1d'], 'Navy / Gold': ['#1f2a44', '#c9a23f'], 'Green / Gold': ['#1e4d36', '#c9a23f'], 'Burgundy / Gold': ['#6d1f2b', '#c9a23f'], 'White / Sage': ['#f6f3ec', '#7d9473'], 'Blush / Rose gold': ['#f3d9d3', '#b76e79'] },
    style: true,
    build(k, v, size, style) {
      const s = size === 'small' ? 0.75 : 1, S = x => x * s, T = 3.2, R = 1.0;
      const nf = style === 'serif' ? FONTS.serif : FONTS.script;
      const top = [];
      for (let i = 0; i <= 40; i++) { const x = -100 + 5 * i, u = (x + 100) % 100 / 100; top.push([S(x), S(46 + 12 * Math.sin(Math.PI * (i === 40 ? 1 : u)))]); }
      const pages = k.poly([...top, [S(100), S(-54)], [S(-100), S(-54)]]).offset(S(-1), 'Round').offset(S(1), 'Round');
      const base = pages.add(k.rrect(S(208), S(8), S(3), 0, S(-56)));
      const raised = k.union([pages.offset(S(-3), 'Round').subtract(pages.offset(S(-4.4), 'Round')),
        k.rrect(S(1.4), S(10), S(0.7), 0, S(37)), k.rrect(S(1.4), S(12), S(0.7), 0, S(-45)),
        k.text(v.top, FONTS.serif, S(120), S(8), 0, S(27), 0.08),
        k.text(v.name, nf, S(168), S(30), 0, S(3), nf === FONTS.script ? 0.3 : 0.15),
        k.text(v.sub && v.sub.toUpperCase(), FONTS.block, S(80), S(6), 0, S(-27), 0.05)].filter(Boolean)).intersect(pages.offset(-0.3));
      const b = base.bounds();
      return { base, raised, T, R, W: b.max[0] - b.min[0], H: b.max[1] - b.min[1], stand: Math.round(S(120)) };
    },
  },

  whistle: {
    name: 'Coach / referee whistle keychain or ornament (name)', sku: 'BSFL-WHISTLE',
    fields: [
      { key: 'name', label: 'Name', max: 12, def: 'COACH MIKE', req: true },
      { key: 'line', label: 'Short word in the barrel (REF, UMP, #23)', max: 5, def: 'REF' },
    ],
    sizes: { key: 'Keychain 85 mm (3.3 in)', orn: 'Ornament / bag tag 120 mm (4.7 in)' },
    colors: { 'Red / White': ['#c8102e', '#f6f6f4'], 'Black / White': ['#1d1d1d', '#f6f6f4'], 'Navy / White': ['#1f2a44', '#f6f6f4'], 'Royal / White': ['#2554c7', '#f6f6f4'], 'Green / White': ['#1e6b3a', '#f6f6f4'], 'Purple / Gold': ['#5b2a86', '#e0b43a'], 'Orange / Black': ['#e8731f', '#1d1d1d'], 'Pink / White': ['#f29bb7', '#f6f6f4'], 'Black / Gold': ['#1d1d1d', '#c9a23f'] },
    upper: true,
    build(k, v, size) {
      const s = (size === 'orn' ? 120 : 85) / 104, S = x => x * s, T = size === 'orn' ? 3.0 : 2.8, R = 0.8;
      const barrel = k.circle(S(21), S(-24), S(-6));
      const mouth = k.rrect(S(76), S(19), S(3), S(13), S(5.5)); // top flush with the barrel top
      const lug = k.circle(S(7), S(-46), S(-6));
      const hole = k.circle(size === 'orn' ? 2.6 : 2.4, S(-47.5), S(-6));
      const base = k.union([barrel, mouth, lug]).offset(S(1.5), 'Round').offset(S(-1.5), 'Round').subtract(hole);
      const edge = base.offset(S(-1.6), 'Round').subtract(base.offset(S(-2.8), 'Round')).subtract(k.circle(S(6.5), S(-47.5), S(-6)));
      const hasLine = !!v.line;
      const raised = k.union([edge,
        k.text(v.name, FONTS.block, S(54), S(10), S(18), S(4.5), 0.05),
        hasLine ? k.text(v.line, FONTS.block, S(24), S(10), S(-23), S(-11), 0.05) : k.circle(S(5), S(-23), S(-11))].filter(Boolean)).intersect(base.offset(-0.3));
      const b = base.bounds();
      return { base, raised, T, R, W: b.max[0] - b.min[0], H: b.max[1] - b.min[1],
        note: size === 'orn' ? 'Prints face up. Hang by the hole with cord, or add a lanyard clip.' : 'Prints face up. Add a split ring through the hole.' };
    },
  },

  ball_marker: {
    setOf: 2, // sold as a set of 2 coins per Etsy quantity
    name: 'Golf ball marker coin, inlaid name (flush face)', sku: 'BSFL-MARKER',
    fields: [
      { key: 'name', label: 'Name or initials', max: 10, def: 'J. MILLER', req: true },
      { key: 'line', label: 'Small line (year, league)', max: 10, def: '2027' },
    ],
    sizes: { std: 'Ball marker 32 mm (1.25 in) coin' },
    colors: { 'White / Navy': ['#f6f6f4', '#1f3a93'], 'White / Black': ['#f6f6f4', '#1d1d1d'], 'White / Red': ['#f6f6f4', '#c8102e'], 'White / Green': ['#f6f6f4', '#1e6b3a'], 'Navy / White': ['#1f2a44', '#f6f6f4'], 'Black / Gold': ['#1d1d1d', '#c9a23f'], 'Pink / White': ['#f29bb7', '#f6f6f4'], 'Lime / Black': ['#b5d334', '#1d1d1d'] },
    upper: true,
    build(k, v) {
      const Rc = 16, T = 2.0;
      const base = k.circle(Rc);
      const flag = k.union([k.rrect(0.9, 7.5, 0.45, -1.2, 9.3), k.poly([[-0.8, 13], [4.6, 11.3], [-0.8, 9.6]])]);
      const hasLine = !!v.line;
      const raised = k.union([base.offset(-1.0, 'Round').subtract(base.offset(-2.1, 'Round')), flag,
        k.text(v.name, FONTS.block, 23, hasLine ? 6.2 : 8, 0, hasLine ? 0.6 : -1, 0.08),
        hasLine ? k.text(v.line, FONTS.block, 14, 3.6, 0, -7.6, 0.08) : null].filter(Boolean)).intersect(base.offset(-0.3));
      return { base, raised, T, R: 0, W: 2 * Rc, H: 2 * Rc, solid: w => inlaySolid(w, base, raised, T),
        note: 'Prints FACE DOWN on a smooth or textured plate: the name is inlaid flush (part 2 is the first 0.6 mm). Flat both sides, so it sits flat on the green.' };
    },
  },

  cat_bin: {
    name: 'Cat food / treat bin label, fish shape (adhesive)', sku: 'BSFL-CATBIN',
    fields: [
      { key: 'name', label: 'Cat name', max: 12, def: 'WHISKERS', req: true },
      { key: 'line', label: 'Second line (FOOD, TREATS)', max: 14, def: 'FOOD' },
    ],
    sizes: { bin: 'Bin label 150 x 64 mm (6 in)', jar: 'Jar / bowl label 100 x 43 mm (4 in)' },
    colors: { 'White / Navy': ['#f6f6f4', '#1f3a93'], 'Orange / Black': ['#e8731f', '#1d1d1d'], 'Black / White': ['#1d1d1d', '#f6f6f4'], 'Navy / White': ['#1f2a44', '#f6f6f4'], 'Teal / White': ['#0f8b8d', '#f6f6f4'], 'White / Black': ['#f6f6f4', '#1d1d1d'], 'Lavender / Navy': ['#b9a7e0', '#1f2a44'], 'Pink / White': ['#f29bb7', '#f6f6f4'], 'White / Red': ['#f6f6f4', '#c8102e'], 'Black / Gold': ['#1d1d1d', '#c9a23f'] },
    upper: true,
    build(k, v, size) {
      const s = size === 'jar' ? 100 / 150 : 1, S = x => x * s, T = 2.4, R = 0.8;
      const body = k.ellipse(S(54), S(29), S(-16), 0);
      const tail = k.poly([[S(30), 0], [S(73), S(29)], [S(64), 0], [S(73), S(-29)]]);
      const shape = body.add(tail).offset(S(2.5), 'Round').offset(S(-2.5), 'Round').offset(S(-1), 'Round').offset(S(1), 'Round');
      const border = shape.offset(S(-2.2), 'Round').subtract(shape.offset(S(-3.4), 'Round'));
      const eye = k.circle(S(4.2), S(-55), S(7)).subtract(k.circle(S(2.6), S(-55), S(7))).add(k.circle(S(1.3), S(-54.4), S(7.4)));
      const gill = k.stroke(k.arc(S(-74), 0, S(30), -38, 38, 18), S(1.3));
      const hasLine = !!v.line;
      const raised = k.union([border, eye, gill,
        k.stroke([[S(40), S(10)], [S(52), 0], [S(40), S(-10)]], S(1.3)),
        k.text(v.name, FONTS.block, S(70), hasLine ? S(15) : S(19), S(-6), hasLine ? S(5) : 0, 0.05),
        hasLine ? k.text(v.line, FONTS.block, S(50), S(6.5), S(-6), S(-11), 0.05) : null].filter(Boolean)).intersect(shape.offset(-0.3));
      const b = shape.bounds();
      return { base: shape, raised, T, R, W: b.max[0] - b.min[0], H: b.max[1] - b.min[1],
        note: 'Prints face up. Flat back: stick to the bin or canister with the foam squares. Hand wash.' };
    },
  },

  crayon: {
    name: 'Teacher crayon magnet / ornament / keychain (name)', sku: 'BSFL-CRAYON',
    fields: [
      { key: 'name', label: 'Teacher name', max: 16, def: 'Mrs. Carter', req: true },
      { key: 'line', label: 'Small line (optional)', max: 20, def: 'Kindergarten' },
    ],
    sizes: { magnet: 'Magnet 150 mm (6 in), recesses for two 10 x 2 mm magnets', ornament: 'Ornament 120 mm with hanging hole', key: 'Keychain 80 mm' },
    colors: { 'Red / White': ['#c8102e', '#f6f6f4'], 'Blue / White': ['#2554c7', '#f6f6f4'], 'Green / White': ['#2f7d3a', '#f6f6f4'], 'Purple / White': ['#5b2a86', '#f6f6f4'], 'Orange / Black': ['#e8731f', '#1d1d1d'], 'Yellow / Black': ['#f5c400', '#1d1d1d'], 'Pink / Black': ['#f29bb7', '#1d1d1d'], 'Black / Gold': ['#1d1d1d', '#c9a23f'], 'Black / White': ['#1d1d1d', '#f4f4f2'] },
    build(k, v, size) {
      const L = { magnet: 150, ornament: 120, key: 80 }[size] || 150, s = L / 150, S = x => x * s, T = size === 'key' ? 3.0 : 3.6, R = 1.0;
      const f = FONTS.script, hh = S(17);
      const body = k.rrect(S(112), 2 * hh, S(4), S(-12), 0);
      const tip = k.poly([[S(43), S(11)], [S(68), S(4.5)], [S(70), S(2.5)], [S(70), S(-2.5)], [S(68), S(-4.5)], [S(43), S(-11)]]);
      const collar = k.rrect(S(8), S(24), S(2), S(45), 0);
      let base = k.union([body, tip, collar]).offset(S(-0.6), 'Round').offset(S(0.6), 'Round');
      if (size !== 'magnet') base = base.subtract(k.circle(size === 'key' ? 2.4 : 2.6, S(-61), 0));
      const wave = y => k.stroke(Array.from({ length: 25 }, (_, i) => [S(-58) + i * S(4), y + (i % 2 ? S(1.4) : -S(1.4))]), S(1.3));
      const bands = k.union([wave(S(12.5)), wave(S(-12.5)), k.rrect(S(1.5), 2 * hh - S(6), S(0.6), S(36), 0), k.rrect(S(1.5), 2 * hh - S(6), S(0.6), S(-58), 0)]);
      const hasLine = !!(v.line && size !== 'key');
      const raised = k.union([bands,
        k.text(v.name, f, S(84), hasLine ? S(11) : S(17), S(-11), hasLine ? S(4) : 0, size === 'key' ? 0.15 : 0.2),
        hasLine ? k.text(v.line.toUpperCase(), FONTS.block, S(50), S(4.2), S(-11), S(-7.8), 0.05) : null].filter(Boolean)).intersect(base.offset(-0.2));
      const b = base.bounds();
      const g = { base, raised, T, R, W: b.max[0] - b.min[0], H: b.max[1] - b.min[1],
        note: size === 'magnet' ? 'Prints face up. Glue two 10 x 2 mm round magnets into the recesses on the back.' : size === 'key' ? 'Prints face up. Add a split ring through the hole.' : 'Prints face up. Hang with ribbon through the hole.' };
      if (size === 'magnet') g.solid = w => {
        const { Manifold: M } = w;
        let bb = M.extrude(base, T);
        for (const x of [S(-40), S(16)]) bb = bb.subtract(M.cylinder(2.2, 5.15, 5.15, 48).translate([x, 0, -0.01]));
        return { base: bb, raised: M.extrude(raised, R).translate([0, 0, T]) };
      };
      return g;
    },
  },

  wrench: {
    name: 'Wrench keychain / garage wall sign (name)', sku: 'BSFL-WRENCH',
    fields: [
      { key: 'name', label: 'Name on the handle', max: 12, def: "DAD'S", req: true },
      { key: 'line', label: 'Small line (sign size only)', max: 18, def: 'GARAGE' },
    ],
    sizes: { key: 'Keychain 100 mm (4 in)', sign: 'Wall sign 280 mm (11 in), hangs on a nail through the box end' },
    colors: { 'Black / Gold': ['#1d1d1d', '#c9a23f'], 'Silver / Black': ['#b8bcc2', '#1d1d1d'], 'Black / Silver': ['#1d1d1d', '#c0c0c0'], 'Red / White': ['#c8102e', '#f6f6f4'], 'Black / Red': ['#1d1d1d', '#c8102e'], 'Navy / White': ['#1f2a44', '#f6f6f4'], 'Orange / Black': ['#e8731f', '#1d1d1d'], 'Green / White': ['#1e6b3a', '#f6f6f4'], 'White / White': ['#f4f4f2', '#ffffff'] },
    upper: true,
    build(k, v, size) {
      const sign = size === 'sign', s = (sign ? 280 : 100) / 200, S = x => x * s, T = sign ? 4.0 : 3.0, R = sign ? 1.2 : 0.8;
      const handle = k.rrect(S(130), S(28), S(8));
      const boxC = [S(-76), 0], openC = [S(76), 0];
      const box = k.circle(S(24), ...boxC), open = k.circle(S(25), ...openC);
      const hex = r => k.poly(Array.from({ length: 6 }, (_, i) => { const a = (i * 60 + 30) * Math.PI / 180; return [boxC[0] + r * Math.cos(a), r * Math.sin(a)]; }));
      const jaw = k.rrect(S(40), S(18), S(1.5)).rotate(15).translate([S(92), S(4)]);
      const base = k.union([handle, box, open]).offset(S(4), 'Round').offset(S(-4), 'Round').subtract(hex(S(11.5))).subtract(jaw.add(k.circle(S(9), S(76), S(0)).add(jaw)));
      const edge = base.offset(-Math.max(S(1.8), 0.9), 'Round').subtract(base.offset(-Math.max(S(3.2), 1.9), 'Round'));
      const hasLine = !!(sign && v.line);
      const raised = k.union([edge,
        k.text(v.name, FONTS.block, S(104), hasLine ? S(11) : S(17), S(-2), hasLine ? S(4.6) : 0, 0.05),
        hasLine ? k.text(v.line, FONTS.block, S(70), S(5), S(-2), S(-6.2), 0.05) : null].filter(Boolean)).intersect(base.offset(-0.3));
      const b = base.bounds();
      return { base, raised, T, R, W: b.max[0] - b.min[0], H: b.max[1] - b.min[1],
        note: sign ? 'Prints face up. Hang the box end over a nail or screw head.' : 'Prints face up. Add a split ring through the box end.' };
    },
  },

  locker: {
    name: 'Sports locker magnet / ornament (name + number)', sku: 'BSFL-LOCKER',
    fields: [
      { key: 'number', label: 'Number', max: 3, def: '12', req: true },
      { key: 'name', label: 'Name', max: 12, def: 'MADDIE', req: true },
      { key: 'line', label: 'Sport / team (optional)', max: 14, def: 'VOLLEYBALL' },
    ],
    sizes: { magnet: 'Magnet 70 x 115 mm, recesses for two 10 x 2 mm magnets', orn: 'Ornament 55 x 90 mm with hanging hole' },
    colors: { 'Black / Gold': ['#1d1d1d', '#c9a23f'], 'Navy / White': ['#1f2a44', '#f6f6f4'], 'Red / White': ['#c8102e', '#f6f6f4'], 'Royal / White': ['#2554c7', '#f6f6f4'], 'Green / White': ['#1e6b3a', '#f6f6f4'], 'Purple / Gold': ['#5b2a86', '#e0b43a'], 'Orange / Black': ['#e8731f', '#1d1d1d'], 'Gray / Black': ['#8a8d91', '#1d1d1d'], 'Pink / White': ['#f29bb7', '#f6f6f4'], 'White / White': ['#f4f4f2', '#ffffff'] },
    upper: true,
    build(k, v, size) {
      const o = size === 'orn', s = o ? 90 / 115 : 1, S = x => x * s, W = S(70), H = S(115), T = o ? 2.6 : 3.6, R = o ? 0.8 : 1.0;
      let base = k.rrect(W, H, S(3));
      if (o) base = base.subtract(k.circle(2.6, 0, H / 2 - S(5)));
      const vents = k.union([0, 1, 2, 3].map(i => k.rrect(S(36), S(2.2), S(1.1), 0, S(46) - i * S(5))));
      const handle = k.rrect(S(3.2), S(16), S(1.6), S(29), S(-8));
      const raised = k.union([k.ring(W, H, S(3), S(1.6), S(1.4)), vents, handle,
        k.text(v.number, FONTS.block, S(44), S(34), S(-2), S(5), 0.05),
        k.text(v.name, FONTS.block, S(48), S(11), S(-2), S(-25), 0.05),
        k.text(v.line, FONTS.block, S(46), S(5.5), S(-2), S(-41), 0.05)].filter(Boolean)).intersect(base.offset(-0.3));
      const g = { base, raised, T, R, W, H, note: o ? 'Prints face up. Hang with cord through the top hole.' : 'Prints face up. Glue two 10 x 2 mm magnets into the back recesses.' };
      if (!o) g.solid = w => {
        const { Manifold: M } = w;
        let bb = M.extrude(base, T);
        for (const y of [S(30), S(-30)]) bb = bb.subtract(M.cylinder(2.2, 5.15, 5.15, 48).translate([0, y, -0.01]));
        return { base: bb, raised: M.extrude(raised, R).translate([0, 0, T]) };
      };
      return g;
    },
  },

  bowling_pin: {
    name: 'Bowling pin keychain / ornament (name + average)', sku: 'BSFL-BOWL',
    fields: [
      { key: 'name', label: 'Name', max: 10, def: 'BIG MIKE', req: true },
      { key: 'line', label: 'Small line (AVG 187, league)', max: 12, def: 'AVG 187' },
    ],
    sizes: { key: 'Keychain 100 mm (4 in)', orn: 'Ornament / trophy tag 140 mm (5.5 in)' },
    colors: { 'White / Red': ['#f6f6f4', '#c8102e'], 'White / Black': ['#f6f6f4', '#1d1d1d'], 'White / Navy': ['#f6f6f4', '#1f3a93'], 'Black / Gold': ['#1d1d1d', '#c9a23f'], 'Black / White': ['#1d1d1d', '#f6f6f4'], 'Pink / White': ['#f29bb7', '#f6f6f4'], 'Purple / Gold': ['#5b2a86', '#e0b43a'] },
    upper: true,
    build(k, v, size) {
      const o = size === 'orn', s = (o ? 140 : 100) / 100, S = x => x * s, T = o ? 3.0 : 2.8, R = 0.8;
      // pin profile: x along the pin (base at +50, head at -50), r = half width
      const ctl = [[50, 10], [44, 14.5], [32, 17], [18, 15.5], [6, 10.5], [-6, 7], [-14, 7.2], [-24, 9.6], [-34, 9.2], [-42, 6.6], [-47.5, 3]];
      const pts = [];
      for (let i = 0; i < ctl.length - 1; i++) {
        const p0 = ctl[Math.max(i - 1, 0)], p1 = ctl[i], p2 = ctl[i + 1], p3 = ctl[Math.min(i + 2, ctl.length - 1)];
        for (let j = 0; j < 8; j++) { const t = j / 8, t2 = t * t, t3 = t2 * t;
          const f = (a, b, c, d) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
          pts.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]); }
      }
      pts.push(ctl[ctl.length - 1]);
      const outline = [...pts.map(([x, r]) => [S(x), S(r)]), [S(-50), 0], ...pts.slice().reverse().map(([x, r]) => [S(x), -S(r)])];
      const hole = k.circle(o ? 2.6 : 2.4, S(-42), 0);
      const base = k.poly(outline).intersect(k.rrect(S(200), S(60), 0, S(56), 0)).add(k.circle(S(6.8), S(-42), 0)).offset(S(-0.5), 'Round').offset(S(0.5), 'Round').subtract(hole); // round head, no pointed tip
      const edge = base.offset(-Math.max(S(1.4), 0.9), 'Round').subtract(base.offset(-Math.max(S(2.5), 1.9), 'Round'));
      const stripes = k.union([k.rrect(S(2.2), S(18), S(0.6), S(-7), 0), k.rrect(S(2.2), S(18), S(0.6), S(-12), 0)]).intersect(base.offset(-0.3));
      const hasLine = !!v.line;
      const raised = k.union([edge, stripes,
        k.text(v.name, FONTS.block, S(36), hasLine ? S(10) : S(13), S(24), hasLine ? S(4) : 0, 0.05),
        hasLine ? k.text(v.line, FONTS.block, S(26), S(4.6), S(25), S(-6.6), 0.05) : null].filter(Boolean)).intersect(base.offset(-0.3));
      const b = base.bounds();
      return { base, raised, T, R, W: b.max[0] - b.min[0], H: b.max[1] - b.min[1],
        note: o ? 'Prints face up. Hang with cord through the head, or tie onto a trophy.' : 'Prints face up. Add a split ring through the head.' };
    },
  },

  spark_plug: {
    name: 'Spark plug keychain / ornament (name)', sku: 'BSFL-SPARK',
    fields: [
      { key: 'name', label: 'Name on the insulator', max: 10, def: 'DAVE', req: true },
      { key: 'line', label: 'Small line (optional)', max: 14, def: 'GEARHEAD' },
    ],
    sizes: { key: 'Keychain 110 mm (4.3 in)', orn: 'Ornament / mirror hanger 150 mm (6 in)' },
    colors: { 'White / Black': ['#f6f6f4', '#1d1d1d'], 'White / Red': ['#f6f6f4', '#c8102e'], 'White / Navy': ['#f6f6f4', '#1f3a93'], 'Silver / Black': ['#b8bcc2', '#1d1d1d'], 'Black / Silver': ['#1d1d1d', '#c0c0c0'], 'Black / Gold': ['#1d1d1d', '#c9a23f'], 'Orange / Black': ['#e8731f', '#1d1d1d'] },
    upper: true,
    build(k, v, size) {
      const o = size === 'orn', s = (o ? 150 : 110) / 118, S = x => x * s, T = o ? 3.0 : 2.8, R = 0.8;
      const term = k.circle(S(7), S(-52), 0), neck = k.rrect(S(8), S(7), S(1), S(-46), 0);
      const ins = k.rrect(S(58), S(22), S(5), S(-17), 0);
      const hex = k.rrect(S(17), S(30), S(2.2), S(20.5), 0);
      const thr = k.rrect(S(20), S(17), S(1.2), S(39), 0);
      const tipC = k.rrect(S(5), S(3.6), S(0.6), S(50.5), 0);
      const ground = k.stroke([[S(48), S(-7)], [S(56.5), S(-7)], [S(56.5), S(-2.6)]], S(3));
      const hole = k.circle(o ? 2.6 : 2.4, S(-52.5), 0);
      const base = k.union([term, neck, ins, hex, thr, tipC, ground]).subtract(hole);
      const inner = base.offset(-0.3);
      const edge = base.offset(-Math.max(S(1.2), 0.8), 'Round').subtract(base.offset(-Math.max(S(2.2), 1.7), 'Round')).subtract(k.circle(S(4.8), S(-52.5), 0)).subtract(k.rrect(S(14), S(40), 0, S(52), 0));
      const ribs = k.union([S(-42), S(-38)].map(x => k.rrect(S(1.6), S(18), S(0.6), x, 0)));
      const facets = k.union([S(17), S(24)].map(x => k.rrect(S(1.4), S(25), S(0.6), x, 0)));
      const threads = k.union([0, 1, 2, 3, 4].map(i => k.stroke([[S(31.5 + 3.6 * i), S(-6)], [S(33.5 + 3.6 * i), S(6)]], S(1.2)))).intersect(thr.offset(-S(1.6)));
      const hasLine = !!v.line;
      const raised = k.union([edge, ribs, facets, threads,
        k.text(v.name, FONTS.block, S(36), hasLine ? S(9.5) : S(13), S(-12), hasLine ? S(3) : 0, 0.05),
        hasLine ? k.text(v.line, FONTS.block, S(34), S(4.4), S(-12), S(-6), 0.05) : null].filter(Boolean)).intersect(inner);
      const b = base.bounds();
      return { base, raised, T, R, W: b.max[0] - b.min[0], H: b.max[1] - b.min[1],
        note: o ? 'Prints face up. Hang with cord through the terminal end.' : 'Prints face up. Add a split ring through the terminal end.' };
    },
  },

  paint_palette: {
    name: 'Art teacher paint palette magnet / ornament (name)', sku: 'BSFL-PALETTE',
    fields: [
      { key: 'name', label: 'Name', max: 14, def: 'Ms. Rivera', req: true },
      { key: 'line', label: 'Small line (optional)', max: 18, def: 'Art Room' },
    ],
    sizes: { magnet: 'Magnet 150 mm (6 in), recesses for two 10 x 2 mm magnets', orn: 'Ornament 110 mm with hanging hole' },
    colors: { 'Tan / Red': ['#d9b98c', '#c8102e'], 'White / Teal': ['#f6f6f4', '#0f8b8d'], 'White / Purple': ['#f6f6f4', '#5b2a86'], 'Tan / Black': ['#d9b98c', '#1d1d1d'], 'White / Red': ['#f6f6f4', '#c8102e'], 'Black / Gold': ['#1d1d1d', '#c9a23f'], 'Pink / Black': ['#f29bb7', '#1d1d1d'] },
    build(k, v, size) {
      const o = size === 'orn', s = (o ? 110 : 150) / 150, S = x => x * s, T = o ? 3.0 : 3.6, R = 1.0;
      let shape = k.ellipse(S(70), S(48)).add(k.ellipse(S(40), S(34), S(34), S(10)));
      shape = shape.subtract(k.circle(S(22), S(-70), S(-40))).offset(S(-3), 'Round').offset(S(3), 'Round');
      const thumb = k.circle(S(8.5), S(-46), S(-14));
      let base = shape.subtract(thumb);
      if (o) base = base.subtract(k.circle(2.6, S(6), S(40)));
      const blobAt = [[-44, 18, 7], [-24, 31, 7.5], [24, 32, 7.5], [46, 25, 7], [62, 8, 6.5]];
      const blob = ([x, y, r], i) => k.circle(S(r), S(x), S(y)).add(k.circle(S(r * 0.55), S(x + (i % 2 ? 5 : -5)), S(y + r * 0.55)));
      const hasLine = !!v.line;
      const raised = k.union([shape.offset(-S(2), 'Round').subtract(shape.offset(-S(3.3), 'Round')), thumb.offset(S(2.6)).subtract(thumb.offset(S(1.4))),
        ...blobAt.map(blob),
        k.text(v.name, FONTS.script, S(86), hasLine ? S(18) : S(22), S(14), hasLine ? S(-2) : S(-6), 0.25),
        hasLine ? k.text(v.line.toUpperCase(), FONTS.block, S(56), S(5.5), S(14), S(-24), 0.05) : null].filter(Boolean)).intersect(base.offset(-0.3));
      const b = base.bounds();
      const g = { base, raised, T, R, W: b.max[0] - b.min[0], H: b.max[1] - b.min[1],
        note: o ? 'Prints face up. Hang with ribbon through the top hole.' : 'Prints face up. Glue two 10 x 2 mm magnets into the back recesses.' };
      if (!o) g.solid = w => {
        const { Manifold: M } = w;
        let bb = M.extrude(base, T);
        for (const [x, y] of [[S(-10), S(-14)], [S(40), S(-8)]]) bb = bb.subtract(M.cylinder(2.2, 5.15, 5.15, 48).translate([x, y, -0.01]));
        return { base: bb, raised: M.extrude(raised, R).translate([0, 0, T]) };
      };
      return g;
    },
  },

  tape_measure: {
    name: 'Tape measure keychain / toolbox magnet (name + trade)', sku: 'BSFL-TAPE',
    fields: [
      { key: 'name', label: 'Name', max: 9, def: 'TONY', req: true },
      { key: 'line', label: 'Trade / small line (optional)', max: 12, def: 'CARPENTER' },
    ],
    sizes: { key: 'Keychain 70 mm (2.75 in)', magnet: 'Toolbox magnet 110 mm (4.3 in), recesses for two 10 x 2 mm magnets' },
    colors: { 'Gold / Black': ['#c9a23f', '#1d1d1d'], 'Black / Gold': ['#1d1d1d', '#c9a23f'], 'Red / Black': ['#c8102e', '#1d1d1d'], 'Orange / Black': ['#e8731f', '#1d1d1d'], 'Silver / Black': ['#b8bcc2', '#1d1d1d'], 'Blue / White': ['#2554c7', '#f6f6f4'] },
    upper: true,
    build(k, v, size) {
      const m = size === 'magnet', s = (m ? 110 : 70) / 74, S = x => x * s, T = m ? 3.6 : 3.0, R = 0.8;
      const caseC = k.rrect(S(56), S(54), S(12), S(-6), S(2));
      const blade = k.rrect(S(24), S(9), S(1), S(30), S(-19.5));
      const hook = k.rrect(S(3), S(14), S(0.8), S(41), S(-18));
      const lug = k.circle(S(7), S(-30), S(26));
      let base = k.union([caseC, blade, hook, m ? null : lug].filter(Boolean)).offset(S(-0.8), 'Round').offset(S(0.8), 'Round');
      if (!m) base = base.subtract(k.circle(2.4, S(-31), S(27)));
      const inner = base.offset(-0.3);
      const ring = caseC.offset(-Math.max(S(1.6), 1), 'Round').subtract(caseC.offset(-Math.max(S(2.8), 1.9), 'Round'));
      const ticks = k.union([0, 1, 2, 3, 4, 5].map(i => k.rrect(S(0.9), S(i % 2 ? 3.2 : 5.2), S(0.3), S(21.5 + 3.2 * i), S(-17.9 + (i % 2 ? 1 : 0)))));
      const hasLine = !!v.line;
      const raised = k.union([ring, ticks, k.circle(S(3.2), S(-6), S(-14)).subtract(k.circle(S(1.8), S(-6), S(-14))),
        k.text(v.name, FONTS.block, S(42), hasLine ? S(12) : S(15), S(-6), hasLine ? S(9) : S(5), 0.05),
        hasLine ? k.text(v.line, FONTS.block, S(40), S(4.6), S(-6), S(-3), 0.05) : null].filter(Boolean)).intersect(inner);
      const b = base.bounds();
      const g = { base, raised, T, R, W: b.max[0] - b.min[0], H: b.max[1] - b.min[1],
        note: m ? 'Prints face up. Glue two 10 x 2 mm magnets into the back recesses.' : 'Prints face up. Add a split ring through the corner lug.' };
      if (m) g.solid = w => {
        const { Manifold: M } = w;
        let bb = M.extrude(base, T);
        for (const x of [S(-20), S(8)]) bb = bb.subtract(M.cylinder(2.2, 5.15, 5.15, 48).translate([x, S(2), -0.01]));
        return { base: bb, raised: M.extrude(raised, R).translate([0, 0, T]) };
      };
      return g;
    },
  },

  hard_hat: {
    name: 'Hard hat magnet / keychain (name + trade)', sku: 'BSFL-HARDHAT',
    fields: [
      { key: 'name', label: 'Name', max: 10, def: 'BIG JIM', req: true },
      { key: 'line', label: 'Trade / local on the brim (magnet only)', max: 18, def: 'IRONWORKER' },
    ],
    sizes: { magnet: 'Magnet 120 mm (4.7 in), recesses for two 10 x 2 mm magnets', key: 'Keychain 70 mm (2.75 in)' },
    colors: { 'Gold / Black': ['#c9a23f', '#1d1d1d'], 'White / Black': ['#f6f6f4', '#1d1d1d'], 'Orange / Black': ['#e8731f', '#1d1d1d'], 'Blue / White': ['#2554c7', '#f6f6f4'], 'Red / White': ['#c8102e', '#f6f6f4'], 'Black / Gold': ['#1d1d1d', '#c9a23f'], 'Green / White': ['#1e6b3a', '#f6f6f4'] },
    upper: true,
    build(k, v, size) {
      const key = size === 'key', s = (key ? 70 : 120) / 120, S = x => x * s, T = key ? 3.0 : 3.6, R = key ? 0.8 : 1.0;
      const dome = k.ellipse(S(46), S(42), 0, S(4)).intersect(k.rrect(S(100), S(50), 0, 0, S(29)));
      const brim = k.rrect(S(120), S(14), S(4), S(4), S(-3));
      const ridge = k.ellipse(S(9), S(48), 0, S(-1)).intersect(dome.offset(S(3.5)));
      let base = k.union([dome, brim, ridge, key ? k.circle(S(7), 0, S(50)) : null].filter(Boolean)).offset(S(2), 'Round').offset(S(-2), 'Round');
      if (key) base = base.subtract(k.circle(2.4, 0, S(51)));
      const inner = base.offset(-0.3);
      const edge = base.offset(-Math.max(S(1.6), 0.9), 'Round').subtract(base.offset(-Math.max(S(2.8), 1.9), 'Round')).subtract(key ? k.circle(S(9), 0, S(51)) : k.rrect(0.01, 0.01, 0));
      const ribs = k.union([-1, 1].map(sg => k.stroke(k.arc(0, S(4), S(36), sg > 0 ? 62 : 106, sg > 0 ? 74 : 118, 6), Math.max(S(1.6), 0.9))));
      const brimLine = k.rrect(S(104), Math.max(S(1.2), 0.8), S(0.5), S(4), S(4.6));
      const hasLine = !!(v.line && !key);
      const raised = k.union([edge, ribs, brimLine,
        k.text(v.name, FONTS.block, S(62), S(14), 0, S(20), 0.05),
        hasLine ? k.text(v.line, FONTS.block, S(90), S(5.5), S(4), S(-3), 0.05) : null].filter(Boolean)).intersect(inner);
      const b = base.bounds();
      const g = { base, raised, T, R, W: b.max[0] - b.min[0], H: b.max[1] - b.min[1],
        note: key ? 'Prints face up. Add a split ring through the top lug.' : 'Prints face up. Glue two 10 x 2 mm magnets into the back recesses.' };
      if (!key) g.solid = w => {
        const { Manifold: M } = w;
        let bb = M.extrude(base, T);
        for (const x of [S(-20), S(20)]) bb = bb.subtract(M.cylinder(2.2, 5.15, 5.15, 48).translate([x, S(20), -0.01]));
        return { base: bb, raised: M.extrude(raised, R).translate([0, 0, T]) };
      };
      return g;
    },
  },

  bobber: {
    name: 'Fishing bobber keychain / ornament (name)', sku: 'BSFL-BOBBER',
    fields: [
      { key: 'name', label: 'Name', max: 10, def: 'GRANDPA', req: true },
      { key: 'line', label: 'Small line (optional)', max: 12, def: 'LAKE ERIE' },
    ],
    sizes: { key: 'Keychain 40 mm ball (62 mm tall)', orn: 'Ornament 60 mm ball (92 mm tall)' },
    colors: { 'White / Red': ['#f6f6f4', '#c8102e'], 'White / Orange': ['#f6f6f4', '#e8731f'], 'White / Chartreuse': ['#f6f6f4', '#b5d334'], 'White / Black': ['#f6f6f4', '#1d1d1d'], 'White / Pink': ['#f6f6f4', '#f08cb4'], 'White / Navy': ['#f6f6f4', '#1f3a93'] },
    upper: true,
    build(k, v, size) {
      const o = size === 'orn', s = o ? 1.5 : 1, S = x => x * s, T = o ? 3.0 : 2.8, R = 0.8, Rb = S(20);
      const ball = k.circle(Rb);
      const stem = k.rrect(S(4.2), S(12), S(1.2), 0, Rb + S(4));
      const eye = k.circle(S(5), 0, Rb + S(11)), peg = k.rrect(S(4.2), S(8), S(1.4), 0, -Rb - S(2.5));
      const hole = k.circle(o ? 2.6 : 2.4, 0, Rb + S(11));
      const base = k.union([ball, stem, eye, peg]).offset(S(0.8), 'Round').offset(S(-0.8), 'Round').subtract(hole);
      const inner = base.offset(-0.3);
      const capY = S(4);
      const cap = ball.offset(-S(1.2)).intersect(k.rrect(3 * Rb, Rb, 0, 0, capY + Rb / 2 + S(0.9)));
      const rim = ball.offset(-S(0.5)).subtract(ball.offset(-S(1.4)));
      const hasLine = !!v.line;
      const raised = k.union([cap, rim, k.rrect(S(2), S(10), S(0.6), 0, Rb + S(3)),
        k.text(v.name, FONTS.block, S(28), hasLine ? S(6.6) : S(8.5), 0, hasLine ? S(-3.4) : S(-6), 0.05),
        hasLine ? k.text(v.line, FONTS.block, S(20), S(3.4), 0, S(-11.4), 0.05) : null].filter(Boolean)).intersect(inner);
      const b = base.bounds();
      return { base, raised, T, R, W: b.max[0] - b.min[0], H: b.max[1] - b.min[1],
        note: o ? 'Prints face up. Hang with cord through the top eye.' : 'Prints face up. Add a split ring through the top eye.' };
    },
  },
  piston: {
    name: 'Piston keychain / ornament (name + engine)', sku: 'BSFL-PISTON',
    fields: [
      { key: 'name', label: 'Name on the piston', max: 10, def: 'TONY', req: true },
      { key: 'line', label: 'Small line (engine, year)', max: 12, def: '350 V8' },
    ],
    sizes: { key: 'Keychain 90 mm (3.5 in)', orn: 'Ornament / mirror hanger 130 mm (5 in)' },
    colors: { 'Black / Gold': ['#1d1d1d', '#c9a23f'], 'Silver / Black': ['#b8bcc2', '#1d1d1d'], 'Black / Silver': ['#1d1d1d', '#c0c0c0'], 'Black / Red': ['#1d1d1d', '#c8102e'], 'Red / White': ['#c8102e', '#f6f6f4'], 'White / Black': ['#f6f6f4', '#1d1d1d'], 'Orange / Black': ['#e8731f', '#1d1d1d'], 'Navy / White': ['#1f2a44', '#f6f6f4'] },
    upper: true,
    build(k, v, size) {
      const o = size === 'orn', s = (o ? 130 : 90) / 90, S = x => x * s, T = o ? 3.0 : 2.8, R = 0.8;
      // piston (crown up) on a connecting rod; the big end is the key ring hole
      const body = k.poly([[S(-22), S(45)], [S(22), S(45)], [S(22), S(8)], [S(20), S(4)], [S(-20), S(4)], [S(-22), S(8)]]).offset(S(-2), 'Round').offset(S(2), 'Round');
      const rod = k.poly([[S(-7), S(6)], [S(7), S(6)], [S(5), S(-28)], [S(-5), S(-28)]]);
      const bigEnd = k.circle(S(11.5), 0, S(-33.5)), hole = k.circle(S(5.6), 0, S(-33.5));
      const base = k.union([body, rod, bigEnd]).offset(S(1.2), 'Round').offset(S(-1.2), 'Round').subtract(hole);
      const inner = base.offset(-0.3);
      const edge = base.offset(-Math.max(S(1.3), 0.9), 'Round').subtract(base.offset(-Math.max(S(2.4), 1.9), 'Round'));
      const rings = k.union([S(39.5), S(36.3), S(33.1)].map(y => k.rrect(S(38), S(1.3), S(0.5), 0, y)));
      const rib = k.rrect(S(3), S(26), S(1.2), 0, S(-11));
      const hasLine = !!v.line;
      const raised = k.union([edge, rings, rib,
        k.text(v.name, FONTS.block, S(36), hasLine ? S(11) : S(14), 0, hasLine ? S(21.5) : S(18.5), 0.05),
        hasLine ? k.text(v.line, FONTS.block, S(32), S(4.6), 0, S(10.5), 0.05) : null].filter(Boolean)).intersect(inner);
      const b = base.bounds();
      return { base, raised, T, R, W: b.max[0] - b.min[0], H: b.max[1] - b.min[1],
        note: o ? 'Prints face up. Hang with cord through the rod big end.' : 'Prints face up. Add a split ring through the rod big end.' };
    },
  },

  level: {
    name: 'Bubble level keychain / desk sign (name)', sku: 'BSFL-LEVEL',
    fields: [
      { key: 'name', label: 'Name', max: 12, def: "DAD'S", req: true },
      { key: 'line', label: 'Small line (optional)', max: 16, def: 'WORKSHOP' },
    ],
    sizes: { key: 'Keychain 110 mm (4.3 in)', desk: 'Desk sign 220 mm (8.7 in) with stand' },
    colors: { 'Black / Gold': ['#1d1d1d', '#c9a23f'], 'Red / White': ['#c8102e', '#f6f6f4'], 'Black / Red': ['#1d1d1d', '#c8102e'], 'Orange / Black': ['#e8731f', '#1d1d1d'], 'Silver / Black': ['#b8bcc2', '#1d1d1d'], 'Navy / White': ['#1f2a44', '#f6f6f4'], 'Green / White': ['#1e6b3a', '#f6f6f4'], 'Black / White': ['#1d1d1d', '#f6f6f4'] },
    upper: true,
    build(k, v, size) {
      const d = size === 'desk', s = (d ? 220 : 110) / 110, S = x => x * s, T = d ? 4.0 : 2.8, R = d ? 1.0 : 0.8;
      const L = S(110), Hh = S(26);
      let base = k.rrect(L, Hh, S(3));
      if (!d) base = base.subtract(k.circle(2.4, -L / 2 + S(6), 0));
      const inner = base.offset(-0.3);
      // end caps, vial window (open frame) with a bubble and two marks
      const vx = S(-24);
      const caps = k.union([k.rrect(S(7), Hh, S(3)).translate([L / 2 - S(3.5), 0]), d ? k.rrect(S(7), Hh, S(3)).translate([-L / 2 + S(3.5), 0]) : k.rrect(S(7), Hh, S(3)).translate([-L / 2 + S(3.5), 0]).subtract(k.circle(4.4, -L / 2 + S(6), 0))]);
      const vial = k.rrect(S(26), S(11), S(5.5), vx, 0).subtract(k.rrect(S(23), S(8), S(4), vx, 0));
      const bubble = k.ellipse(S(4.2), S(2.4), vx, 0), marks = k.union([k.rrect(S(1), S(8), 0, vx - S(6), 0), k.rrect(S(1), S(8), 0, vx + S(6), 0)]);
      const edge = k.ring(L, Hh, S(3), S(1.1), Math.max(S(0.9), 0.8));
      const hasLine = !!v.line, tx = S(19), tw = S(56);
      const raised = k.union([edge, caps, vial, bubble, marks,
        k.text(v.name, FONTS.block, tw, hasLine ? S(9.5) : S(13), tx, hasLine ? S(3.2) : 0, 0.05),
        hasLine ? k.text(v.line, FONTS.block, tw * 0.9, S(4.2), tx, S(-6.6), 0.05) : null].filter(Boolean)).intersect(inner);
      const g = { base, raised, T, R, W: L, H: Hh,
        note: d ? 'Prints face up; the stand prints flat next to it. Slide the sign into the stand slot.' : 'Prints face up. Add a split ring through the end hole.' };
      if (d) g.stand = S(90);
      return g;
    },
  },

  tooth_badge: {
    name: 'Tooth badge buddy (dental assistant / hygienist)', sku: 'BSFL-TOOTH',
    fields: [
      { key: 'title', label: 'Big title (RDH, CDA, DDS)', max: 6, def: 'RDH', req: true },
      { key: 'sub', label: 'Second line (name)', max: 12, def: 'Ashley' },
    ],
    sizes: { std: 'Tooth badge buddy 52 x 60 mm, clips behind your ID' },
    colors: { 'White / Teal': ['#f4f4f2', '#0f8b8d'], 'White / Navy': ['#f4f4f2', '#1f3a93'], 'White / Pink': ['#f4f4f2', '#f08cb4'], 'White / Purple': ['#f4f4f2', '#5b2a86'], 'White / Black': ['#f4f4f2', '#1d1d1d'], 'White / Red': ['#f4f4f2', '#c8102e'], 'White / Gold': ['#f4f4f2', '#c9a23f'], 'Teal / White': ['#0f8b8d', '#f4f4f2'] },
    build(k, v) {
      const T = 1.8, R = 0.6;
      const crown = k.union([k.circle(13.5, -11.5, 13.5), k.circle(13.5, 11.5, 13.5), k.rrect(50, 30, 10, 0, 3)]);
      const roots = k.union([k.stroke([[-12, -8], [-11, -26]], 13), k.stroke([[12, -8], [11, -26]], 13)]);
      let base = crown.add(roots).offset(2.5, 'Round').offset(-2.5, 'Round');
      base = base.subtract(k.rrect(15, 3.6, 1.8, 0, 18.5)); // badge reel / clip slot
      const inner = base.offset(-0.3);
      const edge = base.offset(-1.0, 'Round').subtract(base.offset(-2.0, 'Round')).subtract(k.rrect(19, 7.6, 3.8, 0, 18.5));
      const hasSub = !!v.sub;
      const raised = k.union([edge,
        k.text(v.title.toUpperCase(), FONTS.block, 38, hasSub ? 12 : 15, 0, hasSub ? 6 : 3, 0.05),
        hasSub ? k.text(v.sub, FONTS.block, 36, 5.2, 0, -5.2, 0.06) : null].filter(Boolean)).intersect(inner);
      const b = base.bounds();
      return { base, raised, T, R, W: b.max[0] - b.min[0], H: b.max[1] - b.min[1],
        note: 'Prints face up. Thread the badge reel or clip strap through the top slot, card behind.' };
    },
  },

  lure: {
    name: 'Fishing lure (crankbait) keychain / ornament (name)', sku: 'BSFL-LURE',
    fields: [
      { key: 'name', label: 'Name', max: 10, def: 'PAPA', req: true },
      { key: 'line', label: 'Small line (optional)', max: 14, def: 'WALLEYE CREW' },
    ],
    sizes: { key: 'Keychain 105 mm (4 in)', orn: 'Ornament / tackle box tag 145 mm (5.7 in)' },
    colors: { 'Gold / Black': ['#c9a23f', '#1d1d1d'], 'Chartreuse / Black': ['#b5d334', '#1d1d1d'], 'White / Red': ['#f6f6f4', '#c8102e'], 'Orange / Black': ['#e8731f', '#1d1d1d'], 'Silver / Black': ['#b8bcc2', '#1d1d1d'], 'Pink / White': ['#f29bb7', '#f6f6f4'], 'Black / Gold': ['#1d1d1d', '#c9a23f'], 'Purple / White': ['#5b2a86', '#f6f6f4'] },
    upper: true,
    build(k, v, size) {
      const o = size === 'orn', s = (o ? 145 : 105) / 105, S = x => x * s, T = o ? 3.0 : 2.8, R = 0.8;
      // body: tapered fish (nose at -x), diving lip at the nose, tail eye at +x
      const pts = [];
      for (let i = 0; i <= 40; i++) { const t = i / 40, x = -38 + 76 * t, r = 13.5 * Math.pow(Math.sin(Math.PI * Math.min(t * 1.08 + 0.02, 1)), 0.7) + 2.2 * t; pts.push([S(x), S(r)]); }
      const body = k.poly([...pts, ...pts.slice().reverse().map(([x, y]) => [x, -y])]).offset(S(1.5), 'Round');
      const lip = k.poly([[S(-34), S(5)], [S(-34), S(-7)], [S(-50), S(-13)], [S(-53), S(-7)]]).offset(S(1.2), 'Round');
      const tieC = [S(-49), S(-9.6)];
      const tail = k.circle(S(4.6), S(43), 0).add(k.rrect(S(8), S(4.6), S(1.5), S(39), 0));
      const hole = k.circle(o ? 2.6 : 2.4, S(43), 0);
      const base = k.union([body, lip, tail]).offset(S(0.8), 'Round').offset(S(-0.8), 'Round').subtract(hole).subtract(k.circle(S(1.4), ...tieC));
      const inner = base.offset(-0.3);
      const edge = body.offset(-Math.max(S(1.1), 0.8), 'Round').subtract(body.offset(-Math.max(S(2.1), 1.7), 'Round'));
      const eye = k.circle(S(4), S(-26), S(2.5)).subtract(k.circle(S(1.8), S(-26), S(2.5))).add(k.circle(S(1.1), S(-26), S(2.5)));
      const gill = k.stroke(k.arc(S(-32), S(0), S(13), -38, 38, 16), S(1.3));
      const hasLine = !!v.line;
      const raised = k.union([edge, eye, gill,
        k.text(v.name, FONTS.block, S(38), hasLine ? S(9.5) : S(12), S(4), hasLine ? S(3) : 0, 0.05),
        hasLine ? k.text(v.line, FONTS.block, S(30), S(3.6), S(4), S(-5.6), 0.05) : null].filter(Boolean)).intersect(inner);
      const b = base.bounds();
      return { base, raised, T, R, W: b.max[0] - b.min[0], H: b.max[1] - b.min[1],
        note: o ? 'Prints face up. Hang with cord through the tail eye.' : 'Prints face up. Add a split ring through the tail eye.' };
    },
  },

  rolling_pin: {
    name: 'Rolling pin kitchen sign / magnet (name + line)', sku: 'BSFL-RPIN',
    fields: [
      { key: 'name', label: "Name (GRANDMA'S, NONNA'S)", max: 14, def: "GRANDMA'S", req: true },
      { key: 'line', label: 'Small line (KITCHEN, EST. 1975)', max: 22, def: 'KITCHEN EST. 1975' },
    ],
    sizes: { magnet: 'Fridge magnet 150 mm (6 in)', sign: 'Wall sign 300 mm (12 in)' },
    colors: { 'White / Red': ['#f6f6f4', '#c8102e'], 'White / Black': ['#f6f6f4', '#1d1d1d'], 'Tan / Brown': ['#d8b98a', '#5a3a22'], 'Black / Gold': ['#1d1d1d', '#c9a23f'], 'White / Navy': ['#f6f6f4', '#1f3a93'], 'Pink / White': ['#f29bb7', '#f6f6f4'], 'Sage / White': ['#9caf88', '#f6f6f4'], 'Red / White': ['#c8102e', '#f6f6f4'] },
    upper: true,
    build(k, v, size) {
      const sg = size === 'sign', s = (sg ? 300 : 150) / 156, S = x => x * s, T = sg ? 4.0 : 3.0, R = sg ? 1.0 : 0.8;
      const barrel = k.rrect(S(100), S(32), S(5));
      const handles = k.union([-1, 1].map(d => k.union([k.rrect(S(18), S(10), S(4), d * S(58), 0), k.ellipse(S(9), S(7.5), d * S(68.5), 0)])));
      const base = barrel.add(handles).offset(S(0.8), 'Round').offset(S(-0.8), 'Round');
      const inner = base.offset(-0.3);
      const edge = barrel.offset(-Math.max(S(1.2), 0.9)).subtract(barrel.offset(-Math.max(S(2.2), 1.8)));
      const knobs = k.union([-1, 1].map(d => k.ellipse(S(5.6), S(4.2), d * S(68.5), 0)));
      const hasLine = !!v.line;
      const raised = k.union([edge, knobs,
        k.text(v.name, FONTS.block, S(86), hasLine ? S(13) : S(18), 0, hasLine ? S(4.6) : 0, 0.05),
        hasLine ? k.text(v.line, FONTS.block, S(80), S(5.2), 0, S(-9.2), 0.05) : null].filter(Boolean)).intersect(inner);
      const g = { base, raised, T, R, W: S(156), H: S(32),
        note: sg ? 'Prints face up. Hang with the included adhesive strips.' : 'Prints face up. Glue two 10 x 2 mm magnets into the back recesses.' };
      if (!sg) g.solid = w => {
        const { Manifold: M } = w;
        let bb = M.extrude(base, T);
        for (const x of [S(-30), S(30)]) bb = bb.subtract(M.cylinder(2.2, 5.15, 5.15, 48).translate([x, 0, -0.01]));
        return { base: bb, raised: M.extrude(raised, R).translate([0, 0, T]) };
      };
      return g;
    },
  },

  hockey_stick: {
    name: 'Hockey stick keychain / ornament (name + number)', sku: 'BSFL-HOCKEY',
    fields: [
      { key: 'name', label: 'Name', max: 12, def: 'JACKSON', req: true },
      { key: 'number', label: 'Number (optional)', max: 3, def: '19' },
    ],
    sizes: { key: 'Keychain 115 mm (4.5 in)', orn: 'Ornament / bag tag 160 mm (6.3 in)' },
    colors: { 'Black / White': ['#1d1d1d', '#f6f6f4'], 'Black / Gold': ['#1d1d1d', '#c9a23f'], 'White / Red': ['#f6f6f4', '#c8102e'], 'White / Navy': ['#f6f6f4', '#1f3a93'], 'Red / White': ['#c8102e', '#f6f6f4'], 'Navy / White': ['#1f2a44', '#f6f6f4'], 'Royal / White': ['#2554c7', '#f6f6f4'], 'Green / White': ['#1e6b3a', '#f6f6f4'], 'Orange / Black': ['#e8731f', '#1d1d1d'] },
    upper: true,
    build(k, v, size) {
      const o = size === 'orn', s = (o ? 160 : 115) / 115, S = x => x * s, T = o ? 3.0 : 2.8, R = 0.8;
      const shaft = k.rrect(S(84), S(13), S(3), S(-15.5), S(6));
      const hosel = k.poly([[S(20), S(12.5)], [S(28), S(12.5)], [S(40), S(-6)], [S(28), S(-6)]]);
      const blade = k.rrect(S(34), S(15), S(7), S(43), S(-6.5)).add(k.rrect(S(14), S(15), S(2), S(33), S(-6.5))).add(k.ellipse(S(5), S(6.5), S(57.5), S(-3)));
      const hole = k.circle(o ? 2.6 : 2.4, S(-52), S(6));
      const base = k.union([shaft, hosel, blade]).offset(S(1.5), 'Round').offset(S(-1.5), 'Round').subtract(hole);
      const inner = base.offset(-0.3);
      const edge = base.offset(-Math.max(S(1.1), 0.8), 'Round').subtract(base.offset(-Math.max(S(2.1), 1.7), 'Round'));
      const tape = k.union([0, 1, 2].map(i => k.rrect(S(1.4), S(9), S(0.5), S(-45) + i * S(3), S(6))));
      const bladeTape = k.union([0, 1, 2, 3].map(i => k.rrect(S(1.4), S(9.5), S(0.5), S(46) + i * S(3.2), S(-6.5))));
      const raised = k.union([edge, tape, bladeTape,
        k.text(v.name, FONTS.block, S(56), S(7.2), S(-7), S(6), 0.05),
        v.number ? k.text(v.number, FONTS.block, S(13), S(8), S(36), S(-6.3), 0.05) : null].filter(Boolean)).intersect(inner);
      const b = base.bounds();
      return { base, raised, T, R, W: b.max[0] - b.min[0], H: b.max[1] - b.min[1],
        note: o ? 'Prints face up. Hang with cord through the end hole, or strap it to a hockey bag.' : 'Prints face up. Add a split ring through the end hole.' };
    },
  },

  ratchet: {
    name: 'Ratchet wrench keychain / ornament (name + socket size)', sku: 'BSFL-RATCHET',
    fields: [
      { key: 'name', label: 'Name on the handle', max: 12, def: 'MIKE', req: true },
      { key: 'mark', label: 'On the head (10MM, 1/2, year)', max: 4, def: '10MM' },
    ],
    sizes: { key: 'Keychain 100 mm (4 in)', orn: 'Ornament / mirror hanger 140 mm (5.5 in)' },
    colors: { 'Black / Gold': ['#1d1d1d', '#c9a23f'], 'Silver / Black': ['#b8bcc2', '#1d1d1d'], 'Black / Silver': ['#1d1d1d', '#c0c0c0'], 'Black / Red': ['#1d1d1d', '#c8102e'], 'Red / White': ['#c8102e', '#f6f6f4'], 'Orange / Black': ['#e8731f', '#1d1d1d'], 'Navy / White': ['#1f2a44', '#f6f6f4'], 'Black / White': ['#1d1d1d', '#f6f6f4'] },
    upper: true,
    build(k, v, size) {
      const o = size === 'orn', s = (o ? 140 : 100) / 100, S = x => x * s, T = o ? 3.0 : 2.8, R = 0.8;
      const hc = [S(-34), 0];
      const head = k.circle(S(16), ...hc);
      const neck = k.poly([[S(-22), S(9)], [S(-12), S(7)], [S(-12), S(-7)], [S(-22), S(-9)]]);
      const handle = k.rrect(S(64), S(15), S(7.5), S(18), 0);
      const hole = k.circle(o ? 2.6 : 2.4, S(44), 0);
      const base = k.union([head, neck, handle]).offset(S(1.5), 'Round').offset(S(-1.5), 'Round').subtract(hole);
      const inner = base.offset(-0.3);
      const edge = base.offset(-Math.max(S(1.1), 0.8), 'Round').subtract(base.offset(-Math.max(S(2.1), 1.7), 'Round'));
      // geared drive ring + reversing lever; socket size inside the ring
      const teeth = k.union(Array.from({ length: 16 }, (_, i) => k.rrect(S(1.6), S(2.4), S(0.4), 0, S(10.2)).rotate(i * 22.5).translate(hc)));
      const ring = k.circle(S(11.2), ...hc).subtract(k.circle(S(9.4), ...hc)).add(teeth.subtract(k.circle(S(9.4), ...hc)));
      const lever = k.rrect(S(7), S(2.6), S(1.3), hc[0] - S(1), S(13.4)).rotate(0);
      const grip = k.union([0, 1, 2].map(i => k.rrect(S(1.3), S(8), S(0.5), S(31) + i * S(3), 0)));
      const raised = k.union([edge, ring, lever, grip,
        v.mark ? k.text(v.mark, FONTS.block, S(13.5), S(6.5), hc[0], 0, 0.05) : k.circle(S(3.5), ...hc),
        k.text(v.name, FONTS.block, S(36), S(7.6), S(6), 0, 0.05)].filter(Boolean)).intersect(inner);
      const b = base.bounds();
      return { base, raised, T, R, W: b.max[0] - b.min[0], H: b.max[1] - b.min[1],
        note: o ? 'Prints face up. Hang with cord through the handle hole.' : 'Prints face up. Add a split ring through the handle hole.' };
    },
  },

  lacrosse: {
    name: 'Lacrosse stick keychain / bag tag (name + number)', sku: 'BSFL-LAX',
    fields: [
      { key: 'name', label: 'Name', max: 12, def: 'BRADY', req: true },
      { key: 'number', label: 'Number (optional)', max: 3, def: '22' },
    ],
    sizes: { key: 'Keychain 115 mm (4.5 in)', orn: 'Bag tag / ornament 160 mm (6.3 in)' },
    colors: { 'White / Red': ['#f6f6f4', '#c8102e'], 'Black / White': ['#1d1d1d', '#f6f6f4'], 'Black / Gold': ['#1d1d1d', '#c9a23f'], 'White / Navy': ['#f6f6f4', '#1f3a93'], 'Red / White': ['#c8102e', '#f6f6f4'], 'Navy / White': ['#1f2a44', '#f6f6f4'], 'Royal / White': ['#2554c7', '#f6f6f4'], 'Green / White': ['#1e6b3a', '#f6f6f4'], 'Purple / White': ['#5b2a86', '#f6f6f4'], 'Orange / Black': ['#e8731f', '#1d1d1d'] },
    upper: true,
    build(k, v, size) {
      const o = size === 'orn', s = (o ? 160 : 115) / 115, S = x => x * s, T = o ? 3.0 : 2.8, R = 0.8;
      const shaft = k.rrect(S(80), S(11), S(5.5), S(-17), 0);
      const headPts = [[S(16), S(-4)], [S(16), S(4)], [S(28), S(12)], [S(46), S(15)], [S(55), S(12)], [S(58), 0], [S(55), S(-12)], [S(46), S(-15)], [S(28), S(-12)]];
      const head = k.poly(headPts).offset(S(2), 'Round').offset(S(-2), 'Round');
      const hole = k.circle(o ? 2.6 : 2.4, S(-52), 0);
      const base = k.union([shaft, head]).offset(S(1.2), 'Round').offset(S(-1.2), 'Round').subtract(hole);
      const inner = base.offset(-0.3);
      const edge = base.offset(-Math.max(S(1.1), 0.8), 'Round').subtract(base.offset(-Math.max(S(2.1), 1.7), 'Round'));
      const pocket = head.offset(-S(1.8), 'Round');
      const sw = Math.max(S(0.9), 0.8), lines = [];
      for (let i = -8; i <= 8; i++) { lines.push(k.stroke([[S(20) + i * S(5), S(-18)], [S(56) + i * S(5), S(18)]], sw)); lines.push(k.stroke([[S(20) + i * S(5), S(18)], [S(56) + i * S(5), S(-18)]], sw)); }
      const num = v.number ? k.text(v.number, FONTS.block, S(14), S(10), S(38), 0, 0.05) : null;
      let mesh = k.union(lines).intersect(pocket);
      if (num) mesh = mesh.subtract(num.offset(S(2.2), 'Round'));
      mesh = mesh.offset(-0.35, 'Round').offset(0.35, 'Round'); // drop slivers at the frame
      const tape = k.union([0, 1, 2].map(i => k.rrect(S(1.4), S(8), S(0.5), S(-46) + i * S(3), 0)));
      const raised = k.union([edge, mesh, num, tape,
        (t => t && t.offset(0.22, 'Round'))(k.text(v.name, FONTS.block, S(48), S(7.2), S(-13), 0, 0.05))].filter(Boolean)).intersect(inner); // bolder: thin strokes printed rough
      const b = base.bounds();
      return { base, raised, T, R, W: b.max[0] - b.min[0], H: b.max[1] - b.min[1],
        note: o ? 'Prints face up. Hang with cord through the end hole, or strap it to a lacrosse bag.' : 'Prints face up. Add a split ring through the end hole.' };
    },
  },

  shift_knob: {
    name: 'Shift knob keychain / ornament (gear pattern + name)', sku: 'BSFL-SHIFT',
    fields: [{ key: 'name', label: 'Name (bottom of the knob)', max: 10, def: 'JAKE', req: true }],
    opts: [{ key: 'pattern', label: 'Shift pattern', choices: { five: '5-speed + R', six: '6-speed + R', four: '4-speed + R' } }],
    sizes: { key: 'Keychain 54 mm knob (2.1 in)', orn: 'Ornament / mirror hanger 76 mm knob (3 in)' },
    colors: { 'Black / White': ['#1d1d1d', '#f6f6f4'], 'Black / Gold': ['#1d1d1d', '#c9a23f'], 'Black / Red': ['#1d1d1d', '#c8102e'], 'White / Black': ['#f6f6f4', '#1d1d1d'], 'Red / White': ['#c8102e', '#f6f6f4'], 'Silver / Black': ['#b8bcc2', '#1d1d1d'], 'Orange / Black': ['#e8731f', '#1d1d1d'], 'Navy / White': ['#1f2a44', '#f6f6f4'] },
    upper: true,
    build(k, v, size) {
      const o = size === 'orn', s = o ? 76 / 54 : 1, S = x => x * s, T = o ? 3.0 : 2.8, R = 0.8, r = S(27);
      const hy = r + S(3.5);
      const base = k.circle(r).add(k.rrect(S(13), S(10), S(5), 0, hy - S(1.5))).offset(S(1.2), 'Round').offset(S(-1.2), 'Round').subtract(k.circle(o ? 2.6 : 2.4, 0, hy));
      const inner = base.offset(-0.3);
      const ring = k.circle(r - S(1.2)).subtract(k.circle(r - S(2.6)));
      // shift gate: columns of [top, bottom] labels joined by a neutral bar
      const cols = { five: [['1', '2'], ['3', '4'], ['5', 'R']], six: [['R', ''], ['1', '2'], ['3', '4'], ['5', '6']], four: [['1', '2'], ['3', '4'], ['R', '']] }[v.pattern] || [['1', '2'], ['3', '4'], ['5', 'R']];
      const n = cols.length, dx = n === 4 ? S(9.5) : S(12), yc = S(5), h = S(6.5), lw = S(2), parts = [];
      const xs = cols.map((_, i) => (i - (n - 1) / 2) * dx);
      parts.push(k.stroke([[xs[0], yc], [xs[n - 1], yc]], lw));
      cols.forEach(([t, b2], i) => {
        parts.push(k.stroke([[xs[i], t ? yc + h : yc], [xs[i], b2 ? yc - h : yc]], lw));
        if (t) parts.push(k.text(t, FONTS.block, S(6), S(5.4), xs[i], yc + h + S(4.6), 0.05));
        if (b2) parts.push(k.text(b2, FONTS.block, S(6), S(5.4), xs[i], yc - h - S(4.6), 0.05));
      });
      const raised = k.union([ring, ...parts, k.text(v.name, FONTS.block, S(30), S(6.4), 0, S(-16.5), 0.05)]).intersect(inner);
      const b = base.bounds();
      return { base, raised, T, R, W: b.max[0] - b.min[0], H: b.max[1] - b.min[1],
        note: o ? 'Prints face up. Hang with cord through the top tab.' : 'Prints face up. Add a split ring through the top tab.' };
    },
  },

  cornhole: {
    name: 'Cornhole board keychain / ornament (name + line)', sku: 'BSFL-CORNHOLE',
    fields: [
      { key: 'name', label: 'Name (runs up the board)', max: 12, def: 'MILLER', req: true },
      { key: 'line', label: 'Small line (optional)', max: 16, def: 'CORNHOLE CHAMP' },
    ],
    sizes: { key: 'Keychain 40 x 80 mm (1.6 x 3.1 in)', orn: 'Ornament 55 x 110 mm (2.2 x 4.3 in)' },
    colors: { 'Red / White': ['#c8102e', '#f6f6f4'], 'White / Red': ['#f6f6f4', '#c8102e'], 'Navy / White': ['#1f2a44', '#f6f6f4'], 'White / Navy': ['#f6f6f4', '#1f3a93'], 'Black / Gold': ['#1d1d1d', '#c9a23f'], 'Tan / Black': ['#d2b48c', '#1d1d1d'], 'Green / White': ['#1e6b3a', '#f6f6f4'], 'Orange / Black': ['#e8731f', '#1d1d1d'], 'Black / White': ['#1d1d1d', '#f6f6f4'] },
    upper: true,
    build(k, v, size) {
      const o = size === 'orn', s = o ? 110 / 80 : 1, S = x => x * s, T = o ? 3.0 : 2.8, R = 0.8, W = S(40), H = S(80);
      const hy = H / 2 - H * 9 / 48, hr = W / 8; // regulation: 6 in hole, 9 in from the top of a 2 x 4 ft board
      const base = k.rrect(W, H, S(2)).subtract(k.circle(hr, 0, hy));
      const inner = base.offset(-0.3);
      const raised = k.union([k.ring(W, H, S(2), S(1.1), S(1.3)), k.circle(hr + S(2.2), 0, hy).subtract(k.circle(hr + S(0.9), 0, hy)),
        // two bean bags resting at the foul line
        k.rrect(S(6.5), S(6.5), S(1.8), S(-8), S(-33)), k.rrect(S(6.5), S(6.5), S(1.8), S(5), S(-32.6)),
        k.text(v.name, FONTS.block, S(40), v.line ? S(13) : S(17), 0, 0, 0.05)?.rotate(90).translate([v.line ? S(4.5) : 0, S(-7)]),
        v.line ? k.text(v.line, FONTS.block, S(40), S(5.2), 0, 0, 0.05).rotate(90).translate([S(-11), S(-7)]) : null].filter(Boolean)).intersect(inner);
      return { base, raised, T, R, W, H, note: o ? 'Prints face up. Hang with cord through the board hole.' : 'Prints face up. The board hole is the key ring hole.' };
    },
  },

  spatula: {
    name: 'Grill spatula magnet / keychain (name + line)', sku: 'BSFL-GRILL',
    fields: [
      { key: 'name', label: 'Name on the handle', max: 12, def: "DAD'S", req: true },
      { key: 'line', label: 'Small line (optional)', max: 16, def: 'GRILL' },
    ],
    sizes: { magnet: 'Fridge / grill magnet 150 mm (6 in), recesses for two 10 x 2 mm magnets', key: 'Keychain 100 mm (4 in)' },
    colors: { 'Black / Red': ['#1d1d1d', '#c8102e'], 'Black / Gold': ['#1d1d1d', '#c9a23f'], 'Silver / Black': ['#b8bcc2', '#1d1d1d'], 'Red / White': ['#c8102e', '#f6f6f4'], 'Black / White': ['#1d1d1d', '#f6f6f4'], 'Orange / Black': ['#e8731f', '#1d1d1d'], 'Navy / White': ['#1f2a44', '#f6f6f4'], 'Green / White': ['#1e6b3a', '#f6f6f4'] },
    upper: true,
    build(k, v, size) {
      const m = size === 'magnet', s = (m ? 150 : 100) / 150, S = x => x * s, T = m ? 3.6 : 2.8, R = m ? 1.0 : 0.8;
      const blade = k.rrect(S(52), S(44), S(7), S(-49), 0);
      const neck = k.poly([[S(-24), S(8)], [S(-8), S(5)], [S(-8), S(-5)], [S(-24), S(-8)]]);
      const handle = k.rrect(S(84), S(21), S(10), S(33), 0);
      const hx = S(66), slots = k.union([-61, -53, -45].map(x => k.rrect(S(4), S(28), S(2), S(x), 0)));
      const base = k.union([blade, neck, handle]).offset(S(2), 'Round').offset(S(-2), 'Round').subtract(slots).subtract(k.circle(m ? 3.2 : 2.4, hx, 0));
      const inner = base.offset(-0.3);
      const edge = base.offset(-Math.max(S(1.4), 0.8), 'Round').subtract(base.offset(-Math.max(S(2.8), 1.7), 'Round'));
      const hasLine = !!v.line, tx = S(26), tw = S(54);
      const raised = k.union([edge, k.rrect(S(3), S(12), S(1.5), S(58), 0),
        k.text(v.name, FONTS.block, tw, hasLine ? S(6.4) : S(11), tx, hasLine ? S(3.0) : 0, 0.05),
        hasLine ? (t => t && t.offset(0.18, 'Round'))(k.text(v.line, FONTS.block, tw * 0.85, S(4.2), tx, S(-3.6), 0.05)) : null].filter(Boolean)).intersect(inner); // 3.8 mm line was illegible on the keychain
      const b = base.bounds();
      const g = { base, raised, T, R, W: b.max[0] - b.min[0], H: b.max[1] - b.min[1],
        note: m ? 'Prints face up. Glue two 10 x 2 mm magnets into the back recesses (blade and handle).' : 'Prints face up. Add a split ring through the handle hole.' };
      if (m) g.solid = w => {
        const { Manifold: M } = w;
        let bb = M.extrude(base, T);
        for (const x of [S(-35), S(30)]) bb = bb.subtract(M.cylinder(2.2, 5.15, 5.15, 48).translate([x, 0, -0.01]));
        return { base: bb, raised: M.extrude(raised, R).translate([0, 0, T]) };
      };
      return g;
    },
  },

  shotgun_shell: {
    name: 'Shotgun shell keychain / ornament (name + line)', sku: 'BSFL-SHELL',
    fields: [
      { key: 'name', label: 'Name on the hull', max: 12, def: 'HUNTER', req: true },
      { key: 'line', label: 'Small line (gauge, camp, year)', max: 14, def: '12 GAUGE' },
    ],
    sizes: { key: 'Keychain 100 mm (4 in)', orn: 'Ornament / mirror hanger 140 mm (5.5 in)' },
    colors: { 'Red / Gold': ['#c8102e', '#c9a23f'], 'Green / Gold': ['#1e6b3a', '#c9a23f'], 'Black / Gold': ['#1d1d1d', '#c9a23f'], 'Orange / Gold': ['#e8731f', '#c9a23f'], 'Blue / Gold': ['#2554c7', '#c9a23f'], 'Purple / Gold': ['#5b2a86', '#c9a23f'], 'Pink / Gold': ['#f29bb7', '#c9a23f'], 'Red / Silver': ['#c8102e', '#c0c0c0'] },
    upper: true,
    build(k, v, size) {
      const o = size === 'orn', s = (o ? 140 : 100) / 100, S = x => x * s, T = o ? 3.0 : 2.8, R = 0.8;
      const hull = k.rrect(S(78), S(24), S(3.5), S(11), 0);
      const brass = k.rrect(S(20), S(24), S(1), S(-38), 0), rim = k.rrect(S(4), S(27), S(1.2), S(-48), 0);
      const pc = [S(-41), 0], hole = k.circle(o ? 2.6 : 2.4, ...pc);
      const base = k.union([hull, brass, rim]).subtract(hole);
      const inner = base.offset(-0.3);
      // brass head is solid accent (primer ring around the key ring hole stays base color)
      const head = k.union([brass, rim]).offset(-0.4).subtract(k.circle(S(5.2), ...pc)).add(k.circle(S(4.4), ...pc).subtract(k.circle(S(3.6), ...pc)));
      const edge = hull.offset(-Math.max(S(1.1), 0.8), 'Round').subtract(hull.offset(-Math.max(S(2.1), 1.7), 'Round')).subtract(k.rrect(S(4), S(30), 0, S(-27), 0));
      const crimp = k.union(Array.from({ length: 5 }, (_, i) => k.rrect(S(5), S(1.2), S(0.5), S(46.5), S(-7) + i * S(3.5))));
      const hasLine = !!v.line, tx = S(9), tw = S(52);
      const raised = k.union([head, edge, crimp,
        k.text(v.name, FONTS.block, tw, hasLine ? S(9.5) : S(13), tx, hasLine ? S(3.4) : 0, 0.05),
        hasLine ? k.text(v.line, FONTS.block, tw * 0.75, S(4.4), tx, S(-6.8), 0.05) : null].filter(Boolean)).intersect(inner);
      const b = base.bounds();
      return { base, raised, T, R, W: b.max[0] - b.min[0], H: b.max[1] - b.min[1],
        note: o ? 'Prints face up. Hang with cord through the primer hole.' : 'Prints face up. Add a split ring through the primer hole.' };
    },
  },

  hydrant: {
    name: 'Fire hydrant keychain / ornament (name + number)', sku: 'BSFL-HYDRANT',
    fields: [
      { key: 'name', label: 'Name', max: 10, def: 'RYAN', req: true },
      { key: 'number', label: 'Number / station (optional)', max: 5, def: '51' },
    ],
    sizes: { key: 'Keychain 78 mm tall (3 in)', orn: 'Ornament / mirror hanger 105 mm tall (4.1 in)' },
    colors: { 'Red / White': ['#c8102e', '#f6f6f4'], 'Red / Gold': ['#c8102e', '#c9a23f'], 'Red / Black': ['#c8102e', '#1d1d1d'], 'Black / Red': ['#1d1d1d', '#c8102e'], 'White / Red': ['#f6f6f4', '#c8102e'], 'Gold / Black': ['#c9a23f', '#1d1d1d'], 'Navy / White': ['#1f2a44', '#f6f6f4'], 'Silver / Red': ['#b8bcc2', '#c8102e'] },
    upper: true,
    build(k, v, size) {
      const o = size === 'orn', s = o ? 105 / 78 : 1, S = x => x * s, T = o ? 3.0 : 2.8, R = 0.8;
      const nut = k.rrect(S(13), S(10), S(2.5), 0, S(34)), dome = k.ellipse(S(15), S(9), 0, S(26));
      const bonnet = k.rrect(S(36), S(5), S(2), 0, S(25));
      const body = k.rrect(S(28), S(42), S(3), 0, S(2));
      const arms = k.rrect(S(46), S(11), S(3), 0, S(12)), caps = k.union([k.rrect(S(4.5), S(14), S(1.5), S(-22), S(12)), k.rrect(S(4.5), S(14), S(1.5), S(22), S(12))]);
      const flange = k.rrect(S(36), S(5), S(2), 0, S(-20)), foot = k.rrect(S(42), S(5), S(1.5), 0, S(-25));
      const base = k.union([nut, dome, bonnet, body, arms, caps, flange, foot]).offset(S(0.8), 'Round').offset(S(-0.8), 'Round').subtract(k.circle(o ? 2.6 : 2.4, 0, S(34.5)));
      const inner = base.offset(-0.3);
      const edge = base.offset(-Math.max(S(1.1), 0.8), 'Round').subtract(base.offset(-Math.max(S(2.1), 1.7), 'Round'));
      const bands = k.union([k.rrect(S(32), S(1.4), S(0.6), 0, S(25)), k.rrect(S(32), S(1.4), S(0.6), 0, S(-20))]);
      const pumper = k.circle(S(4.6), 0, S(12)).subtract(k.circle(S(3.2), 0, S(12))).add(k.circle(S(1.4), 0, S(12)));
      const capsR = k.union([k.rrect(S(1.6), S(9), S(0.6), S(-22), S(12)), k.rrect(S(1.6), S(9), S(0.6), S(22), S(12))]);
      const hasN = !!v.number;
      const raised = k.union([edge, bands, pumper, capsR,
        k.text(v.name, FONTS.block, S(22), S(6.2), 0, hasN ? S(1.5) : S(-3), 0.05),
        hasN ? k.text(v.number, FONTS.block, S(20), S(9), 0, S(-10.5), 0.05) : null].filter(Boolean)).intersect(inner);
      const b = base.bounds();
      return { base, raised, T, R, W: b.max[0] - b.min[0], H: b.max[1] - b.min[1],
        note: o ? 'Prints face up. Hang with cord through the top nut.' : 'Prints face up. Add a split ring through the top nut.' };
    },
  },

  grid_labels: {
    hidden: true, // pulled 12-10: label shelves differ between bin designs
    name: 'Gridfinity bin labels, inlaid text (set)', sku: 'BSFL-GRIDLBL', sizeLabel: 'Set', list: true,
    fields: [{ key: 'list', label: 'Labels, separated by commas (M3, M4, M5...)', max: 160, def: 'M3, M4, M5, M6, M8, WASHERS, NUTS, SPRINGS, FUSES, ZIP TIES, DRILL BITS, MISC', req: true }],
    sizes: { u1: 'Set of 12, 1-unit labels 36 x 11 mm', u2: 'Set of 8, 2-unit labels 78 x 11 mm' },
    colors: { 'White / Black': ['#f6f6f4', '#1d1d1d'], 'Black / White': ['#1d1d1d', '#f6f6f4'], 'Black / Gold': ['#1d1d1d', '#c9a23f'], 'Red / White': ['#c8102e', '#f6f6f4'], 'Navy / White': ['#1f2a44', '#f6f6f4'], 'Orange / Black': ['#e8731f', '#1d1d1d'], 'Gray / Black': ['#8a8d91', '#1d1d1d'] },
    upper: true,
    build(k, v, size) {
      const two = size === 'u2', n = two ? 8 : 12, tw = two ? 78 : 36, th = 11, T = 1.2;
      const words = String(v.list || '').split(',').map(x => x.trim()).filter(Boolean);
      const list = Array.from({ length: n }, (_, i) => words[i % Math.max(words.length, 1)] || '');
      const cols = two ? 2 : 3, dx = tw + 4, dy = th + 4, rows = Math.ceil(n / cols);
      const bases = [], raised = [];
      list.forEach((w, i) => {
        const cx = (i % cols - (cols - 1) / 2) * dx, cy = ((rows - 1) / 2 - Math.floor(i / cols)) * dy;
        bases.push(k.rrect(tw, th, 1.5, cx, cy));
        const t = k.text(w, FONTS.block, tw - 4, 6.4, cx, cy, 0.08); if (t) raised.push(t);
      });
      const base = k.union(bases), r = k.union(raised) || k.circle(0.01), b = base.bounds();
      return { base, raised: r, T, R: 0, W: b.max[0] - b.min[0], H: b.max[1] - b.min[1], solid: w => inlaySolid(w, base, r, T),
        note: 'Prints FACE DOWN as a full set: text is inlaid flush (part 2 is the first 0.6 mm). Drop each label into the label shelf of a standard Gridfinity bin.' };
    },
  },

};

// ---------- build ----------
TEMPLATES.pet_litho = { ...TEMPLATES.litho, name: 'Pet memorial lithophane light box (pet photo, name + dates)', sku: 'BSFL-PETLITHO',
  fields: [{ key: 'name', label: 'Pet name and dates', max: 26, def: '' }],
  opts: TEMPLATES.litho.opts.map(o => o.key === 'icon' ? { ...o, choices: { paw: 'Paw prints', heart: 'Hearts', none: 'None' } } : o) };

const cleanVal = (s, f, upper) => { if (f.raw) return String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, f.max); // links, Wi-Fi: keep every printable character
  let x = String(s ?? '').replace(/[^\p{L}\p{N} .,&'!?#@_\-\/:+]/gu, '').replace(/\s+/g, ' ').trim().slice(0, f.max); return upper ? x.toUpperCase() : x; };

function normalize(key, input) {
  const t = TEMPLATES[key];
  if (!t) throw new Error('Unknown template.');
  const values = {};
  for (const f of t.fields) {
    values[f.key] = cleanVal(input[f.key] ?? '', f, t.upper);
    if (f.req && !values[f.key]) throw new Error(`${f.label} is required.`);
  }
  for (const o of t.opts || []) values[o.key] = input[o.key] in o.choices ? input[o.key] : Object.keys(o.choices)[0];
  if (t.photo) values.photo = String(input.photo || '').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 80);
  const size = input.size in t.sizes ? input.size : Object.keys(t.sizes)[0];
  const style = input.style in FONT_STYLES ? input.style : 'script';
  const colors = input.colors in t.colors ? input.colors : Object.keys(t.colors)[0];
  return { t, values, size, style, colors };
}

async function build(key, input) {
  const w = await wasm(), k = makeKit(w), { Manifold } = w;
  const n = normalize(key, input);
  const [c1, c2] = n.t.colors[n.colors];
  const g = n.t.build(k, { ...n.values, _c1: c1, _c2: c2 }, n.size, n.style);
  if (g.load) await g.load();
  if (g.prep) g.prep(w);
  let base, raised, extra = null, ex = [];
  let accent = null;
  if (g.solid) ({ base, raised, accent = null, extra, extras: ex = [] } = g.solid(w));
  else { base = Manifold.extrude(g.base, g.T); raised = Manifold.extrude(g.raised, g.R).translate([0, 0, g.T]); }
  const parts = { base: meshOf(base), raised: raised ? meshOf(raised) : null };
  let vol = base.volume() + (raised ? raised.volume() : 0);
  if (accent) { parts.accent = meshOf(accent); vol += accent.volume(); }
  if (g.stand) { const sh = g.H || (g.base.bounds().max[1] - g.base.bounds().min[1]); extra = stand(w, g.stand, g.T + g.R, sh).translate([0, g.base.bounds().min[1] - (sh >= 130 ? FOOT(sh) / 2 + 9 : 26), 0]); }
  if (extra) ex = [{ name: g.extraName || 'stand', m: extra }, ...ex];
  const extras = ex.map(e => { vol += e.m.volume(); return { name: e.name, mesh: meshOf(e.m) }; });
  // infill-ish estimate for flat pieces; solid shells (cases) are mostly walls
  return { ...n, key, g, parts, extras, standMesh: extras[0]?.mesh || null, extraName: extras.map(e => e.name).join(' + ') || 'stand', grams: vol / 1000 * 1.24 * 0.8, svg: g.previewSvg || svgOf(g, n.t.colors[n.colors]) };
}

function meshOf(m) {
  if (m.simplify) m = m.simplify(0.002);
  const g = m.getMesh(), n = g.numProp, v = g.vertProperties, t = g.triVerts;
  const verts = []; for (let i = 0; i < v.length; i += n) verts.push([v[i], v[i + 1], v[i + 2]]);
  const tris = []; for (let i = 0; i < t.length; i += 3) tris.push([t[i], t[i + 1], t[i + 2]]);
  return { verts, tris };
}
const triList = mesh => mesh.tris.map(([a, b, c]) => [mesh.verts[a], mesh.verts[b], mesh.verts[c]]);

function svgOf(g, [c1, c2, c3]) {
  const d = cs => cs.toPolygons().map(p => 'M' + p.map(([x, y]) => `${x.toFixed(2)},${(-y).toFixed(2)}`).join('L') + 'Z').join('');
  const b = g.base.bounds(), pad = 3;
  const x0 = b.min[0] - pad, y0 = -b.max[1] - pad, vw = b.max[0] - b.min[0] + 2 * pad, vh = b.max[1] - b.min[1] + 2 * pad;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x0.toFixed(1)} ${y0.toFixed(1)} ${vw.toFixed(1)} ${vh.toFixed(1)}" width="${Math.round(vw * 6)}" height="${Math.round(vh * 6)}">` +
    `<path d="${d(g.base)}" fill="${c1}" stroke="#999" stroke-width=".3" fill-rule="evenodd"/>` +
    (g.accent ? `<path d="${d(g.accent)}" fill="${g.accentColor || c3 || '#888'}" fill-rule="nonzero"/>` : '') +
    `<path d="${d(g.raised)}" fill="${c2}" fill-rule="nonzero"/></svg>`;
}

function threeMF(objects) {
  // objects: [{ name, parts: [{ name, mesh }] }] -> one build item per object, parts as components
  const enc = s => new TextEncoder().encode(s);
  let id = 0; const res = [], items = [], cfg = [];
  const esc = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  for (const o of objects) {
    const ids = o.parts.map(p => {
      id++;
      res.push(`<object id="${id}" type="model" name="${p.name}"><mesh><vertices>` +
        p.mesh.verts.map(v => `<vertex x="${v[0].toFixed(4)}" y="${v[1].toFixed(4)}" z="${v[2].toFixed(4)}"/>`).join('') + '</vertices><triangles>' +
        p.mesh.tris.map(t => `<triangle v1="${t[0]}" v2="${t[1]}" v3="${t[2]}"/>`).join('') + '</triangles></mesh></object>');
      return id;
    });
    id++; res.push(`<object id="${id}" type="model" name="${o.name}"><components>${ids.map(i => `<component objectid="${i}"/>`).join('')}</components></object>`);
    items.push(`<item objectid="${id}"/>`);
    // Bambu Studio / Orca: pre-assign filament per part (base -> 1, raised/letters -> 2, third color -> 3)
    // o.slots (optional): filament slot per part, for mixed-color plates
    const slot = i => (o.slots && o.slots[i]) || Math.min(i + 1, 3);
    cfg.push(`<object id="${id}"><metadata key="name" value="${esc(o.name)}"/><metadata key="extruder" value="${slot(0)}"/>` +
      ids.map((pid, i) => `<part id="${pid}" subtype="normal_part"><metadata key="name" value="${esc(o.parts[i].name)}"/><metadata key="extruder" value="${slot(i)}"/></part>`).join('') + '</object>');
  }
  const model = `<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>${res.join('')}</resources><build>${items.join('')}</build></model>`;
  return core.zipStore([
    { name: '[Content_Types].xml', data: enc('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>') },
    { name: '_rels/.rels', data: enc('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>') },
    { name: '3D/3dmodel.model', data: enc(model) },
    { name: 'Metadata/model_settings.config', data: enc(`<?xml version="1.0" encoding="UTF-8"?>\n<config>${cfg.join('')}</config>`) },
  ]);
}

const slug = vals => Object.entries(vals).filter(([k]) => k !== 'photo').map(([, v]) => v).filter(Boolean).join('_').normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'print';

// Zip for one job: 3MF + STLs + work order. meta: { ref, qty }
async function makeZip(key, input, meta = {}) {
  const b = await build(key, input), tag = `${key}_${slug(b.values)}`, enc = s => new TextEncoder().encode(s);
  const objects = [{ name: key, parts: [{ name: 'base', mesh: b.parts.base }, ...(b.parts.raised ? [{ name: 'raised', mesh: b.parts.raised }] : []), ...(b.parts.accent ? [{ name: 'accent', mesh: b.parts.accent }] : [])] }];
  for (const e of b.extras) objects.push({ name: e.name, parts: [{ name: e.name, mesh: e.mesh }] });
  const pn = b.g.partNames || ['base', 'raised'];
  const files = [
    { name: `${tag}.3mf`, data: threeMF(objects) },
    { name: `${tag}_${pn[0]}.stl`, data: core.stlBinary(triList(b.parts.base), pn[0]) },
  ];
  if (b.parts.raised) files.push({ name: `${tag}_${pn[1]}.stl`, data: core.stlBinary(triList(b.parts.raised), pn[1]) });
  if (b.parts.accent) files.push({ name: `${tag}_${pn[2] || 'accent'}.stl`, data: core.stlBinary(triList(b.parts.accent), pn[2] || 'accent') });
  for (const e of b.extras) files.push({ name: `${tag}_${e.name}.stl`, data: core.stlBinary(triList(e.mesh), e.name) });
  const qty = Math.max(1, Math.min(500, parseInt(meta.qty, 10) || 1));
  files.push({ name: 'work_order.txt', data: enc(workOrder(b, meta.ref, qty, tag)) });
  return { name: `${tag}.zip`, data: Buffer.from(core.zipStore(files)), build: b, files };
}

// What goes in the package besides the print (hardware we include). '' = nothing extra.
function packList(key, size, qty) {
  const n = Math.max(1, qty || 1), x = c => c * n, pl = (c, w) => `${x(c)} ${w}${x(c) > 1 ? 's' : ''}`;
  const ring = c => pl(c, 'split key ring'), cord = pl(1, 'gold hanging cord'), strips = c => `${x(c)} removable adhesive strips (Command)`;
  const m = {
    name_keychain: ring(1), neon_keychain: ring(1), pet_tag: ring(1), favor_heart: ring(1), couples_keychain: ring(2),
    xmas_ornament: cord, gamer_hook: `${x(2)} #8 wood screws`,
    plate: size === 'keychain' ? ring(1) : cord, gi_ornament: size === 'keychain' ? ring(1) : cord,
    jersey: size === 'keychain' ? ring(1) : cord,
    bag_charm: pl(1, 'printed backer cap'),
    teacher_apple: size === 'magnet' ? `${x(1)} 20 x 2 mm magnet (glue in back)` : size === 'keychain' ? ring(1) : cord,
    pencil: size === 'magnet' ? `${x(2)} 10 x 2 mm magnets (glue in back)` : size === 'key' ? ring(1) : cord,
    door_sign: strips(2), desk_plate: size === 'door' ? strips(2) : '',
    est_sign: size === 'wall' ? strips(2) : '',
    garage_sign: size === 'mini' ? '' : `${x(4)} #10 x 1/2 in screws`,
    pet_bin: `${x(2)} 1 in foam mounting squares`,
    luggage_tag: pl(1, 'luggage tag strap'), golf_tag: pl(1, 'bag tag strap'),
    coach_clipboard: size === 'mini' ? cord : '', love_lock: size === 'orn' ? cord : size === 'key' ? ring(1) : '',
    qr_sign: size === 'wall' ? strips(2) : '',
    whistle: size === 'orn' ? cord : ring(1), cat_bin: `${x(2)} 1 in foam mounting squares`,
    crayon: size === 'magnet' ? `${x(2)} 10 x 2 mm magnets (glue in back)` : size === 'key' ? ring(1) : cord,
    bowling_pin: size === 'orn' ? cord : ring(1), spark_plug: size === 'orn' ? cord : ring(1), bobber: size === 'orn' ? cord : ring(1),
    paint_palette: size === 'magnet' ? `${x(2)} 10 x 2 mm magnets (glue in back)` : cord,
    tape_measure: size === 'magnet' ? `${x(2)} 10 x 2 mm magnets (glue in back)` : ring(1),
    hard_hat: size === 'key' ? ring(1) : `${x(2)} 10 x 2 mm magnets (glue in back)`,
    piston: size === 'orn' ? cord : ring(1), lure: size === 'orn' ? cord : ring(1), hockey_stick: size === 'orn' ? cord : ring(1),
    level: size === 'key' ? ring(1) : '', tooth_badge: '', grid_labels: '',
    rolling_pin: size === 'sign' ? strips(2) : `${x(2)} 10 x 2 mm magnets (glue in back)`,
    ratchet: size === 'orn' ? cord : ring(1), lacrosse: size === 'orn' ? cord : ring(1), shift_knob: size === 'orn' ? cord : ring(1),
    cornhole: size === 'orn' ? cord : ring(1), shotgun_shell: size === 'orn' ? cord : ring(1), hydrant: size === 'orn' ? cord : ring(1),
    spatula: size === 'magnet' ? `${x(2)} 10 x 2 mm magnets (glue in back)` : ring(1),
    wrench: size === 'key' ? ring(1) : '', locker: size === 'orn' ? cord : `${x(2)} 10 x 2 mm magnets (glue in back)`,
  };
  return m[key] || '';
}

function workOrder(b, ref, qty, tag) {
  const pack = packList(b.key || '', b.size, qty);
  return `WORK ORDER - ${b.t.name}\n${ref ? 'Order ' + ref + '  |  ' : ''}${new Date().toLocaleDateString('en-US', { timeZone: 'America/New_York' })}\n\n` +
    [...b.t.fields.map(f => `${(f.label + ':').padEnd(28)}${b.values[f.key] || '(none)'}`), ...(b.t.opts || []).map(o => `${(o.label + ':').padEnd(28)}${o.choices[b.values[o.key]]}`)].join('\n') +
    `\n\n${((b.t.sizeLabel || 'Size') + ':').padEnd(9)}${b.t.sizes[b.size]}\n${b.t.style ? 'Font:   ' + FONT_STYLES[b.style] + '\n' : ''}Colors: ${b.colors} (base / raised)\nQty:    ${qty}\nFilament est: ${b.grams.toFixed(1)} g each, ${(b.grams * qty).toFixed(0)} g total\n\n` +
    (pack ? `PACK WITH IT: ${pack}\n\n` : '') + `Bambu Studio: open ${tag}.3mf. Each piece loads as one object with parts; set part 1 (base${b.standMesh ? ', and the ' + b.extraName : ''}) to the base color and part 2 (raised) to the accent color${b.parts.accent ? ', part 3 (accent) to ' + (b.g.accentName || 'the third color') : ''}.\n${b.g.note ? '\n' + b.g.note + '\n' : ''}`;
}

async function preview(key, input) {
  const b = await build(key, input);
  return { svg: b.svg, grams: b.grams, values: b.values, stand: !!b.standMesh, extraName: b.extraName };
}


// ---------- batch plates ----------
// entries: [{ key, input, qty, label }] -> zip of 3MF plates, pieces packed in rows on a
// bed x bed mm plate (stands included). Same colors should be batched together.
const shiftMesh = (m, dx, dy) => ({ verts: m.verts.map(([x, y, z]) => [x + dx, y + dy, z]), tris: m.tris });
const bounds = meshes => { let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; for (const m of meshes) for (const [x, y] of m.verts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); } return { x0, y0, x1, y1 }; };

// opts.colorSlots: mix color pairs on one plate. Each distinct filament color gets an
// AMS slot (base / raised / stand parts mapped per piece); returns filaments: [{ slot, color }].
async function makeBatch(entries, bed = 250, gap = 4, split = false, opts = {}) {
  const pieces = [], hexSlot = new Map((opts.slotOrder || []).map((c, i) => [c, i + 1])); // slotOrder: AMS order, e.g. ['Black','Gold','White','Red']
  const slotOf = c => { if (!hexSlot.has(c)) hexSlot.set(c, hexSlot.size + 1); return hexSlot.get(c); };
  for (const e of entries) {
    const b = await build(e.key, e.input);
    const n = Math.max(1, Math.min(500, parseInt(e.qty, 10) || 1));
    // slot by filament name ("White / Red" -> White, Red) so near-identical hexes share a spool
    const [n1, n2, n3] = b.colors.split('/').map(x => x.trim());
    const slots = opts.colorSlots ? [slotOf(n1), slotOf(n2 || n1), slotOf(n3 || n2 || n1)] : null;
    for (let i = 0; i < n; i++) {
      // split: stands/extras pack as their own pieces (tighter plates)
      if (split && b.extras.length) {
        if (!opts.standsOnly) pieces.push({ label: e.label || e.key, parts: [b.parts.base, b.parts.raised, b.parts.accent], extras: [], grams: b.grams, slots });
        for (const x of b.extras) pieces.push({ label: (e.label || e.key) + ' ' + (x.name || 'stand'), parts: [null, null, null], extras: [x], grams: 0, slots });
      } else if (!opts.standsOnly) pieces.push({ label: e.label || e.key, parts: [b.parts.base, b.parts.raised, b.parts.accent], extras: b.extras, grams: b.grams, slots });
    }
  }
  // each piece (+ its stand) as one footprint; bottom-left pack with 90° rotation, biggest first
  const rot = m => ({ verts: m.verts.map(([x, y, z]) => [-y, x, z]), tris: m.tris });
  const turn = p => ({ ...p, parts: p.parts.map(m => m && rot(m)), extras: p.extras.map(e => ({ ...e, mesh: rot(e.mesh) })) });
  const size = p => { const bb = bounds([...p.parts.filter(Boolean), ...p.extras.map(e => e.mesh)]); return { bb, w: bb.x1 - bb.x0, h: bb.y1 - bb.y0 }; };
  pieces.sort((a, b) => { const A = size(a), B = size(b); return B.w * B.h - A.w * A.h; });
  const plates = [[]], rects = [[]]; let total = 0;
  const fits = (R, x, y, w, h) => x >= gap && y >= gap && x + w <= bed - gap && y + h <= bed - gap && R.every(r => x + w + gap <= r.x || r.x + r.w + gap <= x || y + h + gap <= r.y || r.y + r.h + gap <= y);
  const spot = (R, w, h) => { const xs = [gap, ...R.map(r => r.x + r.w + gap)], ys = [gap, ...R.map(r => r.y + r.h + gap)]; let best = null;
    for (const y of ys) for (const x of xs) if (fits(R, x, y, w, h) && (!best || y < best.y || (y === best.y && x < best.x))) best = { x, y };
    return best; };
  for (const p0 of pieces) {
    const opts = [p0, turn(p0)].map(p => ({ p, ...size(p) }));
    if (opts.every(o => o.w > bed - 2 * gap || o.h > bed - 2 * gap)) throw new Error(`${p0.label} is larger than the ${bed} mm bed.`);
    let placed = null;
    for (let pi = 0; pi < plates.length && !placed; pi++) {
      for (const o of opts) { const s2 = spot(rects[pi], o.w, o.h); if (s2 && (!placed || s2.y < placed.y || (s2.y === placed.y && s2.x < placed.x))) placed = { ...s2, o, pi }; }
    }
    if (!placed) { plates.push([]); rects.push([]); const o = opts.find(o => o.w <= bed - 2 * gap && o.h <= bed - 2 * gap); placed = { x: gap, y: gap, o, pi: plates.length - 1 }; }
    const { o, x, y, pi } = placed;
    rects[pi].push({ x, y, w: o.w, h: o.h });
    plates[pi].push({ ...o.p, dx: x - o.bb.x0, dy: y - o.bb.y0 });
    total += p0.grams;
  }
  const files = plates.map((pl, i) => {
    const objects = [];
    pl.forEach((p, j) => {
      const ks = p.parts.map((m, k) => m && k).filter(k => k !== null && k !== undefined && k !== false);
      if (p.parts.some(Boolean)) objects.push({ name: `${p.label} ${j + 1}`, slots: p.slots && ks.map(k => p.slots[k]), parts: p.parts.map((m, k) => m && ({ name: ['base', 'raised', 'accent'][k], mesh: shiftMesh(m, p.dx, p.dy) })).filter(Boolean) });
      for (const e of p.extras) objects.push({ name: `${e.name} ${j + 1}`, slots: p.slots && [p.slots[0]], parts: [{ name: e.name, mesh: shiftMesh(e.mesh, p.dx, p.dy) }] });
    });
    return { name: `plate_${i + 1}_of_${plates.length}.3mf`, data: threeMF(objects) };
  });
  return { data: Buffer.from(core.zipStore(files)), plates: plates.length, pieces: pieces.length, grams: total, filaments: [...hexSlot].map(([color, slot]) => ({ slot, color })).filter(f => pieces.some(p => p.slots && p.slots.includes(f.slot))) };
}

const catalog = () => Object.entries(TEMPLATES).filter(([, t]) => !t.hidden).map(([key, t]) => ({ key, name: t.name, sku: t.sku, fields: t.fields, sizes: t.sizes, sizeLabel: t.sizeLabel || 'Size', colors: t.colors, opts: (t.opts || []).map(o => ({ key: o.key, label: o.label, choices: o.choices })), style: !!t.style, upper: !!t.upper, photo: !!t.photo }));
// listing-specific SKUs that reuse another template
const SKU_ALIAS = { 'BSFL-NICU': 'badge_buddy', 'BSFL-CARCLUB': 'plate', 'BSFL-FAMPLATE': 'garage_sign',
  'BSFL-PHARM': 'badge_buddy', 'BSFL-GRAD': 'cake_topper', 'BSFL-BRIDAL': 'name_keychain', 'BSFL-VLOCK': 'love_lock',
  'BSFL-CNA': 'badge_buddy', 'BSFL-GROOM': 'name_keychain', 'BSFL-FIRSTCAR': 'spark_plug',
  'BSFL-RADTECH': 'badge_buddy', 'BSFL-CHEER': 'luggage_tag', 'BSFL-HUNTCAMP': 'garage_sign' };
const bySku = sku => (sku && SKU_ALIAS[String(sku).toUpperCase().split('_')[0]]) || bySku0(sku);
const bySku0 = sku => Object.keys(TEMPLATES).filter(k => sku && String(sku).toUpperCase().startsWith(TEMPLATES[k].sku)).sort((a, b) => TEMPLATES[b].sku.length - TEMPLATES[a].sku.length)[0];

module.exports = { packList, TEMPLATES, FONT_STYLES, catalog, bySku, build, makeZip, makeBatch, preview, normalize };
