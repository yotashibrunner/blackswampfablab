// Gridfinity bins (sold individually) and custom-fitted drawer layouts.
// Prices and colors are edited in Admin > Settings.
const { getSetting } = require('./db');

const UNIT_MM = 42;               // Gridfinity grid pitch
const MIN_HEIGHT_IN = 1.9;        // 6U bin on a baseplate needs about this much inside height
const STYLES = ['Scoop front', 'Flat front'];

const dollarsToCents = v => Math.round(parseFloat(String(v).replace(/[$,]/g, '')) * 100) || 0;

function config() {
  const sizes = String(getSetting('bin_prices') || '').split('\n').map(l => l.trim()).filter(Boolean).map(l => {
    const [size, price] = l.split('|').map(x => x.trim());
    const [a, b] = size.split('x').map(n => parseInt(n, 10));
    return { size, w: a, d: b, price: dollarsToCents(price) };
  }).filter(s => s.w > 0 && s.d > 0 && s.price > 0);
  const colors = String(getSetting('bin_colors') || '').split(',').map(s => s.trim()).filter(Boolean);
  return {
    sizes, colors, styles: STYLES, unitMm: UNIT_MM, minHeightIn: MIN_HEIGHT_IN,
    rateFull: dollarsToCents(getSetting('drawer_rate_full')),
    ratePlate: dollarsToCents(getSetting('drawer_rate_plate')),
    rateMagnets: dollarsToCents(getSetting('drawer_rate_magnets')),
    min: dollarsToCents(getSetting('drawer_min')),
    plate: plateOpts(),
  };
}

const core = require('../public/baseplate-core.js');

// Baseplate settings shared with the Baseplate Builder: max tile (bed) size,
// fit clearance and floor, all in mm.
function plateOpts() {
  const num = (k, d) => { const v = parseFloat(getSetting(k)); return Number.isFinite(v) ? v : d; };
  return { bed: num('gf_bed', 250), fit: num('gf_fit', 1), floor: num('gf_floor', 0) };
}

// w = width across the front, d = depth front to back, inches.
function drawerPlan(wIn, dIn, opts = plateOpts()) {
  const p = core.plan(wIn * 25.4, dIn * 25.4, opts);
  if (!p.error) p.grams = core.plateGrams(p);
  return p;
}

function drawerPrice(cfg, wIn, dIn, fill, magnets) {
  const area = (wIn * dIn) / 144;
  const rate = (fill === 'plate' ? cfg.ratePlate : cfg.rateFull) + (magnets ? cfg.rateMagnets : 0);
  return Math.max(cfg.min, Math.round(rate * area));
}

function priceBin(it) {
  const cfg = config();
  const s = cfg.sizes.find(x => x.size === it.size);
  if (!s) return { error: 'That bin size is no longer available' };
  const color = cfg.colors.includes(it.color) ? it.color : null;
  if (!color) return { error: 'Pick a rim color for your bin' };
  const style = STYLES.includes(it.style) ? it.style : STYLES[0];
  const qty = Math.min(200, Math.max(1, parseInt(it.qty, 10) || 1));
  return {
    product_id: null, kind: 'bin', link: '/gridfinity#bins', variant: 'physical',
    title: `Gridfinity bin ${s.size}`, qty, unit: s.price,
    desc: `${color} rim, ${style.toLowerCase()}, 6U tall`,
  };
}

function priceDrawer(it) {
  const cfg = config();
  const r = n => Math.round(Number(n) * 100) / 100;
  const w = r(it.w), d = r(it.d), h = r(it.h);
  if (!(w >= 3 && w <= 72 && d >= 3 && d <= 72)) return { error: 'Drawer width and depth must be between 3 and 72 inches' };
  if (!(h > 0 && h <= 24)) return { error: 'Enter the inside height of the drawer' };
  const fill = it.fill === 'plate' ? 'plate' : 'full';
  if (fill === 'full' && h < MIN_HEIGHT_IN) return { error: `A ${h}" deep drawer is too shallow for 6U bins (needs ${MIN_HEIGHT_IN}"). Choose baseplate only.` };
  const opts = plateOpts();
  const g = drawerPlan(w, d, opts);
  if (g.error) return { error: g.error };
  const magnets = !!it.magnets && it.magnets !== '0';
  const color = cfg.colors.includes(it.color) ? it.color : cfg.colors[0];
  const style = STYLES.includes(it.style) ? it.style : STYLES[0];
  const qty = Math.min(20, Math.max(1, parseInt(it.qty, 10) || 1));
  const notes = it.notes ? String(it.notes).slice(0, 300) : '';
  const parts = [
    `${w}" x ${d}" x ${h}" inside`,
    `${g.nx} x ${g.ny} grid (${g.nx * g.ny} squares), ${g.tiles.length} baseplate tile${g.tiles.length > 1 ? 's' : ''}, border ${g.padx.toFixed(1)} / ${g.pady.toFixed(1)} mm`,
    fill === 'full' ? `baseplate + bins, ${color} rims, ${style.toLowerCase()}` : 'baseplate only',
  ];
  if (magnets) parts.push('magnets installed');
  if (notes) parts.push(`Stores: ${notes}`);
  return {
    product_id: null, kind: 'drawer', link: '/gridfinity#drawer', variant: 'physical',
    title: fill === 'full' ? 'Custom Gridfinity drawer' : 'Custom Gridfinity baseplate',
    qty, unit: drawerPrice(cfg, w, d, fill, magnets), desc: parts.join('; '),
    spec: { w, d, h, fill, color, style, magnets, notes, ...opts },
  };
}

