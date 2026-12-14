// Phase 5a end-to-end: grading, analyst report, exit reviews (kill switch, retire, discount, redesign, keep),
// post-mortems -> learned signal weights -> scorer prompt + heuristic, outcomes feed for the PC radar.
// Usage: ALLOW_WIPE=1 DATABASE_URL=... [RADAR_DIR=../trend-radar] node test/phase5.mjs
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

const E = { patches: [], puts: [] };
const etsy = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'), body = await readBody(req);
  if (req.headers['x-api-key'] !== `KEY:${SECRET}`) return json(res, { error: 'key' }, 403);
  let m;
  if (req.method === 'PATCH' && (m = u.pathname.match(/^\/application\/shops\/456\/listings\/(\d+)$/))) { E.patches.push({ id: m[1], ...Object.fromEntries(new URLSearchParams(body.toString())) }); return json(res, { listing_id: Number(m[1]) }); }
  if ((m = u.pathname.match(/^\/application\/listings\/(\d+)\/inventory$/))) {
    if (req.method === 'GET') return json(res, { products: [{ product_id: 1, sku: '', property_values: [], offerings: [{ price: M(24), quantity: 5, is_enabled: true }] }] });
    E.puts.push({ id: m[1], ...JSON.parse(body.toString()) }); return json(res, { products: [] });
  }
  json(res, { error: 'nf ' + req.method + ' ' + u.pathname }, 404);
});
const site = http.createServer((req, res) => {
  const sig = crypto.createHmac('sha256', SECRET).update('etsy-token-v1').digest('hex');
  if (req.url.startsWith('/ops/etsy-token') && req.headers['x-ops-token'] === sig) return json(res, { access_token: '456.t', expires_at: Date.now() + 3e6, shop_id: '456', telegram_chat_id: '777', scopes: 'listings_r listings_w' });
  json(res, {}, 404);
});
const tg = [];
const tgSrv = http.createServer(async (req, res) => { tg.push({ path: req.url, body: (await readBody(req)).toString('utf8') }); json(res, { ok: true, result: { message_id: tg.length } }); });
const [etsyUrl, siteUrl, tgUrl] = await Promise.all([listen(etsy), listen(site), listen(tgSrv)]);

const db = new pg.Client({ connectionString: process.env.DATABASE_URL }); await db.connect();
const port = 3990 + Math.floor(Math.random() * 40), base = `http://127.0.0.1:${port}`;
const ENV = { PORT: String(port), DASHBOARD_PASSWORD: PW, SITE_URL: siteUrl, ETSY_KEYSTRING: 'KEY', ETSY_SHARED_SECRET: SECRET, ETSY_API_BASE: etsyUrl, TELEGRAM_BOT_TOKEN: BOT, TELEGRAM_API_BASE: tgUrl, PUBLIC_URL: base, LOCAL_LLM_URL: '', ANTHROPIC_API_KEY: '' };
Object.assign(process.env, ENV);
const srv = spawn(process.execPath, ['src/server.js'], { cwd: new URL('..', import.meta.url).pathname, env: { ...process.env, ...ENV } });
let log = ''; srv.stdout.on('data', d => log += d); srv.stderr.on('data', d => log += d);
for (let i = 0; i < 50 && !log.includes('Trend-to-Print on'); i++) await sleep(200);

await db.query(`TRUNCATE exit_reviews, postmortems, ab_tests, listing_drafts, brief_photos, scans, pain_points, briefs, opportunities, signals, print_jobs, alerts_sent, orders, listing_stats, listing_skus, listings, skus, products RESTART IDENTITY CASCADE`);
await db.query(`DELETE FROM action_log; DELETE FROM settings WHERE key='learned_key_weights'; UPDATE settings SET value='false' WHERE key IN ('demo_mode','kill_switch')`);

