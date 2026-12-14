// Trend-to-Print server: dashboard + API + Etsy OAuth + background schedules.
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { migrate, rows, one, q, logAction } from './db.js';
import { seedDefaults, getSettings, setSetting, DEFAULT_SETTINGS } from './settings.js';
import { loadFarm } from './farm.js';
import { buildAuthUrl, handleCallback, isConnected, brokerMode } from './etsy/client.js';
import { importAll, importOrders, importListings, rollupListingStats } from './etsy/import.js';
import { buildPlan, commitNext, startJob, completeJob, addJob, filamentAlerts, restockTargets, pickEvergreen, syncPaidOrderJobs } from './queue/index.js';
import { listingAudit, auditToCsv } from './audit/listings.js';
import { dailyDigest, farmKpis, planText } from './reports/digest.js';
import { send, sendOnce, startPolling, telegramEnabled, esc } from './notify/telegram.js';
import { handleCommand } from './commands.js';
import { ingestSlicedFile } from './ingest/slicer.js';
import { importSkuCsv } from './ingest/skucsv.js';
import { makeClock } from './queue/planner.js';
import { ingestRadar, enrich, loadForScoring, scoringPrompt, applyScores, decide, decisionSig, sendDigest, cardText, pickForDigest, publicUrl } from './opps/index.js';
import { runScouts, ingestKey, finishMorning } from './opps/pipeline.js';
import { addCompetitor } from './signals/etsy.js';
import { pendingBriefs, acceptDesign, setStage, briefSig, briefUrl, stalledBriefs, hoursLeft, refreshScans, STAGES } from './product/index.js';
import { sendPhoto } from './notify/telegram.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.use(express.json({ limit: '40mb' })); // STL uploads from the PC radar

// ---------- auth: HTTP basic on everything except health + OAuth callback + telegram relay
const PASS = process.env.DASHBOARD_PASSWORD;
app.use((req, res, next) => {
  if (!PASS || req.path === '/health' || req.path === '/healthz' || req.path === '/oauth/etsy/callback' || req.path === '/manifest.webmanifest' || req.path === '/sw.js') return next();
  if (req.path === '/telegram/command' && req.get('x-relay-secret') === PASS) return next();
  if (req.path.startsWith('/d/') || req.path.startsWith('/b/')) return next();                 // signed one-tap decision links (checked in the route)
  if (req.path.startsWith('/api/ingest/')) return next();        // PC radar (checked with the ingest key in the route)
  const [, b64] = (req.get('authorization') || '').split(' ');
  const [, pw] = Buffer.from(b64 || '', 'base64').toString().split(':');
  if (pw && crypto.timingSafeEqual(crypto.createHash('sha256').update(pw).digest(), crypto.createHash('sha256').update(PASS).digest())) return next();
  res.set('WWW-Authenticate', 'Basic realm="Fab Lab"').status(401).send('auth required');
});

const wrap = fn => (req, res) => Promise.resolve(fn(req, res)).catch(e => { console.error(e); res.status(500).json({ error: e.message }); });

app.get(['/health', '/healthz'], (req, res) => res.json({ ok: true })); // /healthz matches the site's railway.json

// ---------- Etsy OAuth
app.get('/oauth/etsy/connect', wrap(async (req, res) => res.redirect(await buildAuthUrl())));
app.get('/oauth/etsy/callback', wrap(async (req, res) => {
  if (req.query.error) return res.status(400).send(`Etsy said: ${esc(req.query.error_description || req.query.error)}`);
  const me = await handleCallback(req.query);
  await logAction('eric', 'etsy_connected', { shop_id: me.shop_id });
  runImport('connect'); // first import in the background
  res.redirect('/?connected=1');
}));

