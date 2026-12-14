// Print queue: DB side. Generates jobs from orders/restock/filler, plans the farm,
// and records job lifecycle (start / done / failed) so estimates keep improving.
import { q, one, rows, tx, logAction } from '../db.js';
import { getSettings } from '../settings.js';
import { planSchedule, restockLevels, fillPlate } from './planner.js';
import { onJobDone, briefUrl } from '../product/index.js';
import { send, esc } from '../notify/telegram.js';

const FALLBACK_MIN = 60, FALLBACK_G = 30;

async function skuInfo(id) {
  return one(`SELECT s.*, p.name AS product_name, p.evergreen FROM skus s LEFT JOIN products p ON p.id=s.product_id WHERE s.id=$1`, [id]);
}

function jobEst(sku, qty, s) {
  const per = sku.print_minutes ?? FALLBACK_MIN, g = sku.grams ?? FALLBACK_G;
  return { est_minutes: Math.round(per * qty * 10) / 10, est_grams: Math.round(g * qty * s.waste_factor * 10) / 10, guessed: sku.print_minutes == null || sku.grams == null };
}

// ---------------------------------------------------------------- tier 1: paid orders
export async function syncPaidOrderJobs() {
  const s = await getSettings();
  const open = await rows(`
    SELECT o.id, o.sku_id, o.qty, o.ordered_at, o.external_order_id
    FROM orders o WHERE o.status='paid' AND o.fulfillment IS NULL AND o.sku_id IS NOT NULL
    ORDER BY o.ordered_at`);
  // STL downloads are delivered by Etsy/the site: nothing to print
  await q(`UPDATE orders o SET fulfillment='digital' FROM skus s WHERE s.id=o.sku_id AND s.digital AND o.fulfillment IS NULL`);
  let shelf = 0, printed = 0;
  for (const o of open) {
    const sku = await skuInfo(o.sku_id);
    if (sku.digital) continue;
    const committed = (await one(`SELECT COALESCE(sum(qty),0) AS n FROM orders WHERE sku_id=$1 AND status='paid' AND fulfillment='shelf'`, [o.sku_id])).n;
    if (sku.shelf_qty - committed >= o.qty) {
      await q(`UPDATE orders SET fulfillment='shelf' WHERE id=$1`, [o.id]);
      shelf++;
      continue;
    }
    // Pack the plate: stockable parts get topped up to a full plate, extras go to the shelf.
    const qty = sku.made_to_order || sku.print_minutes == null ? o.qty : fillPlate(o.qty, sku.units_per_plate);
    const e = jobEst(sku, qty, s);
    await tx(async c => {
      await c.query(`INSERT INTO print_jobs(sku_id, order_id, qty, shelf_extra, tier, material, color, est_minutes, est_grams, reason, due_by)
                     VALUES ($1,$2,$3,$4,1,$5,$6,$7,$8,$9, $10::timestamptz + make_interval(hours => $11))`,
        [o.sku_id, o.id, qty, qty - o.qty, sku.material, sku.color, e.est_minutes, e.est_grams,
         `Etsy order ${o.external_order_id}${qty > o.qty ? ` (+${qty - o.qty} to fill plate)` : ''}${e.guessed ? ' (print time guessed: set SKU data)' : ''}`, o.ordered_at, s.paid_order_sla_hours]);
      await c.query(`UPDATE orders SET fulfillment='print' WHERE id=$1`, [o.id]);
    });
    printed++;
  }
  if (shelf || printed) await logAction('scheduler', 'paid_orders_synced', { from_shelf: shelf, to_print: printed });
  return { from_shelf: shelf, to_print: printed };
}

// ---------------------------------------------------------------- tier 2: restock
export async function restockTargets() {
  const s = await getSettings();
  const cand = await rows(`
    SELECT s.id, s.sku_code, s.variant, s.shelf_qty, s.units_per_plate, s.restock_min, s.restock_max, s.material, s.color,
           s.print_minutes, s.grams, p.name AS product_name, p.evergreen,
           v.v30, v.v90, v.units_30d, v.units_90d,
           COALESCE((SELECT sum(CASE WHEN j.tier=1 THEN j.shelf_extra ELSE j.qty END) FROM print_jobs j WHERE j.sku_id=s.id AND j.status IN ('queued','assigned','printing')),0) AS in_queue,
           COALESCE((SELECT sum(qty) FROM orders o WHERE o.sku_id=s.id AND o.status='paid' AND o.fulfillment='shelf'),0) AS committed
    FROM skus s JOIN sku_velocity v ON v.sku_id=s.id LEFT JOIN products p ON p.id=s.product_id
    WHERE s.active AND NOT s.made_to_order AND NOT s.digital AND (v.units_90d > 0 OR p.evergreen OR s.restock_min IS NOT NULL)
    ORDER BY p.evergreen DESC NULLS LAST, (0.6*v.v30 + 0.4*v.v90) DESC`);
  const top = [];
  for (const r of cand) {
    if (!r.evergreen && r.restock_min == null && top.filter(t => !t.evergreen && t.restock_min == null).length >= s.restock_top_n) continue;
    const vel = 0.6 * r.v30 + 0.4 * r.v90;
    const { reorder, target } = restockLevels(vel, s, { restock_min: r.restock_min ?? undefined, restock_max: r.restock_max ?? undefined });
    const available = r.shelf_qty - r.committed + r.in_queue;
    top.push({ ...r, velocity: Math.round(vel * 100) / 100, reorder, target, available, need: available < reorder ? target - available : 0 });
  }
  return top;
}

