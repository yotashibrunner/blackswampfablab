// Estimates end-to-end: the PC scanner measures STLs / sliced 3MFs where they are, the hub fills SKUs that have
// no numbers (never manual ones), sliced files set exact numbers and calibrate, re-runs skip unchanged files,
// dashboard estimate upload, and brief designs measured from their STL.
// Usage: ALLOW_WIPE=1 DATABASE_URL=... RADAR_DIR=../trend-radar node test/estimates.mjs
if (process.env.ALLOW_WIPE !== '1') { console.error('Refusing: wipes tables. Set ALLOW_WIPE=1 on a scratch DB.'); process.exit(1); }
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import pg from 'pg';
import AdmZip from 'adm-zip';

const RADAR = process.env.RADAR_DIR || new URL('../../../trend-radar', import.meta.url).pathname;
const BOT = '123:abc', PW = 'pw', sleep = ms => new Promise(r => setTimeout(r, ms));
const fx = n => fs.readFileSync(new URL(`./fixtures/${n}`, import.meta.url));
const db = new pg.Client({ connectionString: process.env.DATABASE_URL }); await db.connect();
const port = 4040 + Math.floor(Math.random() * 40), base = `http://127.0.0.1:${port}`;
const ENV = { PORT: String(port), DASHBOARD_PASSWORD: PW, TELEGRAM_BOT_TOKEN: BOT, TELEGRAM_API_BASE: 'http://127.0.0.1:9', PUBLIC_URL: base, ETSY_KEYSTRING: '', SITE_URL: '', ANTHROPIC_API_KEY: '', LOCAL_LLM_URL: '' };
const srv = spawn(process.execPath, ['src/server.js'], { cwd: new URL('..', import.meta.url).pathname, env: { ...process.env, ...ENV } });
let log = ''; srv.stdout.on('data', d => log += d); srv.stderr.on('data', d => log += d);
for (let i = 0; i < 50 && !log.includes('Trend-to-Print on'); i++) await sleep(200);
await db.query(`TRUNCATE model_aliases, models, briefs, opportunities, print_jobs, listing_skus, listings, skus, products RESTART IDENTITY CASCADE; DELETE FROM settings WHERE key='estimate_calibration'; DELETE FROM action_log`);

// SKUs: one with no data, one Eric typed by hand, one to be set by a sliced file
const prod = async (name, code, src, min = null, g = null) => { const p = (await db.query(`INSERT INTO products(name,status) VALUES ($1,'active') RETURNING id`, [name])).rows[0].id;
  await db.query(`INSERT INTO skus(product_id, sku_code, print_minutes, grams, data_source, material) VALUES ($1,$2,$3,$4,$5,'PLA')`, [p, code, min, g, src]); };
await prod('Gridfinity Bit Bin', 'GF-BIT-1', 'unset');
await prod('Rear Cupholder Insert', 'RAV4-CUP', 'manual', 95, 44);
await prod('Cable Clip Desk', 'CLIP-1', 'unset');

