// License plate ornament / keychain generator.
// Text in, print-ready files out: base STL (color 1), raised STL (color 2:
// border + lettering), and a 2-part 3MF that opens in Bambu Studio as one
// object with two parts ready for AMS colors. Same design as plate_ornament.py.
const fs = require('fs');
const opentype = require('opentype.js');
const core = require('../public/baseplate-core.js');

// Roboto Condensed Bold (OFL) from the @fontsource npm package.
const FONT_FILE = require.resolve('@fontsource/roboto-condensed/files/roboto-condensed-latin-700-normal.woff');
const ab = f => { const b = fs.readFileSync(f); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); };
const font = opentype.parse(ab(FONT_FILE));
const fonts = { main: font, small: font };

const SIZES = {
  //        W   H   base raise border corner tabOD tabHole  label
  ornament: { W: 90, H: 45, T: 2.4, R: 1.0, BW: 2.0, CR: 5.0, TAB: 11.0, HOLE: 4.5, label: 'Ornament 90 x 45 mm (3.5")' },
  keychain: { W: 60, H: 30, T: 2.4, R: 0.8, BW: 1.4, CR: 3.5, TAB: 9.0, HOLE: 4.5, label: 'Keychain 60 x 30 mm (2.4")' },
};
const LIMITS = { main: 10, top: 16, bottom: 16 };

let wasmP = null;
function wasm() {
  if (!wasmP) wasmP = import('manifold-3d').then(async m => { const w = await m.default(); w.setup(); return w; });
  return wasmP;
}

