// Read print time + grams straight from sliced files so Eric never types them.
// Supports Bambu Studio / Orca ".gcode.3mf" (Export plate sliced file) and plain .gcode.
import fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { rows, q, one, logAction } from '../db.js';

function parseDuration(s) {
  // "1d 2h 3m 4s" | "2h 3m" | "45m 10s"
  let t = 0;
  for (const [, n, u] of String(s).matchAll(/(\d+(?:\.\d+)?)\s*([dhms])/g)) t += Number(n) * { d: 86400, h: 3600, m: 60, s: 1 }[u];
  return t;
}

export function parseGcodeHeader(text) {
  const head = text.slice(0, 200_000) + '\n' + text.slice(-60_000);
  let secs = null, grams = null, material = null, color = null;
  const t1 = head.match(/;\s*(?:total estimated time|estimated printing time \(normal mode\)|model printing time)\s*[:=]\s*([^\n;]+)/i);
  if (t1) secs = parseDuration(t1[1]);
  const g1 = head.match(/;\s*(?:total filament weight \[g\]|filament used \[g\]|total filament used \[g\])\s*[:=]\s*([\d.,\s]+)/i);
  if (g1) grams = g1[1].split(/[,\s]+/).filter(Boolean).reduce((a, b) => a + Number(b), 0);
  const m1 = head.match(/;\s*filament_type\s*=\s*([^\n;]+)/i);
  if (m1) material = m1[1].split(/[;,]/)[0].trim();
  const c1 = head.match(/;\s*filament_colou?r\s*=\s*([^\n]+)/i);
  if (c1) color = c1[1].split(/[;,]/)[0].trim();
  return { seconds: secs, grams, material, color };
}

export function parse3mf(buf) {
  const zip = new AdmZip(buf);
  const info = zip.getEntry('Metadata/slice_info.config');
  const plates = [];
  if (info) {
    const xml = info.getData().toString('utf8');
    for (const block of xml.split(/<plate>/).slice(1)) {
      const meta = k => (block.match(new RegExp(`key="${k}"\\s+value="([^"]*)"`)) || [])[1];
      const fil = [...block.matchAll(/<filament [^>]*type="([^"]*)"[^>]*color="([^"]*)"[^>]*used_g="([^"]*)"/g)];
      const objects = new Set([...block.matchAll(/<object [^>]*identify_id="([^"]*)"[^>]*name="([^"]*)"[^>]*skipped="false"/g)].map(m => m[1]));
      const objectNames = [...block.matchAll(/<object [^>]*name="([^"]*)"/g)].map(m => m[1]);
      plates.push({
        index: Number(meta('index') || plates.length + 1),
        seconds: Number(meta('prediction') || 0),
        grams: Number(meta('weight') || fil.reduce((a, f) => a + Number(f[3] || 0), 0)),
        material: fil[0]?.[1] || null,
        color_hex: fil[0]?.[2] || null,
        objects: objects.size || objectNames.length || 1,
        object_names: objectNames
      });
    }
  }
  if (!plates.length) {
    const g = zip.getEntries().find(e => /\.gcode$/i.test(e.entryName));
    if (g) { const h = parseGcodeHeader(g.getData().toString('utf8')); plates.push({ index: 1, ...h, objects: 1, object_names: [] }); }
  }
  return plates;
}

export function parseSlicedFile(file) {
  const buf = fs.readFileSync(file);
  if (/\.3mf$/i.test(file)) return parse3mf(buf);
  return [{ index: 1, ...parseGcodeHeader(buf.toString('utf8')), objects: 1, object_names: [] }];
}

