// Phase 3 end-to-end: GO -> brief -> (radar designs) -> prototype job -> printed -> photographed, plus scans and 48h nudges.
// Usage: ALLOW_WIPE=1 DATABASE_URL=... [RADAR_DIR=../trend-radar] [STL=/path/part.stl] node test/phase3.mjs
if (process.env.ALLOW_WIPE !== '1') { console.error('Refusing: wipes tables. Set ALLOW_WIPE=1 on a scratch DB.'); process.exit(1); }
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import pg from 'pg';

const listen = srv => new Promise(r => srv.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${srv.address().port}`)));
const json = (res, o, c = 200) => { res.writeHead(c, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
const SECRET = 'SECRET', BOT = '123:abc', PW = 'pw';
const sleep = ms => new Promise(r => setTimeout(r, ms));

const etsy = http.createServer((req, res) => json(res, { count: 100, results: [] }));
const site = http.createServer((req, res) => {
  const sig = crypto.createHmac('sha256', SECRET).update('etsy-token-v1').digest('hex');
  if (req.url.startsWith('/ops/etsy-token') && req.headers['x-ops-token'] === sig) return json(res, { access_token: '1.t', expires_at: Date.now() + 3e6, shop_id: '456', telegram_chat_id: '777' });
  json(res, {}, 404);
});
const tg = [];
const tgSrv = http.createServer((req, res) => { let b = []; req.on('data', d => b.push(d)); req.on('end', () => { tg.push({ path: req.url, body: Buffer.concat(b).toString('utf8') }); json(res, { ok: true, result: { message_id: tg.length } }); }); });
const [etsyUrl, siteUrl, tgUrl] = await Promise.all([listen(etsy), listen(site), listen(tgSrv)]);

const db = new pg.Client({ connectionString: process.env.DATABASE_URL }); await db.connect();
const port = 3800 + Math.floor(Math.random() * 150), base = `http://127.0.0.1:${port}`;
const srv = spawn(process.execPath, ['src/server.js'], { cwd: new URL('..', import.meta.url).pathname, env: {
  ...process.env, PORT: String(port), DASHBOARD_PASSWORD: PW, SITE_URL: siteUrl, ETSY_KEYSTRING: 'KEY', ETSY_SHARED_SECRET: SECRET,
  ETSY_API_BASE: etsyUrl, TELEGRAM_BOT_TOKEN: BOT, TELEGRAM_API_BASE: tgUrl, PUBLIC_URL: base, LOCAL_LLM_URL: '', ANTHROPIC_API_KEY: '' } });
let log = ''; srv.stdout.on('data', d => log += d); srv.stderr.on('data', d => log += d);
for (let i = 0; i < 50 && !log.includes('Trend-to-Print on'); i++) await sleep(200);
await db.query(`TRUNCATE scans, pain_points, briefs, opportunities, signals, custom_requests, request_clusters, print_jobs, alerts_sent RESTART IDENTITY CASCADE`);
await db.query(`DELETE FROM skus WHERE sku_code LIKE 'PROTO-%'; DELETE FROM action_log; UPDATE settings SET value='false' WHERE key='demo_mode'`);

const AUTH = { authorization: 'Basic ' + Buffer.from('eric:' + PW).toString('base64'), 'content-type': 'application/json' };
const ING = { 'x-ingest-key': crypto.createHmac('sha256', BOT).update('ttp-ingest-v1').digest('hex'), 'content-type': 'application/json' };
const call = async (m, p, b, h = AUTH) => { const r = await fetch(base + p, { method: m, headers: h, body: b ? JSON.stringify(b) : undefined }); const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; } return { status: r.status, body: j }; };
const sig = (msg) => crypto.createHmac('sha256', PW).update(msg).digest('hex').slice(0, 24);