export async function syncRestockJobs() {
  const s = await getSettings();
  const targets = await restockTargets();
  let created = 0;
  for (const t of targets) {
    if (t.need <= 0) continue;
    if (t.print_minutes == null || t.grams == null) continue; // never mass-print a SKU we can't cost
    const qty = fillPlate(t.need, t.units_per_plate);
    const sku = await skuInfo(t.id);
    const e = jobEst(sku, qty, s);
    await q(`INSERT INTO print_jobs(sku_id, qty, tier, material, color, est_minutes, est_grams, reason)
             VALUES ($1,$2,2,$3,$4,$5,$6,$7)`,
      [t.id, qty, t.material, t.color, e.est_minutes, e.est_grams, `restock: ${t.available} on hand/queued, reorder at ${t.reorder}, target ${t.target}`]);
    created++;
  }
  if (created) await logAction('scheduler', 'restock_jobs_created', { created });
  return created;
}

// ---------------------------------------------------------------- tier 4: filler when utilization is low
export async function generateFiller(maxJobs = 3) {
  const s = await getSettings();
  const cands = await rows(`
    SELECT s.id, s.material, s.color, s.units_per_plate, s.shelf_qty, COALESCE(s.restock_max, $1) AS cap, pp.pph
    FROM skus s JOIN products p ON p.id=s.product_id JOIN profit_per_print_hour pp ON pp.sku_id=s.id
    WHERE s.active AND p.evergreen AND NOT s.made_to_order AND NOT s.digital AND s.print_minutes IS NOT NULL AND s.grams IS NOT NULL AND pp.pph > 0
      AND NOT EXISTS (SELECT 1 FROM print_jobs j WHERE j.sku_id=s.id AND j.tier=4 AND j.status IN ('queued','assigned','printing'))
      AND s.shelf_qty < COALESCE(s.restock_max, $1) * 1.5
    ORDER BY pp.pph DESC LIMIT $2`, [s.restock_max_units, maxJobs]);
  for (const c of cands) {
    const sku = await skuInfo(c.id);
    const qty = fillPlate(1, c.units_per_plate);
    const e = jobEst(sku, qty, s);
    await q(`INSERT INTO print_jobs(sku_id, qty, tier, material, color, est_minutes, est_grams, reason)
             VALUES ($1,$2,4,$3,$4,$5,$6,'filler: evergreen stock, printers would idle')`, [c.id, qty, c.material, c.color, e.est_minutes, e.est_grams]);
  }
  return cands.length;
}

// ---------------------------------------------------------------- evergreen picker
export async function pickEvergreen(n = 10) {
  const top = await rows(`
    SELECT p.id, p.name, sum(pp.units) AS units, avg(pp.pph) AS pph
    FROM products p JOIN profit_per_print_hour pp ON pp.product_id=p.id
    WHERE p.status='active' GROUP BY p.id, p.name
    HAVING sum(pp.units) > 0
    ORDER BY sum(pp.units) * GREATEST(avg(pp.pph), 1) DESC NULLS LAST LIMIT $1`, [n]);
  await q('UPDATE products SET evergreen = (id = ANY($1))', [top.map(t => t.id)]);
  await logAction('scheduler', 'evergreen_picked', { products: top.map(t => t.name) });
  return top;
}