const clean = (s, n) => String(s || '').toUpperCase().replace(/[^A-Z0-9 .&'!#\-\/]/g, '').replace(/\s+/g, ' ').trim().slice(0, n);

// Glyph outlines -> polygons (y up), curves flattened.
function textPolys(txt, font) {
  // glyph by glyph (skips opentype.js shaping, which chokes on some GSUB tables)
  const cmds = [], scale = 100 / font.unitsPerEm; let adv = 0, prev = null;
  for (const ch of txt) {
    const g = font.charToGlyph(ch);
    if (prev) adv += font.getKerningValue(prev, g) * scale;
    cmds.push(...g.getPath(adv, 0, 100).commands);
    adv += g.advanceWidth * scale; prev = g;
  }
  const polys = [];
  let cur = null, x = 0, y = 0;
  const pt = (px, py) => cur.push([px, -py]);
  for (const c of cmds) {
    if (c.type === 'M') { cur = []; polys.push(cur); x = c.x; y = c.y; pt(x, y); }
    else if (c.type === 'L') { x = c.x; y = c.y; pt(x, y); }
    else if (c.type === 'Q') {
      for (let i = 1; i <= 8; i++) { const t = i / 8, u = 1 - t; pt(u * u * x + 2 * u * t * c.x1 + t * t * c.x, u * u * y + 2 * u * t * c.y1 + t * t * c.y); }
      x = c.x; y = c.y;
    } else if (c.type === 'C') {
      for (let i = 1; i <= 10; i++) { const t = i / 10, u = 1 - t; pt(u * u * u * x + 3 * u * u * t * c.x1 + 3 * u * t * t * c.x2 + t * t * t * c.x, u * u * u * y + 3 * u * u * t * c.y1 + 3 * u * t * t * c.y2 + t * t * t * c.y); }
      x = c.x; y = c.y;
    }
  }
  return polys.filter(p => p.length >= 3);
}

// Text cross-section scaled to fit maxW x maxH, centered on (0, cy).
function fittedText(w, txt, font, maxW, maxH, cy) {
  if (!txt) return null;
  const cs = new w.CrossSection(textPolys(txt, font), 'NonZero');
  if (cs.isEmpty()) return null;
  const b = cs.bounds(), bw = b.max[0] - b.min[0], bh = b.max[1] - b.min[1];
  const s = Math.min(maxW / bw, maxH / bh);
  return cs.translate([-(b.min[0] + b.max[0]) / 2, -(b.min[1] + b.max[1]) / 2]).scale([s, s]).translate([0, cy]);
}

function rrect(w, W, H, r) {
  const pts = [], k = 12, hx = W / 2 - r, hy = H / 2 - r;
  for (const [cx, cy, a0] of [[hx, hy, 0], [-hx, hy, 90], [-hx, -hy, 180], [hx, -hy, 270]])
    for (let i = 0; i <= k; i++) { const a = (a0 + 90 * i / k) * Math.PI / 180; pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); }
  return new w.CrossSection([pts]);
}

function slot(w, len, wid) {
  return w.CrossSection.square([len - wid, wid], true).add(w.CrossSection.circle(wid / 2, 32).translate([-(len - wid) / 2, 0])).add(w.CrossSection.circle(wid / 2, 32).translate([(len - wid) / 2, 0]));
}

async function build(opts) {
  const w = await wasm(), { Manifold, CrossSection } = w;
  const S = SIZES[opts.size] || SIZES.ornament;
  const main = clean(opts.main, LIMITS.main), top = clean(opts.top, LIMITS.top), bottom = clean(opts.bottom, LIMITS.bottom);
  if (!main) throw new Error('Plate text is required.');

  // base: plate + hanger tab, hole, two decorative bolt-slot recesses
  const tabY = S.H / 2 + S.TAB / 2 - 1.5;
  let base2d = rrect(w, S.W, S.H, S.CR)
    .add(CrossSection.circle(S.TAB / 2, 64).translate([0, tabY]))
    .add(CrossSection.square([S.TAB, 3], true).translate([0, S.H / 2 - 1.5]))
    .subtract(CrossSection.circle(S.HOLE / 2, 48).translate([0, tabY]));
  let base = Manifold.extrude(base2d, S.T);
  for (const x of [-S.W * 0.30, S.W * 0.30])
    base = base.subtract(Manifold.extrude(slot(w, 5, 2.6).translate([x, S.H / 2 - S.BW - 3.2]), 0.8 + 0.01).translate([0, 0, S.T - 0.8]));

  // raised: border ring + lettering
  const inset = 1.2;
  const ring = rrect(w, S.W - 2 * inset, S.H - 2 * inset, S.CR - inset)
    .subtract(rrect(w, S.W - 2 * (inset + S.BW), S.H - 2 * (inset + S.BW), Math.max(S.CR - inset - S.BW, 0.5)));
  const fieldW = S.W - 2 * (inset + S.BW) - 4;
  let raised2d = ring;
  for (const t of [
    fittedText(w, main, fonts.main, fieldW, S.H * 0.40, -S.H * 0.02),
    fittedText(w, top, fonts.small, fieldW * 0.62, S.H * 0.13, S.H * 0.315),
    fittedText(w, bottom, fonts.small, fieldW * 0.62, S.H * 0.13, -S.H * 0.335),
  ]) if (t) raised2d = raised2d.add(t);
  const raised = Manifold.extrude(raised2d, S.R).translate([0, 0, S.T]);

  const grams = (base.volume() + raised.volume()) / 1000 * 1.24 * 0.8;
  const out = { main, top, bottom, size: opts.size in SIZES ? opts.size : 'ornament', S, grams,
    base: meshOf(base), raised: meshOf(raised), svg: svgOf(base2d, raised2d, S) };
  [base, raised, base2d, raised2d, ring].forEach(o => o.delete && o.delete());
  return out;
}

function meshOf(m) {
  const g = m.getMesh(), n = g.numProp, v = g.vertProperties, t = g.triVerts;
  const verts = []; for (let i = 0; i < v.length; i += n) verts.push([v[i], v[i + 1], v[i + 2]]);
  const tris = []; for (let i = 0; i < t.length; i += 3) tris.push([t[i], t[i + 1], t[i + 2]]);
  return { verts, tris };
}
const triList = mesh => mesh.tris.map(([a, b, c]) => [mesh.verts[a], mesh.verts[b], mesh.verts[c]]);

function svgOf(base2d, raised2d, S) {
  const d = cs => cs.toPolygons().map(p => 'M' + p.map(([x, y]) => `${x.toFixed(2)},${(-y).toFixed(2)}`).join('L') + 'Z').join('');
  const pad = 3, top = S.H / 2 + S.TAB;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-S.W / 2 - pad} ${-top - pad} ${S.W + 2 * pad} ${top + S.H / 2 + 2 * pad}">` +
    `<path d="${d(base2d)}" fill="var(--c1,#eee)" stroke="#999" stroke-width=".3" fill-rule="evenodd"/>` +
    `<path d="${d(raised2d)}" fill="var(--c2,#c8102e)" fill-rule="nonzero"/></svg>`;
}

