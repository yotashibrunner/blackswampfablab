// Phase 5b STL downloads end-to-end with the REAL site (SQLite, temp data dir) and a mock Etsy:
// proposals -> kill switch -> approve (brief file) -> site product + Etsy digital draft + file -> approve (PC file:
// requested, uploaded by the radar, then built) -> publish -> digital sale never becomes a print job.
// Usage: ALLOW_WIPE=1 DATABASE_URL=... RADAR_DIR=../trend-radar node test/digital.mjs
if (process.env.ALLOW_WIPE !== '1') { console.error('Refusing: wipes tables. Set ALLOW_WIPE=1 on a scratch DB.'); process.exit(1); }
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import pg from 'pg';

const RADAR = process.env.RADAR_DIR || new URL('../../../trend-radar', import.meta.url).pathname;
const SITE_DIR = new URL('../..', import.meta.url).pathname;
const SECRET = 'SECRET', BOT = '123:abc', PW = 'pw', sleep = ms => new Promise(r => setTimeout(r, ms));
const listen = srv => new Promise(r => srv.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${srv.address().port}`)));
const json = (res, o, c = 200) => { res.writeHead(c, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
const readBody = req => new Promise(r => { const b = []; req.on('data', d => b.push(d)); req.on('end', () => r(Buffer.concat(b))); });
const fx = n => fs.readFileSync(new URL(`./fixtures/${n}`, import.meta.url));
const M = d => ({ amount: Math.round(d * 100), divisor: 100, currency_code: 'USD' });
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 7)]);

// ---- real site on a temp data dir
const siteData = fs.mkdtempSync(path.join(os.tmpdir(), 'site-'));
const sitePort = 5100 + Math.floor(Math.random() * 50);
const site = spawn(process.execPath, ['src/server.js'], { cwd: SITE_DIR, env: { ...process.env, DATA_DIR: siteData, PORT: String(sitePort), ETSY_SHARED_SECRET: SECRET, SITE_URL: `http://127.0.0.1:${sitePort}`, DATABASE_URL: '' } });
let slog = ''; site.stdout.on('data', d => slog += d); site.stderr.on('data', d => slog += d);
for (let i = 0; i < 50 && !slog.includes('listening'); i++) await sleep(200);
const siteUrl = `http://127.0.0.1:${sitePort}`;

// front: serves the Etsy token (site has no Etsy connection here), forwards everything else to the real site
const front = http.createServer(async (req, res) => {
  const sig = crypto.createHmac('sha256', SECRET).update('etsy-token-v1').digest('hex');
  if (req.url.startsWith('/ops/etsy-token')) return req.headers['x-ops-token'] === sig ? json(res, { access_token: '456.t', expires_at: Date.now() + 3e6, shop_id: '456', telegram_chat_id: '777', scopes: 'listings_r listings_w' }) : json(res, {}, 401);
  const body = await readBody(req);
  const r = await fetch(siteUrl + req.url, { method: req.method, headers: { 'content-type': req.headers['content-type'] || 'application/json', 'x-ops-token': req.headers['x-ops-token'] || '' }, body: req.method === 'GET' ? undefined : body });
  res.writeHead(r.status, { 'content-type': r.headers.get('content-type') || 'text/plain' }); res.end(Buffer.from(await r.arrayBuffer()));
});

// ---- mock Etsy
const E = { listings: {}, files: [], images: [], patches: [], next: 9100 };
let etsyUrl;
const etsy = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'), body = await readBody(req); let m;
  if (u.pathname.startsWith('/img/')) { res.writeHead(200, { 'content-type': 'image/jpeg' }); return res.end(JPEG); }
  if (req.headers['x-api-key'] !== `KEY:${SECRET}`) return json(res, { error: 'key' }, 403);
  if ((m = u.pathname.match(/^\/application\/listings\/(\d+)\/images$/))) return json(res, { results: [{ rank: 1, url_fullxfull: `${etsyUrl}/img/${m[1]}-1.jpg` }, { rank: 2, url_fullxfull: `${etsyUrl}/img/${m[1]}-2.jpg` }] });
  if (u.pathname === '/application/shops/456/listings' && req.method === 'POST') {
    const f = Object.fromEntries(new URLSearchParams(body.toString()));
    const id = E.next++; E.listings[id] = { ...f, state: 'draft' }; return json(res, { listing_id: id, state: 'draft' }, 201);
  }
  if ((m = u.pathname.match(/^\/application\/shops\/456\/listings\/(\d+)\/images$/))) { E.images.push(m[1]); return json(res, { listing_image_id: E.images.length }); }
  if ((m = u.pathname.match(/^\/application\/shops\/456\/listings\/(\d+)\/files$/))) {
    const t = body.toString('latin1'); const fn = (t.match(/name="file"; filename="([^"]+)"/) || [])[1];
    const start = t.indexOf('\r\n\r\n', t.indexOf('name="file"')) + 4, end = t.indexOf('\r\n--', start);
    E.files.push({ listing: m[1], filename: fn, bytes: body.subarray(start, end) }); return json(res, { listing_file_id: E.files.length });
  }
  if ((m = u.pathname.match(/^\/application\/shops\/456\/listings\/(\d+)$/)) && req.method === 'PATCH') { const f = Object.fromEntries(new URLSearchParams(body.toString())); E.patches.push({ id: m[1], ...f }); if (f.state) E.listings[m[1]].state = f.state; return json(res, {}); }
  if ((m = u.pathname.match(/^\/application\/listings\/(\d+)$/))) { const L = E.listings[m[1]];
    return json(res, { listing_id: Number(m[1]), title: L.title, description: L.description, tags: L.tags.split(','), state: L.state, listing_type: 'download', url: `https://www.etsy.com/listing/${m[1]}`, price: M(Number(L.price)), quantity: 999, views: 0, num_favorers: 0,
      images: [{ url_570xN: 'x' }], inventory: { products: [{ product_id: 77, sku: '', property_values: [], offerings: [{ price: M(Number(L.price)), quantity: 999, is_enabled: true }] }] } }); }
  json(res, { error: 'nf ' + req.method + ' ' + u.pathname }, 404);
});
const tg = [];
const tgSrv = http.createServer(async (req, res) => { tg.push({ path: req.url, body: (await readBody(req)).toString('utf8') }); json(res, { ok: true, result: { message_id: tg.length } }); });
[etsyUrl] = await Promise.all([listen(etsy)]);
const [frontUrl, tgUrl] = await Promise.all([listen(front), listen(tgSrv)]);

