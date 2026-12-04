// Books: one ledger for every business. Stripe + Etsy pull in automatically, bank/card/eBay CSVs get dropped in,
// everything gets a business + a Schedule C category, and the tax page says what to set aside.
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const { db, DATA_DIR, getSetting, setSetting } = require('./db');
const { layout, esc } = require('./views');

const router = express.Router();
const page = (title, body) => layout(title, `<div class="books">${nav()}${body}</div>${CSS}`, { admin: true });
const RECEIPT_DIR = path.join(DATA_DIR, 'books', 'receipts');
fs.mkdirSync(RECEIPT_DIR, { recursive: true });

db.exec(`
CREATE TABLE IF NOT EXISTS bk_txns (id INTEGER PRIMARY KEY, date TEXT NOT NULL, amount INTEGER NOT NULL, descr TEXT, account TEXT, source TEXT,
  ext_id TEXT UNIQUE, ref TEXT, business TEXT, category TEXT, note TEXT, receipt TEXT, ship_state TEXT, created TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS bk_txns_date ON bk_txns(date);
CREATE TABLE IF NOT EXISTS bk_rules (id INTEGER PRIMARY KEY, match TEXT NOT NULL, dir TEXT DEFAULT '', business TEXT, category TEXT);
CREATE TABLE IF NOT EXISTS bk_miles (id INTEGER PRIMARY KEY, date TEXT NOT NULL, miles REAL NOT NULL, business TEXT, purpose TEXT);
`);

// ---------- reference data ----------
const BUSINESSES = [['fablab', 'Black Swamp Fab Lab'], ['rav4retro', 'RAV4 Retro'], ['garlic', 'Black Swamp Garlic'], ['22restore', '22restore'],
  ['totes', 'Black Swamp Totes'], ['shared', 'Shared (split evenly)'], ['-', 'Not business']];
const bizName = k => (BUSINESSES.find(b => b[0] === k) || [k, k || '?'])[1];
// [key, label, Schedule C line, kind]  kind: inc | exp | tax | skip
const CATS = [
  ['sales', 'Sales', '1', 'inc'], ['refunds', 'Refunds & returns', '2', 'inc'], ['other_income', 'Other income', '6', 'inc'],
  ['materials', 'Materials & parts (filament, stock)', '38 (cost of goods)', 'exp'], ['shipping', 'Shipping & postage', '27a', 'exp'],
  ['fees', 'Marketplace & card fees', '10', 'exp'], ['ads', 'Advertising', '8', 'exp'], ['software', 'Software, web & subscriptions', '18', 'exp'],
  ['tools', 'Tools & equipment', '13 (depreciation / §179)', 'exp'], ['supplies', 'Shop supplies', '22', 'exp'], ['vehicle', 'Vehicle (gas, repairs)', '9', 'exp'],
  ['rent', 'Rent & storage', '20b', 'exp'], ['utilities', 'Utilities & phone', '25', 'exp'], ['insurance', 'Insurance', '15', 'exp'],
  ['legal', 'Legal & filing fees', '17', 'exp'], ['repairs', 'Repairs & maintenance', '21', 'exp'], ['meals', 'Meals (50% deductible)', '24b', 'exp'],
  ['travel', 'Travel', '24a', 'exp'], ['contract', 'Contract labor', '11', 'exp'], ['licenses', 'Taxes & licenses', '23', 'exp'], ['other', 'Other business expense', '27a', 'exp'],
  ['transfer', 'Transfer between my accounts', '—', 'skip'], ['personal', 'Personal (not business)', '—', 'skip'], ['owner', 'Owner money in / out', '—', 'skip'],
  ['tax_payment', 'Income tax payment (IRS / Ohio)', '—', 'tax'], ['sales_tax', 'Sales tax paid to Ohio', '—', 'skip'],
];
const cat = k => CATS.find(c => c[0] === k);
const NON_BIZ_CATS = new Set(['transfer', 'personal', 'owner', 'tax_payment', 'sales_tax']);
const SEED_RULES = [
  ['STRIPE', 'in', '-', 'transfer'], ['ETSY', 'in', '-', 'transfer'], ['EBAY', 'in', '-', 'transfer'], ['PAYPAL TRANSFER', 'in', '-', 'transfer'],
  ['ONLINE TRANSFER', '', '-', 'transfer'], ['TRANSFER TO', '', '-', 'transfer'], ['TRANSFER FROM', '', '-', 'transfer'],
  ['IRS USATAXPYMT', 'out', '-', 'tax_payment'], ['US TREASURY TAX', 'out', '-', 'tax_payment'], ['OHIO TREASURER', 'out', '-', 'tax_payment'],
  ['RAILWAY', 'out', 'shared', 'software'], ['GODADDY', 'out', 'shared', 'software'], ['ANTHROPIC', 'out', 'shared', 'software'], ['CLAUDE.AI', 'out', 'shared', 'software'],
  ['RESEND', 'out', 'shared', 'software'], ['BACKFLIP', 'out', 'fablab', 'software'], ['BAMBU', 'out', 'fablab', 'materials'], ['POLYMAKER', 'out', 'fablab', 'materials'],
  ['PIRATE SHIP', 'out', 'shared', 'shipping'], ['PIRATESHIP', 'out', 'shared', 'shipping'], ['SHIPPO', 'out', 'shared', 'shipping'], ['USPS', 'out', 'shared', 'shipping'],
  ['ULINE', 'out', 'shared', 'supplies'], ['FACEBK', 'out', 'shared', 'ads'], ['META ADS', 'out', 'shared', 'ads'], ['ETSY', 'out', 'fablab', 'fees'],
  ['CROSSROADS SELF', 'out', 'totes', 'rent'],
];
if (!getSetting('bk_rules_seeded')) {
  const ins = db.prepare('INSERT INTO bk_rules (match, dir, business, category) VALUES (?, ?, ?, ?)');
  for (const r of SEED_RULES) ins.run(...r);
  setSetting('bk_rules_seeded', '1');
}
const S = (k, d) => getSetting('bk_' + k) || d;
const activeBiz = () => S('active', 'fablab,rav4retro,garlic,22restore').split(',').map(s => s.trim()).filter(Boolean);
const mileRate = date => (date >= '2026-07-01' ? +S('mile_rate_h2', '0.76') : +S('mile_rate', '0.725'));