// ---- seed: winner (amazon), dead (reddit, launched 100d ago), fading, a dead one for discount, one for redesign
async function product({ name, keyword, sources, keys, days, price = 24, orders = [], views = [] }) {
  const o = (await db.query(`INSERT INTO opportunities(keyword, name, sources, features, status, score, verdict) VALUES ($1,$1,$2,$3,'launched',70,'go') RETURNING id`, [keyword, sources, { radar: { keys } }])).rows[0];
  const p = (await db.query(`INSERT INTO products(name, status, launched_at) VALUES ($1,'active', now() - make_interval(days => $2)) RETURNING id`, [name, days])).rows[0];
  const s = (await db.query(`INSERT INTO skus(product_id, sku_code, print_minutes, grams, price) VALUES ($1,$2,90,50,$3) RETURNING id`, [p.id, `SKU-${p.id}`, price])).rows[0];
  await db.query(`INSERT INTO briefs(opportunity_id, problem, stage, product_id, sku_id) VALUES ($1,$2,'listed',$3,$4)`, [o.id, name, p.id, s.id]);
  const l = (await db.query(`INSERT INTO listings(sku_id, product_id, channel, external_id, title, price, status, listed_at, url) VALUES ($1,$2,'etsy',$3,$4,$5,'active', now() - make_interval(days => $6), 'https://etsy.com/l') RETURNING id`, [s.id, p.id, String(7000 + p.id), name, price, days])).rows[0];
  await db.query(`INSERT INTO listing_skus(listing_id, sku_id) VALUES ($1,$2)`, [l.id, s.id]);
  for (const [i, ago] of orders.entries()) await db.query(`INSERT INTO orders(channel, external_order_id, external_line_id, listing_id, sku_id, qty, gross, net, ordered_at, status) VALUES ('etsy',$1,$1,$2,$3,1,$4,$5, now() - make_interval(days => $6),'completed')`, [`o${l.id}-${i}`, l.id, s.id, price, price * 0.8, ago]);
  for (const [ago, v] of views) await db.query(`INSERT INTO listing_stats(listing_id, date, views) VALUES ($1, current_date - $2::int, $3)`, [l.id, ago, v]);
  return { opp: o.id, product: p.id, listing: l.id };
}
const win = await product({ name: 'Gridfinity Bit Bin', keyword: 'gridfinity bit holder', sources: ['amazon'], keys: ['amazon'], days: 35, orders: [2, 5, 9, 12, 20], views: [[1, 40], [3, 40], [9, 30]] });
const dead = await product({ name: 'Desk Cable Clip', keyword: 'cable clip desk', sources: ['reddit'], keys: ['reddit'], days: 100, views: [[2, 5], [10, 5], [40, 20]] });
const fade = await product({ name: 'Wall Hook Set', keyword: 'wall hook set', sources: ['reddit'], keys: ['reddit'], days: 70, orders: [40], views: [[1, 5], [3, 4], [9, 40], [11, 30]] });
const dead2 = await product({ name: 'Plant Marker', keyword: 'plant marker', sources: ['google_rising'], keys: ['google_rising'], days: 80, views: [[3, 10]] });
const dead3 = await product({ name: 'Key Hook', keyword: 'key hook', sources: ['reddit'], keys: ['reddit'], days: 75, views: [[3, 10]] });

const AUTH = { authorization: 'Basic ' + Buffer.from('eric:' + PW).toString('base64'), 'content-type': 'application/json' };
const ING = { 'x-ingest-key': crypto.createHmac('sha256', BOT).update('ttp-ingest-v1').digest('hex'), 'content-type': 'application/json' };
const call = async (m, p, b, h = AUTH) => { const r = await fetch(base + p, { method: m, headers: h, body: b ? JSON.stringify(b) : undefined }); const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; } return { status: r.status, body: j }; };