// ---- hub
const db = new pg.Client({ connectionString: process.env.DATABASE_URL }); await db.connect();
const port = 4100 + Math.floor(Math.random() * 40), base = `http://127.0.0.1:${port}`;
const ENV = { PORT: String(port), DASHBOARD_PASSWORD: PW, SITE_URL: frontUrl, ETSY_KEYSTRING: 'KEY', ETSY_SHARED_SECRET: SECRET, ETSY_API_BASE: etsyUrl, TELEGRAM_BOT_TOKEN: BOT, TELEGRAM_API_BASE: tgUrl, PUBLIC_URL: base, ANTHROPIC_API_KEY: '', LOCAL_LLM_URL: '' };
Object.assign(process.env, ENV);
const hub = spawn(process.execPath, ['src/server.js'], { cwd: new URL('..', import.meta.url).pathname, env: { ...process.env, ...ENV } });
let log = ''; hub.stdout.on('data', d => log += d); hub.stderr.on('data', d => log += d);
for (let i = 0; i < 50 && !log.includes('Trend-to-Print on'); i++) await sleep(200);
await db.query(`TRUNCATE digital_offers, models, briefs, opportunities, print_jobs, orders, listing_stats, listing_skus, listings, skus, products RESTART IDENTITY CASCADE; DELETE FROM action_log; UPDATE settings SET value='false' WHERE key IN ('kill_switch','demo_mode')`);