// ---------- helpers ----------
const $ = c => (c < 0 ? '−' : '') + '$' + (Math.abs(c) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const $0 = c => (c < 0 ? '−' : '') + '$' + Math.round(Math.abs(c) / 100).toLocaleString('en-US');
const ymd = d => new Date(d).toISOString().slice(0, 10);
const year = req => String(req.query.y || req.body?.y || new Date().getFullYear()).replace(/\D/g, '').slice(0, 4);
const opts = (list, sel) => list.map(([k, l]) => `<option value="${esc(k)}"${k === sel ? ' selected' : ''}>${esc(l)}</option>`).join('');
const catOpts = sel => ['inc', 'exp', 'tax', 'skip'].map(kind => `<optgroup label="${{ inc: 'Money in', exp: 'Business expense', tax: 'Taxes', skip: 'Not business' }[kind]}">` +
  CATS.filter(c => c[3] === kind && c[0] !== 'vehicle_miles').map(c => `<option value="${c[0]}"${c[0] === sel ? ' selected' : ''}>${esc(c[1])}</option>`).join('') + '</optgroup>').join('');
const NB = /^(-|)$/;

function applyRules(t) {
  if (t.business && t.category) return t;
  const d = (t.descr || '').toUpperCase();
  for (const r of db.prepare('SELECT * FROM bk_rules ORDER BY length(match) DESC').all()) {
    if (r.dir === 'in' && t.amount < 0) continue;
    if (r.dir === 'out' && t.amount > 0) continue;
    if (d.includes(r.match.toUpperCase())) return { ...t, business: t.business || r.business, category: t.category || r.category };
  }
  return t;
}
const insTx = db.prepare(`INSERT OR IGNORE INTO bk_txns (date, amount, descr, account, source, ext_id, ref, business, category, note, ship_state)
  VALUES (@date, @amount, @descr, @account, @source, @ext_id, @ref, @business, @category, @note, @ship_state)`);
function addTx(t) {
  const base = { ref: null, business: null, category: null, note: null, ship_state: null, ...t };
  // bank-style rules (e.g. "STRIPE deposit = transfer") only make sense for bank/card files, not for Stripe/Etsy's own records
  const row = base.source === 'csv' || base.source === 'manual' ? applyRules(base) : base;
  if (row.category && NON_BIZ_CATS.has(row.category) && !row.business) row.business = '-';
  return insTx.run(row).changes;
}

// ---------- CSV ----------
function parseCSV(text) {
  const rows = []; let row = [], f = '', q = false;
  text = text.replace(/^﻿/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; continue; }
    if (c === '"') q = true; else if (c === ',') { row.push(f); f = ''; } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(f); f = ''; if (row.some(x => x.trim())) rows.push(row); row = [];
    } else f += c;
  }
  row.push(f); if (row.some(x => x.trim())) rows.push(row);
  return rows;
}
const num = s => {
  s = String(s ?? '').trim(); if (!s || s === '--') return null;
  const neg = /^\(.*\)$/.test(s) || /^-/.test(s.replace(/[$\s]/g, ''));
  const v = parseFloat(s.replace(/[^0-9.]/g, ''));
  return isNaN(v) ? null : Math.round(v * 100) * (neg ? -1 : 1);
};
function parseDate(s) {
  s = String(s || '').trim(); if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/); if (m) return `${m[3].length === 2 ? '20' + m[3] : m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  const d = new Date(s); return isNaN(d) ? null : ymd(d);
}
function importCSV(text, account, defaultBiz) {
  const rows = parseCSV(text);
  const hi = rows.findIndex(r => r.some(c => /date/i.test(c)) && r.some(c => /amount|withdraw|debit|deposit|credit|net/i.test(c)));
  if (hi < 0) throw new Error("Couldn't find the header row. The file needs a Date column and an Amount (or Withdrawals/Deposits) column.");
  const H = rows[hi].map(h => h.trim().toLowerCase());
  const col = (...res) => { for (const re of res) { const i = H.findIndex(h => re.test(h)); if (i >= 0) return i; } return -1; };
  const isEbay = H.includes('gross transaction amount') || H.includes('net amount') && H.includes('type') && H.some(h => /order number/.test(h));
  const iDate = col(/^transaction creation date$/, /^(posting |post |transaction )?date$/, /date/);
  const iDesc = isEbay ? col(/^item title$/, /description/) : col(/^description$/, /desc|memo|payee|name|details|merchant|title/);
  const iAmt = isEbay ? col(/^gross transaction amount$/, /^net amount$/) : col(/^amount$/, /amount/, /^net$/);
  const iNet = col(/^net amount$/), iType = col(/^type$/), iOut = col(/withdraw|debit|money out/), iIn = col(/deposit|credit|money in/);
  const iItem = col(/^item id$/), iSku = col(/custom label/), iOrder = col(/order number/), iState = col(/ship to province|ship to state/);
  const rrItems = new Set(S('rr_ebay_items', '287775729890,287775731907,287775734031,287775736374,287775738842,287775741675').split(/[,\s]+/));
  const seen = new Map(); let added = 0, dup = 0, skipped = 0;
  const src = isEbay ? 'ebay' : 'csv';
  for (const r of rows.slice(hi + 1)) {
    const date = parseDate(r[iDate]);
    const desc = (r[iDesc] || '').trim();
    if (!date || /pending/i.test(desc) || /pending/i.test(r.join(' '))) { skipped++; continue; }
    let amt = iAmt >= 0 ? num(r[iAmt]) : null;
    if (amt == null && (iOut >= 0 || iIn >= 0)) amt = (num(r[iIn]) || 0) - Math.abs(num(r[iOut]) || 0);
    if (!amt) { skipped++; continue; }
    const base = `${src}:${account}:${date}:${amt}:${crypto.createHash('md5').update(desc).digest('hex').slice(0, 8)}`;
    const n = (seen.get(base) || 0) + 1; seen.set(base, n);
    let t = { date, amount: amt, descr: desc || '(no description)', account, source: src, ext_id: base + ':' + n, business: defaultBiz || null };
    if (isEbay) {
      const type = (r[iType] || '').toLowerCase();
      const biz = rrItems.has((r[iItem] || '').trim()) || /^RR-/i.test(r[iSku] || '') ? 'rav4retro' : (defaultBiz || '22restore');
      t.ref = r[iOrder] || null; t.ship_state = iState >= 0 ? (r[iState] || '').trim().toUpperCase().slice(0, 2) || null : null;
      t.descr = `eBay ${type || 'item'}: ${desc || r[iOrder] || ''}`.trim();
      if (type === 'payout') Object.assign(t, { business: '-', category: 'transfer' });
      else if (type === 'order') {
        Object.assign(t, { business: biz, category: 'sales' });
        const net = num(r[iNet]);
        if (net != null && net !== amt) { const fee = { ...t, amount: net - amt, category: 'fees', descr: 'eBay fees: ' + (desc || r[iOrder] || ''), ext_id: t.ext_id + ':fee', ship_state: null }; added += addTx(fee); }
      } else if (/refund|claim|return/.test(type)) Object.assign(t, { business: biz, category: 'refunds' });
      else if (/shipping label/.test(type)) Object.assign(t, { business: biz, category: 'shipping' });
      else if (/fee|charge/.test(type)) Object.assign(t, { business: biz, category: type.includes('ad') ? 'ads' : 'fees' });
    }
    const c = addTx(t); added += c; if (!c) dup++;
  }
  return { added, dup, skipped, ebay: isEbay };
}

// ---------- Stripe ----------
const bizFromOrder = n => (/^RR-/i.test(n || '') ? 'rav4retro' : /^BS-/i.test(n || '') ? 'fablab' : null);
// one-time repair: early Stripe/Etsy rows got bank rules applied (sale filed as "transfer"/"not business")
if (!getSetting('bk_fix_etsy_tax')) { // Etsy-collected sales tax was filed as a fee: it nets out of sales instead
  db.prepare("UPDATE bk_txns SET category = 'sales' WHERE source = 'etsy' AND lower(descr) LIKE '%sales_tax%'").run();
  setSetting('bk_fix_etsy_tax', '1');
}
if (!getSetting('bk_fix_api_rules')) {
  for (const t of db.prepare("SELECT * FROM bk_txns WHERE source IN ('stripe','etsy') AND business = '-' AND category NOT IN ('transfer','sales_tax')").all()) {
    const m = (t.descr || '').match(/\b(RR|BS)-[A-Z0-9]+/i);
    db.prepare('UPDATE bk_txns SET business = ? WHERE id = ?').run(m ? bizFromOrder(m[0]) : null, t.id);
  }
  for (const t of db.prepare("SELECT * FROM bk_txns WHERE source = 'stripe' AND business IS NULL").all()) {
    const m = (t.descr || '').match(/\b(RR|BS)-[A-Z0-9]+/i); if (m) db.prepare('UPDATE bk_txns SET business = ? WHERE id = ?').run(bizFromOrder(m[0]), t.id);
  }
  db.prepare("UPDATE bk_txns SET category = 'fees', business = 'fablab' WHERE source = 'etsy' AND category = 'transfer' AND amount > 0").run();
  setSetting('bk_fix_api_rules', '1');
}
const stripe = () => (process.env.STRIPE_SECRET_KEY ? require('stripe')(process.env.STRIPE_SECRET_KEY) : null);
async function syncStripe() {
  const st = stripe(); if (!st) return 'Stripe key not set';
  const since = Math.floor(new Date(S('stripe_since', `${new Date().getFullYear()}-01-01`)).getTime() / 1000) - 3 * 86400;
  const sess = new Map();
  for await (const s of st.checkout.sessions.list({ created: { gte: since - 7 * 86400 }, limit: 100 })) {
    if (!s.payment_intent) continue;
    const ship = s.collected_information?.shipping_details || s.shipping_details;
    sess.set(s.payment_intent, { biz: s.metadata?.site === 'blackswampfablab' ? 'fablab' : s.metadata?.site === 'rav4retro' ? 'rav4retro' : bizFromOrder(s.metadata?.order_number),
      state: (ship?.address?.state || s.customer_details?.address?.state || '').toUpperCase() || null, num: s.metadata?.order_number || '' });
  }
  let n = 0;
  for await (const bt of st.balanceTransactions.list({ created: { gte: since }, limit: 100, expand: ['data.source'] })) {
    const date = ymd(bt.created * 1000), src = bt.source && typeof bt.source === 'object' ? bt.source : {};
    const base = { date, account: 'Stripe', source: 'stripe', ext_id: 'stripe:' + bt.id };
    if (bt.type === 'charge' || bt.type === 'payment') {
      const info = sess.get(src.payment_intent) || {};
      const biz = info.biz || bizFromOrder(info.num) || (/rav4/i.test(src.description || src.calculated_statement_descriptor || '') ? 'rav4retro' : null);
      n += addTx({ ...base, amount: bt.amount, descr: `Stripe sale ${info.num || ''} ${src.billing_details?.name || ''}`.trim(), business: biz, category: 'sales', ref: src.id, ship_state: info.state });
      if (bt.fee) n += addTx({ ...base, ext_id: base.ext_id + ':fee', amount: -bt.fee, descr: `Stripe fee ${info.num || ''}`.trim(), business: biz, category: 'fees', ref: src.id });
    } else if (bt.type === 'refund' || bt.type === 'payment_refund') {
      const orig = db.prepare("SELECT business FROM bk_txns WHERE source = 'stripe' AND ref = ? AND category = 'sales'").get(src.charge || '') || {};
      n += addTx({ ...base, amount: bt.amount, descr: 'Stripe refund', business: orig.business || null, category: 'refunds', ref: src.charge || null });
      if (bt.fee) n += addTx({ ...base, ext_id: base.ext_id + ':fee', amount: -bt.fee, descr: 'Stripe refund fee', business: orig.business || null, category: 'fees' });
    } else if (bt.type === 'payout') {
      n += addTx({ ...base, amount: bt.amount, descr: 'Stripe payout to bank', business: '-', category: 'transfer' });
    } else if (/fee/.test(bt.type)) {
      n += addTx({ ...base, amount: bt.amount, descr: bt.description || 'Stripe fee', business: 'shared', category: 'fees' });
    } else {
      n += addTx({ ...base, amount: bt.amount, descr: `Stripe ${bt.type}: ${bt.description || ''}`.trim() });
    }
  }
  return `Stripe: ${n} new`;
}

// ---------- Etsy (payment account ledger) ----------
const etsyBizCache = new Map();
async function etsyReceiptBiz(etsyGet, shop, id) {
  if (!id) return 'fablab';
  if (etsyBizCache.has(id)) return etsyBizCache.get(id);
  let b = 'fablab';
  try { const rc = await etsyGet(`/shops/${shop}/receipts/${id}`); if ((rc.transactions || []).some(t => /^RR-/i.test(t.sku || ''))) b = 'rav4retro'; } catch {}
  etsyBizCache.set(id, b); return b;
}
async function syncEtsy() {
  const jobs = require('./jobs');
  const shop = getSetting('etsy_shop_id');
  if (!shop || !getSetting('etsy_refresh') || !jobs.etsyGet) return 'Etsy not connected';
  const etsyGet = jobs.etsyGet;
  let from = Math.floor(new Date(S('etsy_since', `${new Date().getFullYear()}-01-01`)).getTime() / 1000);
  const last = +S('etsy_last', '0'); if (last) from = Math.max(from, last - 7 * 86400);
  const now = Math.floor(Date.now() / 1000); let n = 0;
  for (let a = from; a < now; a += 30 * 86400) {
    const b = Math.min(now, a + 30 * 86400);
    for (let off = 0; ; off += 100) {
      const j = await etsyGet(`/shops/${shop}/payment-account/ledger-entries?min_created=${a}&max_created=${b}&limit=100&offset=${off}`);
      for (const e of j.results || []) {
        const d = `${e.ledger_type || ''} ${e.description || ''}`.toLowerCase(), amt = e.amount;
        const ref = e.reference_type === 'receipt' ? String(e.reference_id) : null;
        let category = null, business = null;
        if (/disburse|deposit|payout/.test(d) && amt < 0) { category = 'transfer'; business = '-'; }
        else if (/sales[ _]?tax|tax collected/.test(d)) category = 'sales'; // tax Etsy collected inside the gross payment and pays itself: nets out of sales
        else if (/refund/.test(d)) category = 'refunds';
        else if (/credit/.test(d)) category = 'fees';
        else if (/shipping_label|shipping label|postage/.test(d)) category = 'shipping';
        else if (/offsite|etsy ads|prolist|marketing/.test(d)) category = 'ads';
        else if (/fee|listing|transaction|processing|subscription|vat|regulatory/.test(d)) category = 'fees';
        else if (/payment|sale/.test(d) && amt > 0) category = 'sales';
        if (!business && category) business = ref ? await etsyReceiptBiz(etsyGet, shop, ref) : 'fablab';
        n += addTx({ date: ymd((e.created_timestamp || e.create_date) * 1000), amount: amt, descr: `Etsy ${e.description || e.ledger_type}`.trim(),
          account: 'Etsy', source: 'etsy', ext_id: 'etsy:' + e.entry_id, ref, business, category });
      }
      if (!j.results || j.results.length < 100) break;
    }
  }
  setSetting('bk_etsy_last', String(now));
  return `Etsy: ${n} new`;
}
async function syncAll() {
  const out = [];
  for (const f of [syncStripe, syncEtsy]) { try { out.push(await f()); } catch (e) { out.push(`${f.name.replace('sync', '')} error: ${e.message.slice(0, 160)}`); } }
  const msg = out.join(' · ');
  setSetting('bk_last_sync', `${new Date().toLocaleString('en-US', { timeZone: 'America/New_York' })}: ${msg}`);
  return msg;
}
if (process.env.NODE_ENV !== 'test') { setTimeout(() => syncAll().catch(() => {}), 90e3); setInterval(() => syncAll().catch(() => {}), 6 * 3600e3); }

// ---------- reports ----------
function report(y) {
  const rows = db.prepare("SELECT * FROM bk_txns WHERE substr(date,1,4) = ? AND category IS NOT NULL AND business IS NOT NULL").all(y);
  const act = activeBiz(), per = {}; for (const b of act) per[b] = { inc: 0, exp: 0, lines: {} };
  const add = (b, c, v) => { if (!per[b]) per[b] = { inc: 0, exp: 0, lines: {} }; const k = cat(c)[3]; per[b][k === 'inc' ? 'inc' : 'exp'] += v; per[b].lines[c] = (per[b].lines[c] || 0) + v; };
  let taxPaid = 0, ohioSales = 0, salesTaxPaid = 0;
  for (const t of rows) {
    const c = cat(t.category); if (!c) continue;
    if (c[3] === 'tax') { taxPaid += -t.amount; continue; }
    if (t.category === 'sales_tax') { salesTaxPaid += -t.amount; continue; }
    if (c[3] === 'skip' || NB.test(t.business)) continue;
    let v = t.amount; if (t.category === 'meals') v = Math.round(v / 2);
    if (t.category === 'sales' && t.source === 'stripe' && (t.ship_state === 'OH' || t.ship_state === 'OHIO' || !t.ship_state)) ohioSales += t.amount;
    if (t.business === 'shared') { const each = Math.round(v / act.length); for (const b of act) add(b, t.category, each); } else add(t.business, t.category, v);
  }
  const miles = db.prepare("SELECT * FROM bk_miles WHERE substr(date,1,4) = ?").all(y);
  let mileTotal = 0;
  for (const m of miles) {
    const v = -Math.round(m.miles * mileRate(m.date) * 100); mileTotal += m.miles;
    if (m.business === 'shared') { const each = Math.round(v / act.length); for (const b of act) add(b, 'vehicle_miles', each); } else add(m.business, 'vehicle_miles', v);
  }
  const net = Object.values(per).reduce((s, p) => s + p.inc + p.exp, 0);
  const se = Math.max(0, Math.round(net * 0.9235 * 0.153));
  const incomeTax = Math.max(0, Math.round(net * (+S('income_rate', '12') / 100)));
  const owed = se + incomeTax;
  const st = Math.round(ohioSales * (+S('sales_tax_rate', '7.25') / 100));
  const uncat = db.prepare("SELECT COUNT(*) n FROM bk_txns WHERE substr(date,1,4) = ? AND (category IS NULL OR business IS NULL)").get(y).n;
  const noReceipt = db.prepare("SELECT COUNT(*) n FROM bk_txns WHERE substr(date,1,4) = ? AND amount <= -7500 AND receipt IS NULL AND category IN (" +
    CATS.filter(c => c[3] === 'exp').map(c => `'${c[0]}'`).join(',') + ")").get(y).n;
  return { per, net, se, incomeTax, owed, taxPaid, left: owed - taxPaid, ohioSales, salesTax: st, salesTaxPaid, uncat, noReceipt, mileTotal };
}
// cat() needs to know the synthetic mileage line
CATS.push(['vehicle_miles', 'Vehicle (standard mileage)', '9', 'exp']);
function quarters(y) {
  return [[`${y}-04-15`, 'Jan–Mar'], [`${y}-06-15`, 'Apr–May'], [`${y}-09-15`, 'Jun–Aug'], [`${+y + 1}-01-15`, 'Sep–Dec']];
}

// ---------- pages ----------
const nav = () => `<nav class="bk-nav"><a href="/admin/books">Overview</a><a href="/admin/books/sort">Sort</a><a href="/admin/books/add">Add money in/out</a><a href="/admin/books/import">Import file</a>
  <a href="/admin/books/txns">All transactions</a><a href="/admin/books/miles">Mileage</a><a href="/admin/books/taxes">Taxes</a><a href="/admin/books/settings">Settings</a></nav>`;

router.get('/', (req, res) => {
  const y = year(req), r = report(y), act = activeBiz();
  const yrs = db.prepare("SELECT DISTINCT substr(date,1,4) y FROM bk_txns ORDER BY y DESC").all().map(x => x.y);
  if (!yrs.includes(y)) yrs.unshift(y);
  const next = quarters(y).find(q => q[0] >= ymd(Date.now()));
  const perQ = Math.max(0, Math.round(r.owed / 4));
  res.send(page('Books', `
  <div class="bk-head"><h1 class="page">Books</h1><form><select name="y" onchange="this.form.submit()">${yrs.map(v => `<option${v === y ? ' selected' : ''}>${v}</option>`).join('')}</select></form></div>
  ${req.query.msg ? `<div class="notice">${esc(req.query.msg)}</div>` : ''}
  ${r.uncat ? `<a class="bk-big warn" href="/admin/books/sort?y=${y}"><b>${r.uncat}</b> to sort<span>Tap to go through them one at a time →</span></a>` : `<div class="bk-big ok"><b>All sorted</b><span>Nothing waiting.</span></div>`}
  <div class="bk-cards">
    <div class="bk-card"><span>Profit ${y}</span><b class="${r.net < 0 ? 'neg' : ''}">${$0(r.net)}</b><small>all businesses together</small></div>
    <div class="bk-card tax"><span>Set aside for taxes</span><b>${$0(Math.max(0, r.left))}</b><small>${$0(r.owed)} estimated, ${$0(r.taxPaid)} paid</small></div>
    <div class="bk-card"><span>Next tax payment</span><b>${next ? new Date(next[0] + 'T12:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '—'}</b><small>${next ? `about ${$0(perQ)} (${next[1]})` : ''}</small></div>
    <div class="bk-card"><span>Ohio sales tax</span><b>${$0(Math.max(0, r.salesTax - r.salesTaxPaid))}</b><small>on ${$0(r.ohioSales)} direct site sales</small></div>
  </div>
  <table class="tbl"><tr><th>Business</th><th class="r">Money in</th><th class="r">Expenses</th><th class="r">Profit</th></tr>
  ${act.map(b => { const p = r.per[b] || { inc: 0, exp: 0 }; return `<tr><td><a href="/admin/books/taxes?y=${y}#${b}">${esc(bizName(b))}</a></td><td class="r">${$0(p.inc)}</td><td class="r">${$0(-p.exp)}</td><td class="r ${p.inc + p.exp < 0 ? 'neg' : ''}">${$0(p.inc + p.exp)}</td></tr>`; }).join('')}
  ${Object.keys(r.per).filter(b => !act.includes(b)).map(b => { const p = r.per[b]; return `<tr class="dim"><td>${esc(bizName(b))}</td><td class="r">${$0(p.inc)}</td><td class="r">${$0(-p.exp)}</td><td class="r">${$0(p.inc + p.exp)}</td></tr>`; }).join('')}
  <tr class="tot"><td>Total</td><td></td><td></td><td class="r">${$0(r.net)}</td></tr></table>
  ${r.noReceipt ? `<p class="bk-flag">${r.noReceipt} business purchase${r.noReceipt > 1 ? 's' : ''} over $75 without a receipt. <a href="/admin/books/txns?y=${y}&noreceipt=1">Add them →</a></p>` : ''}
  <div class="bk-sync"><form method="post" action="/admin/books/sync"><button class="btn sm">Pull Stripe + Etsy now</button></form>
  <small>Pulls automatically every 6 hours. ${esc(S('last_sync', 'Not synced yet.'))}</small></div>
  <p class="muted"><a href="/admin/books/export.zip?y=${y}">Download ${y} package for your accountant</a> (every transaction, summary by business, mileage, receipts).</p>`));
});

router.post('/sync', async (req, res) => res.redirect('/admin/books?msg=' + encodeURIComponent(await syncAll())));

// sort: one at a time
router.get('/sort', (req, res) => {
  const y = req.query.y ? year(req) : null;
  const skip = String(req.query.skip || '').split(',').map(Number).filter(n => n > 0).slice(-200);
  const t = db.prepare(`SELECT * FROM bk_txns WHERE (category IS NULL OR business IS NULL) ${y ? 'AND substr(date,1,4) = ?' : ''} ${skip.length ? `AND id NOT IN (${skip.join(',')})` : ''} ORDER BY date DESC, id DESC LIMIT 1`).get(...(y ? [y] : []));
  const left = db.prepare(`SELECT COUNT(*) n FROM bk_txns WHERE (category IS NULL OR business IS NULL) ${y ? 'AND substr(date,1,4) = ?' : ''}`).get(...(y ? [y] : [])).n;
  if (!t) return res.send(page('Sort', skip.length && left ? `<div class="bk-big warn"><b>${left}</b> skipped<span>Only the ones you skipped are left.</span></div><p><a class="btn" href="/admin/books/sort">Go through the skipped ones</a></p>`
    : `<div class="bk-big ok"><b>All sorted</b><span>Nice. Nothing left.</span></div><p><a href="/admin/books">← Overview</a></p>`));
  const skipQ = [...skip, t.id].join(',');
  const key = merchantKey(t.descr);
  res.send(page('Sort', `<p class="muted">${left} left</p>
  <form class="bk-sort" method="post" action="/admin/books/sort/${t.id}?${new URLSearchParams({ ...(y ? { y } : {}), ...(skip.length ? { skip: skip.join(',') } : {}) })}" enctype="multipart/form-data">
    <div class="bk-tx"><b class="${t.amount < 0 ? 'neg' : 'pos'}">${t.amount < 0 ? 'Out' : 'In'} ${$(Math.abs(t.amount))}</b><span>${esc(t.descr)}</span><small>${esc(t.date)} · ${esc(t.account || '')}</small></div>
    <h3>Which business?</h3><div class="bk-pick">${BUSINESSES.map(([k, l]) => `<label><input type="radio" name="business" value="${k}"${k === t.business ? ' checked' : ''} required><span>${esc(l)}</span></label>`).join('')}</div>
    <h3>What was it?</h3><select name="category" required><option value="">Pick one…</option>${catOpts(t.category || (t.amount > 0 ? 'sales' : ''))}</select>
    <label class="bk-check"><input type="checkbox" name="rule" value="1"${GENERIC.test(' ' + key.toLowerCase() + ' ') ? '' : ' checked'}> Do this every time for “${esc(key)}”</label>
    <label>Receipt photo (optional)<input type="file" name="receipt" accept="image/*,application/pdf"></label>
    <label>Note (optional)<input name="note" placeholder="what was it for"></label>
    <input type="hidden" name="key" value="${esc(key)}">
    <button class="btn full">Save, next one</button></form>
  <a class="btn line full" href="/admin/books/sort?skip=${skipQ}${y ? '&y=' + y : ''}">Skip for now</a>`));
});
const GENERIC = / (amazon|amzn|venmo|cash app|cashapp|paypal|zelle|walmart|target|meijer|kroger|costco|apple|google|square|sq|pos|debit|check|atm|withdrawal|deposit) /;
function merchantKey(d) {
  return String(d || '').toUpperCase().replace(/^(POS |DEBIT CARD PURCHASE|RECURRING|PURCHASE|ACH|WEB PMTS?|DBT CRD \d+|DDA|POINT OF SALE|CHECKCARD)\s*/g, '')
    .replace(/[#*]\S*/g, ' ').replace(/\b\d{3,}\b/g, ' ').replace(/\s+/g, ' ').trim().split(' ').slice(0, 3).join(' ').slice(0, 40) || String(d || '').slice(0, 20);
}
const mem = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024, files: 1 } });
function saveReceipt(id, file) {
  if (!file) return null;
  const ext = (path.extname(file.originalname || '') || (file.mimetype === 'application/pdf' ? '.pdf' : '.jpg')).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 6);
  const name = `${id}-${crypto.randomBytes(4).toString('hex')}${ext}`;
  fs.writeFileSync(path.join(RECEIPT_DIR, name), file.buffer);
  db.prepare('UPDATE bk_txns SET receipt = ? WHERE id = ?').run(name, id);
  return name;
}
router.post('/sort/:id', mem.single('receipt'), (req, res) => {
  const id = +req.params.id, b = String(req.body.business || ''), c = String(req.body.category || '');
  if (!BUSINESSES.some(x => x[0] === b) || !cat(c)) return res.redirect('/admin/books/sort');
  db.prepare('UPDATE bk_txns SET business = ?, category = ?, note = COALESCE(NULLIF(?, \'\'), note) WHERE id = ?').run(b, c, String(req.body.note || '').slice(0, 300), id);
  saveReceipt(id, req.file);
  if (req.body.rule && req.body.key) {
    const t = db.prepare('SELECT amount FROM bk_txns WHERE id = ?').get(id);
    const key = String(req.body.key).slice(0, 60);
    db.prepare('INSERT INTO bk_rules (match, dir, business, category) VALUES (?, ?, ?, ?)').run(key, t.amount < 0 ? 'out' : 'in', b, c);
    // sort everything else waiting that matches
    for (const o of db.prepare('SELECT * FROM bk_txns WHERE category IS NULL OR business IS NULL').all()) {
      const n = applyRules({ ...o, business: o.business, category: o.category });
      if (n.business && n.category) db.prepare('UPDATE bk_txns SET business = ?, category = ? WHERE id = ?').run(n.business, n.category, o.id);
    }
  }
  res.redirect('/admin/books/sort?' + new URLSearchParams({ ...(req.query.y ? { y: year(req) } : {}), ...(req.query.skip ? { skip: String(req.query.skip) } : {}) }));
});
// manual add (cash sale, cash expense)
router.get('/add', (req, res) => res.send(page('Add', `<h1 class="page">Add money in or out</h1>
  <form class="form" method="post" action="/admin/books/add" enctype="multipart/form-data">
  <div class="bk-pick two"><label><input type="radio" name="dir" value="in" required><span>Money in</span></label><label><input type="radio" name="dir" value="out" checked><span>Money out</span></label></div>
  <label>Amount<input name="amount" inputmode="decimal" placeholder="25.00" required></label>
  <label>Date<input type="date" name="date" value="${ymd(Date.now())}" required></label>
  <label>What was it<input name="descr" placeholder="Cash sale at swap meet / Home Depot plywood" required></label>
  <label>Business<select name="business">${opts(BUSINESSES)}</select></label>
  <label>Category<select name="category">${catOpts('')}</select></label>
  <label>Paid with / into<input name="account" value="Cash" list="accts"></label><datalist id="accts">${accounts().map(a => `<option>${esc(a)}</option>`).join('')}</datalist>
  <label>Receipt photo<input type="file" name="receipt" accept="image/*,application/pdf"></label>
  <button class="btn full">Save</button></form>`)));
router.post('/add', mem.single('receipt'), (req, res) => {
  const amt = num(req.body.amount); if (!amt) return res.redirect('/admin/books/add');
  const signed = Math.abs(amt) * (req.body.dir === 'in' ? 1 : -1);
  const ext = 'manual:' + crypto.randomBytes(6).toString('hex');
  const r = insTx.run({ date: parseDate(req.body.date) || ymd(Date.now()), amount: signed, descr: String(req.body.descr || '').slice(0, 200), account: String(req.body.account || 'Cash').slice(0, 60),
    source: 'manual', ext_id: ext, ref: null, business: req.body.business || null, category: cat(req.body.category) ? req.body.category : null, note: null, ship_state: null });
  saveReceipt(r.lastInsertRowid, req.file);
  res.redirect('/admin/books?msg=Saved');
});
const accounts = () => db.prepare('SELECT DISTINCT account FROM bk_txns WHERE account IS NOT NULL ORDER BY account').all().map(r => r.account);

// import
router.get('/import', (req, res) => res.send(page('Import', `<h1 class="page">Import a file</h1>
  <p>Drop in a CSV from your bank, card, PayPal, Cash App or eBay. Stripe and Etsy come in by themselves. Re-importing the same file is safe: repeats are skipped.</p>
  <form class="form" method="post" action="/admin/books/import" enctype="multipart/form-data">
  <label>CSV file<input type="file" name="file" accept=".csv,text/csv" required></label>
  <label>Which account is this?<input name="account" list="accts" placeholder="PNC checking 8809" required></label><datalist id="accts">${accounts().map(a => `<option>${esc(a)}</option>`).join('')}<option>eBay 22restore</option></datalist>
  <label>Is this account only used for one business?<select name="business"><option value="">No, it's mixed (I'll sort)</option>${opts(BUSINESSES.filter(b => b[0] !== '-' && b[0] !== 'shared'))}</select></label>
  <button class="btn full">Import</button></form>
  <p class="muted"><b>PNC:</b> sign in at pnc.com on a computer (or "desktop site" on your phone) → open the account → set the date range → Download / Export → CSV. It only goes back about 90 days.<br>
  <b>eBay:</b> Seller Hub → Payments → Reports → Transaction report → CSV. eBay rows are filed under 22restore unless they're one of the RAV4 Retro listings.</p>`)));
const csvUp = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024, files: 1 } });
router.post('/import', csvUp.single('file'), (req, res) => {
  try {
    if (!req.file) throw new Error('No file.');
    const r = importCSV(req.file.buffer.toString('utf8'), String(req.body.account || 'Bank').trim().slice(0, 60), req.body.business || null);
    res.redirect('/admin/books?msg=' + encodeURIComponent(`Imported ${r.added} new${r.dup ? `, skipped ${r.dup} already in` : ''}${r.skipped ? `, ignored ${r.skipped} pending/blank rows` : ''}.`));
  } catch (e) { res.send(page('Import', `<div class="notice err">${esc(e.message)}</div><p><a href="/admin/books/import">← Try again</a></p>`)); }
});