// ---------- status / overview
app.get('/api/status', wrap(async (req, res) => {
  const s = await getSettings();
  const [etsy, kpis, counts, lastImport] = await Promise.all([
    isConnected().catch(() => ({ connected: false })),
    farmKpis(),
    one(`SELECT (SELECT count(*) FROM listings WHERE status='active') AS listings, (SELECT count(*) FROM skus WHERE active) AS skus,
                (SELECT count(DISTINCT external_order_id) FROM orders WHERE status='paid') AS open_orders,
                (SELECT count(*) FROM print_jobs WHERE status IN ('queued','assigned')) AS queued_jobs,
                (SELECT count(*) FROM print_jobs WHERE status='printing') AS printing_jobs,
                (SELECT count(DISTINCT buyer_ref) FILTER (WHERE n > 1)::float / NULLIF(count(DISTINCT buyer_ref),0)
                   FROM (SELECT buyer_ref, count(DISTINCT external_order_id) n FROM orders WHERE buyer_ref IS NOT NULL GROUP BY 1) b) AS repeat_buyer_share`),
    one(`SELECT at, detail FROM action_log WHERE action='etsy_import' ORDER BY at DESC LIMIT 1`)
  ]);
  res.json({ etsy, kpis, counts, lastImport, demo: s.demo_mode === true, kill_switch: s.kill_switch, telegram: telegramEnabled(),
    etsyConfigured: Boolean(process.env.ETSY_KEYSTRING && process.env.ETSY_SHARED_SECRET), viaSite: brokerMode(),
    connectUrl: brokerMode() ? await buildAuthUrl() : '/oauth/etsy/connect', shop: s.shop_name, importing });
}));

// ---------- profit
app.get('/api/profit', wrap(async (req, res) => res.json(await rows(`SELECT * FROM profit_per_print_hour ORDER BY pph DESC NULLS LAST`))));
app.get('/api/profit/products', wrap(async (req, res) => res.json(await rows(`SELECT * FROM product_profit_per_print_hour ORDER BY actual_pph DESC NULLS LAST`))));
app.get('/api/profit.csv', wrap(async (req, res) => {
  const r = await rows('SELECT * FROM profit_per_print_hour ORDER BY pph DESC NULLS LAST');
  const cols = Object.keys(r[0] || { sku_code: 1 });
  res.type('text/csv').attachment('profit_per_print_hour.csv').send([cols.join(','), ...r.map(x => cols.map(c => JSON.stringify(x[c] ?? '')).join(','))].join('\n'));
}));
app.get('/api/sales/daily', wrap(async (req, res) => res.json(await rows(`
  SELECT (ordered_at AT TIME ZONE 'America/New_York')::date AS day, sum(qty) AS units, round(sum(gross+shipping_charged),2) AS gross, round(sum(net),2) AS net
  FROM orders WHERE status NOT IN ('cancelled','refunded') AND ordered_at >= now() - interval '90 days' GROUP BY 1 ORDER BY 1`))));

// ---------- skus
app.get('/api/skus', wrap(async (req, res) => res.json(await rows(`
  SELECT s.*, p.name AS product_name, p.evergreen, l.url, v.units_30d, v.units_90d
  FROM skus s LEFT JOIN products p ON p.id=s.product_id LEFT JOIN sku_velocity v ON v.sku_id=s.id
  LEFT JOIN LATERAL (SELECT url FROM listings l JOIN listing_skus ls ON ls.listing_id=l.id WHERE ls.sku_id=s.id LIMIT 1) l ON true
  WHERE s.active ORDER BY p.name, s.variant`))));
const SKU_FIELDS = ['print_minutes', 'grams', 'units_per_plate', 'extra_cost', 'material', 'color', 'restock_min', 'restock_max', 'shelf_qty', 'made_to_order', 'material_cost', 'active'];
app.patch('/api/skus/:id', wrap(async (req, res) => {
  const sets = [], vals = [req.params.id];
  for (const f of SKU_FIELDS) if (f in req.body) { vals.push(req.body[f] === '' ? null : req.body[f]); sets.push(`${f}=$${vals.length}`); }
  if ('print_minutes' in req.body || 'grams' in req.body) sets.push(`data_source='manual'`);
  if (!sets.length) return res.json({});
  const r = await one(`UPDATE skus SET ${sets.join(', ')} WHERE id=$1 RETURNING *`, vals);
  await logAction('eric', 'sku_updated', { id: r.id, fields: Object.keys(req.body) });
  res.json(r);
}));
app.post('/api/skus/csv', express.text({ type: '*/*', limit: '2mb' }), wrap(async (req, res) => res.json(await importSkuCsv(req.body))));
app.post('/api/products/:id/evergreen', wrap(async (req, res) => res.json(await one('UPDATE products SET evergreen=$2 WHERE id=$1 RETURNING id, evergreen', [req.params.id, !!req.body.evergreen]))));
app.post('/api/evergreen/pick', wrap(async (req, res) => res.json(await pickEvergreen(Number(req.body.n || 10)))));

