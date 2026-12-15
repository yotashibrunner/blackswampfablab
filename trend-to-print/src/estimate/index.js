// Material + print-time estimates from a model's geometry, so SKUs have numbers without slicing.
// Grams: shell (walls/top/bottom) + sparse infill, fitted against PrusaSlicer at Bambu-like defaults
// (2 walls, 15% infill, 0.2 mm): ~5% average error. Time: linear in grams/height/area, then scaled to Eric's
// printers from every sliced .gcode.3mf the PC finds (Bambu's own prediction + the mesh in the same file).
import { q, one, rows, logAction } from '../db.js';
import { measureFile } from './mesh.js';
import { matchSku } from '../ingest/slicer.js';

const nameNorm = n => String(n || '').toLowerCase().replace(/\.gcode|\.3mf|\.stl/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

export const DENSITY = { PLA: 1.24, PETG: 1.27, ABS: 1.04, ASA: 1.07, TPU: 1.21, PC: 1.2, PA: 1.14 };
export const BASE = { shell_mm: 0.86, infill: 0.155, time: [-4.79, 2.612, 0.276, 0.324], speed: 0.45 }; // speed: Bambu vs the fit profile, before calibration

const median = a => { const s = [...a].sort((x, y) => x - y); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/** Pure (tested). metrics from mesh.js; calib from calibrate(). Totals for the whole model/plate. */
export function estimate(m, { material = 'PLA', calib = {} } = {}) {
  if (!m || !m.volume_cm3) return null;
  const rho = DENSITY[String(material).toUpperCase()] || DENSITY.PLA;
  const shell = Math.min(m.volume_cm3, m.area_cm2 * BASE.shell_mm / 10);
  const rawG = rho * (shell + BASE.infill * Math.max(0, m.volume_cm3 - shell));
  const grams = rawG * (calib.grams_k || 1);
  const [a, b, c, d] = BASE.time;
  const rawMin = Math.max(4, a + b * rawG + c * m.height_mm + d * m.area_cm2) * BASE.speed;
  const minutes = rawMin * (calib.time_k || 1);
  const n = calib.samples || 0;
  return { grams: Math.round(grams * 10) / 10, minutes: Math.round(minutes), confidence: n >= 3 ? 'calibrated' : 'rough',
    range_pct: { grams: n >= 3 ? Math.round((calib.grams_err || 0.08) * 100) : 15, minutes: n >= 3 ? Math.round((calib.time_err || 0.15) * 100) : 40 } };
}

/** Pure (tested). pairs: [{metrics, grams, minutes, material}] from sliced files -> per-shop correction factors. */
export function calibrate(pairs) {
  const ok = pairs.filter(p => p.metrics?.volume_cm3 > 0 && p.grams > 0 && p.minutes > 0);
  if (!ok.length) return { samples: 0 };
  const base = ok.map(p => ({ p, e: estimate(p.metrics, { material: p.material }) }));
  const gr = base.map(x => x.p.grams / x.e.grams), tr = base.map(x => x.p.minutes / x.e.minutes);
  const grams_k = clamp(median(gr), 0.5, 2), time_k = clamp(median(tr), 0.2, 5);
  const err = (r, k) => median(r.map(x => Math.abs(x / k - 1)));
  return { samples: ok.length, grams_k: Math.round(grams_k * 1000) / 1000, time_k: Math.round(time_k * 1000) / 1000,
    grams_err: Math.round(err(gr, grams_k) * 1000) / 1000, time_err: Math.round(err(tr, time_k) * 1000) / 1000, at: new Date().toISOString() };
}

export async function getCalib() { return (await one(`SELECT value FROM settings WHERE key='estimate_calibration'`))?.value || {}; }

export async function recalibrate() {
  const pairs = (await rows(`SELECT metrics, sliced FROM models WHERE sliced IS NOT NULL AND metrics IS NOT NULL ORDER BY seen_at DESC LIMIT 200`))
    .map(r => ({ metrics: r.metrics, grams: Number(r.sliced.grams), minutes: Number(r.sliced.seconds) / 60, material: r.sliced.material?.replace(/[- ].*$/, '').toUpperCase() || 'PLA' }));
  const c = calibrate(pairs);
  await q(`INSERT INTO settings(key, value) VALUES ('estimate_calibration', $1) ON CONFLICT (key) DO UPDATE SET value=$1`, [JSON.stringify(c)]);
  return c;
}

/** Fill a SKU only when it has no better data (never overwrites slicer, manual or learned numbers). */
async function applyToSkus(skus, perUnit, source) {
  const done = [];
  for (const s of skus) {
    const r = await one(`UPDATE skus SET print_minutes=$2, grams=$3, data_source=$4, units_per_plate = COALESCE($5, units_per_plate)
                         WHERE id=$1 AND (data_source IN ('unset','brief','estimate') OR ($4='slicer' AND data_source <> 'manual') OR print_minutes IS NULL)
                         RETURNING sku_code`, [s.id, perUnit.minutes, perUnit.grams, source, perUnit.units || null]);
    if (r) done.push(r.sku_code);
  }
  return done;
}

/**
 * Store models the PC found (numbers only, files stay put), match them to SKUs, and fill missing print data.
 * Sliced .gcode.3mf files carry Bambu's real time and grams: they set the SKU exactly and calibrate the estimator.
 */
export async function ingestModels(list) {
  const out = { stored: 0, matched: [], filled: [], sliced: 0 };
  for (const m of list.slice(0, 500)) {
    if (!m?.sha || !m.metrics) continue;
    const r = await one(`INSERT INTO models(sha, name, path, bytes, mtime, metrics, sliced, source) VALUES ($1,$2,$3,$4,to_timestamp($5/1000.0),$6,$7,'pc')
                         ON CONFLICT (sha) DO UPDATE SET name=EXCLUDED.name, path=EXCLUDED.path, seen_at=now(), sliced=COALESCE(EXCLUDED.sliced, models.sliced)
                         RETURNING id, sku_ids`, [m.sha, String(m.name).slice(0, 300), String(m.path || '').slice(0, 600), m.bytes || null, m.mtime || Date.now(), JSON.stringify(m.metrics), m.sliced ? JSON.stringify(m.sliced) : null]);
    out.stored++; if (m.sliced) out.sliced++;
  }
  if (out.sliced) await recalibrate();
  const calib = await getCalib();
  // match + fill, newest files first so the latest version of a part wins
  for (const md of await rows(`SELECT * FROM models WHERE seen_at > now() - interval '10 minutes' ORDER BY mtime DESC NULLS LAST`)) {
    const { skus, best } = await matchSku(md.name.replace(/\.(gcode\.)?3mf$|\.stl$/i, ''));
    if (!skus.length) { out.unmatched = (out.unmatched || 0) + 1; continue; }
    out.matched.push(md.name);
    out.filled.push(...await applyModel(md, skus, calib));
  }
  return out;
}

async function applyModel(md, skus, calib) {
  await q(`UPDATE models SET sku_ids=$2 WHERE id=$1`, [md.id, skus.map(s => s.id)]);
  let per, source;
  if (md.sliced?.seconds) {
    const n = Math.max(1, Number(md.sliced.objects) || 1);
    per = { minutes: Math.round(md.sliced.seconds / 60 / n * 10) / 10, grams: Math.round(md.sliced.grams / n * 10) / 10, units: n }; source = 'slicer';
  } else {
    const mat = (await one(`SELECT material FROM skus WHERE id=$1`, [skus[0].id]))?.material;
    const e = estimate(md.metrics, { material: mat, calib }); per = { minutes: e.minutes, grams: e.grams }; source = 'estimate';
  }
  const filled = await applyToSkus(skus, per, source);
  if (filled.length) await logAction('estimator', 'sku_print_data', { file: md.name, source, ...per, skus: filled });
  return filled;
}

/** Try again on every stored file that has no SKU yet (new listings, smarter matching, links Eric made). */
export async function rematchModels() {
  const calib = await getCalib(), out = { checked: 0, matched: [], filled: [] };
  for (const md of await rows(`SELECT * FROM models WHERE sku_ids IS NULL OR cardinality(sku_ids)=0 ORDER BY mtime DESC NULLS LAST LIMIT 2000`)) {
    out.checked++;
    const { skus } = await matchSku(md.name.replace(/\.(gcode\.)?3mf$|\.stl$/i, ''));
    if (!skus.length) continue;
    out.matched.push(md.name);
    out.filled.push(...await applyModel(md, skus, calib));
  }
  return out;
}

/** Eric links a file to a product once; same-named files match automatically after that. */
export async function linkModel(modelId, productId) {
  const md = await one(`SELECT * FROM models WHERE id=$1`, [modelId]);
  if (!md) throw new Error('model not found');
  const skus = await rows(`SELECT id, sku_code FROM skus WHERE product_id=$1 AND active AND NOT digital`, [productId]);
  if (!skus.length) throw new Error('that product has no active printed SKU');
  await q(`INSERT INTO model_aliases(name_norm, product_id) VALUES ($1,$2) ON CONFLICT (name_norm) DO UPDATE SET product_id=EXCLUDED.product_id`, [nameNorm(md.name.replace(/\.(gcode\.)?3mf$|\.stl$/i, '')), productId]);
  const filled = await applyModel(md, skus, await getCalib());
  await logAction('eric', 'model_linked', { model: md.name, product: productId, filled });
  return { linked: md.name, skus: skus.map(s => s.sku_code), filled };
}

/** One-off estimate for an uploaded STL/3MF (dashboard, quotes). */
export async function estimateBuffer(buf, name, material = 'PLA') {
  const { metrics, sliced } = measureFile(buf, name);
  if (!metrics) throw new Error('No mesh found in that file');
  const e = estimate(metrics, { material, calib: await getCalib() });
  return { name, metrics, estimate: e, sliced: sliced ? { minutes: Math.round(sliced.seconds / 60), grams: sliced.grams, objects: sliced.objects } : null };
}
