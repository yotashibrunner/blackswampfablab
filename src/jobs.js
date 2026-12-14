// Print jobs: Etsy orders (webhook + polling) -> template files -> Telegram alert.
// Everything is inert until the env vars are set:
//   ETSY_KEYSTRING, ETSY_SHARED_SECRET   (Etsy app, "Your Apps" page)
//   ETSY_WEBHOOK_SECRET                  (optional, whsec_... from the Webhook portal)
//   TELEGRAM_BOT_TOKEN                   (from @BotFather)
//   TELEGRAM_CHAT_ID                     (optional; auto-detected from your first message to the bot)
//   BASE_URL                             (already used by the site)
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { db, DATA_DIR, getSetting, setSetting } = require('./db');
const T = require('./templates');

const JOB_DIR = path.join(DATA_DIR, 'jobs');
fs.mkdirSync(JOB_DIR, { recursive: true });

db.exec(`
CREATE TABLE IF NOT EXISTS print_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL DEFAULT 'manual',   -- etsy | manual
  ref TEXT,                                -- Etsy receipt id / order ref
  line_id TEXT,                            -- Etsy transaction id
  template TEXT,
  input TEXT DEFAULT '{}',                 -- template fields + size/style/colors
  qty INTEGER DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'ready',    -- ready | review | printed | shipped | cancelled
  note TEXT DEFAULT '',
  raw TEXT DEFAULT '',                     -- buyer's original personalization text
  buyer TEXT DEFAULT '',
  title TEXT DEFAULT '',
  ship_by TEXT,
  grams REAL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  printed_at TEXT,
  UNIQUE(source, line_id)
);`);

const STATUS = { photo: 'Waiting for photo', ready: 'Ready to print', review: 'Needs review', printed: 'Printed', shipped: 'Shipped', cancelled: 'Cancelled' };
const zipPath = id => path.join(JOB_DIR, `${id}.zip`);
const getJob = id => { const j = db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(id); if (j) j.input = JSON.parse(j.input || '{}'); return j; };

// ---------- file generation ----------
async function renderJob(id) {
  const j = getJob(id);
  if (!j || !j.template) return null;
  try {
    const z = await T.makeZip(j.template, j.input, { ref: j.ref ? `${j.source === 'etsy' ? 'Etsy ' : ''}#${j.ref}` : '', qty: j.qty });
    fs.writeFileSync(zipPath(id), z.data);
    db.prepare('UPDATE print_jobs SET grams = ?, input = ? WHERE id = ?').run(z.build.grams, JSON.stringify({ ...j.input, ...z.build.values, size: z.build.size, style: z.build.style, colors: z.build.colors }), id);
    return z;
  } catch (e) {
    db.prepare("UPDATE print_jobs SET status = 'review', note = ? WHERE id = ?").run('Could not build: ' + e.message, id);
    return null;
  }
}

async function pngPreview(svg) {
  try { return await require('sharp')(Buffer.from(svg)).resize({ width: 900, withoutEnlargement: false }).flatten({ background: '#ffffff' }).png().toBuffer(); }
  catch { return null; }
}