// sliced file upload (.gcode.3mf / .gcode) -> print data
app.post('/api/slicer', express.raw({ type: '*/*', limit: '200mb' }), wrap(async (req, res) => {
  const name = path.basename(String(req.query.name || 'upload.gcode.3mf'));
  const tmp = path.join(os.tmpdir(), `${Date.now()}-${name}`);
  fs.writeFileSync(tmp, req.body);
  try { res.json(await ingestSlicedFile(tmp, { skuCode: req.query.sku || undefined, unitsOnPlate: req.query.units ? Number(req.query.units) : undefined })); }
  finally { fs.rmSync(tmp, { force: true }); }
}));

// ---------- queue
app.get('/api/queue', wrap(async (req, res) => {
  const plan = await buildPlan({ refresh: req.query.refresh !== '0' });
  res.json({ ...plan, printers: plan.printers, text: planText(plan, plan.settings.tz) });
}));
app.post('/api/queue/next', wrap(async (req, res) => res.json(await commitNext(await buildPlan()))));
app.get('/api/jobs', wrap(async (req, res) => res.json(await rows(`
  SELECT j.*, s.sku_code, s.variant, p.name AS product_name, pr.name AS printer_name, o.external_order_id
  FROM print_jobs j JOIN skus s ON s.id=j.sku_id LEFT JOIN products p ON p.id=s.product_id
  LEFT JOIN printers pr ON pr.id=j.printer_id LEFT JOIN orders o ON o.id=j.order_id
  WHERE j.status IN ('queued','assigned','printing') OR j.finished_at > now() - interval '2 days'
  ORDER BY CASE j.status WHEN 'printing' THEN 0 WHEN 'assigned' THEN 1 WHEN 'queued' THEN 2 ELSE 3 END, j.tier, j.created_at`))));
app.post('/api/jobs', wrap(async (req, res) => res.json(await addJob(req.body))));
app.post('/api/jobs/:id/start', wrap(async (req, res) => res.json(await startJob(Number(req.params.id), req.body.printer))));
app.post('/api/jobs/:id/done', wrap(async (req, res) => res.json(await completeJob(Number(req.params.id), { actualMinutes: req.body.minutes ? Number(req.body.minutes) : undefined, actualGrams: req.body.grams ? Number(req.body.grams) : undefined }))));
app.post('/api/jobs/:id/fail', wrap(async (req, res) => res.json(await completeJob(Number(req.params.id), { ok: false, actualGrams: req.body.grams ? Number(req.body.grams) : undefined }))));
app.post('/api/jobs/:id/cancel', wrap(async (req, res) => {
  const j = await one(`UPDATE print_jobs SET status='cancelled' WHERE id=$1 AND status IN ('queued','assigned') RETURNING *`, [req.params.id]);
  await logAction('eric', 'job_cancelled', { id: req.params.id }); res.json(j || {});
}));
app.get('/api/restock', wrap(async (req, res) => res.json(await restockTargets())));

// ---------- audit
app.get('/api/audit', wrap(async (req, res) => res.json(await listingAudit())));
app.get('/api/audit.csv', wrap(async (req, res) => res.type('text/csv').attachment('listing_audit.csv').send(auditToCsv(await listingAudit()))));

