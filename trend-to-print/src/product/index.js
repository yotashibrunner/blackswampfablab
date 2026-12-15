// Phase 3 product machine: GO -> brief -> design (PC radar: brief writer + parametric bases + render/critique)
// -> prototype print job -> photographed, inside 48 hours. Plus the scan library.
import crypto from 'node:crypto';
import { q, one, rows, tx, logAction } from '../db.js';
import { fillPlate } from '../queue/planner.js';
import { getSettings } from '../settings.js';
import { tokens, norm } from '../signals/text.js';
import { publicUrl } from '../opps/index.js';

export const STAGES = ['brief', 'designing', 'designed', 'printing', 'printed', 'photographed', 'listed', 'rejected'];
const OPEN = ['brief', 'designing', 'designed', 'printing', 'printed'];

export async function setStage(id, stage, extra = {}) {
  if (!STAGES.includes(stage)) throw new Error(`bad stage ${stage}`);
  const sets = ['stage=$2', `stage_at = stage_at || jsonb_build_object($2::text, now())`, 'updated_at=now()'];
  const vals = [id, stage];
  for (const [k, v] of Object.entries(extra)) { vals.push(v); sets.push(`${k}=$${vals.length}`); }
  const b = await one(`UPDATE briefs SET ${sets.join(', ')} WHERE id=$1 RETURNING id, stage, opportunity_id`, vals);
  await logAction('product', 'brief_stage', { id, stage });
  return b;
}

/** Briefs for the PC radar to design. Stale "designing" ones (PC died mid-run) are handed out again, 3 tries max. */
export async function pendingBriefs(limit = 3) {
  const list = await rows(`
    SELECT b.id, b.problem, b.must_haves, b.price_target, b.print_limits, b.attempts,
           o.keyword, o.idea, o.features, o.rationale
    FROM briefs b JOIN opportunities o ON o.id=b.opportunity_id
    WHERE (b.stage='brief' OR (b.stage='designing' AND b.updated_at < now() - interval '6 hours')) AND b.attempts < 3
    ORDER BY b.created_at LIMIT $1`, [limit]);
  for (const b of list) {
    await q(`UPDATE briefs SET stage='designing', attempts=attempts+1, updated_at=now(), stage_at = stage_at || jsonb_build_object('designing', now()) WHERE id=$1`, [b.id]);
    b.pains = (await rows(`SELECT quote FROM pain_points p JOIN briefs x ON x.opportunity_id=p.opportunity_id WHERE x.id=$1 ORDER BY frequency DESC LIMIT 5`, [b.id])).map(p => p.quote);
  }
  return list;
}

/** Shot list for the photo station, specific to this product. Pure (tested). */
export function shotList(spec = {}) {
  const fits = spec.interfaces_with && !/^none$/i.test(spec.interfaces_with) ? spec.interfaces_with : null;
  return [
    'Hero: 3/4 angle on the white sweep, both lights at 45°, fills 80% of frame',
    'Straight-on front and side (clean silhouettes for the listing grid)',
    fits ? `In use: installed on / holding the ${fits}` : 'In use: in its real setting, hands in frame if it is handheld',
    'Scale: next to a hand, a coin or a ruler',
    (spec.features || [])[0] ? `Detail close-up: ${spec.features[0]}` : 'Detail close-up: the feature that sells it',
    'Color/variant lineup (all options side by side)',
    'What is in the box (part + screws/tape/insert card)'
  ].map(shot => ({ shot, done: false }));
}

