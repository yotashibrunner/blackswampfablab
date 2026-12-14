// Phase 2 end-to-end: real Trend-to-Print server + mock Etsy, site, Telegram and local LLM.
// Drives the same HTTP calls the PC trend-radar makes (set RADAR_DIR to use the radar's own hub.js instead).
// Usage: ALLOW_WIPE=1 DATABASE_URL=... node test/phase2.mjs   (wipes business tables: scratch DB only)
if (process.env.ALLOW_WIPE !== '1') { console.error('Refusing: wipes tables. Set ALLOW_WIPE=1 on a scratch DB.'); process.exit(1); }
import http from 'node:http';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import pg from 'pg';

const listen = srv => new Promise(r => srv.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${srv.address().port}`)));
const json = (res, o, c = 200) => { res.writeHead(c, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
const body = req => new Promise(r => { let b = ''; req.on('data', d => b += d); req.on('end', () => r(b)); });
const M = d => ({ amount: Math.round(d * 100), divisor: 100, currency_code: 'USD' });
const SECRET = 'SECRET', BOT = '123:abc';
const now = Math.floor(Date.now() / 1000);

// ---- mock Etsy
let shopCalls = 0;
const etsyHits = [];
const etsy = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'); etsyHits.push(u.pathname);
  if (req.headers['x-api-key'] !== `KEY:${SECRET}`) return json(res, { error: 'bad key' }, 403);
  if (u.pathname === '/application/listings/active') {
    const kw = u.searchParams.get('keywords');
    const hot = /cupholder/.test(kw);
    return json(res, { count: hot ? 312 : 48000, results: Array.from({ length: 25 }, (_, i) => ({
      listing_id: (hot ? 5000 : 6000) + i, title: hot && i % 2 ? 'Vintage sticker bundle' : `${kw} premium`, url: `https://etsy.test/l/${i}`,
      num_favorers: hot ? 40 + i : 5, price: M(hot ? 22 : 9), shop_id: [456, 101, 102, 103][i % 4], created_timestamp: now - 900 * 86400 })) });
  }
  const rv = u.pathname.match(/^\/application\/listings\/(\d+)\/reviews$/);
  if (rv) return json(res, { results: [
    { rating: 2, review: 'Looked fine. The tabs snapped the first week and it rattles over every bump.' },
    { rating: 5, review: 'Love it!' }, { rating: 3, review: `Doesn't fit the 2-door model, too loose. (${rv[1]})` }] });
  const disc = u.pathname.match(/^\/application\/shops\/(101|102|103)$/);
  if (disc) return json(res, { shop_id: Number(disc[1]), shop_name: `AutoShop${disc[1]}`, transaction_sold_count: 500 });
  if (u.pathname === '/application/shops') return json(res, { results: [{ shop_id: 999, shop_name: 'RivalPrints' }] });
  if (u.pathname === '/application/shops/999') return json(res, { shop_id: 999, shop_name: 'RivalPrints', transaction_sold_count: 1000 + 20 * shopCalls++, listing_active_count: 40, num_favorers: 500 });
  if (u.pathname === '/application/shops/999/listings/active') return json(res, { results: [
    { listing_id: 1, title: 'Tacoma Grab Handle Phone Mount | Fits 2024+', url: 'https://etsy.test/c1', price: M(shopCalls > 1 ? 32 : 28), num_favorers: shopCalls > 1 ? 80 : 50 },
    ...(shopCalls > 1 ? [{ listing_id: 2, title: 'Magnetic Spice Rack Fridge Organizer', url: 'https://etsy.test/c2', price: M(19), num_favorers: 3 }] : [])] });
  json(res, { error: 'nf ' + u.pathname }, 404);
});
// ---- mock site
const site = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const sig = m => crypto.createHmac('sha256', SECRET).update(m).digest('hex');
  if (u.pathname === '/ops/etsy-token') return req.headers['x-ops-token'] === sig('etsy-token-v1') ? json(res, { access_token: '1.t', expires_at: Date.now() + 3e6, shop_id: '456', shop_name: 'BSFL', scopes: 'transactions_r', telegram_chat_id: '777' }) : json(res, {}, 401);
  if (u.pathname === '/ops/requests') {
    if (req.headers['x-ops-token'] !== sig('requests-v1')) return json(res, {}, 401);
    return json(res, { requests: [
      { id: 1, type: 'part_request', status: 'new', title: 'RAV4 rear cupholder', details: '2 door 1998, the cupholder insert snapped and nobody sells it', vehicle: '1998 RAV4', created_at: '2026-11-01 10:00:00' },
      { id: 2, type: 'part_request', status: 'quoted', title: 'cupholder insert rav4 2door', details: 'looking for a rear cupholder insert', quote_price: 2500, created_at: '2026-11-20 10:00:00' },
      { id: 3, type: 'part_request', status: 'paid', title: 'rear cupholder insert for rav4', details: 'two door, black', created_at: '2026-12-01 10:00:00' },
      { id: 4, type: 'organizer', status: 'new', title: 'gridfinity drawer', details: 'custom bins for a snap-on drawer', created_at: '2026-12-02 10:00:00' }] });
  }
  json(res, {}, 404);
});
// ---- mock Telegram
const tgSent = [];
const tg = http.createServer(async (req, res) => {
  const b = JSON.parse(await body(req) || '{}');
  if (req.url.endsWith('/sendMessage')) { tgSent.push(b); return json(res, { ok: true, result: { message_id: tgSent.length } }); }
  json(res, { ok: true, result: [] });
});
// ---- mock local LLM (OpenAI-compatible)
let llmCalls = 0;
const llm = http.createServer(async (req, res) => {
  if (req.url.endsWith('/models')) return json(res, { data: [{ id: 'nomic-embed-text' }, { id: 'llama3.2:3b' }, { id: 'qwen3:14b' }] });
  const b = JSON.parse(await body(req)); llmCalls++;
  assert.equal(b.model, 'qwen3:14b');
  const items = b.messages[1].content.split('\n').filter(l => l.startsWith('{')).map(l => JSON.parse(l));
  const out = items.map(o => /cupholder/.test(o.keyword) ? { id: o.id, score: 84, verdict: 'go', window_weeks: 26, est_price: 24, est_margin: 0.7, ip_risk: 'medium', idea: 'Drop-in rear cupholder insert for gen-1 RAV4 2-door', rationale: '3 custom requests, weak Etsy results, nobody sells it' }
    : /yoda/.test(o.keyword) ? { id: o.id, score: 90, verdict: 'go', ip_risk: 'low', idea: 'baby yoda planter', rationale: 'hot' } // validator must override
    : { id: o.id, score: 55, verdict: 'watch', window_weeks: 8, ip_risk: 'low', rationale: 'some momentum' });
  json(res, { choices: [{ message: { content: `<think>scoring</think>\n\`\`\`json\n${JSON.stringify(out)}\n\`\`\`` } }] });
});