// list + edit
router.get('/txns', (req, res) => {
  const y = year(req), { b, c, q } = req.query;
  let where = 'substr(date,1,4) = ?', p = [y];
  if (b) { where += ' AND business = ?'; p.push(b); }
  if (c) { where += ' AND category = ?'; p.push(c); }
  if (q) { where += ' AND (descr LIKE ? OR note LIKE ? OR account LIKE ?)'; p.push(...Array(3).fill(`%${q}%`)); }
  if (req.query.noreceipt) where += ` AND amount <= -7500 AND receipt IS NULL AND category IN (${CATS.filter(x => x[3] === 'exp').map(x => `'${x[0]}'`).join(',')})`;
  const rows = db.prepare(`SELECT * FROM bk_txns WHERE ${where} ORDER BY date DESC, id DESC LIMIT 500`).all(...p);
  res.send(page('Transactions', `<h1 class="page">Transactions ${y}</h1>
  <form class="bk-filter"><input type="hidden" name="y" value="${y}"><input name="q" value="${esc(q || '')}" placeholder="Search"><select name="b"><option value="">All businesses</option>${opts(BUSINESSES, b)}</select>
  <select name="c"><option value="">All categories</option>${catOpts(c)}</select><button class="btn sm">Filter</button></form>
  <table class="tbl bk-list">${rows.map(t => `<tr${!t.category || !t.business ? ' class="todo"' : ''}><td>${esc(t.date.slice(5))}</td><td><a href="/admin/books/txns/${t.id}">${esc(t.descr)}</a><small>${esc(t.account || '')} · ${t.business ? esc(bizName(t.business)) : '<b>unsorted</b>'} · ${t.category ? esc(cat(t.category)[1]) : ''}${t.receipt ? ' · 🧾' : ''}</small></td><td class="r ${t.amount < 0 ? '' : 'pos'}">${$(t.amount)}</td></tr>`).join('') || '<tr><td>Nothing here.</td></tr>'}</table>`));
});
router.get('/txns/:id', (req, res) => {
  const t = db.prepare('SELECT * FROM bk_txns WHERE id = ?').get(+req.params.id); if (!t) return res.redirect('/admin/books/txns');
  res.send(page('Edit', `<p><a href="/admin/books/txns?y=${t.date.slice(0, 4)}">← Transactions</a></p>
  <div class="bk-tx"><b class="${t.amount < 0 ? 'neg' : 'pos'}">${$(t.amount)}</b><span>${esc(t.descr)}</span><small>${esc(t.date)} · ${esc(t.account || '')} · from ${esc(t.source)}</small></div>
  <form class="form" method="post" action="/admin/books/txns/${t.id}" enctype="multipart/form-data">
  <label>Business<select name="business"><option value="">Not sorted</option>${opts(BUSINESSES, t.business)}</select></label>
  <label>Category<select name="category"><option value="">Not sorted</option>${catOpts(t.category)}</select></label>
  <label>Note<input name="note" value="${esc(t.note || '')}"></label>
  <label>Receipt ${t.receipt ? `(<a href="/admin/books/receipt/${t.id}" target="_blank">view current</a>)` : ''}<input type="file" name="receipt" accept="image/*,application/pdf"></label>
  <button class="btn full">Save</button></form>
  ${t.source === 'manual' || t.source === 'csv' || t.source === 'ebay' ? `<form method="post" action="/admin/books/txns/${t.id}/delete" onsubmit="return confirm('Delete this transaction?')"><button class="btn line">Delete</button></form>` : ''}`));
});
router.post('/txns/:id', mem.single('receipt'), (req, res) => {
  const id = +req.params.id;
  db.prepare('UPDATE bk_txns SET business = ?, category = ?, note = ? WHERE id = ?').run(req.body.business || null, cat(req.body.category) ? req.body.category : null, String(req.body.note || '').slice(0, 300) || null, id);
  saveReceipt(id, req.file);
  res.redirect('/admin/books/txns/' + id);
});
router.post('/txns/:id/delete', (req, res) => {
  const t = db.prepare('SELECT * FROM bk_txns WHERE id = ?').get(+req.params.id);
  if (t) db.prepare('DELETE FROM bk_txns WHERE id = ?').run(t.id);
  res.redirect('/admin/books/txns?y=' + (t ? t.date.slice(0, 4) : ''));
});
router.get('/receipt/:id', (req, res) => {
  const t = db.prepare('SELECT receipt FROM bk_txns WHERE id = ?').get(+req.params.id);
  if (!t || !t.receipt) return res.sendStatus(404);
  res.sendFile(path.join(RECEIPT_DIR, path.basename(t.receipt)));
});