// ---------- farm
app.get('/api/printers', wrap(async (req, res) => res.json(await rows('SELECT * FROM printers ORDER BY id'))));
app.put('/api/printers/:id', wrap(async (req, res) => {
  const f = ['name', 'model', 'status', 'avg_watts', 'materials', 'loaded', 'speed_factor', 'active'];
  const sets = [], vals = [req.params.id];
  for (const k of f) if (k in req.body) { vals.push(k === 'loaded' ? JSON.stringify(req.body[k]) : req.body[k]); sets.push(`${k}=$${vals.length}`); }
  if (req.body.status === 'idle') sets.push('busy_until=NULL, current_job=NULL');
  res.json(await one(`UPDATE printers SET ${sets.join(', ')} WHERE id=$1 RETURNING *`, vals));
}));
app.post('/api/printers', wrap(async (req, res) => res.json(await one(`INSERT INTO printers(name, model, avg_watts, materials) VALUES ($1,$2,$3,$4) RETURNING *`,
  [req.body.name, req.body.model || req.body.name, req.body.avg_watts || 150, req.body.materials || ['PLA', 'PETG']]))));
app.get('/api/filament', wrap(async (req, res) => res.json({ spools: await rows('SELECT * FROM filament ORDER BY material, color'), position: await rows('SELECT * FROM filament_position ORDER BY material, color') })));
app.post('/api/filament', wrap(async (req, res) => res.json(await one(`INSERT INTO filament(material, color, brand, grams_left, cost_per_kg, reorder_at) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
  [req.body.material, req.body.color, req.body.brand || null, req.body.grams_left ?? 1000, req.body.cost_per_kg ?? 20, req.body.reorder_at ?? 1000]))));
app.put('/api/filament/:id', wrap(async (req, res) => {
  const f = ['material', 'color', 'brand', 'grams_left', 'cost_per_kg', 'reorder_at', 'on_order'];
  const sets = [], vals = [req.params.id];
  for (const k of f) if (k in req.body) { vals.push(req.body[k]); sets.push(`${k}=$${vals.length}`); }
  res.json(await one(`UPDATE filament SET ${sets.join(', ')}, updated_at=now() WHERE id=$1 RETURNING *`, vals));
}));
app.delete('/api/filament/:id', wrap(async (req, res) => { await q('DELETE FROM filament WHERE id=$1', [req.params.id]); res.json({ ok: true }); }));

// ---------- settings / log / actions
app.get('/api/settings', wrap(async (req, res) => res.json({ values: await getSettings(true), defaults: DEFAULT_SETTINGS })));
app.put('/api/settings', wrap(async (req, res) => {
  for (const [k, v] of Object.entries(req.body)) await setSetting(k, v);
  await logAction('eric', 'settings_changed', req.body);
  res.json(await getSettings(true));
}));
app.get('/api/log', wrap(async (req, res) => res.json(await rows('SELECT * FROM action_log ORDER BY at DESC LIMIT 200'))));
app.post('/api/import', wrap(async (req, res) => { runImport('manual'); res.json({ started: true }); }));
app.post('/api/digest', wrap(async (req, res) => { const t = await dailyDigest(await buildPlan(), await listingAudit()); await send(t); res.json({ sent: telegramEnabled(), text: t }); }));
app.post('/api/demo', wrap(async (req, res) => { const { seedDemo } = await import('./demo/seed.js'); res.json(await seedDemo()); }));
app.post('/api/demo/clear', wrap(async (req, res) => { const { clearAll } = await import('./demo/seed.js'); await clearAll(); res.json({ ok: true }); }));
app.post('/telegram/command', wrap(async (req, res) => res.json({ reply: await handleCommand(req.body.text) })));


// ---------- phase 2: signal engine
const ingestAuth = (req, res, next) => {
  const want = ingestKey(), got = String(req.get('x-ingest-key') || '');
  if (!want || got.length !== want.length || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want))) return res.status(401).json({ error: 'bad ingest key' });
  next();
};
app.post('/api/ingest/radar', ingestAuth, wrap(async (req, res) => {
  const r = await ingestRadar(req.body, req.body.origin || 'radar');
  if (req.query.enrich === '1') r.enrich = await enrich({ limit: 40 }); // PC waits so it can score with fresh Etsy data
  res.json(r);
}));
app.get('/api/ingest/unscored', ingestAuth, wrap(async (req, res) => {
  const list = await loadForScoring({ limit: Number(req.query.limit || 30) });
  const batches = [];
  for (let i = 0; i < list.length; i += 10) batches.push({ ids: list.slice(i, i + 10).map(o => o.id), prompt: scoringPrompt(list.slice(i, i + 10)) });
  res.json({ count: list.length, batches });
}));
app.post('/api/ingest/scores', ingestAuth, wrap(async (req, res) => res.json({ applied: await applyScores(req.body.results || [], String(req.body.scorer || 'local').slice(0, 60)) })));
app.post('/api/ingest/done', ingestAuth, wrap(async (req, res) => {
  await logAction('radar', 'radar_done', req.body || {});
  // The home PC run (Amazon/Google + local LLM) sends the cards. A cloud radar run only feeds signals;
  // the 9am fallback covers mornings when the PC is off.
  if (req.body?.origin === 'cloud' && !req.body?.scored_local) return res.json({ sent: 0, skipped: 'cloud run: waiting for the PC run or the fallback hour' });
  res.json(await finishMorning(send));
}));

// one-tap decisions from Telegram cards
app.get('/d/:id/:verdict', wrap(async (req, res) => {
  const { id, verdict } = req.params;
  const sig = String(req.query.s || '');
  const want = decisionSig(Number(id), verdict);
  if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return res.status(403).send('Link not valid.');
  const o = await decide(Number(id), verdict);
  const label = { go: '✅ GO: design brief created', watch: '👀 Watching', kill: '🗑 Killed' }[verdict];
  res.send(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font:18px system-ui;background:#12140f;color:#e9ecdf;display:grid;place-items:center;height:90vh;text-align:center">
    <div><div style="font-size:42px">${label.split(' ')[0]}</div><p><b>${esc(o.keyword)}</b></p><p>${esc(label.slice(2))}</p><p style="color:#9aa18b;font-size:14px">You can close this tab.</p></div>`);
}));