/** Store the radar's result. ok=false -> rejected with a reason; ok=true -> product + SKU + prototype job. */
export async function acceptDesign(id, r) {
  const b = await one('SELECT * FROM briefs WHERE id=$1', [id]);
  if (!b) throw new Error('brief not found');
  if (!r.ok) {
    await setStage(id, 'rejected', { reject_reason: String(r.reason || 'design failed').slice(0, 500), spec: r.brief ? JSON.stringify(r.brief) : null });
    return { rejected: true };
  }
  const spec = r.brief || {};
  const s = await getSettings();
  // measure the real STL: beats the designer's guess at hours/grams
  let geo = null;
  if (r.stl_b64) {
    try {
      const { estimateBuffer } = await import('../estimate/index.js');
      const mat = ['PLA', 'PETG', 'TPU', 'ASA', 'ABS'].find(m => String(spec.material || '').toUpperCase().startsWith(m)) || 'PLA';
      geo = (await estimateBuffer(Buffer.from(r.stl_b64, 'base64'), 'brief.stl', mat)).estimate;
      if (geo) Object.assign(spec, { est_print_hours: Math.round(geo.minutes / 6) / 10, est_grams: geo.grams, estimate: geo });
    } catch { /* keep the designer's numbers */ }
  }
  return tx(async c => {
    const stl = r.stl_b64 ? Buffer.from(r.stl_b64, 'base64') : null;
    const png = r.png_b64 ? Buffer.from(r.png_b64, 'base64') : null;
    const name = String(spec.product_name || b.problem || `Brief ${id}`).slice(0, 120);
    const material = ['PLA', 'PETG', 'TPU', 'ASA', 'ABS'].find(m => String(spec.material || '').toUpperCase().startsWith(m)) || 'PLA';
    const productId = b.product_id || (await c.query(`INSERT INTO products(name, brief_id, design_file, parametric, material, status) VALUES ($1,$2,$3,$4,$5,'watch') RETURNING id`,
      [name, id, `hub:brief/${id}`, Boolean(r.base), material])).rows[0].id;
    const minutes = Number(spec.est_print_hours) > 0 ? Math.round(Number(spec.est_print_hours) * 60) : null;
    const grams = Number(spec.est_grams) > 0 ? Number(spec.est_grams) : null;
    const skuId = b.sku_id || (await c.query(`INSERT INTO skus(product_id, sku_code, variant, material, color, print_minutes, grams, units_per_plate, price, data_source)
      VALUES ($1,$2,'prototype',$3,'Black',$4,$5,1,$6,$7) ON CONFLICT (sku_code) DO UPDATE SET print_minutes=EXCLUDED.print_minutes RETURNING id`,
      [productId, `PROTO-${id}`, material, minutes, grams, Number(spec.price_usd) || b.price_target || null, geo ? 'estimate' : 'brief'])).rows[0].id;
    const qty = 2; // prototype to test-fit + one clean sample for photos
    const em = (minutes || 60) * qty, eg = (grams || 30) * qty * s.waste_factor;
    const job = (await c.query(`INSERT INTO print_jobs(sku_id, qty, tier, material, color, est_minutes, est_grams, reason)
      VALUES ($1,$2,3,$3,'Black',$4,$5,$6) RETURNING id`, [skuId, qty, material, em, eg, `launch: brief #${id} prototype + photo sample`])).rows[0].id;
    await c.query(`UPDATE briefs SET spec=$2, design=$3, stl=$4, scad=$5, preview_png=$6, product_id=$7, sku_id=$8, shot_list=$9,
                     stage='printing', stage_at = stage_at || jsonb_build_object('designed', now(), 'printing', now()), updated_at=now()
                   WHERE id=$1`,
      [id, JSON.stringify(spec), JSON.stringify({ scores: r.scores || null, size: r.size || null, issues: r.issues || null, base: r.base || null, file: r.file || null, route: r.route || 'cad', print_report: r.print_report || null }),
       stl, r.scad || null, png, productId, skuId, JSON.stringify(shotList(spec))]);
    await c.query(`INSERT INTO action_log(actor, action, detail) VALUES ('product','design_accepted',$1)`, [{ id, product: name, job }]);
    return { productId, skuId, job, name };
  });
}

const secret = () => process.env.DASHBOARD_PASSWORD || process.env.TELEGRAM_BOT_TOKEN || process.env.ETSY_SHARED_SECRET || 'dev';
export const briefSig = (id, a) => crypto.createHmac('sha256', secret()).update(`brief:${id}:${a}`).digest('hex').slice(0, 24);
export const briefUrl = (id, a) => `${publicUrl()}/b/${id}/${a}?s=${briefSig(id, a)}`;