// mileage
router.get('/miles', (req, res) => {
  const y = year(req), rows = db.prepare('SELECT * FROM bk_miles WHERE substr(date,1,4) = ? ORDER BY date DESC').all(y);
  const tot = rows.reduce((s, m) => s + m.miles, 0), ded = rows.reduce((s, m) => s + m.miles * mileRate(m.date), 0);
  res.send(page('Mileage', `<h1 class="page">Mileage ${y}</h1>
  <div class="bk-cards"><div class="bk-card"><span>Business miles</span><b>${tot.toLocaleString('en-US')}</b></div><div class="bk-card"><span>Deduction</span><b>${$0(Math.round(ded * 100))}</b><small>IRS standard rate</small></div></div>
  <form class="form" method="post" action="/admin/books/miles">
  <label>Date<input type="date" name="date" value="${ymd(Date.now())}" required></label><label>Miles (round trip)<input name="miles" inputmode="decimal" required></label>
  <label>Business<select name="business">${opts(BUSINESSES.filter(b => b[0] !== '-'))}</select></label><label>Where / why<input name="purpose" placeholder="Pickup filament, drop at post office" required></label>
  <button class="btn full">Log trip</button></form>
  <p class="muted">Log business trips only, not your commute. If you use mileage, don't also put gas or car repairs under Vehicle for the same vehicle.</p>
  <table class="tbl">${rows.map(m => `<tr><td>${esc(m.date)}</td><td>${esc(m.purpose || '')}<small>${esc(bizName(m.business))}</small></td><td class="r">${m.miles}</td><td><form method="post" action="/admin/books/miles/${m.id}/delete"><button class="linkbtn">×</button></form></td></tr>`).join('')}</table>`));
});
router.post('/miles', (req, res) => {
  const mi = parseFloat(String(req.body.miles).replace(/[^0-9.]/g, ''));
  if (mi > 0) db.prepare('INSERT INTO bk_miles (date, miles, business, purpose) VALUES (?, ?, ?, ?)').run(parseDate(req.body.date) || ymd(Date.now()), mi, req.body.business || 'shared', String(req.body.purpose || '').slice(0, 200));
  res.redirect('/admin/books/miles');
});
router.post('/miles/:id/delete', (req, res) => { db.prepare('DELETE FROM bk_miles WHERE id = ?').run(+req.params.id); res.redirect('/admin/books/miles'); });

