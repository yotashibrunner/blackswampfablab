// Phase 4 end-to-end: photographed product -> copy -> Etsy DRAFT (mock Etsy checks every field) -> Publish link ->
// live + linked into the profit engine -> photo A/B rotation -> price test proposal/approval -> insert cards.
// Usage: ALLOW_WIPE=1 DATABASE_URL=... [RADAR_DIR=../trend-radar] node test/phase4.mjs
if (process.env.ALLOW_WIPE !== '1') { console.error('Refusing: wipes tables. Set ALLOW_WIPE=1 on a scratch DB.'); process.exit(1); }
import http from 'node:http';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import pg from 'pg';

const listen = srv => new Promise(r => srv.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${srv.address().port}`)));
const json = (res, o, c = 200) => { res.writeHead(c, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
const readBody = req => new Promise(r => { const b = []; req.on('data', d => b.push(d)); req.on('end', () => r(Buffer.concat(b))); });
const SECRET = 'SECRET', BOT = '123:abc', PW = 'pw';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const M = d => ({ amount: Math.round(d * 100), divisor: 100, currency_code: 'USD' });

// ---- mock Etsy (records what we send)
const E = { created: null, images: [], patches: [], inventoryPuts: [], listingState: 'draft' };
const etsy = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'), body = await readBody(req);
  if (req.headers['x-api-key'] !== `KEY:${SECRET}`) return json(res, { error: 'key' }, 403);
  const p = u.pathname;
  if (p === '/application/seller-taxonomy/nodes') return json(res, { results: [{ id: 1, name: 'Vehicles & Parts', children: [{ id: 1201, name: 'Car Parts & Accessories', children: [{ id: 1205, name: 'Cup Holders', children: [] }, { id: 1206, name: 'Phone Mounts', children: [] }] }] }] });
  if (p === '/application/shops/456/shipping-profiles') return json(res, { results: [{ shipping_profile_id: 777 }] });
  if (p === '/application/shops/456/policies/return') return json(res, { results: [{ return_policy_id: 888 }] });
  if (p === '/application/shops/456/readiness-state-definitions') return json(res, { results: [{ readiness_state_id: 111, readiness_state: 'ready_to_ship' }, { readiness_state_id: 222, readiness_state: 'made_to_order' }] });
  if (p === '/application/shops/456/listings' && req.method === 'POST') {
    assert.equal(req.headers['content-type'], 'application/x-www-form-urlencoded');
    E.created = Object.fromEntries(new URLSearchParams(body.toString()));
    return json(res, { listing_id: 5550001, state: 'draft' }, 201);
  }
  if (p === '/application/shops/456/listings/5550001/images' && req.method === 'POST') {
    const t = body.toString('latin1');
    const rank = (t.match(/name="rank"\r\n\r\n(\d+)/) || [])[1], reuse = (t.match(/name="listing_image_id"\r\n\r\n(\d+)/) || [])[1];
    E.images.push({ rank: Number(rank), reuse: reuse || null, hasFile: /name="image"; filename=/.test(t) });
    return json(res, { listing_image_id: reuse ? Number(reuse) : 9000 + E.images.length, rank: Number(rank) });
  }
  if (p === '/application/shops/456/listings/5550001' && req.method === 'PATCH') {
    const f = Object.fromEntries(new URLSearchParams(body.toString())); E.patches.push(f); if (f.state) E.listingState = f.state;
    return json(res, { listing_id: 5550001, state: E.listingState });
  }
  if (p === '/application/listings/5550001' && req.method === 'GET') return json(res, {
    listing_id: 5550001, title: E.created.title, description: E.created.description, tags: E.created.tags.split(','), state: E.listingState,
    url: 'https://www.etsy.com/listing/5550001', views: 0, num_favorers: 0, price: M(Number(E.created.price)), quantity: 10, created_timestamp: Math.floor(Date.now() / 1000),
    taxonomy_id: Number(E.created.taxonomy_id), shipping_profile_id: 777, return_policy_id: 888,
    images: [{ url_570xN: 'a' }, { url_570xN: 'b' }], inventory: { products: [{ product_id: 42, sku: '', property_values: [], offerings: [{ price: M(Number(E.created.price)), quantity: 10, is_enabled: true, readiness_state_id: 222 }] }] } });
  if (p === '/application/listings/5550001/inventory' && req.method === 'GET') return json(res, { products: [{ product_id: 42, sku: '', property_values: [], offerings: [{ offering_id: 1, price: M(24), quantity: 10, is_enabled: true, readiness_state_id: 222 }] }], price_on_property: [], quantity_on_property: [], sku_on_property: [] });
  if (p === '/application/listings/5550001/inventory' && req.method === 'PUT') { E.inventoryPuts.push(JSON.parse(body.toString())); return json(res, { products: [] }); }
  json(res, { error: 'nf ' + req.method + ' ' + p }, 404);
});
const site = http.createServer((req, res) => {
  const sig = crypto.createHmac('sha256', SECRET).update('etsy-token-v1').digest('hex');
  if (req.url.startsWith('/ops/etsy-token') && req.headers['x-ops-token'] === sig) return json(res, { access_token: '456.t', expires_at: Date.now() + 3e6, shop_id: '456', telegram_chat_id: '777', scopes: 'listings_r listings_w' });
  json(res, {}, 404);
});
const tg = [];
const tgSrv = http.createServer(async (req, res) => { tg.push({ path: req.url, body: (await readBody(req)).toString('utf8') }); json(res, { ok: true, result: { message_id: tg.length } }); });
// mock local LLM for the radar's copy writer
const llm = http.createServer(async (req, res) => {
  if (req.url.endsWith('/models')) return json(res, { data: [{ id: 'qwen3:14b' }, { id: 'gpt-oss:20b' }] });
  const b = JSON.parse((await readBody(req)).toString());
  assert.equal(b.model, 'gpt-oss:20b', 'plan model preferred');
  const ctx = JSON.parse(b.messages[1].content);
  assert.ok(ctx.taxonomy_candidates.some(c => c.id === 1205), 'cupholder category offered');
  json(res, { choices: [{ message: { content: JSON.stringify({ title: 'RAV4 Rear Cupholder Insert for 1996-2000 Gen 1 Two Door, Drop In Replacement, PETG', tags: ['rav4 cupholder', 'gen 1 rav4', 'rav4 parts', '2 door rav4', 'cup holder insert', 'toyota rav4 interior', 'rav4 accessories', '90s rav4', 'cupholder replacement', 'rav4 console', 'car cup holder', 'rav4 gift', 'xa10 rav4'],
    description: 'The factory cupholder snapped and nobody sells it? This drops right in.\n• Fits 1996-2000 RAV4 2-door rear console\n• Crush ribs for a snug fit\n• PETG for summer heat\nDesigned and printed in Toledo, Ohio.', materials: ['petg'], price: 24, taxonomy_id: 1205,
    video_scripts: [{ hook: 'Your RAV4 cupholder broke?', shots: ['broken stock part', 'drop in', 'cup in'], text: 'Gen 1 RAV4 fix', cta: 'Link in bio' }], captions: { tiktok: 'Gen 1 RAV4 fix #rav4' }, pinterest: { title: 'RAV4 cupholder insert', description: 'Gen 1 RAV4 rear cupholder replacement' } }) } }] });
});
const [etsyUrl, siteUrl, tgUrl, llmUrl] = await Promise.all([listen(etsy), listen(site), listen(tgSrv), listen(llm)]);

const db = new pg.Client({ connectionString: process.env.DATABASE_URL }); await db.connect();
const port = 3950 + Math.floor(Math.random() * 40), base = `http://127.0.0.1:${port}`;
const ENV = { PORT: String(port), DASHBOARD_PASSWORD: PW, SITE_URL: siteUrl, ETSY_KEYSTRING: 'KEY', ETSY_SHARED_SECRET: SECRET, ETSY_API_BASE: etsyUrl, TELEGRAM_BOT_TOKEN: BOT, TELEGRAM_API_BASE: tgUrl, PUBLIC_URL: base, LOCAL_LLM_URL: '', ANTHROPIC_API_KEY: '' };
const srv = spawn(process.execPath, ['src/server.js'], { cwd: new URL('..', import.meta.url).pathname, env: { ...process.env, ...ENV } });
let log = ''; srv.stdout.on('data', d => log += d); srv.stderr.on('data', d => log += d);
for (let i = 0; i < 50 && !log.includes('Trend-to-Print on'); i++) await sleep(200);
await db.query(`TRUNCATE ab_tests, listing_drafts, brief_photos, scans, pain_points, briefs, opportunities, signals, print_jobs, alerts_sent RESTART IDENTITY CASCADE`);
await db.query(`DELETE FROM listings WHERE external_id='5550001'; DELETE FROM skus WHERE sku_code LIKE 'PROTO-%' OR sku_code LIKE 'ETSY-5550001-%'; DELETE FROM action_log; UPDATE settings SET value='false' WHERE key='demo_mode'`);

const AUTH = { authorization: 'Basic ' + Buffer.from('eric:' + PW).toString('base64'), 'content-type': 'application/json' };
const ING = { 'x-ingest-key': crypto.createHmac('sha256', BOT).update('ttp-ingest-v1').digest('hex'), 'content-type': 'application/json' };
const call = async (m, p, b, h = AUTH) => { const r = await fetch(base + p, { method: m, headers: h, body: b ? JSON.stringify(b) : undefined }); const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; } return { status: r.status, body: j }; };
const sig = msg => crypto.createHmac('sha256', PW).update(msg).digest('hex').slice(0, 24);