async function product(name, extId, sold, { brief = false } = {}) {
  const p = (await db.query(`INSERT INTO products(name,status) VALUES ($1,'active') RETURNING id`, [name])).rows[0].id;
  const s = (await db.query(`INSERT INTO skus(product_id, sku_code, print_minutes, grams, material, data_source) VALUES ($1,$2,95,44,'PETG','slicer') RETURNING id`, [p, `SKU-${p}`])).rows[0].id;
  const l = (await db.query(`INSERT INTO listings(product_id, sku_id, channel, external_id, title, tags, price, status, taxonomy_id, url) VALUES ($1,$2,'etsy',$3,$4,$5,24,'active',1205,'https://etsy.com/x') RETURNING id`,
    [p, s, String(extId), `${name} | Free Shipping`, ['rav4 parts', 'gen 1 rav4', 'free shipping']])).rows[0].id;
  await db.query(`INSERT INTO listing_skus(listing_id, sku_id) VALUES ($1,$2)`, [l, s]);
  for (let i = 0; i < sold; i++) await db.query(`INSERT INTO orders(channel, external_order_id, external_line_id, listing_id, sku_id, qty, gross, net, ordered_at, status) VALUES ('etsy',$1,$1,$2,$3,1,24,19,now()-interval '5 days','completed')`, [`o${p}-${i}`, l, s]);
  if (brief) await db.query(`INSERT INTO briefs(problem, stage, product_id, sku_id, stl) VALUES ($1,'listed',$2,$3,$4)`, [name, p, s, fx('cup.stl')]);
  return { p, s, l };
}
const cup = await product('Rear Cupholder Insert', 8001, 5, { brief: true });
const bin = await product('Gridfinity Bit Bin', 8002, 4);
await product('Plant Marker', 8003, 1);