// ---------- personalization parsing ----------
const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// Buyer text "NORTH POLE / ABC 123 / 2026" -> fields in template order.
function parsePersonalization(tpl, text) {
  const t = T.TEMPLATES[tpl], fields = t.fields;
  const clean = String(text || '').replace(/not requested on this item\.?/i, '').trim();
  if (!clean) return { error: 'No personalization text.' };
  const raw = clean.split(t.split || /\s*(?:\/|\||\n|;)\s*/).map(s => s.trim().replace(/^[-–—_.]+$/, ''));
  let parts = raw.filter(Boolean);
  // "7 lb 4 oz / 20 in": a slash inside one field (joinAt) gives one part too many
  // "12 / names / date": first field left off, use its default (table_number: Table)
  if (t.fillFirst && parts.length === fields.length - 1) parts.unshift(t.fillFirst);
  if (t.joinAt != null && parts.length === fields.length + 1) parts.splice(t.joinAt, 2, parts[t.joinAt] + ' / ' + parts[t.joinAt + 1]);
  const required = fields.filter(f => f.req);
  const out = {};
  // a blank or "-" slot keeps its place: "/ 1428 / maple st" or "- / 1428 / maple st" = no top line
  if (raw.length === fields.length && parts.length < raw.length && !t.list) {
    const pos = {}; fields.forEach((f, i) => { if (raw[i]) pos[f.key] = raw[i]; });
    if (required.every(f => pos[f.key])) { parts = []; Object.assign(out, pos); }
  }
  // a part that exactly names an option choice (e.g. "script", "heart") sets that option
  if (parts.length > 1) parts = parts.filter(p => { for (const o of t.opts || []) { const hit = Object.entries(o.choices).find(([k, l]) => norm(k) === norm(p) || norm(l) === norm(p)); if (hit) { out[o.key] = hit[0]; return false; } } return true; });
  // font word on templates with a font choice ("olivia / 2026 / serif")
  if (t.style && parts.length > 1) parts = parts.filter(p => { const n = norm(p); if (/^(serif|classic|classic serif|script|cursive)$/.test(n)) { out.style = /script|cursive/.test(n) ? 'script' : 'serif'; return false; } return true; });
  let warn = '';
  if (!parts.length && Object.keys(out).length) {}
  else if (parts.length === 1 && required.length === 1) out[required[0].key] = parts[0];
  else if (parts.length === fields.length) fields.forEach((f, i) => (out[f.key] = parts[i]));
  else if (parts.length < fields.length && parts.length >= required.length) {
    // fill required fields first, in order; leftovers go to the remaining fields in order
    const order = [...required, ...fields.filter(f => !f.req)];
    order.slice(0, parts.length).sort((a, b) => fields.indexOf(a) - fields.indexOf(b)).forEach((f, i) => (out[f.key] = parts[i]));
    // list templates (plant markers) take any number of lines; others get a heads-up
    if (!t.list) warn = `Got ${parts.length} of ${fields.length} lines; check the layout.`;
  } else return { error: `Expected ${fields.length} lines separated by "/", got ${parts.length}.` };
  // all-lowercase entries ("jackson", "basil") read better capitalized; mixed case is left exactly as typed
  for (const f of fields) { const v = out[f.key]; if (v && /[a-z]/.test(v) && v === v.toLowerCase()) out[f.key] = v.replace(/(^|[\s-])([a-z])/g, (m, a, c) => a + c.toUpperCase()); }
  const long = fields.filter(f => out[f.key] && out[f.key].length > f.max);
  if (long.length) return { values: out, error: long.map(f => `${f.label} is over ${f.max} characters`).join('; ') };
  return warn ? { values: out, warn } : { values: out };
}

// Etsy variation values -> size / colors / style
const STOP = new Set(['in', 'mm', 'x', 'and', 'for', 'with', 'a', 'the', 'of', 'to', 'or']);
function mapOptions(tpl, variations) {
  const t = T.TEMPLATES[tpl], o = {};
  const best = (val, entries) => entries.filter(([k, l]) => { const a = norm(k), b = norm(Array.isArray(l) ? k : l); return (a && val.includes(a)) || (b && val.includes(b)); })
    .sort((x, y) => norm(y[0]).length - norm(x[0]).length)[0];
  for (const v of variations) {
    const name = norm(v.formatted_name), val = norm(v.formatted_value);
    if (v.property_id === 54 || /personali[sz]ation/.test(name)) continue;
    const opt = (t.opts || []).find(x => name.includes(norm(x.label)));
    if (opt) { const c = best(val, Object.entries(opt.choices)); if (c) o[opt.key] = c[0]; continue; }
    if (/font/.test(name)) { o.style = /serif|classic|block/.test(val) ? 'serif' : 'script'; continue; }
    // value-based: one variation may carry color and/or size (e.g. "White gi - Ornament")
    const c = best(val, Object.keys(t.colors).map(k => [k, k])); if (c) o.colors = c[0];
    // size: the label sharing the most whole words with the value wins ("Set of 10" -> set10, not set5)
    const vw = new Set(val.split(' ').filter(Boolean));
    let bestSz = null, bestScore = 0;
    for (const [k, l] of Object.entries(t.sizes)) {
      const lw = norm(l).split(' ').filter(x => x && !STOP.has(x));
      const score = (vw.has(norm(k)) ? 5 : 0) + (lw[0] && vw.has(lw[0]) ? 3 : 0) + [...new Set(lw)].filter(x => vw.has(x)).length;
      if (score > bestScore) { bestScore = score; bestSz = k; }
    }
    if (bestSz && Object.keys(t.sizes).length > 1 && !(c && /colou?r|frame|box/.test(name) && !/size/.test(name))) o.size = bestSz;
  }
  return o;
}