app.get('/api/opportunities', wrap(async (req, res) => {
  const st = String(req.query.status || 'open');
  const where = st === 'open' ? `status IN ('new','watch','go')` : `status = $1`;
  const list = await rows(`SELECT o.*, (SELECT count(*) FROM pain_points p WHERE p.opportunity_id=o.id) AS pain_count
                           FROM opportunities o WHERE ${where} ORDER BY (status='go') DESC, score DESC NULLS LAST, updated_at DESC LIMIT 300`, st === 'open' ? [] : [st]);
  res.json(list);
}));
app.get('/api/opportunities/:id', wrap(async (req, res) => {
  const o = await one('SELECT * FROM opportunities WHERE id=$1', [req.params.id]);
  if (!o) return res.status(404).json({ error: 'not found' });
  o.pains = await rows('SELECT * FROM pain_points WHERE opportunity_id=$1 ORDER BY frequency DESC, id', [o.id]);
  o.signals = await rows(`SELECT source, metric, value, url, seen_at FROM signals WHERE entity=$1 ORDER BY seen_at DESC LIMIT 50`, [o.keyword]);
  o.brief = await one('SELECT * FROM briefs WHERE opportunity_id=$1', [o.id]);
  res.json(o);
}));
app.post('/api/opportunities/:id/decide', wrap(async (req, res) => res.json(await decide(Number(req.params.id), req.body.verdict))));
app.post('/api/opportunities', wrap(async (req, res) => {
  const { upsertOpportunity } = await import('./opps/index.js');
  const o = await upsertOpportunity({ keyword: req.body.keyword, idea: req.body.idea, source: 'manual', features: {} });
  if (o) await enrich({ ids: [o.id] });
  res.json(o);
}));
app.post('/api/scouts/run', wrap(async (req, res) => { runScouts().catch(e => console.error(e)); res.json({ started: true }); }));
app.post('/api/opportunities/digest', wrap(async (req, res) => res.json(await sendDigest(send, { force: true }))));
app.get('/api/competitors', wrap(async (req, res) => res.json(await rows(`
  SELECT c.*, s.sold_total, s.active_count, s.date AS snap_date,
         (SELECT round((s.sold_total - p.sold_total)::numeric / GREATEST(1, s.date - p.date), 1) FROM competitor_snapshots p
           WHERE p.shop_id=c.shop_id AND p.date <= s.date - 7 ORDER BY p.date DESC LIMIT 1) AS sales_per_day_7d
  FROM competitor_shops c LEFT JOIN LATERAL (SELECT * FROM competitor_snapshots x WHERE x.shop_id=c.shop_id ORDER BY date DESC LIMIT 1) s ON true
  ORDER BY c.active DESC, c.shop_name`))));