const norm = s => String(s || '').toLowerCase().replace(/\.gcode|\.3mf|\.stl/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

// file-name noise that says nothing about which product it is
const NOISE = new Set(['stl', 'print', 'printed', 'final', 'copy', 'new', 'old', 'rev', 'the', 'for', 'and', 'with', 'plate', 'model', 'part', 'test', 'fixed', 'smooth']);
/** Pure (tested): product words from a file name or title, with plurals folded and adjacent pairs joined (cup holder = cupholder). */
export function tokens(s) {
  const raw = String(s || '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/\.(gcode\.3mf|3mf|stl|gcode|obj)$/g, '')
    .split(/[^a-z0-9]+/).filter(Boolean)
    .filter(w => !NOISE.has(w) && !/^v\d+$/.test(w) && !/^\d{1,2}$/.test(w) && !/^\d+(mm|in)$/.test(w))
    .map(w => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w));
  const set = new Set(raw.filter(w => w.length > 2 || /^\d{4}$/.test(w)));
  for (let i = 0; i + 1 < raw.length; i++) set.add(raw[i] + raw[i + 1]);
  return set;
}

// vehicle/fitment words say which vehicle, not which product: they only count alongside a product word
const FITMENT = new Set(['toyota', 'rav4', 'rav', 'tacoma', '4runner', 'mr2', 'tundra', 'gen', 'honda', 'ford', 'jeep', 'chevy', 'dodge', 'nissan', 'subaru', 'truck', 'car', 'door', 'dr', 'front', 'rear', 'left', 'right', 'lh', 'rh', 'lf', 'rf', 'driver', 'passenger', 'xa10']);
const isContext = w => /^\d{4}$/.test(w) || FITMENT.has(w) || [...FITMENT].some(f => w.startsWith(f) && FITMENT.has(w.slice(f.length))) || /^\d{4}(toyota|rav4|rav)$/.test(w);

/** Pure (tested): share of the file's product words found in a product title (0-1) and how many hits. */
export function matchScore(fileTokens, nameTokens) {
  const ident = [...fileTokens].filter(w => !isContext(w));
  const identHits = ident.filter(w => nameTokens.has(w));
  const ctxHits = [...fileTokens].filter(w => isContext(w) && nameTokens.has(w));
  // the file's own product words (pair tokens like "rearcupholder" are matching aids, not extra words)
  const singleWords = ident.filter(w => ![...fileTokens].some(a => a !== w && w.startsWith(a) && fileTokens.has(w.slice(a.length))));
  if (!identHits.length) return { score: 0, hits: 0 };
  const covered = singleWords.filter(w => nameTokens.has(w) || identHits.some(h => h.includes(w))).length;
  return { score: covered / Math.max(1, Math.min(singleWords.length, 6)), hits: identHits.length + ctxHits.length };
}

export async function matchSku(fileBase) {
  const all = await rows(`SELECT s.id, s.sku_code, s.variant, s.product_id, p.name FROM skus s LEFT JOIN products p ON p.id=s.product_id WHERE s.active AND NOT s.digital`);
  const b = norm(fileBase);
  const exact = all.filter(s => norm(s.sku_code) === b);
  if (exact.length) return { skus: exact, confidence: 1 };
  // a link Eric made once for this file name
  const alias = await one(`SELECT product_id FROM model_aliases WHERE name_norm=$1`, [b]).catch(() => null);
  if (alias) { const sk = all.filter(s => s.product_id === alias.product_id); if (sk.length) return { skus: sk, confidence: 1, alias: true }; }
  const ft = tokens(fileBase);
  const scored = all.map(s => {
    const m = matchScore(ft, tokens(s.name));
    const varW = tokens(s.variant); varW.delete('default');
    return { s, score: m.score, hits: m.hits, hitVar: [...ft].filter(w => varW.has(w)).length };
  }).sort((a, b) => b.score - a.score || b.hits - a.hits || b.hitVar - a.hitVar);
  const top = scored[0];
  // confident: covers most of the file's words with 2+ real words, and clearly beats the next product
  const next = scored.find(x => x.s.product_id !== top?.s.product_id);
  if (!top || top.score < 0.6 || top.hits < 2 || (next && next.score >= top.score && next.hits >= top.hits)) return { skus: [], confidence: top?.score ?? 0, best: top?.s };
  // Same part in different colors shares geometry: apply to every variant of the product,
  // unless the file name names a specific variant.
  const sameProduct = scored.filter(x => x.s.product_id === top.s.product_id && x.score === top.score);
  const named = sameProduct.filter(x => x.hitVar > 0);
  return { skus: (named.length ? named : sameProduct).map(x => x.s), confidence: top.score };
}

/** Apply sliced data to a SKU. If skuCode is omitted, match by file name. */
export async function ingestSlicedFile(file, { skuCode, plate = 1, unitsOnPlate, displayName } = {}) {
  const name = displayName || path.basename(file).replace(/^\d{10,}-/, '');
  const plates = parseSlicedFile(file);
  const p = plates.find(x => x.index === plate) || plates[0];
  if (!p || !p.seconds) return { file: name, ok: false, reason: 'no print time found in file' };
  let skus;
  if (skuCode) skus = await rows('SELECT id, sku_code FROM skus WHERE sku_code=$1', [skuCode]);
  else {
    const m = await matchSku(name);
    skus = m.skus;
    if (!skus.length) return { file: name, ok: false, reason: `no confident SKU match${m.best ? ` (closest: ${m.best.name})` : ''}; rename the file to the SKU code or pass --sku` };
  }
  if (!skus.length) return { file: name, ok: false, reason: `sku ${skuCode} not found` };
  const units = unitsOnPlate || p.objects || 1;
  const perMin = Math.round(p.seconds / 60 / units * 10) / 10;
  const perG = Math.round(p.grams / units * 10) / 10;
  const mat = p.material ? p.material.replace(/[- ].*$/, '').toUpperCase() : null;
  for (const sku of skus) {
    await q(`UPDATE skus SET print_minutes=$2, grams=$3, units_per_plate=$4, data_source='slicer', material = COALESCE($5, material) WHERE id=$1`,
      [sku.id, perMin, perG, units, mat]);
  }
  const codes = skus.map(s => s.sku_code);
  await logAction('slicer', 'sku_print_data', { skus: codes, perMin, perG, units, file: name });
  return { file: name, ok: true, sku: codes.length > 1 ? `${codes.length} variants` : codes[0], skus: codes, print_minutes: perMin, grams: perG, units_per_plate: units };
}

/** Watch a folder (e.g. your Bambu export folder on the always-on PC) and ingest new sliced files. */
export function watchFolder(dir, onResult = console.log) {
  const seen = new Map();
  const scan = async () => {
    for (const f of fs.readdirSync(dir)) {
      if (!/\.(gcode|3mf)$/i.test(f)) continue;
      const full = path.join(dir, f), m = fs.statSync(full).mtimeMs;
      if (seen.get(full) === m) continue;
      seen.set(full, m);
      try { onResult(await ingestSlicedFile(full)); } catch (e) { onResult({ file: f, ok: false, reason: e.message }); }
    }
  };
  scan();
  return setInterval(scan, 15_000);
}