// One Etsy transaction -> job (idempotent on transaction id)
async function addEtsyTransaction(receipt, tx) {
  const tpl = T.bySku(tx.sku);
  if (!tpl) { await alertOther(receipt, tx); return null; } // not a template product: plain order alert
  const exists = db.prepare("SELECT id FROM print_jobs WHERE source = 'etsy' AND line_id = ?").get(String(tx.transaction_id));
  if (exists) return null;
  // personalization = Etsy's personalization field, or any custom text field whose value isn't a size/color/option choice
  const isUrl = v => /^https?:\/\//i.test(String(v.formatted_value || '').trim());
  const pers = (tx.variations || []).filter(v => v.property_id === 54 || /personali[sz]ation/i.test(v.formatted_name || '') ||
    (!isUrl(v) && !Object.keys(mapOptions(tpl, [v])).length && !/^(size|colou?rs?|font|style)$/i.test(String(v.formatted_name || '').trim())));
  const photoUrl = (tx.variations || []).filter(isUrl).map(v => String(v.formatted_value).trim())[0] || null;
  const raw = pers.map(v => v.formatted_value).join(' / ');
  const photoTpl = !!T.TEMPLATES[tpl].photo;
  let p = parsePersonalization(tpl, raw);
  if (photoTpl && p.error === 'No personalization text.') p = { values: {} }; // the photo is the personalization
  if (photoTpl && !T.TEMPLATES[tpl].fields.length) p = raw.trim() ? { values: {}, warn: 'Buyer note: ' + raw.trim() } : { values: {} }; // no text fields: whatever they typed is a note
  const input = { ...(p.values || {}), ...mapOptions(tpl, tx.variations || []) };
  const status = p.error ? 'review' : photoTpl ? 'photo' : 'ready';
  const note = p.error || p.warn || (photoTpl ? 'Waiting for the buyer to upload a photo.' : '');
  const shipBy = tx.expected_ship_date ? new Date(tx.expected_ship_date * 1000).toISOString().slice(0, 10) : null;
  const r = db.prepare(`INSERT OR IGNORE INTO print_jobs (source, ref, line_id, template, input, qty, status, note, raw, buyer, title, ship_by)
    VALUES ('etsy', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(String(receipt.receipt_id), String(tx.transaction_id), tpl, JSON.stringify(input),
    (tx.quantity || 1) * (T.TEMPLATES[tpl].setOf || 1), status, note, raw, receipt.name || '', tx.title || '', shipBy);
  if (!r.changes) return null;
  const id = r.lastInsertRowid;
  // photo attached at checkout (Etsy file-upload field): try to fetch it; otherwise wait for /photo upload
  if (status === 'photo' && photoUrl) {
    try {
      const r = await fetch(photoUrl);
      if (r.ok && /image|octet/.test(r.headers.get('content-type') || '')) { await attachPhoto(id, Buffer.from(await r.arrayBuffer())); return id; }
    } catch (e) { console.warn('photo fetch failed', e.message); }
    db.prepare('UPDATE print_jobs SET note = ? WHERE id = ?').run('Buyer attached a photo at checkout: ' + photoUrl + ' (download it and upload on this job).', id);
  }
  const z = status === 'ready' ? await renderJob(id) : null;
  await alertJob(id, z);
  return id;
}

// non-template Etsy items (e.g. RAV4 Retro parts): one Telegram alert per line, recent orders only
db.exec('CREATE TABLE IF NOT EXISTS etsy_other_alerts (line_id TEXT PRIMARY KEY, at TEXT)');
async function alertOther(receipt, tx) {
  try {
    const created = Number(receipt.create_timestamp || receipt.created_timestamp || 0);
    if (created && created < Date.now() / 1000 - 3 * 86400) return; // don't alert old orders on first sync
    const r = db.prepare('INSERT OR IGNORE INTO etsy_other_alerts (line_id, at) VALUES (?, ?)').run(String(tx.transaction_id), new Date().toISOString());
    if (!r.changes || !tgToken()) return;
    const vars = (tx.variations || []).map(v => `${h(v.formatted_name)}: <b>${h(v.formatted_value)}</b>`).join('\n');
    const shipBy = tx.expected_ship_date ? new Date(tx.expected_ship_date * 1000).toISOString().slice(0, 10) : '';
    await send(`🛒 <b>Etsy order</b> · ${h(tx.title || '').slice(0, 80)}\nOrder #${h(receipt.receipt_id)}${receipt.name ? ' · ' + h(receipt.name) : ''}\n` +
      `SKU ${h(tx.sku || '—')} · Qty ${tx.quantity || 1}${shipBy ? ' · Ship by ' + shipBy : ''}${vars ? '\n\n' + vars : ''}\n\nhttps://www.etsy.com/your/orders/sold?order_id=${h(receipt.receipt_id)}`);
  } catch (e) { console.error('etsy other alert failed', e.message); }
}