const [etsyUrl, siteUrl, tgUrl, llmUrl] = await Promise.all([listen(etsy), listen(site), listen(tg), listen(llm)]);

// ---- clean DB, start the real server
const db = new pg.Client({ connectionString: process.env.DATABASE_URL }); await db.connect();
const port = 3400 + Math.floor(Math.random() * 400);
const base = `http://127.0.0.1:${port}`;
const srv = spawn(process.execPath, ['src/server.js'], { cwd: new URL('..', import.meta.url).pathname, stdio: ['ignore', 'pipe', 'pipe'], env: {
  ...process.env, PORT: String(port), DASHBOARD_PASSWORD: 'pw', SITE_URL: siteUrl, ETSY_KEYSTRING: 'KEY', ETSY_SHARED_SECRET: SECRET,
  ETSY_API_BASE: etsyUrl, TELEGRAM_BOT_TOKEN: BOT, TELEGRAM_API_BASE: tgUrl, PUBLIC_URL: base, LOCAL_LLM_URL: '', ANTHROPIC_API_KEY: '' } });
let log = ''; srv.stdout.on('data', d => log += d); srv.stderr.on('data', d => log += d);
const sleep = ms => new Promise(r => setTimeout(r, ms));
for (let i = 0; i < 50 && !log.includes('Trend-to-Print on'); i++) await sleep(200);
assert.ok(log.includes('Trend-to-Print on'), log);
await db.query(`TRUNCATE pain_points, briefs, opportunities, signals, custom_requests, request_clusters, competitor_listings, competitor_snapshots, competitor_shops, alerts_sent RESTART IDENTITY CASCADE`);
await db.query(`DELETE FROM action_log; UPDATE settings SET value='false' WHERE key='demo_mode'`);

