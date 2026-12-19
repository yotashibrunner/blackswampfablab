const express = require('express');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const { db, UPLOAD_DIR, FILE_DIR, REQUEST_DIR, getSetting, setSetting, getCategories, parseProduct, token, slugify } = require('./db');
const { layout, esc, money, nl2br, REQUEST_TYPES, REQUEST_STATUS, ORDER_STATUS } = require('./views');
const email = require('./email');
const shipping = require('./shipping');

const router = express.Router();
const SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
if (!process.env.SESSION_SECRET) console.warn('SESSION_SECRET not set — admin sessions reset on every restart.');
if (!process.env.ADMIN_PASSWORD) console.warn('ADMIN_PASSWORD not set — admin login disabled.');

// ---------- auth (signed cookie) ----------
const sign = v => crypto.createHmac('sha256', SECRET).update(v).digest('base64url');
const cookies = req => Object.fromEntries((req.headers.cookie || '').split(';').map(c => c.trim().split('=').map(decodeURIComponent)).filter(a => a[0]));
function isAuthed(req) {
  const c = cookies(req).rr_admin;
  if (!c) return false;
  const [exp, sig] = c.split('.');
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  const good = sign('admin:' + exp);
  return sig.length === good.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good));
}
const loginAttempts = new Map();

router.get('/login', (req, res) => res.send(layout('Admin login', `<form class="form narrow" method="post" action="/admin/login">
  <h1 class="page">Admin</h1>${req.query.e ? '<div class="notice err">Wrong password.</div>' : ''}
  <label>Password<input type="password" name="password" autofocus required></label><button class="btn">Log in</button></form>`, { admin: true })));

router.post('/login', (req, res) => {
  const ip = req.ip, now = Date.now();
  const a = (loginAttempts.get(ip) || []).filter(t => now - t < 15 * 60e3);
  if (a.length >= 10) return res.status(429).send('Too many attempts, wait 15 minutes.');
  const pw = String(req.body.password || ''), real = process.env.ADMIN_PASSWORD || '';
  const ok = real && pw.length === real.length && crypto.timingSafeEqual(Buffer.from(pw), Buffer.from(real));
  if (!ok) { a.push(now); loginAttempts.set(ip, a); return res.redirect('/admin/login?e=1'); }
  const exp = String(Date.now() + 14 * 864e5);
  res.setHeader('Set-Cookie', `rr_admin=${exp}.${sign('admin:' + exp)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${14 * 86400}${req.secure ? '; Secure' : ''}`);
  res.redirect('/admin/today');
});

router.post('/logout', (req, res) => {
  res.setHeader('Set-Cookie', 'rr_admin=; Path=/; Max-Age=0');
  res.redirect('/admin/login');
});

// Etsy's OAuth redirect lands here from etsy.com; it's protected by the one-time PKCE state, not the session
// (some browsers drop the admin cookie on cross-site redirects).
router.get('/etsy/callback', async (req, res) => {
  try {
    if (req.query.error) throw new Error(req.query.error_description || req.query.error);
    const s = await jobs.etsyCallback(String(req.query.code || ''), String(req.query.state || ''));
    const r = await jobs.syncEtsy();
    res.redirect('/admin/jobs?msg=' + encodeURIComponent(`Connected ${s.shop_name}. ${r.added || 0} recent order(s) imported.`));
  } catch (e) { res.redirect('/admin/jobs?msg=' + encodeURIComponent('Etsy connect failed: ' + e.message)); }
});

router.use((req, res, next) => (isAuthed(req) ? next() : res.redirect('/admin/login')));
router.use('/books', require('./books'));
router.use('/today', require('./today'));

const page = (title, body) => layout(title, body, { admin: true });
const statusPill = (s, map) => `<span class="pill s-${esc(s)}">${esc(map[s] || s)}</span>`;
const dt = s => (s ? new Date(s.replace(' ', 'T') + (s.includes('Z') ? '' : 'Z')).toLocaleString('en-US', { timeZone: 'America/New_York', dateStyle: 'medium', timeStyle: 'short' }) : '');

// ---------- dashboard ----------
router.get('/', (req, res) => {
  const count = (sql, ...p) => db.prepare(sql).get(...p).n;
  const toShip = count("SELECT COUNT(*) n FROM orders WHERE status IN ('paid','printing') AND has_physical = 1");
  const newReq = count("SELECT COUNT(*) n FROM requests WHERE status IN ('new','reviewing')");
  const rev30 = db.prepare("SELECT COALESCE(SUM(total),0) n FROM orders WHERE status NOT IN ('pending','cancelled') AND paid_at >= datetime('now','-30 days')").get().n;
  const orders30 = count("SELECT COUNT(*) n FROM orders WHERE status NOT IN ('pending','cancelled') AND paid_at >= datetime('now','-30 days')");
  const recent = db.prepare("SELECT * FROM orders WHERE status != 'pending' ORDER BY id DESC LIMIT 8").all();
  const reqs = db.prepare("SELECT * FROM requests WHERE status IN ('new','reviewing','accepted') ORDER BY id DESC LIMIT 8").all();
  res.send(page('Dashboard', `
  <div class="stats"><a href="/admin/orders?s=open"><b>${toShip}</b>to print / ship</a><a href="/admin/requests?s=open"><b>${newReq}</b>requests to quote</a>
  <div><b>${money(rev30)}</b>revenue, 30 days</div><div><b>${orders30}</b>orders, 30 days</div></div>
  <div class="two"><div><h2>Recent orders</h2>${ordersTable(recent)}</div><div><h2>Open requests</h2>${requestsTable(reqs)}</div></div>
  <form method="post" action="/admin/logout"><button class="linkbtn">Log out</button></form>`));
});

function ordersTable(rows) {
  if (!rows.length) return '<p class="muted">None.</p>';
  return `<table class="tbl"><tr><th>Order</th><th>Customer</th><th>Status</th><th class="r">Total</th></tr>${rows.map(o => `<tr>
    <td><a href="/admin/orders/${o.id}">${esc(o.number)}</a><br><span class="small muted">${dt(o.paid_at || o.created_at)}</span></td>
    <td>${esc(o.name || '')}<br><span class="small muted">${esc(o.email || '')}</span></td>
    <td>${statusPill(o.status, ORDER_STATUS)}${o.has_physical ? '' : ' <span class="pill">digital</span>'}${o.request_id ? ' <span class="pill">custom</span>' : ''}</td><td class="r">${money(o.total)}</td></tr>`).join('')}</table>`;
}
function requestsTable(rows) {
  if (!rows.length) return '<p class="muted">None.</p>';
  return `<table class="tbl"><tr><th>Request</th><th>Customer</th><th>Status</th></tr>${rows.map(r => `<tr>
    <td><a href="/admin/requests/${r.id}">${esc(r.title || r.number)}</a><br><span class="small muted">${esc(r.number)} · ${esc(REQUEST_TYPES[r.type]?.split(' (')[0] || r.type)} · ${dt(r.created_at)}</span></td>
    <td>${esc(r.name)}<br><span class="small muted">${esc(r.email)}</span></td><td>${statusPill(r.status, REQUEST_STATUS)}</td></tr>`).join('')}</table>`;
}

// ---------- orders ----------
router.get('/orders', (req, res) => {
  const s = req.query.s || 'open';
  const where = { open: "status IN ('paid','printing')", all: "status != 'pending'", pending: "status = 'pending'" }[s] || 'status = ?';
  const rows = db.prepare(`SELECT * FROM orders WHERE ${where} ORDER BY id DESC LIMIT 300`).all(...(where.includes('?') ? [s] : []));
  const tab = (k, l) => `<a class="${s === k ? 'on' : ''}" href="/admin/orders?s=${k}">${l}</a>`;
  res.send(page('Orders', `<h1 class="page">Orders</h1><div class="filters">${tab('open', 'To do')}${tab('shipped', 'Shipped')}${tab('complete', 'Complete')}${tab('all', 'All paid')}${tab('pending', 'Abandoned')}${tab('cancelled', 'Cancelled')}</div>${ordersTable(rows)}`));
});