// ---------- Telegram ----------
const tgToken = () => (process.env.TELEGRAM_BOT_TOKEN || '').trim().replace(/^bot/i, '');
const tgChat = () => (process.env.TELEGRAM_CHAT_ID || '').trim() || getSetting('telegram_chat_id');
async function tg(method, form) {
  // no body -> plain GET (an empty multipart POST gets a 400 from Telegram)
  const r = await fetch(`https://api.telegram.org/bot${tgToken()}/${method}`, form ? { method: 'POST', body: form } : {});
  const j = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error(`Telegram ${method}: ${j.description || r.status}`);
  return j.result;
}
async function detectChat() {
  if (!tgToken()) throw new Error('TELEGRAM_BOT_TOKEN is not set.');
  const ups = await tg('getUpdates');
  const m = ups.reverse().find(u => u.message?.chat?.id);
  if (!m) throw new Error('No messages yet. Send your bot any message in Telegram, then try again.');
  setSetting('telegram_chat_id', String(m.message.chat.id));
  return m.message.chat.id;
}
async function send(text, files = []) {
  if (!tgToken()) return false;
  let chat = tgChat();
  if (!chat) { try { chat = await detectChat(); } catch (e) { console.warn(e.message); return false; } }
  const [first, ...rest] = files;
  const caption = text.slice(0, 1000);
  if (first && first.kind === 'photo') {
    const f = new FormData(); f.set('chat_id', chat); f.set('caption', caption); f.set('parse_mode', 'HTML'); f.set('photo', new Blob([first.data]), first.name);
    await tg('sendPhoto', f);
  } else {
    const f = new FormData(); f.set('chat_id', chat); f.set('text', text); f.set('parse_mode', 'HTML'); f.set('disable_web_page_preview', 'true');
    await tg('sendMessage', f);
  }
  for (const d of (first && first.kind === 'photo' ? rest : files)) {
    const f = new FormData(); f.set('chat_id', chat); f.set('document', new Blob([d.data]), d.name);
    await tg('sendDocument', f);
  }
  return true;
}
const h = s => String(s ?? '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

// what goes in the box besides the print (listings promise these)
function packNote(tpl, size, qty) { return T.packList(tpl, size, qty); }

async function alertJob(id, z) {
  const j = getJob(id);
  if (!j || !tgToken()) return;
  const t = T.TEMPLATES[j.template];
  const base = (process.env.BASE_URL || '').replace(/\/$/, '');
  const lines = t.fields.map(f => `${h(f.label)}: <b>${h(j.input[f.key] || '—')}</b>`).join('\n');
  const head = j.status === 'review' ? '⚠️ <b>NEEDS REVIEW</b>' : j.status === 'photo' ? '📷 <b>Waiting for photo</b>' : '🖨️ <b>Ready to print</b>';
  const text = `${head} · ${h(t.name)}\n${j.source === 'etsy' ? 'Etsy order #' + h(j.ref) : 'Job #' + id}${j.buyer ? ' · ' + h(j.buyer) : ''}\n\n${lines}\n` +
    `Colors: ${h(j.input.colors || '—')} · Qty ${j.qty}${j.ship_by ? ' · Ship by ' + j.ship_by : ''}` +
    (packNote(j.template, j.input.size, j.qty) ? `\n📦 Pack: <b>${h(packNote(j.template, j.input.size, j.qty))}</b>` : '') +
    (j.note ? `\n\n${h(j.note)}` : '') + (j.status === 'review' && j.raw ? `\nBuyer wrote: <i>${h(j.raw)}</i>` : '') +
    (j.status === 'photo' && base ? `\nBuyer upload page: ${base}/photo (order # + last name). Or upload it yourself on the job page.` : '') +
    (base ? `\n\n${base}/admin/jobs/${id}` : '');
  const files = [];
  try {
    if (z) {
      const png = await pngPreview(z.build.svg);
      if (png) files.push({ kind: 'photo', name: `job${id}.png`, data: png });
      files.push({ kind: 'doc', name: z.files[0].name, data: z.files[0].data });
    }
    await send(text, files);
  } catch (e) { console.error('telegram alert failed', e.message); }
}

// ---------- Etsy API ----------
const etsyKey = () => (process.env.ETSY_KEYSTRING || '').trim();
const apiKeyHeader = () => `${etsyKey()}:${(process.env.ETSY_SHARED_SECRET || '').trim()}`;
const etsyConfigured = () => !!(process.env.ETSY_KEYSTRING && process.env.ETSY_SHARED_SECRET);
const etsyConnected = () => !!(getSetting('etsy_refresh') && getSetting('etsy_shop_id'));
const redirectUri = () => (process.env.BASE_URL || '').replace(/\/$/, '') + '/admin/etsy/callback';
const b64url = b => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// listings_r lets Trend-to-Print (separate service, see trend-to-print/) read listings, variants and views
// through this connection via /ops/etsy-token. Existing connections keep working; reconnect once to add it.
// listings_w: Trend-to-Print creates DRAFT listings and publishes only when Eric taps Publish.
const ETSY_SCOPES = 'transactions_r transactions_w shops_r listings_r listings_w';

function etsyAuthUrl() {
  const verifier = b64url(crypto.randomBytes(48)), state = b64url(crypto.randomBytes(16));
  setSetting('etsy_pkce', JSON.stringify({ verifier, state, at: Date.now() }));
  const q = new URLSearchParams({ response_type: 'code', client_id: etsyKey(), redirect_uri: redirectUri(), scope: ETSY_SCOPES,
    state, code_challenge: b64url(crypto.createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256' });
  return 'https://www.etsy.com/oauth/connect?' + q;
}

async function tokenRequest(params) {
  const r = await fetch('https://api.etsy.com/v3/public/oauth/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'x-api-key': apiKeyHeader() }, body: new URLSearchParams({ client_id: etsyKey(), ...params }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error('Etsy token error: ' + (j.error_description || j.error || r.status));
  setSetting('etsy_access', j.access_token);
  setSetting('etsy_refresh', j.refresh_token);
  setSetting('etsy_expires', String(Date.now() + (j.expires_in - 120) * 1000));
  return j;
}

async function etsyCallback(code, state) {
  const p = JSON.parse(getSetting('etsy_pkce') || '{}');
  if (!p.state || p.state !== state || Date.now() - p.at > 15 * 60e3) throw new Error('Connect link expired, try again.');
  const tok = await tokenRequest({ grant_type: 'authorization_code', redirect_uri: redirectUri(), code, code_verifier: p.verifier });
  setSetting('etsy_pkce', '');
  const userId = String(tok.access_token).split('.')[0];
  const shop = await etsyGet(`/users/${userId}/shops`);
  const s = shop.results ? shop.results[0] : shop;
  if (!s || !s.shop_id) throw new Error('No Etsy shop found on this account.');
  setSetting('etsy_shop_id', String(s.shop_id));
  setSetting('etsy_shop_name', s.shop_name || '');
  setSetting('etsy_scopes', ETSY_SCOPES);
  if (!getSetting('etsy_since')) setSetting('etsy_since', String(Math.floor(Date.now() / 1000) - 3 * 86400));
  return s;
}

async function accessToken() {
  if (Number(getSetting('etsy_expires') || 0) > Date.now() && getSetting('etsy_access')) return getSetting('etsy_access');
  const tok = await tokenRequest({ grant_type: 'refresh_token', refresh_token: getSetting('etsy_refresh') });
  return tok.access_token;
}

async function etsyGet(p) {
  const url = p.startsWith('http') ? p : 'https://api.etsy.com/v3/application' + p;
  const r = await fetch(url, { headers: { 'x-api-key': apiKeyHeader(), Authorization: 'Bearer ' + (await accessToken()) } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Etsy ${r.status}: ${j.error || JSON.stringify(j).slice(0, 200)}`);
  return j;
}

async function etsyPost(p, form) {
  const r = await fetch('https://api.etsy.com/v3/application' + p, { method: 'POST',
    headers: { 'x-api-key': apiKeyHeader(), Authorization: 'Bearer ' + (await accessToken()), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Etsy ${r.status}: ${j.error || JSON.stringify(j).slice(0, 200)}`);
  return j;
}

// Shipping address on an Etsy order, in Shippo's shape
async function etsyShipTo(receiptId) {
  const rc = await etsyGet(`/shops/${getSetting('etsy_shop_id')}/receipts/${encodeURIComponent(receiptId)}`);
  if (!rc.first_line) throw new Error('Etsy did not return a shipping address for this order.');
  const amt = m => m ? m.amount / (m.divisor || 100) : 0;
  const qty = (rc.transactions || []).reduce((n, t) => n + (t.quantity || 1), 0) || 1;
  return { name: rc.name || '', street1: rc.first_line, street2: rc.second_line || '', city: rc.city || '', state: rc.state || '',
    zip: rc.zip || '', country: rc.country_iso || 'US', email: rc.buyer_email || '',
    _goods: { value: amt(rc.subtotal) || amt(rc.total_price) || 10, qty } };
}

// Send tracking to Etsy: marks the order shipped and emails the buyer
// (no tracking number = marked shipped without tracking, e.g. a stamp)
async function etsyTracking(receiptId, tracking, carrier) {
  const form = { send_bcc: 'true' };
  if (tracking) { form.tracking_code = String(tracking).replace(/\s+/g, ''); form.carrier_name = String(carrier || 'usps').toLowerCase(); }
  return etsyPost(`/shops/${getSetting('etsy_shop_id')}/receipts/${encodeURIComponent(receiptId)}/tracking`, form);
}

async function processReceipt(rc) {
  const added = [];
  if (!rc.is_paid && rc.status !== 'Paid' && rc.status !== 'Completed') return added;
  for (const tx of rc.transactions || []) { const id = await addEtsyTransaction(rc, tx); if (id) added.push(id); }
  return added;
}

let syncing = false;
async function syncEtsy() {
  if (!etsyConfigured() || !etsyConnected() || syncing) return { skipped: true };
  syncing = true;
  try {
    const shop = getSetting('etsy_shop_id');
    const since = Math.max(Number(getSetting('etsy_since') || 0), Math.floor(Date.now() / 1000) - 30 * 86400);
    let offset = 0, added = [], startedAt = Math.floor(Date.now() / 1000);
    for (let page = 0; page < 10; page++) {
      const j = await etsyGet(`/shops/${shop}/receipts?was_paid=true&min_created=${since}&limit=50&offset=${offset}`);
      for (const rc of j.results || []) added = added.concat(await processReceipt(rc));
      if (!j.results || j.results.length < 50) break;
      offset += 50;
    }
    setSetting('etsy_since', String(startedAt - 2 * 86400)); // overlap; dedupe makes re-reads harmless
    setSetting('etsy_last_sync', new Date().toISOString());
    return { added: added.length };
  } finally { syncing = false; }
}

function verifyWebhook(headers, raw) {
  const secret = process.env.ETSY_WEBHOOK_SECRET;
  if (!secret) return false;
  const id = headers['webhook-id'], ts = headers['webhook-timestamp'], sig = headers['webhook-signature'];
  if (!id || !ts || !sig || Math.abs(Date.now() / 1000 - Number(ts)) > 600) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const expect = crypto.createHmac('sha256', key).update(`${id}.${ts}.${raw}`).digest('base64');
  return sig.split(' ').some(s => { const v = s.split(',')[1] || ''; return v.length === expect.length && crypto.timingSafeEqual(Buffer.from(v), Buffer.from(expect)); });
}

async function handleWebhook(body) {
  if (body.event_type !== 'order.paid' || !body.resource_url) return;
  if (!/^https:\/\/(openapi|api)\.etsy\.com\/v3\/application\/shops\/\d+\/receipts\/\d+$/.test(body.resource_url)) return;
  if (String(body.shop_id) !== getSetting('etsy_shop_id')) return;
  await processReceipt(await etsyGet(body.resource_url));
}

// ---------- weekly shop report (Telegram) ----------
const money = m => m ? (m.amount / m.divisor) : 0;
async function weeklyReport() {
  if (!etsyConfigured() || !etsyConnected()) throw new Error('Etsy not connected.');
  const shop = getSetting('etsy_shop_id');
  const listings = [];
  for (let off = 0; off < 500; off += 100) {
    const j = await etsyGet(`/shops/${shop}/listings/active?limit=100&offset=${off}`);
    listings.push(...(j.results || []));
    if (!j.results || j.results.length < 100) break;
  }
  const since = Math.floor(Date.now() / 1000) - 7 * 86400;
  const rc = await etsyGet(`/shops/${shop}/receipts?was_paid=true&min_created=${since}&limit=100`);
  const sold = {}; let revenue = 0, orders = 0;
  for (const r of rc.results || []) {
    orders++; revenue += money(r.grandtotal);
    for (const t of r.transactions || []) { const k = t.listing_id; sold[k] = sold[k] || { qty: 0, rev: 0 }; sold[k].qty += t.quantity || 1; sold[k].rev += money(t.price) * (t.quantity || 1); }
  }
  const prev = JSON.parse(getSetting('stats_snapshot') || '{}'), first = !Object.keys(prev).length;
  const snap = {}, rows = [];
  for (const l of listings) {
    snap[l.listing_id] = { v: l.views || 0, f: l.num_favorers || 0 };
    const p = prev[l.listing_id] || { v: 0, f: 0 };
    rows.push({ id: l.listing_id, t: (l.title || '').split(',')[0].slice(0, 34), v: (l.views || 0) - p.v, f: (l.num_favorers || 0) - p.f, s: sold[l.listing_id] || { qty: 0, rev: 0 } });
  }
  setSetting('stats_snapshot', JSON.stringify(snap));
  setSetting('stats_last_report', new Date().toISOString());
  const tv = rows.reduce((a, r) => a + r.v, 0), tf = rows.reduce((a, r) => a + r.f, 0);
  const top = [...rows].sort((a, b) => (b.s.qty - a.s.qty) || (b.v - a.v)).slice(0, 10);
  const cold = rows.filter(r => r.v <= 2).map(r => r.t);
  const line = r => `${h(r.t)}: ${r.v} views · ${r.f}♥${r.s.qty ? ` · <b>${r.s.qty} sold ($${r.s.rev.toFixed(2)})</b>` : ''}`;
  const text = `📊 <b>Etsy ${first ? 'baseline (lifetime)' : 'last 7 days'}</b>\n` +
    `${orders} orders · $${revenue.toFixed(2)} · ${tv} views · ${tf} new favorites` + (tv ? ` · ${(orders / tv * 100).toFixed(1)}% conversion` : '') +
    `\n\n<b>Top listings</b>\n${top.map(line).join('\n')}` +
    (cold.length ? `\n\n<b>Barely seen (≤2 views)</b> — new photos, tags or ads:\n${h(cold.slice(0, 12).join(', '))}` : '') +
    `\n\nAds spend/ROAS: Etsy Ads dashboard (not in the API).`;
  await send(text);
  return { orders, revenue, views: tv };
}
function nyNow() { const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date()); const g = t => p.find(x => x.type === t)?.value; return { day: g('weekday'), hour: Number(g('hour')), date: `${g('year')}-${g('month')}-${g('day')}` }; }
function reportTick() {
  const n = nyNow();
  if (n.day !== 'Mon' || n.hour < 9 || getSetting('stats_report_day') === n.date || !tgReady2()) return;
  setSetting('stats_report_day', n.date);
  weeklyReport().catch(e => console.error('weekly report', e.message))
    .then(() => trendRadar()).catch(e => console.error('trend radar', e.message));
}
const trendRadar = () => require('./trends').radar({ etsyGet, send });
const tgReady2 = () => !!tgToken() && etsyConfigured() && etsyConnected();

function startPolling() {
  setInterval(reportTick, 15 * 60e3);
  const trend = () => require('./trends').collect().catch(e => console.warn('trend collect', e.message));
  setTimeout(trend, 60e3); setInterval(trend, 4 * 3600e3);
  const run = () => syncEtsy().catch(e => console.error('etsy sync', e.message));
  setTimeout(run, 20e3);
  setInterval(run, 10 * 60e3);
}

// manual job (from the Make page)
// ---------- buyer photos (lithophanes) ----------
const PHOTO_DIR = path.join(DATA_DIR, 'photos');
fs.mkdirSync(PHOTO_DIR, { recursive: true });
async function savePhoto(buf) {
  const img = require('sharp')(buf, { failOn: 'none' }).rotate();
  const m = await img.metadata();
  const tall = m.orientation >= 5 ? m.width > m.height : m.height > m.width; // EXIF 5-8 = rotated 90
  const name = `${Date.now()}_${crypto.randomBytes(5).toString('hex')}_${tall ? 'p' : 'l'}.jpg`;
  if (!m.width || !m.height) throw new Error('That file is not a photo we can read (JPG, PNG, HEIC or WebP).');
  if (Math.min(m.width, m.height) < 400) throw new Error(`That photo is very small (${m.width} x ${m.height}). Please send the original, not a screenshot or thumbnail.`);
  await img.resize({ width: 2400, height: 2400, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 92 }).toFile(path.join(PHOTO_DIR, name));
  return name;
}
async function attachPhoto(id, buf) {
  const j = getJob(id);
  if (!j || !T.TEMPLATES[j.template]?.photo) throw new Error('Not a photo job.');
  if (['printed', 'shipped', 'cancelled'].includes(j.status)) throw new Error('This item has already been printed.');
  const name = await savePhoto(buf);
  db.prepare(`UPDATE print_jobs SET input = ?, status = CASE WHEN status IN ('photo','ready') OR (status = 'review' AND note LIKE 'Could not build:%') THEN 'ready' ELSE status END,
    note = CASE WHEN note LIKE 'Buyer note:%' THEN note WHEN status = 'photo' OR note LIKE 'Could not build:%' THEN '' ELSE note END WHERE id = ?`)
    .run(JSON.stringify({ ...j.input, photo: name }), id);
  const z = await renderJob(id);
  await alertJob(id, z);
  const after = getJob(id);
  if (!z && /^Could not build: /.test(after.note || '') && T.TEMPLATES[after.template].fields.length === 0) throw new Error(after.note.replace(/^Could not build: /, '')); // tell the buyer (e.g. no drawing found)
  return after;
}
// buyer lookup: Etsy order number + last name on the order
function photoJobsForOrder(order, last) {
  const ref = String(order || '').replace(/\D/g, ''), ln = norm(last).split(' ').pop();
  if (!ref || !ln) return [];
  const rows = db.prepare("SELECT id FROM print_jobs WHERE source = 'etsy' AND ref = ?").all(ref).map(r => getJob(r.id)).filter(j => T.TEMPLATES[j.template]?.photo);
  return rows.filter(j => norm(j.buyer).split(' ').includes(ln));
}

async function addManualJob(template, input, qty, ref) {
  const r = db.prepare("INSERT INTO print_jobs (source, ref, template, input, qty, status) VALUES ('manual', ?, ?, ?, ?, 'ready')")
    .run(ref || '', template, JSON.stringify(input), qty || 1);
  await renderJob(r.lastInsertRowid);
  return r.lastInsertRowid;
}

module.exports = { tgSend: send, etsyGet, etsyAccessToken: accessToken, ETSY_SCOPES, etsyShipTo, etsyTracking, STATUS, PHOTO_DIR, savePhoto, attachPhoto, photoJobsForOrder, getJob, zipPath, renderJob, alertJob, addManualJob, addEtsyTransaction, parsePersonalization, mapOptions, packNote,
  etsyConfigured, etsyConnected, etsyAuthUrl, etsyCallback, syncEtsy, verifyWebhook, handleWebhook, startPolling,
  detectChat, send, weeklyReport, trendRadar, tgReady: () => !!tgToken(), tgChat, pngPreview };

for (const col of ['label_url TEXT', 'tracking TEXT', 'carrier TEXT']) { try { db.exec(`ALTER TABLE print_jobs ADD COLUMN ${col}`); } catch { /* there */ } }