app.post('/api/competitors', wrap(async (req, res) => res.json(await addCompetitor(String(req.body.shop || '').trim()))));
app.delete('/api/competitors/:id', wrap(async (req, res) => { await q('UPDATE competitor_shops SET active=false WHERE shop_id=$1', [req.params.id]); res.json({ ok: true }); }));
app.get('/api/requests/clusters', wrap(async (req, res) => res.json(await rows(`
  SELECT c.*, (SELECT json_agg(r.text ORDER BY r.id DESC) FROM (SELECT text, id FROM custom_requests WHERE cluster_id=c.id ORDER BY id DESC LIMIT 5) r) AS examples
  FROM request_clusters c ORDER BY size DESC, id LIMIT 100`))));
app.get('/api/ingest/key-check', wrap(async (req, res) => res.json({ configured: Boolean(ingestKey()) })));


// ---------- phase 3: product machine
app.get('/api/ingest/briefs/pending', ingestAuth, wrap(async (req, res) => res.json({ briefs: await pendingBriefs(Number(req.query.limit || 3)) })));
app.post('/api/ingest/briefs/:id/result', ingestAuth, wrap(async (req, res) => {
  const id = Number(req.params.id);
  const r = await acceptDesign(id, req.body || {});
  const b = await one(`SELECT b.*, o.keyword FROM briefs b JOIN opportunities o ON o.id=b.opportunity_id WHERE b.id=$1`, [id]);
  if (r.rejected) await send(`🚫 <b>${esc(b.keyword)}</b>: no design. ${esc(b.reject_reason)}\nReopen it from the Pipeline tab if you disagree.`);
  else {
    const sc = b.design?.scores;
    const cap = `🛠 <b>Design ready: ${esc(r.name)}</b>${sc ? ` · score ${sc.overall}/10` : ''}${b.design?.size ? ` · ${b.design.size.join('×')} mm` : ''}\n` +
      `${b.spec?.est_print_hours ? `~${b.spec.est_print_hours}h · ${b.spec.est_grams}g · ` : ''}${b.spec?.price_usd ? `$${b.spec.price_usd}` : ''}\n` +
      `Prototype queued (job #${r.job}). ${hoursLeft(b)}h left on the 48h clock.`;
    const buttons = [[{ text: '⬇️ STL', url: `${publicUrl()}/b/${id}/stl?s=${briefSig(id, 'stl')}` }, { text: '🖨 Printed', url: briefUrl(id, 'printed') }]];
    if (b.preview_png) await sendPhoto(b.preview_png, cap, { buttons }); else await send(cap, { buttons });
  }
  res.json(r);
}));