// taxes
router.get('/taxes', (req, res) => {
  const y = year(req), r = report(y), act = activeBiz();
  const qs = quarters(y).map(([d, span]) => `<tr><td>${new Date(d + 'T12:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</td><td>${span}</td><td class="r">${$0(Math.max(0, Math.round(r.owed / 4)))}</td></tr>`).join('');
  const block = b => {
    const p = r.per[b] || { inc: 0, exp: 0, lines: {} };
    const lines = Object.entries(p.lines).sort((a, z) => (cat(a[0])[3] === 'inc' ? -1 : 1) - (cat(z[0])[3] === 'inc' ? -1 : 1) || a[1] - z[1]);
    return `<h2 id="${b}">${esc(bizName(b))}</h2><table class="tbl"><tr><th>Schedule C line</th><th>Category</th><th class="r">Amount</th></tr>
    ${lines.map(([k, v]) => `<tr><td>${esc(cat(k)[2])}</td><td>${esc(cat(k)[1])}</td><td class="r">${$(v)}</td></tr>`).join('') || '<tr><td colspan="3">Nothing yet.</td></tr>'}
    <tr class="tot"><td></td><td>Profit</td><td class="r">${$(p.inc + p.exp)}</td></tr></table>`;
  };
  res.send(page('Taxes', `<h1 class="page">Taxes ${y}</h1>
  <div class="bk-cards">
    <div class="bk-card"><span>Total profit</span><b class="${r.net < 0 ? 'neg' : ''}">${$0(r.net)}</b><small>all businesses on one LLC, losses offset profits</small></div>
    <div class="bk-card"><span>Self-employment tax</span><b>${$0(r.se)}</b><small>15.3% of 92.35% of profit</small></div>
    <div class="bk-card"><span>Income tax (estimate)</span><b>${$0(r.incomeTax)}</b><small>${esc(S('income_rate', '12'))}% of profit, change in Settings</small></div>
    <div class="bk-card tax"><span>Still to set aside</span><b>${$0(Math.max(0, r.left))}</b><small>${$0(r.owed)} total, ${$0(r.taxPaid)} paid</small></div>
  </div>
  <h2>Quarterly estimated payments</h2><p class="muted">Pay at irs.gov/payments (Direct Pay, "Estimated tax", Form 1040-ES). Ohio has its own at tax.ohio.gov. Tag the bank debit as "Income tax payment" and it counts here.</p>
  <table class="tbl"><tr><th>Due</th><th>Covers</th><th class="r">Suggested</th></tr>${qs}</table>
  <h2>Ohio sales tax</h2><p>Direct site sales shipped to Ohio (or picked up): <b>${$(r.ohioSales)}</b>. At ${esc(S('sales_tax_rate', '7.25'))}% that's about <b>${$(r.salesTax)}</b>${r.salesTaxPaid ? `, ${$(r.salesTaxPaid)} already paid` : ''}. Etsy and eBay collect and pay sales tax for you, so they aren't counted.</p>
  ${act.map(block).join('')}
  ${r.mileTotal ? `<p class="muted">${r.mileTotal.toLocaleString('en-US')} business miles included under Vehicle (standard mileage).</p>` : ''}
  <p class="muted">Rough numbers to keep you from getting surprised, not tax advice. Have a CPA set the real income-tax rate once, then put it in Settings.</p>
  <p><a class="btn" href="/admin/books/export.zip?y=${y}">Download accountant package</a></p>`));
});