// fake PC folders: STLs + Bambu sliced files (mesh + slice_info) in nested dirs; junk to ignore
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-'));
const docs = path.join(root, 'Documents', 'Prints', 'RAV4'), dl = path.join(root, 'Downloads'), nm = path.join(root, 'Documents', 'node_modules', 'x');
[docs, dl, nm].forEach(d => fs.mkdirSync(d, { recursive: true }));
fs.writeFileSync(path.join(docs, 'gridfinity bit bin.stl'), fx('bin1.stl'));
fs.writeFileSync(path.join(docs, 'rear cupholder insert v3.stl'), fx('cup.stl'));
fs.writeFileSync(path.join(nm, 'ignored.stl'), fx('cube20.stl'));
fs.writeFileSync(path.join(dl, 'notes.txt'), 'x');
const stlToModel = buf => { // binary/ascii STL -> 3MF mesh xml
  const v = []; for (const m of buf.toString('latin1').matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)) v.push([+m[1], +m[2], +m[3]]);
  return `<model><resources><object id="1"><mesh><vertices>${v.map(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`).join('')}</vertices><triangles>${Array.from({ length: v.length / 3 }, (_, i) => `<triangle v1="${3 * i}" v2="${3 * i + 1}" v3="${3 * i + 2}"/>`).join('')}</triangles></mesh></object></resources></model>`;
};
const sliced = (stl, secs, grams, objects = 1) => { const z = new AdmZip(); z.addFile('3D/3dmodel.model', Buffer.from(stlToModel(stl)));
  z.addFile('Metadata/slice_info.config', Buffer.from(`<config><plate><metadata key="index" value="1"/><metadata key="prediction" value="${secs}"/><metadata key="weight" value="${grams}"/><filament id="1" type="PLA" color="#000" used_g="${grams}"/>${Array.from({ length: objects }, (_, i) => `<object identify_id="${i}" name="p" skipped="false"/>`).join('')}</plate></config>`)); return z.toBuffer(); };
// Bambu is faster than the fit profile: pretend real times are 0.8x of the base estimate, grams 1.05x
const { measureFile } = await import('../src/estimate/mesh.js');
const { estimate } = await import('../src/estimate/index.js');
const truth = n => { const e = estimate(measureFile(fx(n), n).metrics); return { secs: Math.round(e.minutes * 0.8 * 60), grams: Math.round(e.grams * 1.05 * 100) / 100 }; };
const c1 = truth('cube20.stl'), c2 = truth('cup.stl');
fs.writeFileSync(path.join(dl, 'cable clip desk.gcode.3mf'), sliced(fx('cube20.stl'), c1.secs * 4, c1.grams * 4, 4));   // 4 per plate
fs.writeFileSync(path.join(dl, 'test cube.gcode.3mf'), sliced(fx('cube20.stl'), c1.secs, c1.grams));
fs.writeFileSync(path.join(dl, 'cup test.gcode.3mf'), sliced(fx('cup.stl'), c2.secs, c2.grams));

const AUTH = { authorization: 'Basic ' + Buffer.from('eric:' + PW).toString('base64') };
try {
  Object.assign(process.env, { TTP_URL: base, TELEGRAM_BOT_TOKEN: BOT, MODEL_DIRS: [path.join(root, 'Documents'), dl].join(';'), MODELS_STATE: path.join(root, 'state.json') });
  const { syncModels } = await import(`${RADAR}/src/models.js`);
  const r1 = await syncModels();
  assert.equal(r1.measured, 5, JSON.stringify(r1)); assert.equal(r1.scanned, 5, 'node_modules skipped');
  const sku = async c => (await db.query(`SELECT print_minutes::float m, grams::float g, data_source, units_per_plate FROM skus WHERE sku_code=$1`, [c])).rows[0];
  const clip = await sku('CLIP-1');
  assert.equal(clip.data_source, 'slicer'); assert.equal(clip.units_per_plate, 4); assert.ok(Math.abs(clip.m - c1.secs / 60) < 0.2 && Math.abs(clip.g - c1.grams) < 0.2, JSON.stringify(clip));
  const cup = await sku('RAV4-CUP');
  assert.deepEqual([cup.m, cup.g, cup.data_source], [95, 44, 'manual'], 'hand-typed numbers never overwritten');
  const bin = await sku('GF-BIT-1');
  assert.equal(bin.data_source, 'estimate');
  const cal = (await db.query(`SELECT value FROM settings WHERE key='estimate_calibration'`)).rows[0].value;
  assert.equal(cal.samples, 3); assert.ok(Math.abs(cal.time_k - 0.8) < 0.03 && Math.abs(cal.grams_k - 1.05) < 0.03, JSON.stringify(cal));
  const raw = estimate(measureFile(fx('bin1.stl'), 'x.stl').metrics);
  assert.ok(Math.abs(bin.m - raw.minutes * 0.8) <= 1.5 && Math.abs(bin.g - raw.grams * 1.05) < 0.3, 'estimate uses the shop calibration');
  assert.equal((await syncModels()).measured, 0, 'unchanged files are not re-read');

  // dashboard: list + one-off estimate
  const list = await fetch(`${base}/api/models`, { headers: AUTH }).then(r => r.json());
  assert.equal(list.models.length, 5); assert.equal(list.calibration.samples, 3);
  assert.ok(list.models.find(m => m.name === 'gridfinity bit bin.stl').sku_codes.includes('GF-BIT-1'));
  const one = await fetch(`${base}/api/estimate?name=cube.stl&material=PETG`, { method: 'POST', headers: { ...AUTH, 'content-type': 'application/octet-stream' }, body: fx('cube20.stl') }).then(r => r.json());
  assert.equal(one.estimate.confidence, 'calibrated'); assert.ok(one.estimate.grams > 3.5 && one.estimate.grams < 5);
  assert.equal((await fetch(`${base}/api/estimate?name=x.stl`, { method: 'POST', headers: { ...AUTH, 'content-type': 'application/octet-stream' }, body: Buffer.from('nope') })).status, 400);
  assert.equal((await fetch(`${base}/api/ingest/models`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"models":[]}' })).status, 401);

  // unmatched file -> one-tap link -> remembered; rematch picks up files once a listing exists
  fs.writeFileSync(path.join(docs, 'LF_MIRROR_TRIM_tweeter_v16.stl'), fx('cube20.stl'));
  { const b = Buffer.from(fx('bin1.stl')); b.write('hex bit holder (own file)', 0); fs.writeFileSync(path.join(docs, 'hex bit holder deluxe.stl'), b); } // same shape, different file
  await syncModels();
  const lm = (await fetch(`${base}/api/models`, { headers: AUTH }).then(r => r.json())).models;
  const mirror = lm.find(m => m.name === 'LF_MIRROR_TRIM_tweeter_v16.stl');
  assert.equal(mirror.sku_codes, null, 'not guessed');
  await prod('Corner Trim Panel', 'TRIM-1', 'unset');
  const tp = (await db.query(`SELECT id FROM products WHERE name='Corner Trim Panel'`)).rows[0].id;
  const prods = await fetch(`${base}/api/products-lite`, { headers: AUTH }).then(r => r.json());
  assert.ok(prods.some(p => p.id === tp));
  const lk = await fetch(`${base}/api/models/${mirror.id}/link`, { method: 'POST', headers: { ...AUTH, 'content-type': 'application/json' }, body: JSON.stringify({ product_id: tp }) }).then(r => r.json());
  assert.deepEqual(lk.skus, ['TRIM-1']); assert.deepEqual(lk.filled, ['TRIM-1']);
  assert.equal((await sku('TRIM-1')).data_source, 'estimate');
  // same name again (new version of the file) matches through the remembered link
  fs.writeFileSync(path.join(docs, 'LF_MIRROR_TRIM_tweeter_v16.stl'), fx('cup.stl'));
  const again = await syncModels(); assert.ok(again.matched >= 1, JSON.stringify(again));
  // a listing created later: rematch finds the old file
  await prod('Hex Bit Holder Deluxe Organizer', 'HEX-1', 'unset');
  const rm = await fetch(`${base}/api/models/rematch`, { method: 'POST', headers: { ...AUTH, 'content-type': 'application/json' }, body: '{}' }).then(r => r.json());
  assert.ok(rm.matched.includes('hex bit holder deluxe.stl'), JSON.stringify(rm)); assert.equal((await sku('HEX-1')).data_source, 'estimate');

  // brief design: prototype SKU measured from the STL, not the designer's guess
  const o = (await db.query(`INSERT INTO opportunities(keyword,name,status) VALUES ('rav4 cup','rav4 cup','go') RETURNING id`)).rows[0].id;
  const b = (await db.query(`INSERT INTO briefs(opportunity_id, problem, stage) VALUES ($1,'cup','brief') RETURNING id`, [o])).rows[0].id;
  const ING = { 'x-ingest-key': crypto.createHmac('sha256', BOT).update('ttp-ingest-v1').digest('hex'), 'content-type': 'application/json' };
  const res = await fetch(`${base}/api/ingest/briefs/${b}/result`, { method: 'POST', headers: ING, body: JSON.stringify({ ok: true, scad: 'x', stl_b64: fx('cup.stl').toString('base64'), brief: { product_name: 'Cup Insert', material: 'PLA', est_print_hours: 9, est_grams: 400 }, route: 'sculpt', concept_b64: Buffer.from('concept-png').toString('base64') }) });
  assert.equal(res.status, 200, await res.text());
  const proto = (await db.query(`SELECT s.print_minutes::float m, s.grams::float g, s.data_source FROM skus s JOIN briefs b ON b.sku_id=s.id WHERE b.id=$1`, [b])).rows[0];
  assert.equal(proto.data_source, 'estimate');
  const br = (await db.query(`SELECT concept_png, design FROM briefs WHERE id=$1`, [b])).rows[0];
  assert.equal(br.concept_png.toString(), 'concept-png'); assert.equal(br.design.route, 'sculpt'); assert.ok(proto.g < 80 && proto.m < 300, JSON.stringify(proto));
  console.log('ESTIMATE CHECKS PASSED', JSON.stringify({ calibration: cal, bin, proto }));
} finally {
  srv.kill(); await db.end(); fs.rmSync(root, { recursive: true, force: true });
  if (process.env.SHOW_LOG) console.log(log);
  setTimeout(() => process.exit(process.exitCode || 0), 300);
}
