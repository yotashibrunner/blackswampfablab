const express = require('express');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const { db, UPLOAD_DIR, FILE_DIR, REQUEST_DIR, parseProduct, token, shortCode } = require('./db');
const views = require('./views');
const commerce = require('./commerce');
const email = require('./email');
const email_ = email; // alias for handlers that use a local 'email' variable

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');

// Stripe webhook needs the raw body — register before json parser.
app.post('/webhook/stripe', express.raw({ type: 'application/json' }), async (req, res) => {
  if (!commerce.stripe) return res.sendStatus(400);
  let event;
  try {
    event = commerce.stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], process.env.STRIPE_WEBHOOK_SECRET);
  } catch (e) {
    console.error('webhook signature failed', e.message);
    return res.status(400).send('bad signature');
  }
  try {
    if (['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(event.type)) {
      const s = event.data.object;
      const id = parseInt(s.metadata?.order_id || s.client_reference_id, 10);
      if (id) await commerce.fulfill(id, s);
    }
    res.json({ received: true });
  } catch (e) {
    console.error('webhook handler error', e);
    res.sendStatus(500);
  }
});

// Etsy order.paid webhook (raw body for signature check)
app.post('/webhook/etsy', express.raw({ type: '*/*', limit: '100kb' }), (req, res) => {
  const raw = req.body.toString('utf8');
  if (!jobs.verifyWebhook(req.headers, raw)) return res.sendStatus(401);
  res.sendStatus(200);
  let body; try { body = JSON.parse(raw); } catch { return; }
  jobs.handleWebhook(body).catch(e => console.error('etsy webhook', e.message));
});

const smallJson = express.json({ limit: '200kb' });
app.use((req, res, next) => (req.path === '/ops/digital' ? next() : smallJson(req, res, next))); // /ops/digital takes files (own 45mb parser)
app.use(express.urlencoded({ extended: false, limit: '1mb' }));
app.use('/static', express.static(path.join(__dirname, '..', 'public'), { maxAge: '1h' }));
app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '7d' }));

// ---------- storefront ----------
const activeProducts = (where = '', params = [], limit = 500) =>
  db.prepare(`SELECT * FROM products WHERE active = 1 ${where} ORDER BY sort ASC, id DESC LIMIT ${limit | 0}`).all(...params).map(parseProduct);

app.get('/', (req, res) => {
  // featured first, then newest
  const all = activeProducts('', [], 200).sort((a, b) => b.featured - a.featured);
  res.send(require('./home').home(all));
});

app.get('/shop', (req, res) => {
  const { c, type, q } = req.query;
  let where = '', params = [];
  if (c) { where += ' AND category = ?'; params.push(String(c)); }
  if (type === 'stl') where += ' AND digital_enabled = 1 AND stl_path IS NOT NULL';
  if (q) { where += ' AND (title LIKE ? OR description LIKE ? OR fitment LIKE ? OR oem_part LIKE ?)'; params.push(...Array(4).fill(`%${q}%`)); }
  res.send(views.shop(activeProducts(where, params), { c, type, q }));
});

app.get('/p/:slug', (req, res) => {
  const p = parseProduct(db.prepare('SELECT * FROM products WHERE slug = ? AND active = 1').get(req.params.slug));
  if (!p) return res.status(404).send(views.message('Not found', '<p>That item isn\'t available. <a href="/shop">Back to shop</a></p>'));
  res.send(views.product(p));
});