try {
  // GO from a card link
  await call('POST', '/api/ingest/radar', { candidates: [{ keyword: 'rav4 cupholder insert', idea: 'rear cupholder insert, gen-1 2-door', fit: 0.9, keys: ['google_rising'], signals: ['rising'] }],
    pains: [{ keyword: 'rav4 cupholder insert', quote: 'The factory cupholder snapped and nobody sells a replacement for the 2 door.', source: 'reddit' }] }, ING);
  const opp = (await db.query(`SELECT id FROM opportunities WHERE keyword LIKE '%cupholder%'`)).rows[0];
  assert.equal((await fetch(`${base}/d/${opp.id}/go?s=${sig(`decide:${opp.id}:go`)}`)).status, 200);
  let b = (await db.query(`SELECT * FROM briefs WHERE opportunity_id=$1`, [opp.id])).rows[0];
  assert.equal(b.stage, 'brief');
  const hrs = (new Date(b.due_at) - Date.now()) / 36e5;
  assert.ok(hrs > 47 && hrs <= 48, `48h clock: ${hrs}`);

  // the PC radar's own worker: with no Claude key on the "PC" it must report a rejection, not hang
  if (process.env.RADAR_DIR) {
    Object.assign(process.env, { TTP_URL: base, TELEGRAM_BOT_TOKEN: BOT, ANTHROPIC_API_KEY: '' });
    const { designBriefs } = await import(`${process.env.RADAR_DIR}/src/briefs.js`);
    const r = await designBriefs();
    assert.deepEqual(r, { designed: 0, rejected: 1 });
    b = (await db.query(`SELECT stage, reject_reason FROM briefs WHERE id=$1`, [b.id])).rows[0];
    assert.equal(b.stage, 'rejected'); assert.match(b.reject_reason, /ANTHROPIC/);
    assert.ok(tg.some(m => /no design/.test(m.body)));
    await call('POST', `/api/briefs/${(await db.query('SELECT id FROM briefs')).rows[0].id}/stage`, { stage: 'brief' }); // "Try again"
  }
  const briefId = (await db.query('SELECT id FROM briefs')).rows[0].id;

  // radar picks it up
  const pend = (await call('GET', '/api/ingest/briefs/pending', null, ING)).body.briefs;
  assert.equal(pend.length, 1); assert.equal(pend[0].keyword, 'rav4 cupholder insert'); assert.ok(pend[0].pains[0].includes('snapped'));
  assert.equal((await call('GET', '/api/ingest/briefs/pending', null, ING)).body.briefs.length, 0, 'not handed out twice');
  assert.equal((await call('GET', '/api/ingest/briefs/pending', null, { 'x-ingest-key': 'x' })).status, 401);

  // radar uploads the design
  const stl = process.env.STL ? fs.readFileSync(process.env.STL) : Buffer.from('solid x\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 10 0 0\nvertex 0 10 0\nendloop\nendfacet\nendsolid x\n');
  const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
  const up = await call('POST', `/api/ingest/briefs/${briefId}/result`, { ok: true, scad: 'use <bases/cup_insert.scad>\ncup_insert(outer_d=78, inner_d=66);',
    stl_b64: stl.toString('base64'), png_b64: png.toString('base64'), base: 'cup_insert', scores: { overall: 7.8, sellable: 8 }, size: [80, 80, 60],
    brief: { product_name: 'Gen-1 RAV4 Rear Cupholder Insert', material: 'PETG for heat', est_print_hours: 2.5, est_grams: 60, price_usd: 24, interfaces_with: 'gen-1 RAV4 rear console', features: ['crush ribs for a snug fit'] } }, ING);
  assert.ok(up.body.job, JSON.stringify(up.body));
  b = (await db.query(`SELECT * FROM briefs WHERE id=$1`, [briefId])).rows[0];
  assert.equal(b.stage, 'printing'); assert.ok(b.stage_at.designed && b.stage_at.printing);
  assert.equal(b.shot_list.length, 7); assert.match(b.shot_list[2].shot, /RAV4 rear console/);
  const job = (await db.query(`SELECT j.*, s.sku_code, s.material, s.print_minutes FROM print_jobs j JOIN skus s ON s.id=j.sku_id WHERE j.id=$1`, [up.body.job])).rows[0];
  assert.deepEqual([job.tier, job.qty, job.sku_code, job.material, Number(job.print_minutes)], [3, 2, `PROTO-${briefId}`, 'PETG', 150]);
  const photo = tg.find(m => m.path.endsWith('/sendPhoto'));
  assert.ok(photo && /Design ready/.test(photo.body) && /inline_keyboard/.test(photo.body), 'design preview sent as a photo with buttons');

  // signed STL link + dashboard downloads
  const good = await fetch(`${base}/b/${briefId}/stl?s=${sig(`brief:${briefId}:stl`)}`);
  assert.equal(good.status, 200); assert.equal(Buffer.from(await good.arrayBuffer()).length, stl.length);
  assert.equal((await fetch(`${base}/b/${briefId}/stl?s=000000000000000000000000`)).status, 403);
  assert.equal((await fetch(`${base}/api/briefs/${briefId}/stl`, { headers: AUTH })).status, 200);
  assert.equal((await fetch(`${base}/api/briefs/${briefId}/stl`)).status, 401);
  const list = (await call('GET', '/api/briefs')).body;
  assert.equal(list[0].has_stl, true); assert.equal(list[0].stl, undefined, 'blobs stay out of the list');

  // prototype printed -> photo prompt
  await call('POST', `/api/jobs/${job.id}/start`, { printer: 'X1C' });
  await call('POST', `/api/jobs/${job.id}/done`, { minutes: 300, grams: 125 });
  b = (await db.query(`SELECT stage FROM briefs WHERE id=$1`, [briefId])).rows[0];
  assert.equal(b.stage, 'printed');
  const photoMsg = tg.find(m => /Prototype printed/.test(m.body));
  assert.ok(photoMsg && /Photographed/.test(photoMsg.body), 'photo shot list sent');
  // shot list ticked -> photographed
  for (let i = 0; i < 7; i++) await call('POST', `/api/briefs/${briefId}/shot`, { i, done: true });
  b = (await db.query(`SELECT stage, stage_at FROM briefs WHERE id=$1`, [briefId])).rows[0];
  assert.equal(b.stage, 'photographed'); assert.ok(b.stage_at.photographed);

  // signed Telegram link path for "printed"
  await call('POST', '/api/ingest/radar', { candidates: [{ keyword: 'tacoma grab handle phone mount', idea: 'ball mount', keys: ['amazon'] }] }, ING);
  const o2 = (await db.query(`SELECT id FROM opportunities WHERE keyword LIKE '%tacoma%'`)).rows[0];
  await fetch(`${base}/d/${o2.id}/go?s=${sig(`decide:${o2.id}:go`)}`);
  const b2 = (await db.query(`SELECT id FROM briefs WHERE opportunity_id=$1`, [o2.id])).rows[0];
  assert.equal((await fetch(`${base}/b/${b2.id}/printed?s=${sig(`brief:${b2.id}:printed`)}`)).status, 200);
  assert.equal((await db.query(`SELECT stage FROM briefs WHERE id=$1`, [b2.id])).rows[0].stage, 'printed');

  // scan library from requests + opportunities
  await db.query(`INSERT INTO custom_requests(text, channel, external_id) VALUES ('RAV4 rear cupholder · vehicle: 1998 RAV4 2 door','site','a'),
                  ('cupholder insert rav4 two door','site','b'), ('dash tray · vehicle: 2019 Jeep Wrangler','site','c')`);
  const scans = (await call('POST', '/api/scans/refresh')).body;
  const rav = scans.find(s => s.subject === 'Toyota RAV4 2-door');
  assert.ok(rav && rav.pinned && rav.demand >= 2, JSON.stringify(scans.slice(0, 4)));
  assert.ok(scans.some(s => s.subject === 'Toyota Tacoma'));
  assert.ok(scans.some(s => s.subject === 'Jeep Wrangler'));
  const patched = (await call('PATCH', `/api/scans/${rav.id}`, { status: 'scanned', file_path: 'D:\\scans\\rav4-2door' })).body;
  assert.equal(patched.status, 'scanned');
  await call('POST', '/api/scans/refresh');
  assert.equal((await db.query(`SELECT status, file_path FROM scans WHERE id=$1`, [rav.id])).rows[0].status, 'scanned', 'refresh keeps Eric\'s status');

  // 48h nudge: a brief with 2h left gets one reminder from the minute tick
  await db.query(`UPDATE briefs SET due_at = now() + interval '2 hours' WHERE id=$1`, [b2.id]);
  for (let i = 0; i < 75 && !tg.some(m => /48h clock/.test(m.body) && /tacoma/i.test(m.body)); i++) await sleep(1000);
  assert.ok(tg.some(m => /⏰/.test(m.body) && /printed, needs photos/.test(m.body)), 'stall nudge sent');
  console.log(`telegram messages: ${tg.length}`);
  console.log('PHASE 3 CHECKS PASSED');
} finally {
  srv.kill(); await db.end(); [etsy, site, tgSrv].forEach(s => s.close());
  if (process.env.SHOW_LOG) console.log(log);
}