// settings
router.get('/settings', (req, res) => {
  const rules = db.prepare('SELECT * FROM bk_rules ORDER BY match').all();
  res.send(page('Books settings', `<h1 class="page">Books settings</h1>${req.query.ok ? '<div class="notice">Saved.</div>' : ''}
  <form class="form" method="post" action="/admin/books/settings">
  <label>Income tax set-aside %<input name="income_rate" value="${esc(S('income_rate', '12'))}"></label>
  <label>Ohio sales tax rate % (your county)<input name="sales_tax_rate" value="${esc(S('sales_tax_rate', '7.25'))}"></label>
  <label>Businesses that share "Shared" costs (comma list)<input name="active" value="${esc(S('active', 'fablab,rav4retro,garlic,22restore'))}"></label>
  <label>Mileage rate Jan–Jun ($/mile)<input name="mile_rate" value="${esc(S('mile_rate', '0.725'))}"></label>
  <label>Mileage rate Jul–Dec ($/mile)<input name="mile_rate_h2" value="${esc(S('mile_rate_h2', '0.76'))}"></label>
  <label>Pull Stripe from (date)<input type="date" name="stripe_since" value="${esc(S('stripe_since', `${new Date().getFullYear()}-01-01`))}"></label>
  <label>Pull Etsy from (date)<input type="date" name="etsy_since" value="${esc(S('etsy_since', `${new Date().getFullYear()}-01-01`))}"></label>
  <label>eBay item numbers that are RAV4 Retro<input name="rr_ebay_items" value="${esc(S('rr_ebay_items', '287775729890,287775731907,287775734031,287775736374,287775738842,287775741675'))}"></label>
  <button class="btn">Save</button></form>
  <h2>Auto-sort rules</h2><p class="muted">If a description contains the text, it's filed automatically. New ones get added when you tick “do this every time”.</p>
  <table class="tbl">${rules.map(r => `<tr><td>${esc(r.match)}</td><td>${r.dir === 'in' ? 'money in' : r.dir === 'out' ? 'money out' : 'any'}</td><td>${esc(bizName(r.business))}</td><td>${esc(cat(r.category)?.[1] || r.category)}</td>
  <td><form method="post" action="/admin/books/rules/${r.id}/delete"><button class="linkbtn">×</button></form></td></tr>`).join('')}</table>`));
});
router.post('/settings', (req, res) => {
  for (const k of ['income_rate', 'sales_tax_rate', 'active', 'mile_rate', 'mile_rate_h2', 'stripe_since', 'etsy_since', 'rr_ebay_items'])
    if (req.body[k] != null) setSetting('bk_' + k, String(req.body[k]).trim().slice(0, 500));
  res.redirect('/admin/books/settings?ok=1');
});
router.post('/rules/:id/delete', (req, res) => { db.prepare('DELETE FROM bk_rules WHERE id = ?').run(+req.params.id); res.redirect('/admin/books/settings'); });