// ---------- search engines / shopping feeds ----------
const siteBase = () => (process.env.BASE_URL || '').replace(/\/$/, '');
const xesc = s => String(s ?? '').replace(/[<>&'"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
app.get('/robots.txt', (req, res) => res.type('text').send(`User-agent: *\nDisallow: /admin\nDisallow: /cart\nDisallow: /order/\nDisallow: /photo\nDisallow: /relay/\nSitemap: ${siteBase()}/sitemap.xml\n`));
app.get('/sitemap.xml', (req, res) => {
  const b = siteBase(), urls = ['/', '/shop', '/shop?c=mesh', '/gifts', '/gridfinity', '/request', '/fix', ...activeProducts().map(p => `/p/${p.slug}`)];
  res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map(u => `<url><loc>${xesc(b + u)}</loc></url>`).join('')}</urlset>`);
});
// Google Merchant Center product feed (free Shopping listings)
app.get('/feed.xml', (req, res) => {
  const b = siteBase(), abs = i => (i && !i.startsWith('http') ? b + i : i);
  const store = db.prepare("SELECT value FROM settings WHERE key = 'store_name'").get()?.value || 'Black Swamp Fab Lab';
  const items = activeProducts().filter(p => p.physical_enabled && p.physical_price > 0 && p.images.length).map(p => {
    const id = `BS-${String(p.id).padStart(4, '0')}`;
    const desc = ((p.fitment ? `Fits ${p.fitment}. ` : '') + String(p.description || '').replace(/[#*_>`]/g, '')).replace(/\s+/g, ' ').trim().slice(0, 4900);
    return `<item><g:id>${id}</g:id><title>${xesc(p.title)}</title><description>${xesc(desc)}</description><link>${xesc(b + '/p/' + p.slug)}</link>` +
      `<g:image_link>${xesc(abs(p.images[0]))}</g:image_link>${p.images.slice(1, 10).map(i => `<g:additional_image_link>${xesc(abs(i))}</g:additional_image_link>`).join('')}` +
      `<g:availability>${p.stock != null && p.stock <= 0 ? 'out_of_stock' : 'in_stock'}</g:availability><g:price>${(p.physical_price / 100).toFixed(2)} USD</g:price><g:condition>new</g:condition>` +
      `<g:brand>${xesc(store)}</g:brand><g:mpn>${id}</g:mpn><g:identifier_exists>no</g:identifier_exists>` +
      `<g:product_type>${xesc(p.category || '3D printed')}</g:product_type></item>`;
  });
  res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0"><channel><title>${xesc(store)}</title><link>${xesc(b)}</link><description>${xesc(store)}</description>${items.join('')}</channel></rss>`);
});

app.get(['/mesh', '/scout'], (req, res) => res.redirect('/shop?c=mesh'));
app.get('/gifts', (req, res) => res.send(require('./gifts').page(views.layout)));
app.get('/gridfinity', (req, res) => res.send(views.gridfinityPage(require('./gridfinity').config())));
app.get(['/bins', '/gridfinity/bins'], (req, res) => res.redirect('/gridfinity#bins'));
app.get(['/drawer', '/drawers', '/gridfinity/drawer'], (req, res) => res.redirect('/gridfinity#drawer'));

app.get('/cart', (req, res) => res.send(views.cart()));

app.post('/api/cart/quote', (req, res) => {
  const q = commerce.quoteCart(req.body.items);
  res.json(q);
});