router.get('/orders/:id', (req, res) => {
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(parseInt(req.params.id, 10));
  if (!o) return res.status(404).send(page('Not found', '<p>Order not found.</p>'));
  const lines = JSON.parse(o.items);
  const addr = o.shipping_address ? JSON.parse(o.shipping_address) : null;
  const dls = db.prepare('SELECT * FROM downloads WHERE order_id = ?').all(o.id);
  const base = (process.env.BASE_URL || '').replace(/\/$/, '');
  res.send(page(`Order ${o.number}`, `
  <p><a href="/admin/orders">← Orders</a></p>
  <h1 class="page">${esc(o.number)} ${statusPill(o.status, ORDER_STATUS)}</h1>
  <div class="two"><div>
    <table class="tbl">${lines.map((l, i) => `<tr><td><b>${esc(l.title)}</b>${l.variant === 'digital' ? ' <span class="pill">STL</span>' : ''}<br><span class="small">${esc(l.desc || '')}</span>${l.kind === 'drawer' && l.spec ? `<br><a class="small" href="/admin/orders/${o.id}/baseplate/${i}.zip">Download baseplate STLs (.zip)</a>` : ''}</td><td>× ${l.qty}</td><td class="r">${money(l.unit * l.qty)}</td></tr>`).join('')}
    <tr><td colspan="2">Shipping</td><td class="r">${money(o.shipping)}</td></tr><tr class="tot"><td colspan="2">Total</td><td class="r">${money(o.total)}</td></tr></table>
    ${o.request_id ? `<p>From custom request <a href="/admin/requests/${o.request_id}">#${o.request_id}</a></p>` : ''}
    ${dls.length ? `<h3>Downloads</h3>${dls.map(d => `<p class="small">${esc(d.file_name)} — used ${d.count}/${d.max_count}, expires ${dt(d.expires_at)}
      <form class="inline" method="post" action="/admin/downloads/${d.token}/reset"><button class="linkbtn">reset + extend</button></form></p>`).join('')}` : ''}
  </div><div>
    <h3>Customer</h3><p>${esc(o.name || '—')}<br><a href="mailto:${esc(o.email)}">${esc(o.email || '')}</a><br>${esc(o.phone || '')}</p>
    ${addr?.address ? `<h3>Ship to</h3><p class="addr">${esc(addr.name)}<br>${esc(addr.address.line1)}${addr.address.line2 ? '<br>' + esc(addr.address.line2) : ''}<br>${esc(addr.address.city)}, ${esc(addr.address.state)} ${esc(addr.address.postal_code)}</p>` : o.has_physical ? '<p class="muted">No shipping address (pickup).</p>' : ''}
    <p class="small muted">Created ${dt(o.created_at)}${o.paid_at ? ` · Paid ${dt(o.paid_at)}` : ''}${o.shipped_at ? ` · Shipped ${dt(o.shipped_at)}` : ''}</p>
    <p class="small"><a target="_blank" href="${base}/order/${o.number}?k=${o.access_key}">Customer's order page ↗</a>${o.stripe_payment_intent ? ` · <a target="_blank" href="https://dashboard.stripe.com/payments/${esc(o.stripe_payment_intent)}">Stripe ↗</a>` : ''}</p>
    ${labelBox(o, addr)}
    <form class="form" method="post" action="/admin/orders/${o.id}">
      <label>Status<select name="status">${Object.entries(ORDER_STATUS).map(([k, v]) => `<option value="${k}" ${k === o.status ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      <div class="row2"><label>Carrier<input name="carrier" value="${esc(o.carrier || '')}" placeholder="USPS"></label><label>Tracking #<input name="tracking" value="${esc(o.tracking || '')}"></label></div>
      <label>Notes (private)<textarea name="admin_notes" rows="3">${esc(o.admin_notes || '')}</textarea></label>
      <label class="check"><input type="checkbox" name="notify" checked> Email customer when marked shipped</label>
      <button class="btn">Save</button></form>
  </div></div>`));
});

function labelBox(o, addr) {
  if (!o.has_physical || !addr?.address) return '';
  if (o.label_url) return `<p><a class="btn" target="_blank" href="${esc(o.label_url)}">Print shipping label</a></p>`;
  if (!['paid', 'printing'].includes(o.status)) return '';
  if (!shipping.enabled()) return '<p class="small muted">Add SHIPPO_API_KEY in Railway to buy labels here.</p>';
  const p = shipping.defaultParcel();
  return `<form class="form label-box" method="get" action="/admin/orders/${o.id}/rates">
    <h3>Shipping label${shipping.isTest() ? ' <span class="pill">test mode</span>' : ''}</h3>
    <div class="row4"><label>L (in)<input name="l" type="number" step="0.1" min="1" value="${esc(p.l)}"></label><label>W<input name="w" type="number" step="0.1" min="1" value="${esc(p.w)}"></label>
    <label>H<input name="h" type="number" step="0.1" min="0.5" value="${esc(p.h)}"></label><label>Weight (lb)<input name="lb" type="number" step="0.05" min="0.05" value="${esc(p.lb)}"></label></div>
    <button class="btn line">Get rates</button></form>`;
}

router.get('/orders/:id/rates', async (req, res) => {
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(parseInt(req.params.id, 10));
  if (!o) return res.sendStatus(404);
  const p = { l: +req.query.l || 10, w: +req.query.w || 8, h: +req.query.h || 4, lb: +req.query.lb || 1 };
  try {
    const list = await shipping.rates(o, p);
    res.send(page(`Label for ${o.number}`, `<p><a href="/admin/orders/${o.id}">← ${esc(o.number)}</a></p>
      <h1 class="page">Pick a rate</h1><p class="muted">${p.l}×${p.w}×${p.h} in, ${p.lb} lb${shipping.isTest() ? ' · test mode, no real postage' : ''}</p>
      <form class="form" method="post" action="/admin/orders/${o.id}/label"><table class="tbl">
      ${list.map((r, i) => `<tr><td><label class="check"><input type="radio" name="rate" value="${esc(r.id)}" ${i === 0 ? 'checked' : ''}> ${esc(r.provider)} ${esc(r.service)}</label></td><td>${r.days ? r.days + ' days' : ''}</td><td class="r">${money(r.amount)}</td></tr>`).join('')}
      </table><label class="check"><input type="checkbox" name="notify" checked> Mark shipped and email the customer tracking</label>
      <button class="btn">Buy label</button></form>`));
  } catch (e) {
    res.send(page('Label error', `<p><a href="/admin/orders/${o.id}">← ${esc(o.number)}</a></p><div class="notice err">${esc(e.message)}</div>`));
  }
});

router.post('/orders/:id/label', async (req, res) => {
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(parseInt(req.params.id, 10));
  if (!o) return res.sendStatus(404);
  try {
    await shipping.buy(o, String(req.body.rate || ''));
    if (req.body.notify) {
      db.prepare("UPDATE orders SET status = 'shipped', shipped_at = COALESCE(shipped_at, CURRENT_TIMESTAMP) WHERE id = ?").run(o.id);
      if (o.status !== 'shipped') email.orderShipped(db.prepare('SELECT * FROM orders WHERE id = ?').get(o.id)).catch(e => console.error(e.message));
      if (o.request_id) db.prepare("UPDATE requests SET status = 'done' WHERE id = ?").run(o.request_id);
    }
    res.redirect(`/admin/orders/${o.id}`);
  } catch (e) {
    res.send(page('Label error', `<p><a href="/admin/orders/${o.id}">← ${esc(o.number)}</a></p><div class="notice err">${esc(e.message)}</div>`));
  }
});

router.get('/orders/:id/baseplate/:line.zip', (req, res) => {
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(parseInt(req.params.id, 10));
  const line = o && JSON.parse(o.items)[parseInt(req.params.line, 10)];
  const z = line && line.kind === 'drawer' ? require('./gridfinity').drawerZip(line, o.number) : null;
  if (!z) return res.status(404).send(page('Not found', '<p>No baseplate for that line.</p>'));
  res.set({ 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${o.number}_${z.name}"` }).send(z.data);
});

router.post('/orders/:id', async (req, res) => {
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(parseInt(req.params.id, 10));
  if (!o) return res.sendStatus(404);
  const status = ORDER_STATUS[req.body.status] ? req.body.status : o.status;
  db.prepare(`UPDATE orders SET status = ?, carrier = ?, tracking = ?, admin_notes = ?, shipped_at = CASE WHEN ? = 'shipped' AND shipped_at IS NULL THEN CURRENT_TIMESTAMP ELSE shipped_at END WHERE id = ?`)
    .run(status, req.body.carrier || null, req.body.tracking || null, req.body.admin_notes || null, status, o.id);
  if (status === 'shipped' && o.status !== 'shipped' && req.body.notify) {
    email.orderShipped(db.prepare('SELECT * FROM orders WHERE id = ?').get(o.id)).catch(e => console.error(e.message));
  }
  if (o.request_id && ['shipped', 'complete'].includes(status)) db.prepare("UPDATE requests SET status = 'done' WHERE id = ?").run(o.request_id);
  res.redirect(`/admin/orders/${o.id}`);
});

router.post('/downloads/:token/reset', (req, res) => {
  const d = db.prepare('SELECT * FROM downloads WHERE token = ?').get(req.params.token);
  if (!d) return res.sendStatus(404);
  const days = parseInt(getSetting('download_days'), 10) || 30;
  db.prepare('UPDATE downloads SET count = 0, expires_at = ? WHERE token = ?').run(new Date(Date.now() + days * 864e5).toISOString(), d.token);
  res.redirect(`/admin/orders/${d.order_id}`);
});

// ---------- requests ----------
router.get('/requests', (req, res) => {
  const s = req.query.s || 'open';
  const where = { open: "status IN ('new','reviewing')", quoted: "status IN ('quoted','accepted')", active: "status IN ('paid','in_progress')", all: '1=1' }[s] || 'status = ?';
  const rows = db.prepare(`SELECT * FROM requests WHERE ${where} ORDER BY id DESC LIMIT 300`).all(...(where.includes('?') ? [s] : []));
  const tab = (k, l) => `<a class="${s === k ? 'on' : ''}" href="/admin/requests?s=${k}">${l}</a>`;
  res.send(page('Requests', `<h1 class="page">Custom requests</h1>
  <div class="filters">${tab('open', 'Needs quote')}${tab('quoted', 'Quoted')}${tab('active', 'Paid / in progress')}${tab('done', 'Done')}${tab('declined', 'Declined')}${tab('all', 'All')}</div>${requestsTable(rows)}`));
});

router.get('/requests/:id', (req, res) => {
  const r = db.prepare('SELECT * FROM requests WHERE id = ?').get(parseInt(req.params.id, 10));
  if (!r) return res.status(404).send(page('Not found', '<p>Request not found.</p>'));
  if (r.status === 'new') db.prepare("UPDATE requests SET status = 'reviewing' WHERE id = ?").run(r.id);
  const files = JSON.parse(r.files || '[]');
  const orders = db.prepare('SELECT * FROM orders WHERE request_id = ? ORDER BY id DESC').all(r.id);
  const base = (process.env.BASE_URL || '').replace(/\/$/, '');
  const isImg = f => /\.(jpe?g|png|gif|webp)$/i.test(f.stored);
  res.send(page(`Request ${r.number}`, `
  <p><a href="/admin/requests">← Requests</a></p>
  <h1 class="page">${esc(r.title)} ${statusPill(r.status === 'new' ? 'reviewing' : r.status, REQUEST_STATUS)}</h1>
  <div class="two"><div>
    <dl class="kv"><dt>#</dt><dd>${esc(r.number)}</dd><dt>Type</dt><dd>${esc(REQUEST_TYPES[r.type] || r.type)}</dd>
    <dt>From</dt><dd>${esc(r.name)} · <a href="mailto:${esc(r.email)}">${esc(r.email)}</a> ${esc(r.phone || '')}</dd>
    ${r.vehicle ? `<dt>Vehicle</dt><dd>${esc(r.vehicle)}</dd>` : ''}${r.dimensions ? `<dt>Dimensions</dt><dd>${esc(r.dimensions)}</dd>` : ''}
    <dt>Qty</dt><dd>${r.quantity}</dd><dt>Material</dt><dd>${esc(r.material || "—")}</dd>${r.color ? `<dt>Color</dt><dd>${esc(r.color)}</dd>` : ''}
    ${r.deadline ? `<dt>Need by</dt><dd>${esc(r.deadline)}</dd>` : ''}${r.budget ? `<dt>Budget</dt><dd>${esc(r.budget)}</dd>` : ''}
    <dt>Delivery</dt><dd>${r.delivery === 'pickup' ? 'Local pickup' : 'Ship'}</dd>
    <dt>Received</dt><dd>${dt(r.created_at)}</dd><dt>Details</dt><dd>${nl2br(r.details)}</dd></dl>
    ${files.length ? `<h3>Files</h3><div class="files">${files.map(f => `<a href="/admin/requests/${r.id}/file/${encodeURIComponent(f.stored)}" target="_blank">${isImg(f) ? `<img src="/admin/requests/${r.id}/file/${encodeURIComponent(f.stored)}" alt="">` : '📎'} ${esc(f.name)} <span class="small muted">${(f.size / 1048576).toFixed(1)} MB</span></a>`).join('')}</div>` : ''}
    ${orders.length ? `<h3>Orders</h3>${ordersTable(orders)}` : ''}
  </div><div>
    <h3>Quote</h3>
    <form class="form" method="post" action="/admin/requests/${r.id}/quote">
      <div class="row2"><label>Price ($)<input name="price" type="number" step="0.01" min="0" required value="${r.quote_price != null ? (r.quote_price / 100).toFixed(2) : ''}"></label>
      <label>Shipping ($)<input name="shipping" type="number" step="0.01" min="0" value="${r.quote_shipping != null ? (r.quote_shipping / 100).toFixed(2) : r.delivery === 'pickup' ? '0' : (getSetting('shipping_flat') / 100).toFixed(2)}"></label></div>
      <label>Lead time<input name="lead" value="${esc(r.quote_lead || '')}" placeholder="5–7 business days"></label>
      <label>Message to customer<textarea name="message" rows="5" placeholder="What's included, material choice, assumptions…">${esc(r.quote_message || '')}</textarea></label>
      <button class="btn">${r.quote_price != null ? 'Update quote & re-send' : 'Send quote'}</button></form>
    <p class="small"><a target="_blank" href="${base}/request/${r.id}?k=${r.access_key}">Customer's request page ↗</a></p>
    <form class="form" method="post" action="/admin/requests/${r.id}">
      <label>Status<select name="status">${Object.entries(REQUEST_STATUS).map(([k, v]) => `<option value="${k}" ${k === r.status ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      <label>Notes (private)<textarea name="admin_notes" rows="3">${esc(r.admin_notes || '')}</textarea></label>
      <button class="btn ghost">Save</button></form>
  </div></div>`));
});

router.get('/requests/:id/file/:stored', (req, res) => {
  const r = db.prepare('SELECT files FROM requests WHERE id = ?').get(parseInt(req.params.id, 10));
  const f = r && JSON.parse(r.files).find(x => x.stored === req.params.stored);
  if (!f) return res.sendStatus(404);
  const full = path.join(REQUEST_DIR, path.basename(f.stored));
  if (/\.(jpe?g|png|gif|webp)$/i.test(f.stored)) return res.sendFile(full);
  res.download(full, f.name);
});

router.post('/requests/:id/quote', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const cents = v => Math.round(parseFloat(v || 0) * 100);
  db.prepare(`UPDATE requests SET quote_price = ?, quote_shipping = ?, quote_lead = ?, quote_message = ?, status = 'quoted', quoted_at = CURRENT_TIMESTAMP WHERE id = ?`)
    .run(cents(req.body.price), cents(req.body.shipping), req.body.lead || null, req.body.message || null, id);
  const r = db.prepare('SELECT * FROM requests WHERE id = ?').get(id);
  email.requestQuoted(r).catch(e => console.error(e.message));
  res.redirect(`/admin/requests/${id}`);
});

router.post('/requests/:id', (req, res) => {
  const id = parseInt(req.params.id, 10);
  const status = REQUEST_STATUS[req.body.status] ? req.body.status : 'reviewing';
  db.prepare('UPDATE requests SET status = ?, admin_notes = ? WHERE id = ?').run(status, req.body.admin_notes || null, id);
  res.redirect(`/admin/requests/${id}`);
});

// ---------- products ----------
const productUpload = multer({
  storage: multer.diskStorage({
    destination: (req, f, cb) => cb(null, f.fieldname === 'stl' ? FILE_DIR : UPLOAD_DIR),
    filename: (req, f, cb) => cb(null, `${Date.now()}-${token(6)}${path.extname(f.originalname).toLowerCase().slice(0, 10)}`),
  }),
  limits: { fileSize: 300 * 1024 * 1024 },
  fileFilter: (req, f, cb) => {
    if (f.fieldname === 'stl') return cb(null, /\.(stl|3mf|step|stp|obj|zip)$/i.test(f.originalname));
    cb(null, /\.(jpe?g|png|gif|webp)$/i.test(f.originalname));
  },
}).fields([{ name: 'images', maxCount: 12 }, { name: 'stl', maxCount: 1 }]);

router.get('/products', (req, res) => {
  const rows = db.prepare('SELECT * FROM products ORDER BY active DESC, sort ASC, id DESC').all().map(parseProduct);
  const cats = Object.fromEntries(getCategories().map(c => [c.key, c.label]));
  res.send(page('Products', `<h1 class="page">Products <a class="btn sm" href="/admin/products/new">+ New product</a></h1>
  <table class="tbl"><tr><th></th><th>Product</th><th>Printed</th><th>STL</th><th>Stock</th><th></th></tr>${rows.map(p => `<tr class="${p.active ? '' : 'dim'}">
    <td>${p.images[0] ? `<img class="mini" src="${esc(p.images[0])}" alt="">` : ''}</td>
    <td><a href="/admin/products/${p.id}">${esc(p.title)}</a><br><span class="small muted">${esc(cats[p.category] || p.category)}${p.featured ? ' · ★ featured' : ''}${p.active ? '' : ' · hidden'}</span></td>
    <td>${p.physical_enabled ? (p.pricing_mode === 'sqft' ? `${money(p.sqft_price)}/sq ft` : money(p.physical_price)) : '—'}</td>
    <td>${p.digital_enabled ? money(p.digital_price) + (p.stl_path ? '' : ' <span class="pill s-cancelled">no file</span>') : '—'}</td>
    <td>${p.stock == null ? 'to order' : p.stock}</td><td><a target="_blank" href="/p/${esc(p.slug)}">view ↗</a></td></tr>`).join('')}</table>
  ${rows.length ? '' : '<p class="muted">No products yet.</p>'}`));
});

function productForm(p) {
  const n = !p.id;
  const d = v => (v != null ? (v / 100).toFixed(2) : '');
  return page(n ? 'New product' : p.title, `<p><a href="/admin/products">← Products</a></p><h1 class="page">${n ? 'New product' : esc(p.title)}</h1>
  <form class="form" method="post" enctype="multipart/form-data" action="/admin/products/${n ? 'new' : p.id}">
    <div class="row2"><label>Title<input name="title" required value="${esc(p.title || '')}"></label>
    <label>Category<select name="category">${getCategories().map(c => `<option value="${esc(c.key)}" ${c.key === p.category ? 'selected' : ''}>${esc(c.label)}</option>`).join('')}</select></label></div>
    <div class="row2"><label>Fits (shown on card)<input name="fitment" maxlength="160" value="${esc(p.fitment || '')}" placeholder="'96–'00 RAV4, 3- &amp; 5-door"></label>
    <label>OEM part # (reference)<input name="oem_part" maxlength="60" value="${esc(p.oem_part || '')}" placeholder="e.g. 64719-42010"></label></div>
    <label>Description<textarea name="description" rows="6" placeholder="Fitment, material, install notes, print settings for STL buyers…">${esc(p.description || '')}</textarea></label>
    <fieldset><legend><label class="check"><input type="checkbox" name="physical_enabled" ${p.physical_enabled !== 0 ? 'checked' : ''}> Sell printed / physical</label></legend>
      <div class="row3"><label>Pricing<select name="pricing_mode" id="pm"><option value="fixed" ${p.pricing_mode !== 'sqft' ? 'selected' : ''}>Fixed price</option><option value="sqft" ${p.pricing_mode === 'sqft' ? 'selected' : ''}>Per sq ft (customer enters drawer size)</option></select></label>
      <label>Price ($)<input name="physical_price" type="number" step="0.01" min="0" value="${d(p.physical_price)}"></label>
      <span></span></div>
      <div class="row3"><label>$ per sq ft<input name="sqft_price" type="number" step="0.01" min="0" value="${d(p.sqft_price)}"></label>
      <label>Minimum ($)<input name="min_price" type="number" step="0.01" min="0" value="${d(p.min_price)}"></label><span class="small muted">Used only in per-sq-ft mode.</span></div>
      <div class="row3"><label>Colors (comma-separated)<input name="colors" value="${esc((p.colors || []).join(', '))}" placeholder="Black, Gray, Orange"></label>
      <label>Stock (blank = made to order)<input name="stock" type="number" min="0" value="${p.stock ?? ''}"></label>
      <label>Lead time<input name="lead_time" value="${esc(p.lead_time || '')}" placeholder="3–5 days"></label></div>
    </fieldset>
    <fieldset><legend><label class="check"><input type="checkbox" name="digital_enabled" ${p.digital_enabled ? 'checked' : ''}> Sell STL download</label></legend>
      <div class="row2"><label>STL price ($)<input name="digital_price" type="number" step="0.01" min="0" value="${d(p.digital_price)}"></label>
      <label>File (.stl, .3mf, .step, .zip)${p.stl_name ? ` — current: <code>${esc(p.stl_name)}</code>` : ''}<input type="file" name="stl" accept=".stl,.3mf,.step,.stp,.obj,.zip"></label></div>
      <p class="small muted">Files are stored privately. Buyers get expiring, limited-use download links.</p>
    </fieldset>
    <label>Photos (add more)<input type="file" name="images" multiple accept="image/*"></label>
    ${(p.images || []).length ? `<div class="imgedit">${p.images.map(i => `<label><img src="${esc(i)}" alt=""><span><input type="checkbox" name="remove_images" value="${esc(i)}"> remove</span></label>`).join('')}</div><p class="small muted">First photo is the main image.</p>` : ''}
    <div class="row3"><label class="check"><input type="checkbox" name="active" ${p.active !== 0 ? 'checked' : ''}> Visible in shop</label>
    <label class="check"><input type="checkbox" name="featured" ${p.featured ? 'checked' : ''}> Featured on home</label>
    <label>Sort order<input name="sort" type="number" value="${p.sort || 0}"></label></div>
    <button class="btn">Save product</button>
  </form>
  ${n ? '' : `<form method="post" action="/admin/products/${p.id}/delete" onsubmit="return confirm('Delete this product? Past orders keep their records.')"><button class="linkbtn danger">Delete product</button></form>`}`);
}

router.get('/products/new', (req, res) => res.send(productForm({ category: getCategories()[0]?.key })));
router.get('/products/:id', (req, res) => {
  const p = parseProduct(db.prepare('SELECT * FROM products WHERE id = ?').get(parseInt(req.params.id, 10)));
  if (!p) return res.status(404).send(page('Not found', ''));
  res.send(productForm(p));
});

router.post('/products/:id', productUpload, (req, res) => {
  const b = req.body;
  const isNew = req.params.id === 'new';
  const existing = isNew ? null : parseProduct(db.prepare('SELECT * FROM products WHERE id = ?').get(parseInt(req.params.id, 10)));
  if (!isNew && !existing) return res.sendStatus(404);
  const cents = v => Math.round(parseFloat(v || 0) * 100) || 0;
  const removed = [].concat(b.remove_images || []);
  let images = (existing?.images || []).filter(i => !removed.includes(i));
  removed.forEach(i => fs.unlink(path.join(UPLOAD_DIR, path.basename(i)), () => {}));
  images = images.concat((req.files?.images || []).map(f => '/uploads/' + f.filename));
  let stl_path = existing?.stl_path || null, stl_name = existing?.stl_name || null;
  const stl = req.files?.stl?.[0];
  if (stl) {
    if (stl_path) fs.unlink(path.join(FILE_DIR, path.basename(stl_path)), () => {});
    stl_path = stl.filename; stl_name = stl.originalname.replace(/[^\w.\- ]/g, '_');
  }
  const row = {
    title: String(b.title || 'Untitled').slice(0, 200), category: b.category,
    fitment: String(b.fitment || '').slice(0, 160), oem_part: String(b.oem_part || '').slice(0, 60), description: b.description || '',
    images: JSON.stringify(images), colors: b.colors || '', pricing_mode: b.pricing_mode === 'sqft' ? 'sqft' : 'fixed',
    physical_enabled: b.physical_enabled ? 1 : 0, physical_price: cents(b.physical_price), sqft_price: cents(b.sqft_price), min_price: cents(b.min_price),
    stock: b.stock === '' || b.stock == null ? null : Math.max(0, parseInt(b.stock, 10) || 0), lead_time: b.lead_time || '',
    digital_enabled: b.digital_enabled ? 1 : 0, digital_price: cents(b.digital_price), stl_path, stl_name,
    featured: b.featured ? 1 : 0, active: b.active ? 1 : 0, sort: parseInt(b.sort, 10) || 0,
  };
  let id;
  if (isNew) {
    let slug = slugify(row.title), i = 1;
    while (db.prepare('SELECT 1 FROM products WHERE slug = ?').get(slug)) slug = `${slugify(row.title)}-${++i}`;
    const cols = Object.keys(row);
    id = db.prepare(`INSERT INTO products (slug, ${cols.join(',')}) VALUES (@slug, ${cols.map(c => '@' + c).join(',')})`).run({ slug, ...row }).lastInsertRowid;
  } else {
    id = existing.id;
    db.prepare(`UPDATE products SET ${Object.keys(row).map(c => `${c} = @${c}`).join(', ')} WHERE id = @id`).run({ ...row, id });
  }
  res.redirect(`/admin/products/${id}`);
});

router.post('/products/:id/delete', (req, res) => {
  const p = parseProduct(db.prepare('SELECT * FROM products WHERE id = ?').get(parseInt(req.params.id, 10)));
  if (p) {
    const inUse = db.prepare('SELECT 1 FROM downloads WHERE product_id = ? AND expires_at > ?').get(p.id, new Date().toISOString());
    p.images.forEach(i => fs.unlink(path.join(UPLOAD_DIR, path.basename(i)), () => {}));
    if (p.stl_path && !inUse) fs.unlink(path.join(FILE_DIR, path.basename(p.stl_path)), () => {});
    db.prepare('DELETE FROM products WHERE id = ?').run(p.id);
  }
  res.redirect('/admin/products');
});



// ---------- site photos ----------
const photos = require('./photos');
const photoUpload = multer({
  dest: require('os').tmpdir(),
  limits: { fileSize: 40 * 1024 * 1024 },
  fileFilter: (req, f, cb) => cb(null, /\.(jpe?g|png|webp|heic|heif|tiff?)$/i.test(f.originalname)),
}).single('photo');

router.get('/photos', (req, res) => {
  const done = photos.SLOTS.filter(s => photos.get(s.key)).length;
  res.send(page('Photos', `<h1 class="page">Site photos <small>${done} of ${photos.SLOTS.length} added</small></h1>
  ${req.query.e ? `<div class="notice err">${esc(req.query.e)}</div>` : ''}
  <p class="muted">Upload straight from your phone. Photos are resized for the web and their location data is removed. Until a slot has a photo, the site shows a labeled placeholder. iPhone photos that won't upload: Settings → Camera → Formats → Most Compatible.</p>
  <div class="photo-admin">${photos.SLOTS.map(s => {
    const cur = photos.get(s.key);
    return `<div class="pa-item">
      <div class="pa-thumb" style="aspect-ratio:${s.ratio}">${cur ? `<img src="${cur}-1200.webp" alt="">` : '<span>No photo yet</span>'}</div>
      <b>${esc(s.label)}</b><p class="small muted">${esc(s.hint)}</p>
      <form method="post" enctype="multipart/form-data" action="/admin/photos/${s.key}" class="pa-form">
        <input type="file" name="photo" accept="image/*" required><button class="btn sm">${cur ? 'Replace' : 'Upload'}</button></form>
      ${cur ? `<form method="post" action="/admin/photos/${s.key}/clear"><button class="linkbtn danger">Remove</button></form>` : ''}
    </div>`;
  }).join('')}</div>`));
});

router.post('/photos/:key', (req, res) => photoUpload(req, res, async err => {
  const key = req.params.key;
  if (!photos.byKey[key]) return res.sendStatus(404);
  if (err || !req.file) return res.redirect('/admin/photos?e=' + encodeURIComponent(err ? err.message : 'Pick a JPG, PNG, WEBP or HEIC photo.'));
  try { await photos.save(key, req.file.path); res.redirect('/admin/photos#' + key); }
  catch (e) { console.error(e); res.redirect('/admin/photos?e=' + encodeURIComponent('Could not read that image: ' + e.message)); }
}));

router.post('/photos/:key/clear', (req, res) => {
  if (photos.byKey[req.params.key]) photos.remove(req.params.key);
  res.redirect('/admin/photos');
});

// ---------- settings ----------
const SETTINGS = [
  ['store_name', 'Store name'], ['tagline', 'Tagline (home headline)'], ['announcement', 'Announcement bar (blank = hidden)'],
  ['intro', 'Homepage intro', 'textarea'], ['about', 'About text', 'textarea'], ['contact_email', 'Public contact email (footer)'], ['contact_phone', 'Public phone (text/call)'], ['categories', 'Categories — one per line: key|Label', 'textarea'],
  ['shipping_flat', 'Flat shipping (cents)', 'number'], ['free_shipping_over', 'Free shipping over (cents, 0 = never)', 'number'],
  ['download_days', 'Download link lifetime (days)', 'number'], ['download_max', 'Downloads allowed per purchase', 'number'],
  ['local_pickup', 'Pickup location'],
  ['ship_from_name', 'Label return address: name'], ['ship_from_street', 'Return address: street'], ['ship_from_city', 'Return address: city'],
  ['ship_from_state', 'Return address: state (2 letters)'], ['ship_from_zip', 'Return address: ZIP'], ['ship_from_phone', 'Return address: phone'],
  ['parcel_default', 'Default box for labels: LxWxH inches, weight lb (e.g. 8x4x3, 0.5)'],
  ['scout_price_built', 'Black Swamp Scout: built and flashed price ($)'], ['scout_price_kit', 'Scout: case kit price ($)'], ['scout_price_stl', 'Scout: STL files price ($)'],
  ['scout_colors', 'Scout case colors (comma-separated)'],
  ['scout_etsy_built', 'Scout Etsy link: built and flashed (https://…, blank = built-in link)'], ['scout_etsy_kit', 'Scout Etsy link: case kit'], ['scout_etsy_stl', 'Scout Etsy link: STL files (blank = shows Coming soon)'],
  ['bin_colors', 'Gridfinity rim colors (comma-separated)'],
  ['bin_prices', 'Gridfinity bin sizes and prices, one per line: size|price (e.g. 2x3|11.00)', 'textarea'],
  ['drawer_rate_full', 'Custom drawer, baseplate + bins: $ per sq ft'],
  ['drawer_rate_plate', 'Custom drawer, baseplate only: $ per sq ft'],
  ['drawer_rate_magnets', 'Custom drawer, magnets installed: extra $ per sq ft'],
  ['drawer_min', 'Custom drawer minimum price ($)'],
  ['gf_bed', 'Baseplate max tile size, mm (180 A1 mini, 250 X1/P1/A1, 300 H2)'],
  ['gf_fit', 'Baseplate fit clearance, mm (taken off the drawer size)'],
  ['gf_floor', 'Baseplate floor, mm (0 = open frame, 1 or 2 = solid floor)'],
];
router.get('/settings', (req, res) => res.send(page('Settings', `<h1 class="page">Settings</h1>${req.query.ok ? '<div class="notice">Saved.</div>' : ''}
  <form class="form" method="post" action="/admin/settings">${SETTINGS.map(([k, l, t]) => t === 'textarea'
    ? `<label>${l}<textarea name="${k}" rows="4">${esc(getSetting(k))}</textarea></label>`
    : `<label>${l}<input name="${k}" type="${t || 'text'}" value="${esc(getSetting(k))}"></label>`).join('')}
  <button class="btn">Save settings</button></form>
  <h2>Setup status</h2><ul class="small">
   <li>Stripe: ${process.env.STRIPE_SECRET_KEY ? (process.env.STRIPE_SECRET_KEY.startsWith('sk_live') ? '✅ live' : '🧪 test mode') : '❌ STRIPE_SECRET_KEY missing'}</li>
   <li>Stripe webhook secret: ${process.env.STRIPE_WEBHOOK_SECRET ? '✅' : '❌ STRIPE_WEBHOOK_SECRET missing'}</li>
   <li>Email (Resend): ${process.env.RESEND_API_KEY ? '✅' : '⚠️ RESEND_API_KEY missing — emails only logged'}</li>
   <li>Shippo labels: ${process.env.SHIPPO_API_KEY ? (shipping.isTest() ? '🧪 test mode' : '✅ live') : '⚠️ SHIPPO_API_KEY missing'}</li>
   <li>BASE_URL: ${esc(process.env.BASE_URL || '❌ not set')}</li>
   <li>Data dir: <code>${esc(require('./db').DATA_DIR)}</code></li></ul>`)));

router.post('/settings', (req, res) => {
  for (const [k] of SETTINGS) if (req.body[k] != null) setSetting(k, req.body[k]);
  res.redirect('/admin/settings?ok=1');
});

// ---------- print templates + jobs (Make files, Etsy orders, Telegram) ----------
const T = require('./templates');
const jobs = require('./jobs');
const tplOptions = (cur) => T.catalog().map(t => `<option value="${t.key}"${t.key === cur ? ' selected' : ''}>${esc(t.name)}</option>`).join('');

router.get('/plates', (req, res) => res.redirect('/admin/make?t=plate'));

router.get('/make', (req, res) => {
  const job = req.query.job ? jobs.getJob(parseInt(req.query.job, 10)) : null;
  const key = job?.template || (T.TEMPLATES[req.query.t] ? req.query.t : 'plate');
  const init = job ? { ...job.input, qty: job.qty, ref: job.ref } : {};
  res.send(page('Make print files', `<h1 class="page">Make print files</h1>
  ${job ? `<div class="notice">Editing job #${job.id}${job.source === 'etsy' ? ` (Etsy order #${esc(job.ref)})` : ''}. ${job.raw ? 'Buyer wrote: <i>' + esc(job.raw) + '</i>' : ''}</div>` : '<p class="muted">Pick a design, fill it in, check the preview. Download the files, or add it to the print queue.</p>'}
  <div class="two"><form class="form" id="mf" method="post" action="/admin/make">
    <label>Design<select name="t" id="tsel"${job ? ' disabled' : ''}>${tplOptions(key)}</select></label>
    ${job ? `<input type="hidden" name="t" value="${esc(key)}"><input type="hidden" name="job" value="${job.id}">` : ''}
    <div id="fields"></div>
    <label>Qty<input name="qty" type="number" min="1" max="500" value="${esc(init.qty || 1)}"></label>
    <label>Order ref <span class="muted small">(optional)</span><input name="ref" value="${esc(init.ref || '')}"></label>
    ${job ? '<button class="btn" name="go" value="save">Save + regenerate job</button>' :
      '<button class="btn" name="go" value="download">Download print files</button> <button class="btn ghost" name="go" value="queue">Add to print queue</button>'}
  </form>
  <div><h2>Preview</h2><div id="pv" style="background:#fafafa;border-radius:8px;padding:16px;min-height:160px"></div><p class="small muted" id="pg"></p></div></div>
  <script>
  const CAT=${JSON.stringify(T.catalog())}, STY=${JSON.stringify(T.FONT_STYLES)}, INIT=${JSON.stringify(init)};
  const f=document.getElementById('mf'),sel=document.getElementById('tsel'),box=document.getElementById('fields'),pv=document.getElementById('pv'),pg=document.getElementById('pg');let tm,first=true;
  const e=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
  const opt=(o,cur)=>Object.entries(o).map(([k,l])=>'<option value="'+e(k)+'"'+(k===cur?' selected':'')+'>'+e(Array.isArray(l)?k:l)+'</option>').join('');
  function draw(){const t=CAT.find(c=>c.key===sel.value),v=first?INIT:{};first=false;
    box.innerHTML=t.fields.map(x=>'<label>'+e(x.label)+' <span class="muted small">(up to '+x.max+')</span><input name="'+x.key+'" maxlength="'+x.max+'" value="'+e(v[x.key]??x.def)+'"'+(x.req?' required':'')+'></label>').join('')+
      '<label>'+(t.sizeLabel||'Size')+'<select name="size">'+opt(t.sizes,v.size)+'</select></label>'+
      (t.opts||[]).map(o=>'<label>'+e(o.label)+'<select name="'+o.key+'">'+opt(o.choices,v[o.key])+'</select></label>').join('')+
      (t.style?'<label>Font<select name="style">'+opt(STY,v.style)+'</select></label>':'')+
      '<label>Colors <span class="muted small">(base / raised)</span><select name="colors">'+opt(t.colors,v.colors)+'</select></label>'+
      (t.photo?'<label>Photo<input type="file" id="ph" accept="image/*"></label><input type="hidden" name="photo" value="'+e(v.photo||'')+'">':'');
    const ph=document.getElementById('ph');if(ph)ph.onchange=async()=>{const fd=new FormData();fd.append('photo',ph.files[0]);pv.innerHTML='Uploading...';const r=await fetch('/admin/make/photo',{method:'POST',body:fd});const j=await r.json();if(j.error){pv.textContent=j.error;return;}f.photo.value=j.photo;go();};go();}
  async function go(){const u=new URLSearchParams(new FormData(f));u.set('t',sel.value);const r=await fetch('/admin/make/preview?'+u);const j=await r.json();
    if(j.error){pv.innerHTML='<p class="small">'+e(j.error)+'</p>';pg.textContent='';return;}pv.innerHTML=j.svg;const q=+f.qty.value||1;
    pg.textContent='About '+j.grams.toFixed(1)+' g each'+(q>1?', '+Math.round(j.grams*q)+' g for '+q:'')+(j.stand?' (includes '+j.extraName+')':'')+'.';}
  sel.addEventListener('change',draw);f.addEventListener('input',ev=>{if(ev.target!==sel){clearTimeout(tm);tm=setTimeout(go,250);}});draw();
  </script>`));
});

const photoMem = multer({ storage: multer.memoryStorage(), limits: { fileSize: 40 * 1024 * 1024, files: 1 } });
router.post('/make/photo', photoMem.single('photo'), async (req, res) => {
  try { res.json({ photo: await jobs.savePhoto(req.file.buffer) }); } catch (e) { res.json({ error: e.message }); }
});
router.post('/jobs/:id/photo', photoMem.single('photo'), async (req, res) => {
  try { if (!req.file) throw new Error('No file.'); await jobs.attachPhoto(parseInt(req.params.id, 10), req.file.buffer); res.redirect('/admin/jobs/' + req.params.id); }
  catch (e) { res.status(400).send(page('Photo', `<div class="notice err">${esc(e.message)}</div><p><a href="/admin/jobs/${esc(req.params.id)}">Back</a></p>`)); }
});

router.get('/make/preview', async (req, res) => {
  try { res.json(await T.preview(req.query.t, req.query)); } catch (e) { res.json({ error: e.message }); }
});

router.post('/make', async (req, res) => {
  const key = req.body.t, qty = Math.max(1, Math.min(500, parseInt(req.body.qty, 10) || 1)), ref = String(req.body.ref || '').slice(0, 40);
  try {
    const n = T.normalize(key, req.body);
    const input = { ...n.values, size: n.size, style: n.style, colors: n.colors };
    if (n.t.photo && !input.photo) throw new Error('Upload a photo first.');
    if (req.body.go === 'save' && req.body.job) {
      const id = parseInt(req.body.job, 10);
      db.prepare("UPDATE print_jobs SET input = ?, qty = ?, ref = COALESCE(NULLIF(?, ''), ref), status = 'ready', note = '' WHERE id = ?").run(JSON.stringify(input), qty, ref, id);
      await jobs.renderJob(id);
      return res.redirect('/admin/jobs/' + id);
    }
    if (req.body.go === 'queue') { const id = await jobs.addManualJob(key, input, qty, ref); return res.redirect('/admin/jobs/' + id); }
    const z = await T.makeZip(key, input, { ref, qty });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${z.name}"`);
    res.send(z.data);
  } catch (e) { res.status(400).send(page('Make print files', `<div class="notice err">${esc(e.message)}</div><p><a href="javascript:history.back()">Back</a></p>`)); }
});

// ----- print queue -----
const jobPill = s => statusPill(s, jobs.STATUS);
const jobSummary = j => { const t = T.TEMPLATES[j.template]; return t ? [...t.fields.map(f => j.input[f.key]), ...(t.opts || []).map(o => o.choices[j.input[o.key]])].filter(Boolean).join(' · ') : '(unknown design)'; };

router.get('/jobs', (req, res) => {
  const s = req.query.s || 'open';
  const where = s === 'open' ? "status IN ('ready','review','photo','printed')" : s === 'all' ? '1=1' : 'status = ?';
  const rows = db.prepare(`SELECT * FROM print_jobs WHERE ${where} ORDER BY (status='review') DESC, COALESCE(ship_by,'9999'), id DESC LIMIT 300`).all(...(s === 'open' || s === 'all' ? [] : [s]))
    .map(j => ({ ...j, input: JSON.parse(j.input || '{}') }));
  // batch groups: ready jobs with the same design, size and colors
  const groups = {};
  for (const j of rows.filter(j => j.status === 'ready' && j.template)) {
    const g = `${j.template}|${j.input.size || ''}|${j.input.colors || ''}`;
    (groups[g] ||= { key: g, t: T.TEMPLATES[j.template]?.name, size: j.input.size, colors: j.input.colors, ids: [], pcs: 0 });
    groups[g].ids.push(j.id); groups[g].pcs += j.qty;
  }
  const etsy = !jobs.etsyConfigured() ? '⚠️ Etsy keys not set (ETSY_KEYSTRING, ETSY_SHARED_SECRET)'
    : jobs.etsyConnected() ? `✅ Etsy connected: ${esc(getSetting('etsy_shop_name') || getSetting('etsy_shop_id'))} · last sync ${esc(dt((getSetting('etsy_last_sync') || '').replace('T', ' ').slice(0, 19)) || 'never')}${process.env.ETSY_WEBHOOK_SECRET ? ' · instant webhook on' : ' · checks every 10 min'}`
      + (/listings_r/.test(getSetting('etsy_scopes') || '') && /listings_w/.test(getSetting('etsy_scopes') || '') ? '' : ` · <a href="/admin/etsy/connect">Reconnect to let Trend-to-Print create listing drafts</a>`)
    : `<a class="btn sm" href="/admin/etsy/connect">Connect Etsy shop</a>`;
  const tg = !jobs.tgReady() ? '⚠️ Telegram not set (TELEGRAM_BOT_TOKEN)' : jobs.tgChat() ? '✅ Telegram alerts on' : '⚠️ Telegram: send your bot a message, then press Test';
  res.send(page('Print queue', `<h1 class="page">Print queue</h1>
  ${req.query.msg ? `<div class="notice">${esc(req.query.msg)}</div>` : ''}
  <p class="small">${etsy}<br>${tg}</p>
  <form method="post" action="/admin/jobs/sync" style="display:inline"><button class="btn sm"${jobs.etsyConnected() ? '' : ' disabled'}>Check Etsy now</button></form>
  <form method="post" action="/admin/jobs/test-telegram" style="display:inline"><button class="btn sm ghost"${jobs.tgReady() ? '' : ' disabled'}>Test Telegram</button></form>
  <form method="post" action="/admin/jobs/report" style="display:inline"><button class="btn sm ghost"${jobs.tgReady() && jobs.etsyConnected() ? '' : ' disabled'}>Send shop report</button></form>
  <form method="post" action="/admin/jobs/trends" style="display:inline"><button class="btn sm ghost"${jobs.tgReady() && jobs.etsyConnected() ? '' : ' disabled'}>Send trend radar</button></form>
  <a class="btn sm ghost" href="/admin/make">+ Manual job</a>
  <p class="small">${['open', 'ready', 'review', 'printed', 'shipped', 'all'].map(k => k === s ? `<b>${k}</b>` : `<a href="?s=${k}">${k}</a>`).join(' · ')}</p>
  ${Object.values(groups).length ? `<h2>Batch plates</h2><table class="tbl"><tr><th>Design</th><th>Size / colors</th><th class="r">Pieces</th><th></th></tr>${Object.values(groups).map(g => `<tr><td>${esc(g.t)}</td><td>${esc(g.size)} · ${esc(g.colors)}</td><td class="r">${g.pcs}</td>
    <td class="r"><a class="btn sm" href="/admin/jobs/batch.zip?ids=${g.ids.join(',')}">Download plates</a></td></tr>`).join('')}</table>` : ''}
  <h2>Jobs</h2>${rows.length ? `<table class="tbl"><tr><th>Job</th><th>Design / text</th><th>Status</th><th class="r">Qty</th><th></th></tr>${rows.map(j => `<tr>
    <td><a href="/admin/jobs/${j.id}">#${j.id}</a><br><span class="small muted">${j.source === 'etsy' ? 'Etsy ' + esc(j.ref) : esc(j.ref || 'manual')}${j.ship_by ? '<br>ship by ' + esc(j.ship_by) : ''}</span></td>
    <td>${esc(T.TEMPLATES[j.template]?.name || j.template)}<br><span class="small">${esc(jobSummary(j))}</span>${T.packList(j.template, j.input.size, j.qty) ? `<br><span class="small">📦 ${esc(T.packList(j.template, j.input.size, j.qty))}</span>` : ''}${j.note ? `<br><span class="small" style="color:#9a3412">${esc(j.note)}</span>` : ''}</td>
    <td>${jobPill(j.status)}</td><td class="r">${j.qty}</td>
    <td class="r">${j.status === 'ready' || j.status === 'printed' ? `<a href="/admin/jobs/${j.id}/files.zip">Files</a>` : `<a href="/admin/make?job=${j.id}">Fix</a>`}</td></tr>`).join('')}</table>` : '<p class="muted">Nothing here.</p>'}`));
});

router.get('/jobs/batch.zip', async (req, res) => {
  const ids = String(req.query.ids || '').split(',').map(Number).filter(Boolean).slice(0, 300);
  const list = ids.map(jobs.getJob).filter(j => j && j.template);
  if (!list.length) return res.redirect('/admin/jobs');
  try {
    const b = await T.makeBatch(list.map(j => ({ key: j.template, input: j.input, qty: j.qty, label: `#${j.id}` })), parseInt(getSetting('gf_bed'), 10) || 250);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="batch_${list.length}jobs_${b.pieces}pcs_${b.plates}plates.zip"`);
    res.send(b.data);
  } catch (e) { res.redirect('/admin/jobs?msg=' + encodeURIComponent(e.message)); }
});

router.get('/jobs/:id', (req, res) => {
  const j = jobs.getJob(parseInt(req.params.id, 10));
  if (!j) return res.redirect('/admin/jobs');
  const t = T.TEMPLATES[j.template];
  res.send(page(`Job #${j.id}`, `<p><a href="/admin/jobs">← Print queue</a></p><h1 class="page">Job #${j.id} ${jobPill(j.status)}</h1>
  ${req.query.msg ? `<div class="notice">${esc(req.query.msg)}</div>` : ''}
  <div class="two"><div>
   <table class="tbl"><tr><th>Design</th><td>${esc(t?.name || j.template)}</td></tr>
   ${t ? t.fields.map(f => `<tr><th>${esc(f.label)}</th><td><b>${esc(j.input[f.key] || '—')}</b></td></tr>`).join('') : ''}
   <tr><th>${esc(t?.sizeLabel || 'Size')}</th><td>${esc(t?.sizes[j.input.size] || j.input.size || '')}</td></tr>
   ${t?.style ? `<tr><th>Font</th><td>${esc(T.FONT_STYLES[j.input.style] || '')}</td></tr>` : ''}
   <tr><th>Colors</th><td>${esc(j.input.colors || '')}</td></tr><tr><th>Qty</th><td>${j.qty}</td></tr>
   <tr><th>Source</th><td>${j.source === 'etsy' ? `Etsy order #${esc(j.ref)}${j.buyer ? ' · ' + esc(j.buyer) : ''}` : esc(j.ref || 'manual')}</td></tr>
   ${j.ship_by ? `<tr><th>Ship by</th><td>${esc(j.ship_by)}</td></tr>` : ''}
   ${j.raw ? `<tr><th>Buyer wrote</th><td><i>${esc(j.raw)}</i></td></tr>` : ''}
   ${T.packList(j.template, j.input.size, j.qty) ? `<tr><th>Pack with it</th><td><b>📦 ${esc(T.packList(j.template, j.input.size, j.qty))}</b></td></tr>` : ''}
   ${j.grams ? `<tr><th>Filament</th><td>${(j.grams * j.qty).toFixed(0)} g</td></tr>` : ''}</table>
   ${j.note ? `<div class="notice err">${esc(j.note)}</div>` : ''}
   <p>${fs.existsSync(jobs.zipPath(j.id)) && j.status !== 'review' ? `<a class="btn" href="/admin/jobs/${j.id}/files.zip">Download files</a> ` : ''}<a class="btn ghost" href="/admin/make?job=${j.id}">Edit text</a></p>
   ${t?.photo ? `<form method="post" enctype="multipart/form-data" action="/admin/jobs/${j.id}/photo" class="form"><label>${j.input.photo ? 'Replace photo' : 'Upload the buyer\'s photo'} <input type="file" name="photo" accept="image/*" required></label><button class="btn sm">Upload</button></form>` : ''}
   ${etsyLabelBox(j)}
   ${etsyShipBox(j)}
   <form method="post" action="/admin/jobs/${j.id}/status">${['ready', 'printed', 'shipped', 'cancelled'].filter(s => s !== j.status && !(s === 'shipped' && j.source === 'etsy')).map(s => `<button class="btn sm ghost" name="status" value="${s}">Mark ${esc(jobs.STATUS[s].toLowerCase())}</button>`).join(' ')}</form>
  </div><div id="pv" style="background:#fafafa;border-radius:8px;padding:16px"></div></div>
  <script>fetch('/admin/make/preview?'+new URLSearchParams(Object.assign({t:${JSON.stringify(j.template)}},${JSON.stringify(j.input)}))).then(r=>r.json()).then(x=>{document.getElementById('pv').innerHTML=x.svg||x.error})</script>`));
});

// One button: mark an Etsy job shipped here AND on Etsy (Etsy emails the buyer). For labels bought outside the site.
function etsyShipBox(j) {
  if (j.source !== 'etsy' || j.label_url || j.status === 'cancelled' || (j.status === 'shipped' && j.tracking)) return '';
  return `<form class="form label-box" method="post" action="/admin/jobs/${j.id}/ship">
    <h3>${j.status === 'shipped' ? 'Send tracking to Etsy' : 'Shipped it already?'}</h3>
    <div class="row2"><label>Carrier<select name="carrier">${['USPS', 'UPS', 'FedEx', 'DHL'].map(c => `<option>${c}</option>`).join('')}</select></label>
    <label>Tracking # <span class="small muted">(blank if stamp)</span><input name="tracking" inputmode="numeric" autocomplete="off"></label></div>
    <button class="btn">Mark shipped on Etsy</button></form>`;
}

router.post('/jobs/:id/ship', async (req, res) => {
  const j = jobs.getJob(parseInt(req.params.id, 10));
  if (!j || j.source !== 'etsy') return res.redirect('/admin/jobs');
  const tracking = String(req.body.tracking || '').replace(/\s+/g, '').slice(0, 40), carrier = String(req.body.carrier || 'USPS').slice(0, 20);
  let msg;
  try {
    await jobs.etsyTracking(j.ref, tracking, carrier);
    db.prepare("UPDATE print_jobs SET status = 'shipped', tracking = ?, carrier = ? WHERE source = 'etsy' AND ref = ? AND status != 'cancelled'").run(tracking || null, carrier, j.ref);
    msg = tracking ? `Shipped. Tracking ${tracking} sent to Etsy; Etsy emails the buyer.` : 'Marked shipped on Etsy (no tracking).';
  } catch (e) {
    msg = `Etsy didn't take it (${e.message}).${/403|scope|insufficient/i.test(e.message) ? ' Reconnect Etsy once from the Print queue page.' : ''}`;
  }
  res.redirect(`/admin/jobs/${j.id}?msg=` + encodeURIComponent(msg));
});

function etsyLabelBox(j) {
  if (j.source !== 'etsy') return '';
  if (j.label_url) return `<p><a class="btn" target="_blank" href="${esc(j.label_url)}">Print shipping label</a> <span class="small">${esc(j.carrier || '')} ${esc(j.tracking || '')}</span></p>`;
  if (j.status === 'shipped' || j.status === 'cancelled') return '';
  if (!shipping.enabled()) return '<p class="small muted">Add SHIPPO_API_KEY in Railway to buy labels here.</p>';
  const p = shipping.defaultParcel();
  return `<form class="form label-box" method="get" action="/admin/jobs/${j.id}/rates">
    <h3>Shipping label${shipping.isTest() ? ' <span class="pill">test mode</span>' : ''}</h3>
    <div class="row4"><label>L (in)<input name="l" type="number" step="0.1" min="1" value="${esc(p.l)}"></label><label>W<input name="w" type="number" step="0.1" min="1" value="${esc(p.w)}"></label>
    <label>H<input name="h" type="number" step="0.1" min="0.5" value="${esc(p.h)}"></label><label>Weight (lb)<input name="lb" type="number" step="0.05" min="0.05" value="${esc(p.lb)}"></label></div>
    <button class="btn line">Get rates</button></form>`;
}

router.get('/jobs/:id/rates', async (req, res) => {
  const j = jobs.getJob(parseInt(req.params.id, 10));
  if (!j || j.source !== 'etsy') return res.redirect('/admin/jobs');
  const p = { l: +req.query.l || 10, w: +req.query.w || 8, h: +req.query.h || 4, lb: +req.query.lb || 1 };
  try {
    const to = await jobs.etsyShipTo(j.ref);
    const list = await shipping.ratesTo(to, p, 'etsy-' + j.ref);
    res.send(page(`Label for Etsy #${j.ref}`, `<p><a href="/admin/jobs/${j.id}">← Job #${j.id}</a></p>
      <h1 class="page">Pick a rate</h1><p class="muted">To ${esc(to.name)}, ${esc(to.city)} ${esc(to.state)} ${to.country !== 'US' ? `${esc(to.country)} · customs form included (3D printed plastic decoration, $${(to._goods?.value || 0).toFixed(2)})` : ''} · ${p.l}×${p.w}×${p.h} in, ${p.lb} lb${shipping.isTest() ? ' · test mode, no real postage' : ''}</p>
      <form class="form" method="post" action="/admin/jobs/${j.id}/label"><table class="tbl">
      ${list.map((r, i) => `<tr><td><label class="check"><input type="radio" name="rate" value="${esc(r.id)}" ${i === 0 ? 'checked' : ''}> ${esc(r.provider)} ${esc(r.service)}</label></td><td>${r.days ? r.days + ' days' : ''}</td><td class="r">${money(r.amount)}</td></tr>`).join('')}
      </table><label class="check"><input type="checkbox" name="notify" checked> Mark shipped and send tracking to Etsy (Etsy emails the buyer)</label>
      <button class="btn">Buy label</button></form>`));
  } catch (e) {
    res.send(page('Label error', `<p><a href="/admin/jobs/${j.id}">← Job #${j.id}</a></p><div class="notice err">${esc(e.message)}${/403|scope|insufficient/i.test(e.message) ? '<br>Reconnect Etsy once (Print queue page) so the site can read addresses and post tracking.' : ''}</div>`));
  }
});

router.post('/jobs/:id/label', async (req, res) => {
  const j = jobs.getJob(parseInt(req.params.id, 10));
  if (!j || j.source !== 'etsy') return res.redirect('/admin/jobs');
  if (j.label_url) return res.redirect('/admin/jobs/' + j.id);
  let msg = '';
  try {
    const l = await shipping.buyRate(String(req.body.rate || ''), 'etsy-' + j.ref);
    db.prepare('UPDATE print_jobs SET label_url = ?, tracking = ?, carrier = ? WHERE source = \'etsy\' AND ref = ?').run(l.label, l.tracking, l.carrier, j.ref);
    if (req.body.notify) {
      db.prepare("UPDATE print_jobs SET status = 'shipped' WHERE source = 'etsy' AND ref = ? AND status != 'cancelled'").run(j.ref);
      try { await jobs.etsyTracking(j.ref, l.tracking, l.carrier); msg = 'Label bought. Tracking sent to Etsy.'; }
      catch (e) { msg = `Label bought, but Etsy didn't take the tracking (${e.message}). Paste ${l.tracking} into the Etsy order.`; }
    } else msg = 'Label bought.';
    res.redirect(`/admin/jobs/${j.id}?msg=` + encodeURIComponent(msg));
  } catch (e) {
    res.send(page('Label error', `<p><a href="/admin/jobs/${j.id}">← Job #${j.id}</a></p><div class="notice err">${esc(e.message)}</div>`));
  }
});

router.get('/jobs/:id/files.zip', async (req, res) => {
  const j = jobs.getJob(parseInt(req.params.id, 10));
  if (!j) return res.sendStatus(404);
  if (!fs.existsSync(jobs.zipPath(j.id))) await jobs.renderJob(j.id);
  if (!fs.existsSync(jobs.zipPath(j.id))) return res.redirect('/admin/jobs/' + j.id);
  res.download(jobs.zipPath(j.id), `job${j.id}_${j.template}.zip`);
});

router.post('/jobs/:id/status', (req, res) => {
  const s = req.body.status;
  if (jobs.STATUS[s]) db.prepare(`UPDATE print_jobs SET status = ?, printed_at = CASE WHEN ? = 'printed' THEN CURRENT_TIMESTAMP ELSE printed_at END WHERE id = ?`).run(s, s, parseInt(req.params.id, 10));
  res.redirect('/admin/jobs');
});

router.post('/jobs/sync', async (req, res) => {
  try { const r = await jobs.syncEtsy(); res.redirect('/admin/jobs?msg=' + encodeURIComponent(r.skipped ? 'Etsy not connected.' : `Checked Etsy: ${r.added} new job(s).`)); }
  catch (e) { res.redirect('/admin/jobs?msg=' + encodeURIComponent(e.message)); }
});

router.post('/jobs/report', async (req, res) => {
  try { const r = await jobs.weeklyReport(); res.redirect('/admin/jobs?msg=' + encodeURIComponent(`Report sent: ${r.orders} orders, ${r.views} views.`)); }
  catch (e) { res.redirect('/admin/jobs?msg=' + encodeURIComponent('Report failed: ' + e.message)); }
});
router.post('/jobs/trends', async (req, res) => {
  try { const r = await jobs.trendRadar(); res.redirect('/admin/jobs?msg=' + encodeURIComponent(`Trend radar sent: ${r.ideas} ideas, ${r.checked} searches checked.`)); }
  catch (e) { res.redirect('/admin/jobs?msg=' + encodeURIComponent('Trend radar failed: ' + e.message)); }
});
router.post('/jobs/test-telegram', async (req, res) => {
  try {
    if (!jobs.tgChat()) await jobs.detectChat();
    await jobs.send('✅ Black Swamp Fab Lab print alerts are working. New Etsy orders will show up here with ready-to-print files.');
    res.redirect('/admin/jobs?msg=' + encodeURIComponent('Test message sent to Telegram.'));
  } catch (e) { res.redirect('/admin/jobs?msg=' + encodeURIComponent(e.message)); }
});

router.get('/etsy/connect', (req, res) => {
  if (!jobs.etsyConfigured()) return res.redirect('/admin/jobs?msg=' + encodeURIComponent('Set ETSY_KEYSTRING and ETSY_SHARED_SECRET in Railway first.'));
  if (!process.env.BASE_URL) return res.redirect('/admin/jobs?msg=' + encodeURIComponent('Set BASE_URL in Railway first.'));
  res.redirect(jobs.etsyAuthUrl());
});

module.exports = router;