const AUTH = { authorization: 'Basic ' + Buffer.from('eric:' + PW).toString('base64'), 'content-type': 'application/json' };
const call = async (m, p, b) => { const r = await fetch(base + p, { method: m, headers: AUTH, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, body: await r.json().catch(() => null) }; };
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-'));
try {
  // PC finds the bin STL where it lives
  fs.mkdirSync(path.join(root, 'Documents', 'Prints'), { recursive: true });
  fs.writeFileSync(path.join(root, 'Documents', 'Prints', 'gridfinity bit bin.stl'), fx('bin1.stl'));
  Object.assign(process.env, { TTP_URL: base, MODEL_DIRS: path.join(root, 'Documents'), MODELS_STATE: path.join(root, 'state.json') });
  const R = await import(`${RADAR}/src/models.js`);
  const s1 = await R.syncModels();
  assert.equal(s1.matched, 1, JSON.stringify(s1)); assert.deepEqual(s1.sent, []);

  const D = await import('../src/digital/index.js');
  const offers = await D.proposeDigital({ max: 5 });
  assert.deepEqual(offers.map(o => o.name).sort(), ['Gridfinity Bit Bin', 'Rear Cupholder Insert'], 'proven sellers with a known file only');
  assert.equal((await D.proposeDigital({ max: 5 })).length, 0, 'not re-proposed');
  const oc = offers.find(o => o.name === 'Rear Cupholder Insert'), ob = offers.find(o => o.name === 'Gridfinity Bit Bin');
  assert.match(D.offerCard(oc).text, /own design/); assert.match(D.offerCard(ob).text, /gridfinity bit bin\.stl/);

  // kill switch: nothing reaches the site or Etsy
  await fetch(`${base}/api/settings`, { method: 'PUT', headers: AUTH, body: JSON.stringify({ kill_switch: true }) });
  const ks = await fetch(D.digUrl(oc.id, 'approve').replace(/^https?:\/\/[^/]+/, base));
  assert.equal(ks.status, 400); assert.match(await ks.text(), /Kill switch/);
  assert.equal(Object.keys(E.listings).length, 0);
  await fetch(`${base}/api/settings`, { method: 'PUT', headers: AUTH, body: JSON.stringify({ kill_switch: false }) });
  { const rr = await call('POST', `/api/digital/${oc.id}/approve`); assert.equal(rr.body?.etsy, 'draft', JSON.stringify(rr)); }

  // cupholder (brief file): site product + Etsy digital draft with the exact file
  const lc = E.listings[9100];
  assert.equal(lc.type, 'download'); assert.equal(lc.price, '6.99'); assert.equal(lc.who_made, 'i_did'); assert.equal(lc.taxonomy_id, '1205');
  assert.ok(!('shipping_profile_id' in lc)); assert.match(lc.title, /STL File/); assert.ok(lc.tags.startsWith('stl file,3d print file,digital download'));
  assert.ok(E.files[0].bytes.equals(fx('cup.stl')), 'the brief STL is the file attached');
  assert.equal(E.images.filter(x => x === '9100').length, 2, 'photos copied from the printed listing');
  assert.equal(lc.state, 'draft');
  const oRow = (await db.query(`SELECT * FROM digital_offers WHERE id=$1`, [oc.id])).rows[0];
  assert.equal(oRow.status, 'draft'); assert.match(oRow.site_url, /\/p\/rear-cupholder-insert$/);
  const page = await fetch(siteUrl + '/p/rear-cupholder-insert').then(r => r.text());
  assert.match(page, /Rear Cupholder Insert/); assert.match(page, /6\.99/);
  const siteFiles = fs.readdirSync(path.join(siteData, 'files'));
  assert.equal(siteFiles.length, 1); assert.ok(fs.readFileSync(path.join(siteData, 'files', siteFiles[0])).equals(fx('cup.stl')));
  assert.ok(tg.some(m => /STL ready/.test(m.body) && /Publish on Etsy/.test(m.body)));

  // bin (PC file): approval asks the PC; the radar uploads on its next run; then built
  const ab = await fetch(D.digUrl(ob.id, 'approve').replace(/^https?:\/\/[^/]+/, base));
  assert.match(await ab.text(), /PC will send the file/);
  assert.equal((await db.query(`SELECT status FROM digital_offers WHERE id=$1`, [ob.id])).rows[0].status, 'waiting_file');
  const s2 = await R.syncModels();
  assert.deepEqual(s2.sent, [{ name: 'gridfinity bit bin.stl', stored: true }]);
  assert.equal((await db.query(`SELECT status FROM digital_offers WHERE id=$1`, [ob.id])).rows[0].status, 'draft');
  assert.ok(E.files[1].bytes.equals(fx('bin1.stl')) && E.files[1].filename === 'gridfinity bit bin.stl');
  assert.deepEqual((await R.syncModels()).sent, [], 'uploaded once');

  // publish via signed link; bad link refused
  assert.equal((await fetch(`${base}/g/${ob.id}/publish?s=000000000000000000000000`)).status, 403);
  const pb = await fetch(D.digUrl(ob.id, 'publish').replace(/^https?:\/\/[^/]+/, base));
  assert.equal(pb.status, 200, await pb.text());
  assert.equal(E.listings[9101].state, 'active');
  const dl = (await db.query(`SELECT l.product_id, s.digital, s.made_to_order FROM listings l JOIN listing_skus ls ON ls.listing_id=l.id JOIN skus s ON s.id=ls.sku_id WHERE l.external_id='9101'`)).rows[0];
  assert.deepEqual(dl, { product_id: bin.p, digital: true, made_to_order: false });
  assert.equal((await db.query(`SELECT count(*)::int n FROM products`)).rows[0].n, 3, 'no orphan product');

  // a digital sale never becomes a print job
  const dsku = (await db.query(`SELECT s.id FROM skus s JOIN listing_skus ls ON ls.sku_id=s.id JOIN listings l ON l.id=ls.listing_id WHERE l.external_id='9101'`)).rows[0].id;
  await db.query(`INSERT INTO orders(channel, external_order_id, external_line_id, sku_id, qty, gross, net, ordered_at, status) VALUES ('etsy','d1','d1',$1,1,6.99,5.5,now(),'paid')`, [dsku]);
  const Q = await import('../src/queue/index.js');
  await Q.syncPaidOrderJobs();
  assert.equal((await db.query(`SELECT count(*)::int n FROM print_jobs`)).rows[0].n, 0);
  assert.equal((await db.query(`SELECT fulfillment FROM orders WHERE external_order_id='d1'`)).rows[0].fulfillment, 'digital');

  // decline: not asked again
  const list = (await call('GET', '/api/digital')).body;
  assert.deepEqual(list.map(o => o.status).sort(), ['draft', 'live']);
  console.log('DIGITAL CHECKS PASSED');
} finally {
  hub.kill(); site.kill(); await db.end(); [etsy, front, tgSrv].forEach(s => s.close());
  fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(siteData, { recursive: true, force: true });
  if (process.env.SHOW_LOG) console.log(log, slog);
  setTimeout(() => process.exit(process.exitCode || 0), 300);
}