// accountant package
const csvCell = v => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const csvOut = rows => rows.map(r => r.map(csvCell).join(',')).join('\n') + '\n';
router.get('/export.zip', (req, res) => {
  const y = year(req), r = report(y), core = require('../public/baseplate-core.js'), enc = s => Buffer.from(s, 'utf8');
  const tx = db.prepare('SELECT * FROM bk_txns WHERE substr(date,1,4) = ? ORDER BY date, id').all(y);
  const files = [{ name: `transactions_${y}.csv`, data: enc(csvOut([['Date', 'Amount', 'Description', 'Account', 'Business', 'Category', 'Schedule C line', 'Note', 'Receipt', 'Source'],
    ...tx.map(t => [t.date, (t.amount / 100).toFixed(2), t.descr, t.account, t.business ? bizName(t.business) : 'UNSORTED', t.category ? cat(t.category)[1] : 'UNSORTED', t.category ? cat(t.category)[2] : '', t.note, t.receipt ? 'receipts/' + t.receipt : '', t.source])])) }];
  const sum = [['Business', 'Schedule C line', 'Category', 'Amount']];
  for (const [b, p] of Object.entries(r.per)) { for (const [k, v] of Object.entries(p.lines)) sum.push([bizName(b), cat(k)[2], cat(k)[1], (v / 100).toFixed(2)]); sum.push([bizName(b), '', 'PROFIT', ((p.inc + p.exp) / 100).toFixed(2)]); }
  sum.push([], ['All businesses', '', 'Net profit', (r.net / 100).toFixed(2)], ['', '', 'Estimated tax payments made', (r.taxPaid / 100).toFixed(2)],
    ['', '', 'Direct sales to Ohio (Stripe)', (r.ohioSales / 100).toFixed(2)], ['', '', 'Unsorted transactions left', r.uncat],
    ['', '', 'Note', '"Shared" costs are split evenly across: ' + activeBiz().map(bizName).join(', ')]);
  files.push({ name: `summary_${y}.csv`, data: enc(csvOut(sum)) });
  const miles = db.prepare('SELECT * FROM bk_miles WHERE substr(date,1,4) = ? ORDER BY date').all(y);
  files.push({ name: `mileage_${y}.csv`, data: enc(csvOut([['Date', 'Miles', 'Business', 'Purpose', 'Rate', 'Deduction'], ...miles.map(m => [m.date, m.miles, bizName(m.business), m.purpose, mileRate(m.date), (m.miles * mileRate(m.date)).toFixed(2)])])) });
  for (const t of tx) if (t.receipt) { const p = path.join(RECEIPT_DIR, path.basename(t.receipt)); if (fs.existsSync(p)) files.push({ name: 'receipts/' + t.receipt, data: fs.readFileSync(p) }); }
  res.set('Content-Disposition', `attachment; filename="books_${y}.zip"`).type('application/zip').send(Buffer.from(core.zipStore(files)));
});