try {
  const A = await import('../src/analyst/index.js');
  // grading
  const an = (await call('GET', '/api/analyst')).body;
  const g = Object.fromEntries(an.scorecard.map(c => [c.title, c.grade]));
  assert.deepEqual(g, { 'Gridfinity Bit Bin': 'winner', 'Desk Cable Clip': 'dead', 'Wall Hook Set': 'fading', 'Plant Marker': 'dead', 'Key Hook': 'dead' });

  // morning report
  const rep = await A.analystReport();
  assert.match(rep, /3 moves today/); assert.match(rep, /Winner: "Gridfinity Bit Bin" sold 5/);

  // exit reviews: max 2 a day, dead first
  const ex = await A.proposeExits();
  assert.equal(ex.length, 2); assert.ok(ex.every(e => e.grade === 'dead'));
  const ex2 = await A.proposeExits();
  assert.deepEqual(ex2.map(e => e.grade).sort(), ['dead', 'fading'], 'next day: the rest, none repeated');
  assert.equal((await A.proposeExits()).length, 0, 'open reviews are not re-proposed');
  const reviews = (await db.query(`SELECT e.id, l.title FROM exit_reviews e JOIN listings l ON l.id=e.listing_id ORDER BY e.id`)).rows;
  const rid = t => reviews.find(r => r.title === t)?.id;
  const card = A.exitCard({ ...ex[0], id: ex[0].id });
  assert.equal(card.buttons.flat().length, 4);

  // kill switch blocks the Etsy write, review stays open
  await call('PUT', '/api/settings', { kill_switch: true });
  const cableId = rid('Desk Cable Clip');
  const blocked = await fetch(`${base}/x/${cableId}/retire?s=${A.exitSig(cableId, 'retire')}`);
  assert.equal(blocked.status, 400); assert.match(await blocked.text(), /Kill switch/);
  assert.equal(E.patches.length, 0);
  assert.equal((await db.query(`SELECT status FROM exit_reviews WHERE id=$1`, [cableId])).rows[0].status, 'proposed');
  assert.ok((await db.query(`SELECT 1 FROM action_log WHERE action='blocked_by_kill_switch'`)).rowCount);
  await call('PUT', '/api/settings', { kill_switch: false });

  // bad signature refused; retire via signed link
  assert.equal((await fetch(`${base}/x/${cableId}/retire?s=000000000000000000000000`)).status, 403);
  const ok = await fetch(`${base}/x/${cableId}/retire?s=${A.exitSig(cableId, 'retire')}`);
  assert.equal(ok.status, 200, await ok.text());
  assert.deepEqual(E.patches.at(-1), { id: String(7000 + dead.product), state: 'inactive' });
  assert.equal((await db.query(`SELECT status FROM listings WHERE id=$1`, [dead.listing])).rows[0].status, 'inactive');
  assert.equal((await db.query(`SELECT status FROM products WHERE id=$1`, [dead.product])).rows[0].status, 'retired');
  assert.equal((await db.query(`SELECT bool_or(active) a FROM skus WHERE product_id=$1`, [dead.product])).rows[0].a, false);
  assert.match(await (await fetch(`${base}/x/${cableId}/retire?s=${A.exitSig(cableId, 'retire')}`)).text(), /Already decided/);

  // discount (dashboard), redesign, keep
  const d1 = await call('POST', `/api/exits/${rid('Plant Marker')}/discount`);
  assert.match(d1.body.result, /19\.99/); assert.equal(E.puts.at(-1).products[0].offerings[0].price, 19.99);
  const briefsBefore = Number((await db.query('SELECT count(*) n FROM briefs')).rows[0].n);
  const d2 = await call('POST', `/api/exits/${rid('Wall Hook Set')}/redesign`);
  assert.match(d2.body.result, /New brief/);
  const nb = (await db.query('SELECT * FROM briefs ORDER BY id DESC LIMIT 1')).rows[0];
  assert.equal(Number((await db.query('SELECT count(*) n FROM briefs')).rows[0].n), briefsBefore + 1);
  assert.equal(nb.opportunity_id, fade.opp); assert.equal(nb.stage, 'brief');
  const pend = (await call('GET', '/api/ingest/briefs/pending', null, ING)).body;
  assert.ok(JSON.stringify(pend).includes('Redesign'), 'PC designer picks up the redesign brief');
  // no re-proposal right after a discount/redesign; the retired one is gone
  assert.equal((await A.proposeExits()).length, 0, 'no re-proposal after retire/discount/redesign');
  const keep = await call('POST', `/api/exits/${(await db.query(`SELECT e.id FROM exit_reviews e JOIN listings l ON l.id=e.listing_id WHERE l.title='Key Hook'`)).rows[0].id}/keep`);
  assert.match(keep.body.result, /60 days/);
  assert.equal((await A.proposeExits()).length, 0);

  // post-mortems: winner at 30d, cable clip at 30 + 90d, others at 30d
  const pms = await A.runPostmortems();
  const byName = pms.reduce((a, p) => ((a[p.name] ??= []).push(`${p.checkpoint}:${p.outcome}`), a), {});
  assert.deepEqual(byName['Gridfinity Bit Bin'], ['30:winner']);
  assert.deepEqual(byName['Desk Cable Clip'].sort(), ['30:miss', '90:miss']);
  assert.equal((await A.runPostmortems()).length, 0, 'written once');
  const learned = (await db.query(`SELECT value FROM settings WHERE key='learned_key_weights'`)).rows[0].value;
  assert.ok(learned.amazon > 1 && learned.reddit < 1, JSON.stringify(learned));

  // scorer: prompt carries the track record; heuristic uses learned weights
  await db.query(`INSERT INTO opportunities(keyword, name, sources, features, status) VALUES ('magnetic tool tray','magnetic tool tray','{amazon}', '{"radar":{"keys":["amazon"]}}', 'new')`);
  const un = (await call('GET', '/api/ingest/unscored', null, ING)).body;
  assert.match(un.batches[0].prompt.system, /Track record/); assert.match(un.batches[0].prompt.system, /gridfinity bit holder: winner/);
  const O = await import('../src/opps/index.js');
  const l = (await O.loadForScoring({ limit: 5 })).find(o => o.keyword === 'magnetic tool tray');
  assert.ok(l.heuristic.score > O.heuristicScore(l, 0, {}).score);

  // outcomes for the PC radar learner
  const out = (await call('GET', '/api/ingest/outcomes', null, ING)).body.rows;
  assert.equal(out.length, 5);
  const gw = out.find(r => r.keyword === 'gridfinity bit holder');
  assert.equal(gw.sales, '5'); assert.equal(gw.signals, 'amazon'); assert.equal(gw.status, 'winner');
  assert.equal(out.find(r => r.keyword === 'cable clip desk').status, 'killed');
  assert.equal((await call('GET', '/api/ingest/outcomes')).status, 401, 'needs the ingest key');
  if (process.env.RADAR_DIR) {
    const { learnWeights } = await import(`${process.env.RADAR_DIR}/src/feedback.js`);
    const lw = learnWeights(out);
    assert.ok(lw.judged >= 4 && lw.weights.amazon > (lw.weights.reddit ?? 1), JSON.stringify(lw));
  }

  // Telegram /stop and /resume
  const C = await import('../src/commands.js');
  assert.match(await C.handleCommand('/stop'), /Kill switch ON/);
  assert.equal((await db.query(`SELECT value FROM settings WHERE key='kill_switch'`)).rows[0].value, true);
  assert.match(await C.handleCommand('/resume'), /off/);
  assert.match(await C.handleCommand('/report'), /3 moves/);
  console.log('PHASE 5A CHECKS PASSED');
} finally {
  srv.kill(); await db.end(); [etsy, site, tgSrv].forEach(s => s.close());
  if (process.env.SHOW_LOG) console.log(log);
  setTimeout(() => process.exit(process.exitCode || 0), 300);
}