// signed one-tap links from Telegram: printed / photographed / stl download
app.get('/b/:id/:action', wrap(async (req, res) => {
  const id = Number(req.params.id), a = req.params.action;
  const sig = String(req.query.s || ''), want = briefSig(id, a);
  if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return res.status(403).send('Link not valid.');
  if (a === 'stl') {
    const b = await one('SELECT stl, spec FROM briefs WHERE id=$1', [id]);
    if (!b?.stl) return res.status(404).send('No STL yet.');
    return res.type('model/stl').attachment(`${String(b.spec?.product_name || `brief-${id}`).replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.stl`).send(b.stl);
  }
  if (!['printed', 'photographed'].includes(a)) return res.status(400).send('Unknown action.');
  await setStage(id, a);
  if (a === 'printed') await q(`UPDATE print_jobs SET status='done', finished_at=now() WHERE reason LIKE $1 AND status IN ('queued','assigned','printing')`, [`launch: brief #${id} %`]);
  res.send(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font:18px system-ui;background:#12140f;color:#e9ecdf;display:grid;place-items:center;height:90vh;text-align:center"><div><div style="font-size:42px">${a === 'printed' ? '🖨' : '📸'}</div><p>Marked <b>${a}</b>.</p><p style="color:#9aa18b;font-size:14px">You can close this tab.</p></div>`);
}));

app.get('/api/briefs', wrap(async (req, res) => res.json(await rows(`
  SELECT b.id, b.stage, b.stage_at, b.due_at, b.created_at, b.reject_reason, b.attempts, b.spec, b.design, b.shot_list, b.product_id, b.sku_id,
         (b.stl IS NOT NULL) AS has_stl, (b.preview_png IS NOT NULL) AS has_png, (b.scad IS NOT NULL) AS has_scad,
         o.keyword, o.idea, o.score
  FROM briefs b JOIN opportunities o ON o.id=b.opportunity_id ORDER BY (b.stage IN ('photographed','listed','rejected')), b.created_at DESC LIMIT 100`))));
app.get('/api/briefs/:id/:file(stl|scad|png)', wrap(async (req, res) => {
  const b = await one('SELECT stl, scad, preview_png, spec FROM briefs WHERE id=$1', [req.params.id]);
  const name = String(b?.spec?.product_name || `brief-${req.params.id}`).replace(/[^a-z0-9]+/gi, '-').toLowerCase();
  if (req.params.file === 'png') return b?.preview_png ? res.type('png').send(b.preview_png) : res.sendStatus(404);
  if (req.params.file === 'scad') return b?.scad ? res.type('text/plain').attachment(`${name}.scad`).send(b.scad) : res.sendStatus(404);
  return b?.stl ? res.type('model/stl').attachment(`${name}.stl`).send(b.stl) : res.sendStatus(404);
}));
app.post('/api/briefs/:id/stage', wrap(async (req, res) => {
  const st = String(req.body.stage);
  if (st === 'brief') await q('UPDATE briefs SET attempts=0, reject_reason=NULL WHERE id=$1', [req.params.id]); // retry design
  res.json(await setStage(Number(req.params.id), st));
}));
app.post('/api/briefs/:id/shot', wrap(async (req, res) => {
  const b = await one('SELECT shot_list FROM briefs WHERE id=$1', [req.params.id]);
  const list = b.shot_list || []; const i = Number(req.body.i);
  if (list[i]) list[i].done = Boolean(req.body.done);
  await q('UPDATE briefs SET shot_list=$2, updated_at=now() WHERE id=$1', [req.params.id, JSON.stringify(list)]);
  if (list.length && list.every(x => x.done)) await setStage(Number(req.params.id), 'photographed');
  res.json(list);
}));
app.get('/api/scans', wrap(async (req, res) => res.json(await rows(`SELECT * FROM scans ORDER BY pinned DESC, (status='wanted') DESC, demand DESC, subject LIMIT 60`))));
app.post('/api/scans/refresh', wrap(async (req, res) => res.json(await refreshScans())));
app.post('/api/scans', wrap(async (req, res) => res.json(await one(`INSERT INTO scans(subject, kind, areas, notes, pinned) VALUES ($1,$2,$3,$4,true)
  ON CONFLICT (subject) DO UPDATE SET pinned=true RETURNING *`, [req.body.subject, req.body.kind || 'vehicle', req.body.areas || null, req.body.notes || null]))));
app.patch('/api/scans/:id', wrap(async (req, res) => {
  const f = ['status', 'areas', 'file_path', 'notes', 'pinned', 'kind'], sets = [], vals = [req.params.id];
  for (const k of f) if (k in req.body) { vals.push(req.body[k]); sets.push(`${k}=$${vals.length}`); }
  res.json(await one(`UPDATE scans SET ${sets.join(', ')}, updated_at=now() WHERE id=$1 RETURNING *`, vals));
}));

app.use(express.static(path.join(__dirname, '..', 'public'), { extensions: ['html'] }));

// ---------- background schedules
let importing = false;
async function runImport(reason) {
  if (importing) return; importing = true;
  try {
    const r = reason === 'quick' ? { orders: await importOrders(3) } : await importAll();
    const sync = await syncPaidOrderJobs();
    // In site broker mode the site already pings every new Etsy order; don't double up.
    if (sync.to_print && reason === 'quick' && !brokerMode()) await send(`🛒 ${sync.to_print} new paid order line(s) queued to print, ${sync.from_shelf} ship from shelf.\n/queue to see the plan`);
    return r;
  } catch (e) { console.error('import failed', e.message); await logAction('importer', 'import_failed', { reason, error: e.message }); }
  finally { importing = false; }
}

async function tick() {
  try {
    const s = await getSettings();
    if (s.demo_mode === true) return;
    const now = new Date();
    const clk = makeClock(s, now);
    const h = clk.localHour(now);
    const day = now.toLocaleDateString('en-CA', { timeZone: s.timezone });
    const connected = (await isConnected().catch(() => ({}))).connected;
    // every 30 min: new orders
    if (connected && now.getMinutes() % 30 === 0) await runImport('quick');
    // 2:00 nightly full import (listings snapshot, 90d orders, ledger fees)
    if (connected && h >= 2 && h < 3) { const k = `import:${day}`; if (await one('INSERT INTO alerts_sent(dedupe_key) VALUES ($1) ON CONFLICT DO NOTHING RETURNING 1', [k])) await runImport('nightly'); }
    // 3:00 signal engine (competitors, requests, Etsy gaps, review pains, scoring)
    if (h >= 3 && h < 4 && await one('INSERT INTO alerts_sent(dedupe_key) VALUES ($1) ON CONFLICT DO NOTHING RETURNING 1', [`scouts:${day}`])) {
      runScouts().catch(e => console.error('scouts', e.message));
    }
    // opportunity cards: normally sent when the PC radar reports in; this is the fallback
    if (h >= (s.digest_fallback_hour ?? 9) && h < 12) await finishMorning(send, { fallback: true }).catch(e => console.error('digest', e.message));
    // 48h promise: nudge once per stage when a GO product is within 12h of (or past) its deadline
    for (const b of await stalledBriefs()) {
      const left = hoursLeft(b), what = { brief: 'waiting for the PC radar to design it', designing: 'design in progress', designed: 'design ready, prototype not started', printing: 'prototype not printed yet', printed: 'printed, needs photos' }[b.stage];
      await sendOnce(`stall:${b.id}:${b.stage}`, `⏰ <b>${esc(b.name || b.keyword)}</b>: ${what}. ${left >= 0 ? `${left}h left` : `${-left}h past`} on the 48h clock.`);
    }
    // 7:00 morning brief
    if (h >= 7 && h < 8) {
      const k = `digest:${day}`;
      if (await one('INSERT INTO alerts_sent(dedupe_key) VALUES ($1) ON CONFLICT DO NOTHING RETURNING 1', [k])) {
        const plan = await buildPlan(); await commitNext(plan);
        await send(await dailyDigest(plan, await listingAudit()));
      }
    }
    // 20:30 evening load: what to put on each printer overnight
    if (h >= 20.5 && h < 21 && await one('INSERT INTO alerts_sent(dedupe_key) VALUES ($1) ON CONFLICT DO NOTHING RETURNING 1', [`evening:${day}`])) {
      const plan = await buildPlan();
      await send(`🌙 <b>Evening load</b>\n${planText(plan, s.timezone)}`);
    }
    // filament: alert once per day per spool type
    for (const f of await filamentAlerts()) {
      await sendOnce(`filament:${f.material}|${f.color}:${day}`, `🧵 ${f.will_stall ? '⛔ Will stall' : 'Reorder'}: <b>${esc(f.material_name)} ${esc(f.color_name)}</b> — ${Math.round(f.grams_left)}g on hand, ${Math.round(f.grams_reserved)}g reserved by queued jobs.`);
    }
  } catch (e) { console.error('tick error', e.message); }
}

const port = Number(process.env.PORT || 3000);
await migrate();
await seedDefaults();
if (!(await one('SELECT 1 FROM printers LIMIT 1'))) await loadFarm();
app.listen(port, () => console.log(`Trend-to-Print on :${port}`));
setInterval(tick, 60_000);
startPolling(handleCommand);