const CSS = `<style>
.books{max-width:860px;margin:0 auto}.bk-nav{display:flex;flex-wrap:wrap;gap:6px;margin:4px 0 18px}.bk-nav a{padding:7px 12px;border:1px solid var(--rule);border-radius:20px;text-decoration:none;color:var(--ink);font-size:14px;background:var(--white)}
.bk-head{display:flex;justify-content:space-between;align-items:center;gap:12px}.bk-head select{font-size:16px;padding:6px}
.bk-big{display:block;border-radius:10px;padding:18px 20px;margin:0 0 16px;text-decoration:none;color:var(--ink)}.bk-big b{font-size:28px;margin-right:8px}.bk-big span{display:block;color:var(--muted)}
.bk-big.warn{background:#FFE9D6;border:2px solid #E8742A}.bk-big.ok{background:var(--moss)}
.bk-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;margin:0 0 18px}.bk-card{background:var(--white);border:1px solid var(--rule);border-radius:10px;padding:14px}
.bk-card span{display:block;font-size:13px;color:var(--muted)}.bk-card b{display:block;font-size:26px;margin:4px 0}.bk-card small{color:var(--muted);font-size:12.5px}.bk-card.tax{border:2px solid var(--marsh)}
.neg{color:#A30D25}.pos{color:#2E6B3B}.bk-flag{background:#FFF4D6;padding:10px 14px;border-radius:8px}.bk-sync{display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin:14px 0}.bk-sync small{color:var(--muted)}
.bk-tx{background:var(--white);border:1px solid var(--rule);border-radius:10px;padding:16px;margin-bottom:14px}.bk-tx b{display:block;font-size:30px}.bk-tx span{display:block;font-size:17px;margin:4px 0}.bk-tx small{color:var(--muted)}
.bk-pick{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:12px}.bk-pick.two{grid-template-columns:1fr 1fr}.bk-pick label{margin:0}.bk-pick input{position:absolute;opacity:0}
.bk-pick span{display:block;text-align:center;padding:13px 8px;border:2px solid var(--rule);border-radius:8px;background:var(--white);font-weight:600;cursor:pointer}.bk-pick input:checked+span{border-color:var(--marsh);background:var(--marsh);color:#fff}
.bk-sort select,.bk-sort input[name=note]{width:100%;font-size:17px;padding:10px}.bk-sort h3{margin:14px 0 8px}.bk-check{display:flex;gap:8px;align-items:center;margin:12px 0}
.bk-list small{display:block;color:var(--muted);font-size:12.5px}.bk-list tr.todo td{background:#FFF4E8}.bk-filter{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:12px}.bk-filter input,.bk-filter select{padding:8px;font-size:15px}
.linkbtn{background:none;border:0;color:var(--muted);font-size:18px;cursor:pointer}.muted{color:var(--muted)}
</style>`;

module.exports = router;
module.exports.importCSV = importCSV;
module.exports.report = report;
module.exports.syncAll = syncAll;
