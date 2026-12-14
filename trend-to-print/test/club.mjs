// Phase 5b email list end-to-end with the REAL site and a mock Resend: signup -> confirm -> launch draft card ->
// kill switch -> send (segment, footer address, one-click unsubscribe header) -> unsubscribe -> no send without key.
// Usage: ALLOW_WIPE=1 DATABASE_URL=... node test/club.mjs
if (process.env.ALLOW_WIPE !== '1') { console.error('Refusing: wipes tables. Set ALLOW_WIPE=1 on a scratch DB.'); process.exit(1); }
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import pg from 'pg';
import { createRequire } from 'node:module';
const Database = createRequire(new URL('../../package.json', import.meta.url))('better-sqlite3'); // the site's dependency

const SITE_DIR = new URL('../..', import.meta.url).pathname;
const SECRET = 'SECRET', BOT = '123:abc', PW = 'pw', sleep = ms => new Promise(r => setTimeout(r, ms));
const listen = srv => new Promise(r => srv.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${srv.address().port}`)));
const json = (res, o, c = 200) => { res.writeHead(c, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
const readBody = req => new Promise(r => { const b = []; req.on('data', d => b.push(d)); req.on('end', () => r(Buffer.concat(b))); });

const mails = [];
const resend = http.createServer(async (req, res) => { mails.push(JSON.parse((await readBody(req)).toString())); json(res, { id: 'x' }); });
const tg = [];
const tgSrv = http.createServer(async (req, res) => { tg.push((await readBody(req)).toString('utf8')); json(res, { ok: true, result: { message_id: tg.length } }); });
const [resendUrl, tgUrl] = await Promise.all([listen(resend), listen(tgSrv)]);

async function startSite(extra = {}) {
  const port = 5200 + Math.floor(Math.random() * 50);
  const p = spawn(process.execPath, ['src/server.js'], { cwd: SITE_DIR, env: { ...process.env, DATA_DIR: siteData, PORT: String(port), ETSY_SHARED_SECRET: SECRET, SITE_URL: `http://127.0.0.1:${port}`, RESEND_API_BASE: resendUrl, DATABASE_URL: '', ...extra } });
  let l = ''; p.stdout.on('data', d => l += d); p.stderr.on('data', d => l += d);
  for (let i = 0; i < 50 && !l.includes('listening'); i++) await sleep(200);
  return { p, url: `http://127.0.0.1:${port}` };
}
const siteData = fs.mkdtempSync(path.join(os.tmpdir(), 'site-'));
let site = await startSite({ RESEND_API_KEY: 'rk' });

const db = new pg.Client({ connectionString: process.env.DATABASE_URL }); await db.connect();
const port = 4150 + Math.floor(Math.random() * 40), base = `http://127.0.0.1:${port}`;
const ENV = { PORT: String(port), DASHBOARD_PASSWORD: PW, SITE_URL: site.url, ETSY_KEYSTRING: 'KEY', ETSY_SHARED_SECRET: SECRET, TELEGRAM_BOT_TOKEN: BOT, TELEGRAM_CHAT_ID: '777', TELEGRAM_API_BASE: tgUrl, PUBLIC_URL: base };
Object.assign(process.env, ENV);
const hub = spawn(process.execPath, ['src/server.js'], { cwd: new URL('..', import.meta.url).pathname, env: { ...process.env, ...ENV } });
let log = ''; hub.stdout.on('data', d => log += d); hub.stderr.on('data', d => log += d);
for (let i = 0; i < 50 && !log.includes('Trend-to-Print on'); i++) await sleep(200);
await db.query(`TRUNCATE email_drafts, listing_skus, listings, skus, products RESTART IDENTITY CASCADE; UPDATE settings SET value='false' WHERE key='kill_switch'`);
const AUTH = { authorization: 'Basic ' + Buffer.from('eric:' + PW).toString('base64'), 'content-type': 'application/json' };