// ---------------------------------------------------------------- planning
export async function loadPlanInputs() {
  const printers = await rows(`SELECT * FROM printers WHERE active ORDER BY id`);
  const jobs = await rows(`
    SELECT j.*, s.sku_code, s.units_per_plate, s.variant, s.print_minutes IS NULL AS guessed, p.name AS product_name,
           o.external_order_id
    FROM print_jobs j JOIN skus s ON s.id=j.sku_id LEFT JOIN products p ON p.id=s.product_id LEFT JOIN orders o ON o.id=j.order_id
    WHERE j.status IN ('queued','assigned')`);
  for (const j of jobs) j.label = `${j.qty}× ${j.product_name || j.sku_code}${j.variant && j.variant !== 'default' ? ` (${j.variant})` : ''}`;
  const filament = await rows(`SELECT material, color, grams_left FROM filament`);
  // grams already committed to jobs that are printing right now
  const printing = await rows(`SELECT material, color, est_grams FROM print_jobs WHERE status='printing'`);
  for (const pj of printing) {
    const f = filament.find(f => f.material.toLowerCase() === pj.material.toLowerCase() && f.color.toLowerCase() === pj.color.toLowerCase());
    if (f) f.grams_left -= pj.est_grams;
  }
  return { printers, jobs, filament };
}

export async function buildPlan({ now = new Date(), refresh = true } = {}) {
  const s = await getSettings();
  if (refresh) { await syncPaidOrderJobs(); await syncRestockJobs(); }
  let inputs = await loadPlanInputs();
  let plan = planSchedule({ ...inputs, settings: s, now });
  if (refresh && plan.utilization < s.utilization_target_low && plan.unscheduled.length === 0) {
    const added = await generateFiller(Math.max(1, inputs.printers.length));
    if (added) { inputs = await loadPlanInputs(); plan = planSchedule({ ...inputs, settings: s, now }); plan.fillerAdded = added; }
  }
  plan.settings = { low: s.utilization_target_low, high: s.utilization_target_high, tz: s.timezone };
  plan.note = plan.unscheduled.length && plan.utilization < s.utilization_target_low
    ? `Backlog of ${plan.unscheduled.length} job(s) but printers idle overnight: queue more long prints (plates of evergreen stock) for the evening load.`
    : plan.utilization < s.utilization_target_low
    ? 'Below target utilization: the product pipeline is too thin (not a printer shortage). Approve more launches/evergreen.'
    : plan.utilization > s.utilization_target_high ? 'Above target: farm is near capacity; protect paid-order lead time.' : 'Utilization on target.';
  return plan;
}

/** Mark the first planned job on each idle printer as assigned (what to run next). */
export async function commitNext(plan) {
  const out = [];
  for (const p of plan.printers) {
    if (p.status !== 'idle') continue;
    const first = plan.assignments[p.id]?.[0];
    if (!first) continue;
    await q(`UPDATE print_jobs SET status='assigned', printer_id=$2 WHERE id=$1 AND status IN ('queued','assigned')`, [first.job.id, p.id]);
    out.push({ printer: p.name, job: first.job });
  }
  await logAction('scheduler', 'next_jobs_assigned', { jobs: out.map(o => ({ printer: o.printer, job: o.job.id })) });
  return out;
}

// ---------------------------------------------------------------- lifecycle
export async function startJob(jobId, printerId) {
  return tx(async c => {
    const j = (await c.query('SELECT * FROM print_jobs WHERE id=$1', [jobId])).rows[0];
    if (!j) throw new Error(`job ${jobId} not found`);
    const pid = printerId ?? j.printer_id;
    if (!pid) throw new Error('printer required');
    const p = /^\d+$/.test(String(pid))
      ? (await c.query('SELECT * FROM printers WHERE id=$1', [Number(pid)])).rows[0]
      : (await c.query('SELECT * FROM printers WHERE lower(name)=lower($1)', [String(pid)])).rows[0];
    if (!p) throw new Error(`printer ${pid} not found`);
    const mins = j.est_minutes * (p.speed_factor || 1);
    await c.query(`UPDATE print_jobs SET status='printing', printer_id=$2, started_at=now() WHERE id=$1`, [jobId, p.id]);
    await c.query(`UPDATE printers SET status='printing', current_job=$2, busy_until=now() + make_interval(mins => $3) WHERE id=$1`, [p.id, jobId, Math.round(mins)]);
    return { job: jobId, printer: p.name, minutes: Math.round(mins) };
  });
}

async function consumeFilament(c, material, color, grams) {
  let left = grams;
  const spools = (await c.query(`SELECT id, grams_left FROM filament WHERE lower(material)=lower($1) AND lower(color)=lower($2) ORDER BY grams_left ASC`, [material, color])).rows;
  for (const sp of spools) {
    if (left <= 0) break;
    const take = Math.min(sp.grams_left, left);
    await c.query('UPDATE filament SET grams_left = grams_left - $2, updated_at=now() WHERE id=$1', [sp.id, take]);
    left -= take;
  }
  if (left > 0 && spools.length) await c.query('UPDATE filament SET grams_left = grams_left - $2 WHERE id=$1', [spools[spools.length - 1].id, left]);
}