/** Called when any print job finishes: a finished prototype job moves its brief to "printed". */
export async function onJobDone(job) {
  const m = String(job.reason || '').match(/^launch: brief #(\d+)/);
  if (!m) return null;
  const b = await one(`SELECT id, stage, spec, shot_list FROM briefs WHERE id=$1`, [Number(m[1])]);
  if (!b || !['printing', 'designed'].includes(b.stage)) return null;
  await setStage(b.id, 'printed');
  return b;
}

export const hoursLeft = b => b.due_at ? Math.round((new Date(b.due_at) - Date.now()) / 36e5) : null;

/** Briefs that are close to (or past) the 48h promise and not photographed yet. */
export async function stalledBriefs() {
  return rows(`SELECT b.id, b.stage, b.due_at, b.spec->>'product_name' AS name, o.keyword FROM briefs b JOIN opportunities o ON o.id=b.opportunity_id
               WHERE b.stage = ANY($1) AND b.due_at < now() + interval '12 hours' ORDER BY b.due_at`, [OPEN]);
}

// ------------------------------------------------------------------ scan library
const MAKES = 'toyota|honda|ford|chevy|chevrolet|gmc|dodge|ram|jeep|nissan|subaru|mazda|hyundai|kia|vw|volkswagen|bmw|audi|lexus|tesla|rivian|mitsubishi|isuzu|suzuki|land rover|porsche|volvo';
const MODELS = 'rav4|tacoma|4runner|tundra|fj cruiser|land cruiser|sequoia|highlander|camry|corolla|prius|mr2|supra|pickup|hilux|civic|crv|cr-v|accord|f-150|f150|bronco|ranger|mustang|wrangler|gladiator|cherokee|silverado|outback|forester|wrx|miata|frontier|xterra|model 3|model y|cybertruck|r1t';
const VEH = new RegExp(`\\b((?:19|20)\\d{2}|\\d{2}(?=\\s))?\\s*(${MAKES})?\\s*(${MODELS})\\b`, 'i');
const DEVICES = /\b(iphone \d+\w*|galaxy s\d+|pixel \d+|ipad\w*|steam deck|switch 2|ps5|xbox series [xs]|meta quest \d|airpods\w*|dewalt 20v|milwaukee m18|milwaukee m12|ryobi 18v|makita 18v|bambu \w+|stanley \d+ ?oz|yeti \w+)/i;
const MODEL_MAKE = { rav4: 'Toyota', tacoma: 'Toyota', '4runner': 'Toyota', tundra: 'Toyota', 'fj cruiser': 'Toyota', 'land cruiser': 'Toyota', sequoia: 'Toyota', highlander: 'Toyota', camry: 'Toyota', corolla: 'Toyota', prius: 'Toyota', mr2: 'Toyota', supra: 'Toyota', hilux: 'Toyota', pickup: 'Toyota', civic: 'Honda', crv: 'Honda', 'cr-v': 'Honda', accord: 'Honda', 'f-150': 'Ford', f150: 'Ford', bronco: 'Ford', ranger: 'Ford', mustang: 'Ford', wrangler: 'Jeep', gladiator: 'Jeep', cherokee: 'Jeep', silverado: 'Chevrolet', outback: 'Subaru', forester: 'Subaru', wrx: 'Subaru', miata: 'Mazda', frontier: 'Nissan', xterra: 'Nissan', 'model 3': 'Tesla', 'model y': 'Tesla', cybertruck: 'Tesla', r1t: 'Rivian' };
const title = s => s.replace(/\b\w/g, c => c.toUpperCase());

/** Extract a scan subject from free text. Pure (tested). */
export function scanSubject(text) {
  const t = String(text || '');
  const v = t.match(VEH);
  if (v && v[3]) {
    const model = v[3].toLowerCase();
    const make = v[2] ? title(v[2].toLowerCase()) : MODEL_MAKE[model] || '';
    let year = v[1] ? Number(v[1]) : null;
    if (year && year < 100) year += year > 40 ? 1900 : 2000;
    const doors = /\b2[- ]?door|two[- ]door/i.test(t) ? ' 2-door' : '';
    return { subject: `${make} ${model === 'rav4' ? 'RAV4' : model === 'mr2' ? 'MR2' : title(model)}${doors}`.trim(), kind: 'vehicle', year };
  }
  const d = t.match(DEVICES);
  if (d) return { subject: title(d[1].toLowerCase()).replace(/\bIphone\b/, 'iPhone').replace(/\bIpad/, 'iPad').replace(/\bPs5\b/, 'PS5').replace(/\bDewalt\b/, 'DeWalt'), kind: /dewalt|milwaukee|ryobi|makita/i.test(d[1]) ? 'tool' : 'device' };
  return null;
}

const PINNED = [
  { subject: 'Toyota RAV4 2-door', kind: 'vehicle', areas: 'dash top, center console, rear cupholder, door panels, rear window', notes: 'Eric owns gen-1 RAV4s' },
  { subject: 'Toyota RAV4', kind: 'vehicle', areas: 'dash top, steering column, console, tweeter pods', notes: 'Eric owns gen-1 RAV4s' }
];

/** Rebuild demand counts from custom requests, opportunities and briefs. Keeps Eric's status/paths. */
export async function refreshScans() {
  const counts = new Map();
  const bump = (s, src) => { if (!s) return; const k = s.subject; const e = counts.get(k) || { ...s, demand: 0, sources: [] }; e.demand++; if (e.sources.length < 8) e.sources.push(src); counts.set(k, e); };
  for (const r of await rows(`SELECT id, text FROM custom_requests WHERE created_at > now() - interval '365 days'`)) bump(scanSubject(r.text), `request #${r.id}`);
  for (const o of await rows(`SELECT id, keyword, idea, features FROM opportunities WHERE status IN ('new','watch','go') AND COALESCE(verdict,'watch') <> 'kill'`))
    bump(scanSubject(`${o.keyword} ${o.idea || ''} ${o.features?.launch?.product || ''}`), `opportunity: ${o.keyword}`);
  for (const b of await rows(`SELECT id, spec FROM briefs WHERE spec IS NOT NULL`)) bump(scanSubject(b.spec?.interfaces_with), `brief #${b.id}`);
  for (const p of PINNED) {
    await q(`INSERT INTO scans(subject, kind, areas, notes, pinned) VALUES ($1,$2,$3,$4,true) ON CONFLICT (subject) DO UPDATE SET pinned=true`, [p.subject, p.kind, p.areas, p.notes]);
  }
  await q(`UPDATE scans SET demand=0, sources='[]'`);
  for (const e of counts.values()) {
    await q(`INSERT INTO scans(subject, kind, demand, sources) VALUES ($1,$2,$3,$4)
             ON CONFLICT (subject) DO UPDATE SET demand=EXCLUDED.demand, sources=EXCLUDED.sources, updated_at=now()`,
      [e.subject, e.kind, e.demand, JSON.stringify(e.sources)]);
  }
  return rows(`SELECT * FROM scans ORDER BY pinned DESC, demand DESC, subject LIMIT 20`);
}