try {
  const C = await import('../src/club/index.js');
  const p = (await db.query(`INSERT INTO products(name) VALUES ('Cup') RETURNING id`)).rows[0].id;
  const listing = async (title, ext) => (await db.query(`INSERT INTO listings(product_id, channel, external_id, title, description, url, price, photo_set, status) VALUES ($1,'etsy',$2,$3,'Drops right in.','https://www.etsy.com/listing/'||$2, 24, '["https://i.etsystatic.com/a.jpg"]','active') RETURNING id`, [p, ext, title])).rows[0].id;
  assert.equal(await C.proposeLaunchEmail(await listing('Gen 1 RAV4 Cupholder', '1')), null, 'no draft while the list is empty');

  // signups through the real site: two RAV4 people, one gridfinity, one never confirms, one bot
  const join = (email, extra = '') => fetch(`${site.url}/club`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `email=${encodeURIComponent(email)}${extra}` });
  await join('a@x.com', '&i_rav4=on'); await join('B@X.com', '&i_rav4=on&i_stl=on'); await join('c@x.com', '&i_gridfinity=on'); await join('d@x.com'); await join('bot@x.com', '&website=spam');
  assert.equal(mails.length, 4, 'confirmation emails (none for the bot)');
  const sdb = new Database(path.join(siteData, 'store.db'));
  for (const e of ['a@x.com', 'b@x.com', 'c@x.com']) { const t = sdb.prepare('SELECT token FROM subscribers WHERE email=?').get(e).token; assert.equal((await fetch(`${site.url}/club/confirm/${t}`)).status, 200); }
  const st = await C.clubStatus();
  assert.deepEqual([st.active, st.pending, st.by_interest.rav4, st.can_send], [3, 1, 2, true]);

  // launch -> draft for the RAV4 segment + Telegram card
  const lid = await listing('Gen 1 RAV4 Rear Cupholder Insert | Free Shipping', '2');
  const d = await C.proposeLaunchEmail(lid);
  assert.equal(d.audience, 2);
  assert.ok(tg.some(t => /Email the list/.test(t) && /Send to 2/.test(t)));
  assert.equal(await C.proposeLaunchEmail(lid), null, 'one draft per launch');

  // kill switch, bad link, then send
  await fetch(`${base}/api/settings`, { method: 'PUT', headers: AUTH, body: JSON.stringify({ kill_switch: true }) });
  mails.length = 0;
  const ks = await fetch(C.mailUrl(d.id, 'send').replace(/^https?:\/\/[^/]+/, base)); assert.equal(ks.status, 400);
  await fetch(`${base}/api/settings`, { method: 'PUT', headers: AUTH, body: JSON.stringify({ kill_switch: false }) });
  assert.equal((await fetch(`${base}/m/${d.id}/send?s=000000000000000000000000`)).status, 403);
  const ok = await fetch(C.mailUrl(d.id, 'send').replace(/^https?:\/\/[^/]+/, base));
  assert.match(await ok.text(), /Sending to 2/);
  for (let i = 0; i < 30 && mails.length < 2; i++) await sleep(200);
  assert.deepEqual(mails.map(m => m.to).sort(), ['a@x.com', 'b@x.com'], 'only the RAV4 segment');
  const m0 = mails[0];
  assert.equal(m0.subject, 'New: Gen 1 RAV4 Rear Cupholder Insert');
  assert.match(m0.html, /4710 S Detroit Ave/); assert.match(m0.html, /\/club\/unsubscribe\//);
  assert.match(m0.headers['List-Unsubscribe'], /^<http.*\/club\/unsubscribe\/\w+>$/); assert.equal(m0.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  assert.match(await (await fetch(C.mailUrl(d.id, 'send').replace(/^https?:\/\/[^/]+/, base))).text(), /Already sent/);

  // one-click unsubscribe (POST like Gmail does)
  const unsubUrl = m0.headers['List-Unsubscribe'].slice(1, -1);
  assert.equal((await fetch(unsubUrl, { method: 'POST' })).status, 200);
  assert.equal((await C.clubStatus()).active, 2);

  // without a Resend key the site refuses to send, and the card says so
  site.p.kill(); await sleep(300); site = await startSite({ RESEND_API_KEY: '' });
  process.env.SITE_URL = site.url;
  const st2 = await C.clubStatus(); assert.equal(st2.can_send, false); assert.deepEqual(st2.missing, ['RESEND_API_KEY']);
  const d2 = await C.proposeLaunchEmail(await listing('Gridfinity Bit Bin', '3'));
  assert.ok(tg.at(-1).includes("Can&#39;t send yet") || tg.at(-1).includes("Can't send yet"));
  await assert.rejects(C.decideEmail(d2.id, 'send'), /RESEND_API_KEY/);
  console.log('CLUB CHECKS PASSED');
} finally {
  hub.kill(); site.p.kill(); await db.end(); [resend, tgSrv].forEach(s => s.close());
  fs.rmSync(siteData, { recursive: true, force: true });
  if (process.env.SHOW_LOG) console.log(log);
  setTimeout(() => process.exit(process.exitCode || 0), 300);
}