/** Finish a job. actualMinutes/actualGrams are whole-job numbers (Bambu shows both on the printer). */
export async function completeJob(jobId, { actualMinutes, actualGrams, ok = true } = {}) {
  const s = await getSettings();
  const r = await tx(async c => {
    const j = (await c.query('SELECT j.*, s.print_minutes, s.grams FROM print_jobs j JOIN skus s ON s.id=j.sku_id WHERE j.id=$1', [jobId])).rows[0];
    if (!j) throw new Error(`job ${jobId} not found`);
    const mins = actualMinutes ?? (j.started_at ? (Date.now() - new Date(j.started_at)) / 60000 : j.est_minutes);
    const grams = actualGrams ?? j.est_grams;
    await c.query(`UPDATE print_jobs SET status=$2, actual_minutes=$3, actual_grams=$4, finished_at=now() WHERE id=$1`,
      [jobId, ok ? 'done' : 'failed', Math.round(mins * 10) / 10, grams]);
    await consumeFilament(c, j.material, j.color, grams);
    if (j.printer_id) {
      await c.query(`UPDATE printers SET status='idle', current_job=NULL, busy_until=NULL, hours_used = hours_used + $2 WHERE id=$1`, [j.printer_id, mins / 60]);
    }
    if (ok) {
      const toShelf = j.tier === 1 ? j.shelf_extra : j.qty;
      if (toShelf > 0) await c.query('UPDATE skus SET shelf_qty = shelf_qty + $2 WHERE id=$1', [j.sku_id, toShelf]);
      // learn: blend actual per-unit into the SKU estimate (EMA), so the queue gets more accurate
      if (actualMinutes != null || actualGrams != null) {
        const a = 0.35;
        const perMin = actualMinutes != null ? actualMinutes / j.qty : null;
        const perG = actualGrams != null ? actualGrams / j.qty / s.waste_factor : null;
        await c.query(`UPDATE skus SET
            print_minutes = CASE WHEN $2::numeric IS NULL THEN print_minutes WHEN print_minutes IS NULL THEN $2::numeric ELSE round(print_minutes*(1-$4::numeric) + $2::numeric*$4::numeric, 1) END,
            grams         = CASE WHEN $3::numeric IS NULL THEN grams WHEN grams IS NULL THEN $3::numeric ELSE round(grams*(1-$4::numeric) + $3::numeric*$4::numeric, 1) END,
            data_source   = CASE WHEN data_source='unset' THEN 'learned' ELSE data_source END
          WHERE id=$1`, [j.sku_id, perMin, perG, a]);
      }
    } else {
      // failed: requeue the same work at the same tier
      await c.query(`INSERT INTO print_jobs(sku_id, order_id, qty, tier, material, color, est_minutes, est_grams, reason, due_by)
                     SELECT sku_id, order_id, qty, tier, material, color, est_minutes, est_grams, 'reprint after failure of job ' || id, due_by
                     FROM print_jobs WHERE id=$1`, [jobId]);
    }
    return { job: jobId, ok, minutes: Math.round(mins), grams };
  });
  await logAction('eric', ok ? 'job_done' : 'job_failed', r);
  if (ok) {
    // prototype for a GO brief finished -> photo time
    const job = await one('SELECT reason FROM print_jobs WHERE id=$1', [jobId]);
    const b = await onJobDone(job).catch(() => null);
    if (b) {
      const shots = (b.shot_list || []).map(x => `• ${esc(x.shot)}`).join('\n');
      await send(`📸 <b>Prototype printed: ${esc(b.spec?.product_name || `brief #${b.id}`)}</b>\nTest the fit, then shoot it:\n${shots}`,
        { buttons: [[{ text: '✅ Photographed', url: briefUrl(b.id, 'photographed') }]] }).catch(() => {});
    }
  }
  return r;
}

export async function filamentAlerts() {
  return rows(`SELECT * FROM filament_position WHERE (needs_reorder OR will_stall) AND NOT on_order ORDER BY will_stall DESC, grams_free`);
}

export async function addJob({ skuId, qty = 1, tier = 3, reason = 'manual' }) {
  const s = await getSettings();
  const sku = await skuInfo(skuId);
  if (!sku) throw new Error(`sku ${skuId} not found`);
  const q2 = tier === 1 ? qty : fillPlate(qty, sku.units_per_plate);
  const e = jobEst(sku, q2, s);
  const r = await one(`INSERT INTO print_jobs(sku_id, qty, tier, material, color, est_minutes, est_grams, reason)
                       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`, [skuId, q2, tier, sku.material, sku.color, e.est_minutes, e.est_grams, reason]);
  await logAction('eric', 'job_added', { id: r.id, sku: sku.sku_code, qty: q2, tier });
  return r;
}