function threeMF(parts) {
  const enc = s => new TextEncoder().encode(s);
  const objs = parts.map((p, i) => `<object id="${i + 1}" type="model" name="${p.name}"><mesh><vertices>` +
    p.mesh.verts.map(v => `<vertex x="${v[0].toFixed(4)}" y="${v[1].toFixed(4)}" z="${v[2].toFixed(4)}"/>`).join('') +
    `</vertices><triangles>` + p.mesh.tris.map(t => `<triangle v1="${t[0]}" v2="${t[1]}" v3="${t[2]}"/>`).join('') +
    `</triangles></mesh></object>`).join('');
  const comp = parts.length + 1;
  const model = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>${objs}` +
    `<object id="${comp}" type="model" name="plate">${'<components>' + parts.map((_, i) => `<component objectid="${i + 1}"/>`).join('') + '</components>'}</object>` +
    `</resources><build><item objectid="${comp}"/></build></model>`;
  return core.zipStore([
    { name: '[Content_Types].xml', data: enc('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>') },
    { name: '_rels/.rels', data: enc('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>') },
    { name: '3D/3dmodel.model', data: enc(model) },
  ]);
}

const slug = p => [p.main, p.top, p.bottom].filter(Boolean).join('_').replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'plate';

// Zip: 3MF (2 parts) + base/raised STLs + work order.
async function plateZip(opts) {
  const p = await build(opts), tag = `${p.size}_${slug(p)}`;
  const enc = s => new TextEncoder().encode(s);
  const wo = `WORK ORDER - License plate ${p.size}\n${opts.ref ? 'Order ' + opts.ref + '  |  ' : ''}${new Date().toLocaleDateString('en-US')}\n\n` +
    `Top:    ${p.top || '(none)'}\nPlate:  ${p.main}\nBottom: ${p.bottom || '(none)'}\n` +
    `Colors: ${opts.colors || '(see order)'}  |  Qty: ${opts.qty || 1}\nSize:   ${p.S.label}\nFilament est: ${p.grams.toFixed(1)} g each\n\n` +
    `Bambu Studio: open ${tag}.3mf (one object, 2 parts) and set part colors,\n` +
    `or drag both STLs in together and answer Yes to "load as a single object with multiple parts".\n` +
    `Part 1 base = plate color. Part 2 raised = border + letters.\n`;
  const files = [
    { name: `${tag}.3mf`, data: threeMF([{ name: 'base', mesh: p.base }, { name: 'raised', mesh: p.raised }]) },
    { name: `${tag}_base.stl`, data: core.stlBinary(triList(p.base), 'plate base') },
    { name: `${tag}_raised.stl`, data: core.stlBinary(triList(p.raised), 'plate raised') },
    { name: 'work_order.txt', data: enc(wo) },
  ];
  return { name: `plate_${tag}.zip`, data: Buffer.from(core.zipStore(files)), grams: p.grams };
}

async function preview(opts) { const p = await build(opts); return { svg: p.svg, grams: p.grams, main: p.main, top: p.top, bottom: p.bottom }; }

module.exports = { SIZES, LIMITS, build, plateZip, preview, clean };