// Build the same zip the Baseplate Builder downloads: one STL per tile,
// README.txt and work_order.txt. `line` is a stored drawer order line.
function drawerZip(line, orderNumber) {
  const sp = line.spec;
  if (!sp) return null;
  const opts = { bed: sp.bed, fit: sp.fit, floor: sp.floor };
  const p = core.plan(sp.w * 25.4, sp.d * 25.4, opts);
  if (p.error) return null;
  const grams = core.plateGrams(p);
  const tag = Math.round(p.L + opts.fit) + 'x' + Math.round(p.W + opts.fit) + 'mm';
  const enc = s => new TextEncoder().encode(s);
  const din = v => (v / 25.4).toFixed(1) + '"';
  const tileLine = t => `R${t.row}-C${t.col}: ${t.cx}x${t.cy} squares, ${t.w.toFixed(1)} x ${t.h.toFixed(1)} mm`;
  const files = p.tiles.map(t => ({ name: `baseplate_${tag}_R${t.row}-C${t.col}_${t.cx}x${t.cy}.stl`, data: core.stlBinary(core.tileMesh(t, p.floor), `R${t.row}C${t.col}`) }));
  const readme = `Gridfinity baseplate for drawer ${tag}\nGrid ${p.nx} x ${p.ny}, ${p.tiles.length} tiles. Tile R1-C1 is the front-left corner.\n` + p.tiles.map(tileLine).join('\n') + '\n';
  const wo = `WORK ORDER - Gridfinity drawer organizer\nOrder ${orderNumber || ''}  |  ${new Date().toLocaleDateString('en-US')}\n\n` +
    `Drawer inside: ${din(p.L + opts.fit)} x ${din(p.W + opts.fit)} (${(p.L + opts.fit).toFixed(1)} x ${(p.W + opts.fit).toFixed(1)} mm), height ${sp.h}"  |  Qty: ${line.qty}\n` +
    `Grid: ${p.nx} x ${p.ny} (${p.nx * p.ny} squares), border ${p.padx.toFixed(1)} / ${p.pady.toFixed(1)} mm\n` +
    `Fill: ${sp.fill === 'full' ? `baseplate + bins, ${sp.color} rims, ${String(sp.style).toLowerCase()}` : 'baseplate only'}${sp.magnets ? ', magnets installed' : ''}\n` +
    `Floor: ${p.floor ? p.floor + ' mm' : 'open frame'}  |  Fit clearance: ${opts.fit} mm  |  Max tile: ${opts.bed} mm\n` +
    (sp.notes ? `Stores: ${sp.notes}\n` : '') +
    `\nBASEPLATE TILES (per drawer)\n` + p.tiles.map(t => '[ ] ' + tileLine(t)).join('\n') +
    (sp.fill === 'full' ? `\n\nBINS (per drawer): ${p.nx * p.ny} squares to fill, layout to confirm with customer\n` : '\n') +
    (sp.magnets ? `Magnets: ${p.nx * p.ny * 4 * line.qty} total (6x2 mm)\n` : '') +
    `\nBaseplate filament est: ${(grams * line.qty / 1000).toFixed(2)} kg\n`;
  files.push({ name: 'README.txt', data: enc(readme) }, { name: 'work_order.txt', data: enc(wo) });
  return { name: `gridfinity_baseplate_${tag}.zip`, data: Buffer.from(core.zipStore(files)) };
}

module.exports = { config, plateOpts, drawerPlan, drawerPrice, drawerZip, priceBin, priceDrawer, STYLES };