app.post('/api/checkout', async (req, res) => {
  try {
    const q = commerce.quoteCart(req.body.items);
    if (q.errors.length) return res.status(400).json({ error: q.errors.join('; ') });
    if (!q.lines.length) return res.status(400).json({ error: 'Cart is empty' });
    if (!commerce.stripe) return res.status(503).json({ error: 'Checkout is not set up yet.' });
    const order = commerce.createOrder(q);
    const url = await commerce.stripeCheckout(order);
    res.json({ url });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

app.get('/order/:number', async (req, res) => {
  let o = db.prepare('SELECT * FROM orders WHERE number = ?').get(req.params.number);
  if (!o || o.access_key !== req.query.k) return res.status(404).send(views.message('Not found', '<p>Order not found.</p>'));
  let flash = '';
  if (req.query.session_id && o.status === 'pending' && commerce.stripe && req.query.session_id === o.stripe_session) {
    try { o = await commerce.fulfill(o.id, await commerce.stripe.checkout.sessions.retrieve(o.stripe_session)); } catch (e) { console.error(e); }
  }
  if (req.query.session_id && o.status !== 'pending') flash = 'Payment received — thank you! <script>try{localStorage.removeItem("rr_cart")}catch(e){}</script>';
  const downloads = db.prepare('SELECT * FROM downloads WHERE order_id = ?').all(o.id);
  res.send(views.orderPage(o, downloads, flash));
});

app.get('/download/:token', (req, res) => {
  const d = db.prepare('SELECT d.*, o.status FROM downloads d JOIN orders o ON o.id = d.order_id WHERE token = ?').get(req.params.token);
  if (!d || d.status === 'cancelled') return res.status(404).send(views.message('Link not valid', '<p>This download link is invalid.</p>'));
  if (new Date(d.expires_at) < new Date()) return res.status(410).send(views.message('Link expired', '<p>This link has expired. Reply to your order email and we\'ll send a new one.</p>'));
  if (d.count >= d.max_count) return res.status(410).send(views.message('Download limit reached', '<p>Download limit reached. Reply to your order email if you need another.</p>'));
  const full = path.join(FILE_DIR, path.basename(d.file_path));
  if (!fs.existsSync(full)) return res.status(404).send(views.message('File missing', '<p>File not found — please reply to your order email and we\'ll resolve it.</p>'));
  db.prepare('UPDATE downloads SET count = count + 1 WHERE token = ?').run(d.token);
  res.download(full, d.file_name);
});

// ---------- custom requests ----------
const reqUpload = multer({
  storage: multer.diskStorage({
    destination: REQUEST_DIR,
    filename: (req, f, cb) => cb(null, `${Date.now()}-${token(6)}${path.extname(f.originalname).toLowerCase().slice(0, 10)}`),
  }),
  limits: { fileSize: 100 * 1024 * 1024, files: 10 },
  fileFilter: (req, f, cb) => cb(null, /\.(jpe?g|png|gif|webp|heic|stl|step|stp|3mf|obj|f3d|pdf|zip)$/i.test(f.originalname)),
});

// simple in-memory rate limit for the request form
const hits = new Map();
const limited = ip => {
  const now = Date.now(), arr = (hits.get(ip) || []).filter(t => now - t < 3600e3);
  arr.push(now); hits.set(ip, arr);
  return arr.length > 8;
};

app.get('/fix', (req, res) => res.send(views.fixForm(req.query)));
app.post('/fix', (req, res, next) => reqUpload.array('photos', 6)(req, res, err => {
  if (err) return res.status(400).send(views.fixForm(req.body || {}, err.code === 'LIMIT_FILE_SIZE' ? 'A photo is over 100 MB.' : err.message));
  next();
}), async (req, res) => {
  const b = req.body, s = (v, n) => String(v || '').trim().slice(0, n);
  const cleanup = () => (req.files || []).forEach(f => fs.unlink(f.path, () => {}));
  if (b.website) { cleanup(); return res.redirect('/'); }
  if (limited(req.ip)) { cleanup(); return res.status(429).send(views.fixForm(b, 'Too many requests. Try again later.')); }
  const email = s(b.email, 200), phone = s(b.phone, 40);
  if (!s(b.name, 100) || (!phone && !/^\S+@\S+\.\S+$/.test(email)) || !(req.files || []).length) {
    cleanup(); return res.status(400).send(views.fixForm(b, 'Add at least one photo, your name, and a phone number or email.'));
  }
  const files = req.files.map(f => ({ name: f.originalname.slice(0, 150), stored: f.filename, size: f.size, mime: f.mimetype }));
  const title = s(b.part, 120) || 'Broken part (photo)';
  const details = [s(b.business, 120) && `Business: ${s(b.business, 120)}`, s(b.details, 2000), '(Sent from the /fix page)'].filter(Boolean).join('\n');
  const info = db.prepare(`INSERT INTO requests (number, access_key, type, name, email, phone, title, details, quantity, delivery, files)
    VALUES (?,?,?,?,?,?,?,?,1,'pickup',?)`).run(shortCode('REQ'), token(18), 'part_request', s(b.name, 100), email, phone, title, details, JSON.stringify(files));
  const r = db.prepare('SELECT * FROM requests WHERE id = ?').get(info.lastInsertRowid);
  if (email) email_.requestReceived(r).catch(e => console.error('email error', e.message));
  else email_.send(process.env.ADMIN_EMAIL, `New part photo ${r.number}: ${title}`, `<p>${views.esc(r.name)} (${views.esc(phone)})</p><p>${views.esc(details)}</p>`).catch(() => {});
  try {
    const first = req.files.find(f => /^image\//.test(f.mimetype));
    const caption = `🔧 <b>Broken part ${r.number}</b>\n${views.esc(title)}\n${views.esc(r.name)}${b.business ? ' · ' + views.esc(s(b.business, 120)) : ''}\n${views.esc(phone || email)}\n${views.esc(s(b.details, 400))}\n${siteBase()}/admin/requests/${r.id}`;
    require('./jobs').tgSend(caption, first ? [{ kind: 'photo', name: first.originalname, data: fs.readFileSync(first.path) }] : []).catch(e => console.error('tg', e.message));
  } catch (e) { console.error('tg', e.message); }
  res.send(views.fixForm({}, '', { name: r.name, phone, number: r.number }));
});

const club = require('./club');
app.use('/club', club.router);
app.use('/ops', club.ops);
app.get('/request', (req, res) => res.send(views.requestForm({ type: req.query.type, title: req.query.title })));

app.post('/request', (req, res, next) => reqUpload.array('files', 10)(req, res, err => {
  if (err) return res.status(400).send(views.requestForm(req.body || {}, err.code === 'LIMIT_FILE_SIZE' ? 'A file is over 100 MB.' : err.message));
  next();
}), async (req, res) => {
  const b = req.body;
  const cleanup = () => (req.files || []).forEach(f => fs.unlink(f.path, () => {}));
  if (b.website) { cleanup(); return res.redirect('/'); } // honeypot
  if (limited(req.ip)) { cleanup(); return res.status(429).send(views.requestForm(b, 'Too many requests — try again later.')); }
  if (!b.name || !b.email || !b.title || !b.details || !/^\S+@\S+\.\S+$/.test(b.email)) {
    cleanup(); return res.status(400).send(views.requestForm(b, 'Name, valid email, title, and details are required.'));
  }
  const type = views.REQUEST_TYPES[b.type] ? b.type : 'custom_print';
  const files = (req.files || []).map(f => ({ name: f.originalname.slice(0, 150), stored: f.filename, size: f.size, mime: f.mimetype }));
  const s = (v, n) => String(v || '').slice(0, n);
  const info = db.prepare(`INSERT INTO requests (number, access_key, type, name, email, phone, title, details, vehicle, dimensions, material, color, quantity, deadline, budget, delivery, files)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(shortCode('REQ'), token(18), type, s(b.name, 100), s(b.email, 200), s(b.phone, 40), s(b.title, 120), s(b.details, 5000),
    s(b.vehicle, 120), s(b.dimensions, 200), s(b.material, 60), s(b.color, 60), Math.max(1, Math.min(10000, parseInt(b.quantity, 10) || 1)), s(b.deadline, 20), s(b.budget, 60),
    b.delivery === 'pickup' ? 'pickup' : 'ship', JSON.stringify(files));
  const r = db.prepare('SELECT * FROM requests WHERE id = ?').get(info.lastInsertRowid);
  email.requestReceived(r).catch(e => console.error('email error', e.message));
  res.redirect(`/request/${r.id}?k=${r.access_key}&new=1`);
});

const loadRequest = (req, res) => {
  const r = db.prepare('SELECT * FROM requests WHERE id = ?').get(parseInt(req.params.id, 10));
  if (!r || r.access_key !== req.query.k) { res.status(404).send(views.message('Not found', '<p>Request not found.</p>')); return null; }
  return r;
};

app.get('/request/:id', (req, res) => {
  const r = loadRequest(req, res); if (!r) return;
  res.send(views.requestStatus(r, req.query.new ? `Request received — you'll get a confirmation email at ${views.esc(r.email)}.` : ''));
});

app.post('/request/:id/pay', async (req, res) => {
  const r = loadRequest(req, res); if (!r) return;
  if (!['quoted', 'accepted'].includes(r.status) || !r.quote_price) return res.redirect(`/request/${r.id}?k=${r.access_key}`);
  if (!commerce.stripe) return res.status(503).send(views.message('Checkout not set up', '<p>Online payment isn\'t configured yet — reply to your quote email and we\'ll send a payment link.</p>'));
  try {
    // collect a shipping address unless it's pickup or a files-only job with no shipping charge
    const physical = r.delivery !== 'pickup' && (!['design', 'scan'].includes(r.type) || r.quote_shipping > 0);
    const line = { product_id: null, title: `Custom job: ${r.title || r.number}`, variant: 'physical', qty: 1, unit: r.quote_price, desc: `${r.number}${r.quote_lead ? ' · lead time ' + r.quote_lead : ''}` };
    const order = commerce.createOrder({ lines: [line], subtotal: r.quote_price, shipping: r.quote_shipping || 0, total: r.quote_price + (r.quote_shipping || 0), hasPhysical: physical, requestId: r.id, emailAddr: r.email, name: r.name });
    db.prepare("UPDATE requests SET status = 'accepted' WHERE id = ?").run(r.id);
    res.redirect(303, await commerce.stripeCheckout(order));
  } catch (e) {
    console.error(e);
    res.status(500).send(views.message('Checkout error', `<p>${views.esc(e.message)}</p>`));
  }
});

app.post('/request/:id/decline', (req, res) => {
  const r = loadRequest(req, res); if (!r) return;
  db.prepare("UPDATE requests SET status = 'declined' WHERE id = ? AND status IN ('quoted','accepted')").run(r.id);
  email.send(process.env.ADMIN_EMAIL, `Quote declined: ${r.number}`, `<p>${views.esc(r.name)} declined the quote for ${views.esc(r.title)}.</p>`).catch(() => {});
  res.redirect(`/request/${r.id}?k=${r.access_key}`);
});

// ---------- admin ----------
app.use('/admin', require('./admin'));

// ---------- buyer photo upload (lithophanes) ----------
const jobs = require('./jobs');
const photoUp = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024, files: 1 } });
const photoPage = (body, err = '') => views.message('Upload your photo', `${err ? `<div class="notice err">${views.esc(err)}</div>` : ''}${body}`);
const photoForm = (b = {}) => `<p>Ordered a photo lithophane? Upload your photo here. Use your Etsy <b>order number</b> (in your Etsy purchase receipt email) and the <b>last name</b> on the order.</p>
  <form class="form narrow" method="post" action="/photo"><label>Etsy order number<input name="order" inputmode="numeric" required value="${views.esc(b.order || '')}"></label>
  <label>Last name<input name="last" required value="${views.esc(b.last || '')}"></label><button class="btn">Find my order</button></form>
  <p class="small muted">Tips: send the original photo (not a screenshot). Faces close up with good light work best. Busy backgrounds and dark photos come out muddy.</p>`;
const photoItems = (b, jobsList, msg = '') => (msg ? `<div class="notice">${views.esc(msg)}</div>` : '') + jobsList.map((j, i) => {
  const t = require('./templates').TEMPLATES[j.template];
  const done = !!j.input.photo, locked = ['printed', 'shipped', 'cancelled'].includes(j.status);
  return `<div class="card" style="margin:1em 0;padding:1em;border:1px solid #ddd;border-radius:8px"><b>Item ${i + 1}: ${views.esc(t.name)}</b><br><span class="small">${views.esc(t.sizes[j.input.size] || '')}${j.input.name ? ' · ' + views.esc(j.input.name) : ''}</span>
  <p>${locked ? '✅ Printed — thank you!' : done ? '✅ Photo received. You can replace it until we print.' : '📷 Waiting for your photo.'}</p>
  ${done ? `<img src="/photo/${j.id}/preview?order=${encodeURIComponent(b.order)}&last=${encodeURIComponent(b.last)}" style="max-width:100%;border-radius:6px" alt="preview">` : ''}
  ${locked ? '' : `<form class="form" method="post" enctype="multipart/form-data" action="/photo/${j.id}"><input type="hidden" name="order" value="${views.esc(b.order)}"><input type="hidden" name="last" value="${views.esc(b.last)}">
  <input type="file" name="photo" accept="image/*" required> <button class="btn">${done ? 'Replace photo' : 'Upload photo'}</button></form>`}</div>`;
}).join('') + '<p class="small muted">The preview shows roughly how it looks lit. We crop to the frame automatically, centered on faces.</p>';

app.get('/photo', (req, res) => res.send(photoPage(photoForm(req.query))));
app.post('/photo', (req, res) => {
  if (limited(req.ip)) return res.status(429).send(photoPage(photoForm(req.body), 'Too many tries — wait a bit.'));
  const list = jobs.photoJobsForOrder(req.body.order, req.body.last);
  if (!list.length) return res.status(404).send(photoPage(photoForm(req.body), "We couldn't find a photo item on that order. Check the number and last name — new orders can take up to 15 minutes to show up."));
  res.send(photoPage(photoItems(req.body, list)));
});
app.post('/photo/:id', (req, res, next) => photoUp.single('photo')(req, res, err => {
  if (err) return res.status(400).send(photoPage(photoForm(req.body || {}), err.code === 'LIMIT_FILE_SIZE' ? 'That photo is over 25 MB.' : err.message));
  next();
}), async (req, res) => {
  const list = jobs.photoJobsForOrder(req.body.order, req.body.last), j = list.find(x => x.id === parseInt(req.params.id, 10));
  if (!j || !req.file) return res.status(404).send(photoPage(photoForm(req.body), 'Order not found.'));
  try { await jobs.attachPhoto(j.id, req.file.buffer); res.send(photoPage(photoItems(req.body, jobs.photoJobsForOrder(req.body.order, req.body.last), 'Got it — thank you! We will print it next.'))); }
  catch (e) { res.status(400).send(photoPage(photoItems(req.body, list), e.message)); }
});
app.get('/photo/:id/preview', async (req, res) => {
  const j = jobs.photoJobsForOrder(req.query.order, req.query.last).find(x => x.id === parseInt(req.params.id, 10));
  if (!j || !j.input.photo) return res.sendStatus(404);
  try { const p = await require('./templates').preview(j.template, j.input); res.type('png').send(await jobs.pngPreview(p.svg)); } catch { res.sendStatus(500); }
});

// image relay for listing tools: RAV4 Retro product photos with CORS (only rav4retro.net/uploads)
app.get('/relay/rr/:file', async (req, res) => {
  const f = String(req.params.file);
  if (!/^[\w.-]+\.(webp|jpe?g|png)$/i.test(f)) return res.sendStatus(400);
  res.set('Access-Control-Allow-Origin', '*');
  const st = stash.get(f);
  if (st && st.t > Date.now() - 3600e3) return res.type(st.type).send(st.buf);
  const local = require('path').join(__dirname, '..', 'public', 'img', 'listing', f); // listing images kept in the repo
  if (require('fs').existsSync(local)) return res.sendFile(local);
  let last = 502;
  for (const host of ['https://www.rav4retro.net', 'https://rav4retro.net']) {
    try {
      const r = await fetch(host + '/uploads/' + f, { headers: { 'User-Agent': 'Mozilla/5.0 (BSFL relay)', Accept: 'image/*' } });
      if (!r.ok) { last = r.status; console.log('relay', host, f, r.status); continue; }
      return res.set('Cache-Control', 'public, max-age=86400').type(r.headers.get('content-type') || 'image/webp').send(Buffer.from(await r.arrayBuffer()));
    } catch (e) { console.log('relay err', host, e.message); }
  }
  res.sendStatus(last);
});
// short-lived stash: a browser tab on rav4retro.net can hand images over (images only, 1h, capped)
const stash = new Map();
app.options('/relay/rr/:file', (req, res) => res.set({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST', 'Access-Control-Allow-Headers': 'Content-Type' }).sendStatus(204));
app.post('/relay/rr/:file', express.raw({ type: ['image/webp', 'image/jpeg', 'image/png'], limit: '4mb' }), (req, res) => {
  res.set('Access-Control-Allow-Origin', '*');
  const f = String(req.params.file);
  if (!/^[\w.-]+\.(webp|jpe?g|png)$/i.test(f) || !Buffer.isBuffer(req.body) || !req.body.length) return res.sendStatus(400);
  for (const [k, v] of stash) if (v.t < Date.now() - 3600e3) stash.delete(k);
  if (stash.size >= 40) return res.sendStatus(429);
  stash.set(f, { buf: req.body, type: req.headers['content-type'], t: Date.now() });
  res.sendStatus(201);
});

app.get('/healthz', (req, res) => res.send('ok'));

// Trend-to-Print (trend-to-print/, its own Railway service) borrows this site's Etsy connection so the
// shop is authorized once and only this process ever refreshes the token. Auth: x-ops-token header =
// HMAC-SHA256(ETSY_SHARED_SECRET, 'etsy-token-v1'). Trend-to-Print already holds that secret (Etsy's x-api-key
// needs it), so no new secret is introduced and OPS_TOKEN (RAV4 Retro's /ops/summary key) is left alone.
// ETSY_TOKEN_SHARE_KEY overrides the key if you ever want a separate one. Never returns the shared secret.
// Trend-to-Print's request clustering: custom request text only. No name, email, phone, files or access keys.
app.get('/ops/requests', (req, res) => {
  const key = process.env.ETSY_TOKEN_SHARE_KEY || process.env.ETSY_SHARED_SECRET;
  if (!key) return res.sendStatus(404);
  const want = require('crypto').createHmac('sha256', key.trim()).update('requests-v1').digest();
  const got = Buffer.from(String(req.get('x-ops-token') || ''), 'hex');
  if (got.length !== want.length || !require('crypto').timingSafeEqual(got, want)) return res.sendStatus(401);
  const days = Math.min(730, Math.max(1, parseInt(req.query.days, 10) || 365));
  res.set('Cache-Control', 'no-store').json({ requests: db.prepare(`SELECT id, type, status, title, details, vehicle, dimensions, material, quantity, quote_price, created_at
    FROM requests WHERE created_at >= datetime('now', ?) ORDER BY id DESC LIMIT 2000`).all(`-${days} days`) });
});

// Trend-to-Print Phase 5b: put an STL download on a product (only after Eric taps Approve on the hub).
// Matches an existing product by slug or title, else creates one (digital only). Auth: HMAC(secret, 'digital-v1').
app.post('/ops/digital', express.json({ limit: '45mb' }), (req, res) => {
  const crypto = require('crypto');
  const key = process.env.ETSY_TOKEN_SHARE_KEY || process.env.ETSY_SHARED_SECRET;
  if (!key) return res.sendStatus(404);
  const want = crypto.createHmac('sha256', key.trim()).update('digital-v1').digest();
  const got = Buffer.from(String(req.get('x-ops-token') || ''), 'hex');
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return res.sendStatus(401);
  const { db, FILE_DIR, UPLOAD_DIR, slugify, token } = require('./db');
  const b = req.body || {};
  const title = String(b.title || '').trim().slice(0, 140), price = Math.round(Number(b.price) * 100);
  const file = b.file_b64 ? Buffer.from(b.file_b64, 'base64') : null;
  if (!title || !(price > 0) || !file?.length) return res.status(400).json({ error: 'title, price and file are required' });
  const ext = (String(b.file_name || '').match(/\.(stl|3mf|zip)$/i) || ['.stl'])[0].toLowerCase();
  const stored = `${token(12)}${ext}`;
  fs.writeFileSync(path.join(FILE_DIR, stored), file);
  const stl_name = String(b.file_name || `${slugify(title)}${ext}`).replace(/[^\w.\- ]/g, '_');
  let p = (b.slug && db.prepare('SELECT * FROM products WHERE slug = ?').get(b.slug)) || db.prepare('SELECT * FROM products WHERE lower(title) = lower(?)').get(title);
  if (p) {
    if (p.stl_path) { const inUse = db.prepare('SELECT 1 FROM downloads WHERE product_id = ? AND expires_at > ?').get(p.id, new Date().toISOString()); if (!inUse) fs.unlink(path.join(FILE_DIR, path.basename(p.stl_path)), () => {}); }
    db.prepare('UPDATE products SET digital_enabled = 1, digital_price = ?, stl_path = ?, stl_name = ? WHERE id = ?').run(price, stored, stl_name, p.id);
  } else {
    const images = (Array.isArray(b.images) ? b.images : []).slice(0, 4).map((im, i) => {
      const name = `${token(10)}.${/png/.test(im.mime || '') ? 'png' : 'jpg'}`;
      fs.writeFileSync(path.join(UPLOAD_DIR, name), Buffer.from(im.b64, 'base64')); return '/uploads/' + name;
    });
    let slug = slugify(title), i = 1;
    while (db.prepare('SELECT 1 FROM products WHERE slug = ?').get(slug)) slug = `${slugify(title)}-${++i}`;
    db.prepare(`INSERT INTO products (slug, title, category, description, images, physical_enabled, physical_price, digital_enabled, digital_price, stl_path, stl_name, active)
                VALUES (?, ?, ?, ?, ?, 0, 0, 1, ?, ?, ?, 1)`).run(slug, title, String(b.category || 'misc'), String(b.description || ''), JSON.stringify(images), price, stored, stl_name);
    p = db.prepare('SELECT * FROM products WHERE slug = ?').get(slug);
  }
  const base = (process.env.SITE_URL || process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
  res.json({ ok: true, product_id: p.id, slug: p.slug, url: `${base}/p/${p.slug}`, created: p.physical_enabled === 0 && p.title === title });
});

app.get('/ops/etsy-token', async (req, res) => {
  const key = process.env.ETSY_TOKEN_SHARE_KEY || process.env.ETSY_SHARED_SECRET;
  if (!key) return res.sendStatus(404);
  const want = require('crypto').createHmac('sha256', key.trim()).update('etsy-token-v1').digest();
  const got = Buffer.from(String(req.get('x-ops-token') || ''), 'hex');
  if (got.length !== want.length || !require('crypto').timingSafeEqual(got, want)) return res.sendStatus(401);
  res.set('Cache-Control', 'no-store');
  if (!jobs.etsyConnected()) return res.status(409).json({ error: 'Etsy is not connected on the site (Admin > Print jobs > Connect Etsy shop).' });
  try {
    const access_token = await jobs.etsyAccessToken();
    const { getSetting } = require('./db');
    res.json({ access_token, expires_at: Number(getSetting('etsy_expires') || 0), shop_id: getSetting('etsy_shop_id'), shop_name: getSetting('etsy_shop_name'),
      scopes: getSetting('etsy_scopes') || 'transactions_r transactions_w shops_r', telegram_chat_id: jobs.tgChat() || null });
  } catch (e) { res.status(502).json({ error: e.message }); }
});
app.use((req, res) => res.status(404).send(views.message('Not found', '<p><a href="/">Back home</a></p>')));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`blackswampfablab listening on :${PORT}`));
require('./jobs').startPolling();