try {
  // GO -> design -> printed -> photos -> photographed
  await call('POST', '/api/ingest/radar', { candidates: [{ keyword: 'rav4 cupholder insert', idea: 'rear cupholder insert', keys: ['google_rising'] }] }, ING);
  const opp = (await db.query(`SELECT id FROM opportunities LIMIT 1`)).rows[0];
  await fetch(`${base}/d/${opp.id}/go?s=${sig(`decide:${opp.id}:go`)}`);
  const briefId = (await db.query('SELECT id FROM briefs')).rows[0].id;
  await call('GET', '/api/ingest/briefs/pending', null, ING);
  await call('POST', `/api/ingest/briefs/${briefId}/result`, { ok: true, scad: 'cube(10);', stl_b64: Buffer.from('solid x\nendsolid x\n').toString('base64'),
    brief: { product_name: 'Gen-1 RAV4 Rear Cupholder Insert', material: 'PETG', est_print_hours: 2.5, est_grams: 60, price_usd: 24, interfaces_with: 'RAV4 rear console' } }, ING);
  await fetch(`${base}/b/${briefId}/printed?s=${sig(`brief:${briefId}:printed`)}`);
  for (const name of ['hero.jpg', 'inuse.jpg']) {
    const r = await fetch(`${base}/api/briefs/${briefId}/photos?name=${name}`, { method: 'POST', headers: { authorization: AUTH.authorization, 'content-type': 'image/jpeg' }, body: Buffer.from(`fake-${name}`) });
    assert.equal(r.status, 200);
  }
  assert.equal((await call('GET', '/api/ingest/listings/pending', null, ING)).body.drafts.length, 0, 'no copy before photographed');
  for (let i = 0; i < 7; i++) await call('POST', `/api/briefs/${briefId}/shot`, { i, done: true });

  // copy (radar worker with local LLM, or direct)
  let draftId;
  if (process.env.RADAR_DIR) {
    Object.assign(process.env, { TTP_URL: base, TELEGRAM_BOT_TOKEN: BOT, ANTHROPIC_API_KEY: '', LOCAL_LLM_URL: `${llmUrl}/v1`, LOCAL_LLM_MODEL: '' });
    const { writeListings } = await import(`${process.env.RADAR_DIR}/src/listings.js`);
    assert.deepEqual(await writeListings(), { written: 1 });
    draftId = (await db.query('SELECT id FROM listing_drafts')).rows[0].id;
  } else {
    const pend = (await call('GET', '/api/ingest/listings/pending', null, ING)).body.drafts;
    assert.equal(pend.length, 1); draftId = pend[0].id;
    const ctx = JSON.parse(pend[0].prompt.user);
    assert.ok(ctx.taxonomy_candidates.some(c => c.id === 1205));
    const reply = await fetch(`${llmUrl}/v1/chat/completions`, { method: 'POST', body: JSON.stringify({ model: 'gpt-oss:20b', messages: [{ role: 'system', content: '' }, { role: 'user', content: pend[0].prompt.user }] }) }).then(r => r.json());
    const r = await call('POST', `/api/ingest/listings/${draftId}/copy`, { copy: JSON.parse(reply.choices[0].message.content), writer: 'local:gpt-oss:20b' }, ING);
    assert.equal(r.body.etsy, 'draft', JSON.stringify(r.body));
  }

  // Etsy draft: every field Etsy requires, never published
  const c = E.created;
  assert.ok(c, 'draft created on Etsy');
  assert.equal(c.who_made, 'i_did'); assert.equal(c.when_made, 'made_to_order'); assert.equal(c.type, 'physical');
  assert.equal(c.shipping_profile_id, '777'); assert.equal(c.readiness_state_id, '222', 'made-to-order processing profile'); assert.equal(c.return_policy_id, '888');
  assert.equal(c.taxonomy_id, '1205'); assert.equal(c.price, '24');
  assert.equal(c.tags.split(',').length, 13); assert.ok(c.title.length <= 140);
  assert.ok(!('state' in c), 'never sent as active');
  assert.deepEqual(E.images.map(i => [i.rank, i.hasFile]), [[1, true], [2, true]]);
  assert.equal(E.listingState, 'draft');
  const card = tg.find(m => m.path.endsWith('/sendPhoto') && /Ready to publish/.test(m.body));
  assert.ok(card && /Publish/.test(card.body) && /0\.20/.test(card.body), 'Telegram card with Publish button and fee note');

  // dashboard edit flows to the Etsy draft
  await call('PATCH', `/api/drafts/${draftId}`, { title: 'Gen 1 RAV4 Rear Cupholder Insert, 1996-2000 Two Door, Drop In' });
  assert.equal(E.patches.at(-1).title, 'Gen 1 RAV4 Rear Cupholder Insert, 1996-2000 Two Door, Drop In');

  // Publish via the signed link (bad sig refused first)
  assert.equal((await fetch(`${base}/l/${draftId}/publish?s=000000000000000000000000`)).status, 403);
  assert.equal(E.listingState, 'draft');
  const pub = await fetch(`${base}/l/${draftId}/publish?s=${sig(`launch:${draftId}:publish`)}`);
  assert.equal(pub.status, 200, await pub.text());
  assert.equal(E.listingState, 'active'); assert.equal(E.patches.at(-1).return_policy_id, '888');
  const d = (await db.query('SELECT state, published_at FROM listing_drafts WHERE id=$1', [draftId])).rows[0];
  assert.equal(d.state, 'live');
  const b = (await db.query('SELECT stage, product_id, sku_id FROM briefs WHERE id=$1', [briefId])).rows[0];
  assert.equal(b.stage, 'listed');
  const l = (await db.query(`SELECT * FROM listings WHERE external_id='5550001'`)).rows[0];
  assert.equal(l.product_id, b.product_id, 'live listing linked to the brief product');
  assert.equal(String(l.taxonomy_id), '1205');
  const liveSku = (await db.query(`SELECT s.* FROM skus s JOIN listing_skus ls ON ls.sku_id=s.id WHERE ls.listing_id=$1`, [l.id])).rows[0];
  assert.equal(Number(liveSku.print_minutes), 150, 'print data carried to the live SKU');
  assert.equal((await db.query(`SELECT active FROM skus WHERE id=$1`, [b.sku_id])).rows[0].active, false, 'prototype SKU retired');
  assert.ok(tg.some(m => /Live on Etsy/.test(m.body) && /Video 1/.test(m.body) && /tiktok/i.test(m.body)), 'launch kit sent');

  // A/B: photo test started; rotate by faking time
  process.env.DATABASE_URL = process.env.DATABASE_URL; Object.assign(process.env, ENV);
  const L = await import('../src/launch/index.js');
  const t = (await db.query(`SELECT * FROM ab_tests WHERE kind='photo'`)).rows[0];
  assert.ok(t && t.status === 'running' && t.arms.length === 2);
  await db.query(`UPDATE ab_tests SET switched_at = now() - interval '8 days' WHERE id=$1`, [t.id]);
  await L.runAbTests();
  assert.deepEqual(E.images.at(-1), { rank: 1, reuse: t.arms[1].image_id, hasFile: false }, 'second photo moved to first');
  for (let k = 0; k < 3; k++) { await db.query(`UPDATE ab_tests SET switched_at = now() - interval '8 days' WHERE id=$1`, [t.id]); await L.runAbTests(); }
  const done = (await db.query(`SELECT status, winner, periods FROM ab_tests WHERE id=$1`, [t.id])).rows[0];
  assert.equal(done.status, 'done'); assert.equal(done.periods.length, 4);

  // price test: proposal on a converting-poorly listing, applied only after approval
  await db.query(`UPDATE listings SET listed_at = now() - interval '40 days', price=24 WHERE id=$1`, [l.id]);
  await db.query(`INSERT INTO listing_stats(listing_id, date, views, views_total) VALUES ($1, current_date - 3, 400, 400) ON CONFLICT (listing_id, date) DO UPDATE SET views=400`, [l.id]);
  const props = await L.proposePriceTests();
  assert.equal(props.length, 1); assert.equal(props[0].to, 20.99);
  assert.equal(E.inventoryPuts.length, 0, 'nothing changes before approval');
  const ok = await fetch(`${base}/pt/${props[0].test}/approve?s=${sig(`launch:${props[0].test}:price-test`)}`);
  assert.equal(ok.status, 200);
  assert.equal(E.inventoryPuts.at(-1).products[0].offerings[0].price, 20.99);
  assert.equal(E.inventoryPuts.at(-1).products[0].offerings[0].readiness_state_id, 222);

  // insert cards
  const pdf = await fetch(`${base}/api/insert/${briefId}.pdf`, { headers: AUTH });
  assert.equal(pdf.status, 200); assert.equal((await pdf.arrayBuffer()).byteLength > 5000, true);
  console.log('PHASE 4 CHECKS PASSED');
} finally {
  srv.kill(); await db.end(); [etsy, site, tgSrv, llm].forEach(s => s.close());
  if (process.env.SHOW_LOG) console.log(log);
  setTimeout(() => process.exit(process.exitCode || 0), 200);
}