const AUTH = { authorization: 'Basic ' + Buffer.from('eric:pw').toString('base64'), 'content-type': 'application/json' };
const call = async (method, path, b, headers = AUTH) => {
  const r = await fetch(base + path, { method, headers, body: b ? JSON.stringify(b) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, body: j };
};

try {
  // competitor watch + nightly scouts
  const c = await call('POST', '/api/competitors', { shop: 'RivalPrints' });
  assert.equal(c.body.shop_id, '999');
  await call('POST', '/api/scouts/run');
  for (let i = 0; i < 60; i++) { if ((await db.query(`SELECT 1 FROM action_log WHERE action='nightly_run'`)).rowCount) break; await sleep(250); }
  await db.query(`UPDATE competitor_snapshots SET date = date - 1`); // pretend yesterday
  await db.query(`DELETE FROM action_log WHERE action='nightly_run'`);
  await call('POST', '/api/scouts/run');
  for (let i = 0; i < 60; i++) { if ((await db.query(`SELECT 1 FROM action_log WHERE action='nightly_run'`)).rowCount) break; await sleep(250); }
  const sig = (await db.query(`SELECT metric, entity, value FROM signals WHERE source='competitor' ORDER BY id`)).rows;
  assert.ok(sig.some(s => s.metric === 'sales_per_day' && Number(s.value) === 20), JSON.stringify(sig));
  assert.ok(sig.some(s => s.metric === 'new_listing' && /Spice Rack/.test(s.entity)));
  assert.ok(sig.some(s => s.metric === 'fav_gain' && Number(s.value) === 30));
  assert.ok(sig.some(s => s.metric === 'price_change'));
  const shops = (await db.query(`SELECT shop_id, note FROM competitor_shops ORDER BY shop_id`)).rows;
  assert.ok(['101', '102', '103'].every(id => shops.some(s => s.shop_id === id)), 'auto-discovered page-one shops: ' + JSON.stringify(shops));
  assert.ok(!shops.some(s => s.shop_id === '456'), 'never watches our own shop');
  assert.ok(shops.find(s => s.shop_id === '101').note.startsWith('auto:'));
  const clusters = (await db.query(`SELECT label, size FROM request_clusters ORDER BY size DESC`)).rows;
  assert.equal(clusters[0].size, 3, JSON.stringify(clusters));
  const reqText = (await db.query(`SELECT text FROM custom_requests`)).rows.map(r => r.text).join(' ');
  assert.doesNotMatch(reqText, /@|phone/i);
  const fromRequests = (await db.query(`SELECT * FROM opportunities WHERE 'requests' = ANY(sources)`)).rows;
  assert.equal(fromRequests.length, 1);
  assert.ok(fromRequests[0].features.etsy, 'request opportunity was enriched with Etsy gap');

  // PC radar hand-off
  const key = crypto.createHmac('sha256', BOT.replace(/^bot/i, '')).update('ttp-ingest-v1').digest('hex');
  const ING = { 'x-ingest-key': key, 'content-type': 'application/json' };
  assert.equal((await call('POST', '/api/ingest/radar', { candidates: [] }, { 'x-ingest-key': 'nope', 'content-type': 'application/json' })).status, 401);
  const payload = {
    candidates: [
      { keyword: 'rav4 cupholder insert', idea: 'rear cupholder', fit: 0.9, ip_risk: 'low', score: 2.1, signals: ['Google rising +350%'], keys: ['google_rising'] },
      { keyword: 'baby yoda planter', idea: 'planter', fit: 0.8, ip_risk: 'low', score: 3, signals: ['Amazon M&S +900%'], keys: ['amazon'] },
      { keyword: 'dewalt battery wall mount', idea: 'wall mount for 20V packs', fit: 0.8, ip_risk: 'low', score: 1.2, signals: ['MakerWorld hot'], keys: ['makerworld'] },
      { keyword: 'cheap thing', makeable: false, keys: ['amazon'] }
    ],
    launches: [{ product: 'P3C', brand: 'Bambu Lab', launch_date: new Date(Date.now() + 20 * 864e5).toISOString().slice(0, 10), date_confidence: 'reported', accessory_ideas: [{ idea: 'spool shelf', keyword: 'p3c spool shelf' }] }],
    pains: [{ keyword: 'rav4 cupholder insert', quote: 'I wish someone made a rear cupholder insert for the 2 door, the factory one always breaks.', url: 'https://reddit.test/x', source: 'reddit', theme: 'r/RAV4' }]
  };
  let r;
  if (process.env.RADAR_DIR) {
    Object.assign(process.env, { TTP_URL: base, TELEGRAM_BOT_TOKEN: BOT, LOCAL_LLM_URL: `${llmUrl}/v1`, LOCAL_LLM_MODEL: '' });
    const { syncHub } = await import(`${process.env.RADAR_DIR}/src/hub.js`);
    r = await syncHub(payload);
    assert.ok(r.scored >= 4, JSON.stringify(r));
    assert.ok(r.cards >= 2, JSON.stringify(r));
  } else {
    r = (await call('POST', '/api/ingest/radar?enrich=1', payload, ING)).body;
    assert.equal(r.opportunities, 4, JSON.stringify(r)); // makeable:false skipped; launch adds one
    const un = (await call('GET', '/api/ingest/unscored?limit=40', null, ING)).body;
    for (const b of un.batches) {
      const reply = await fetch(`${llmUrl}/v1/chat/completions`, { method: 'POST', body: JSON.stringify({ model: 'qwen3:14b', messages: [{ role: 'system', content: b.prompt.system }, { role: 'user', content: b.prompt.user }] }) }).then(x => x.json());
      const txt = reply.choices[0].message.content.replace(/<think>[\s\S]*?<\/think>/, '').replace(/```(json)?/g, '');
      await call('POST', '/api/ingest/scores', { results: JSON.parse(txt), scorer: 'local:qwen3:14b' }, ING);
    }
    const cloud = (await call('POST', '/api/ingest/done', { origin: 'cloud' }, ING)).body;
    assert.match(cloud.skipped, /cloud/);
    const done = (await call('POST', '/api/ingest/done', { origin: 'pc', scored_local: 5 }, ING)).body;
    assert.ok(done.sent >= 2, JSON.stringify(done));
  }
  assert.ok(llmCalls >= 1);

  const cups = (await db.query(`SELECT * FROM opportunities WHERE keyword LIKE '%cupholder%'`)).rows;
  assert.equal(cups.length, 1, 'radar keyword and request cluster merged into one opportunity: ' + cups.map(c => c.keyword));
  const cup = cups[0];
  assert.ok(cup.sources.includes('requests') && cup.sources.includes('radar') && cup.sources.includes('reddit'), cup.sources.join());
  assert.equal(cup.verdict, 'go'); assert.match(cup.scorer, /^local:qwen3/); assert.equal(cup.ip_risk, 'medium');
  assert.ok(cup.features.etsy.gap > 0 && cup.features.etsy.count === 312);
  assert.equal(cup.features.requests?.size, 3, 'radar keyword matched the request cluster');
  const pains = (await db.query(`SELECT source FROM pain_points WHERE opportunity_id=$1`, [cup.id])).rows.map(p => p.source);
  assert.ok(pains.includes('etsy_review') && pains.includes('reddit'), JSON.stringify(pains));
  const yoda = (await db.query(`SELECT verdict, score, ip_risk FROM opportunities WHERE keyword='baby yoda planter'`)).rows[0];
  assert.deepEqual([yoda.verdict, yoda.ip_risk], ['kill', 'high'], 'IP validator overrides the model');
  assert.equal((await db.query(`SELECT count(*)::int n FROM opportunities WHERE keyword='cheap thing'`)).rows[0].n, 0);
  assert.equal((await db.query(`SELECT count(*)::int n FROM opportunities WHERE needs_score`)).rows[0].n, 0, 'everything scored (rest by heuristic)');

  // Telegram cards
  const cards = tgSent.filter(m => m.reply_markup?.inline_keyboard);
  assert.ok(cards.length >= 2 && cards.length <= 8, `cards ${cards.length}`);
  assert.equal(String(tgSent[0].chat_id), '777', 'chat id borrowed from the site');
  const cupCard = cards.find(m => /cupholder/.test(m.text));
  assert.ok(cupCard, 'cupholder carded'); assert.match(cupCard.text, /🟢 GO/); assert.match(cupCard.text, /“/);
  assert.ok(!cards.some(m => /yoda/.test(m.text)), 'IP item never carded');
  assert.equal((await call('POST', '/api/ingest/done', { origin: 'pc' }, ING)).body.skipped, 'already sent today');

  // one-tap decision from the card (no password), tampered link refused
  const goUrl = cupCard.reply_markup.inline_keyboard[0][0].url;
  assert.equal((await fetch(goUrl.replace(/s=\w+/, 's=000000000000000000000000'))).status, 403);
  const page = await fetch(goUrl);
  assert.equal(page.status, 200); assert.match(await page.text(), /brief created/);
  const brief = (await db.query(`SELECT * FROM briefs WHERE opportunity_id=$1`, [cup.id])).rows[0];
  assert.ok(brief && brief.must_haves.length >= 1 && Number(brief.price_target) > 0, JSON.stringify(brief));
  assert.equal((await db.query(`SELECT status FROM opportunities WHERE id=$1`, [cup.id])).rows[0].status, 'go');

  // dashboard API
  const list = (await call('GET', '/api/opportunities')).body;
  assert.ok(list.length >= 5);
  const det = (await call('GET', `/api/opportunities/${cup.id}`)).body;
  assert.ok(det.pains.length >= 2 && det.brief);
  assert.equal((await fetch(`${base}/api/opportunities`)).status, 401, 'dashboard API still needs the password');
  console.log(`cards: ${cards.length}, etsy calls: ${etsyHits.length}, llm calls: ${llmCalls}`);
  console.log('PHASE 2 CHECKS PASSED');
} finally {
  srv.kill(); await db.end(); [etsy, site, tg, llm].forEach(s => s.close());
  if (process.env.SHOW_LOG) console.log(log);
}
