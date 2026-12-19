// Buyer email list ("the Club"): double opt-in signup, one-click unsubscribe, and broadcasts that
// Trend-to-Print sends only after Eric taps Send. Every email carries the unsubscribe link and the
// business mailing address (CAN-SPAM); broadcasts refuse to go out without that address.
const express = require('express');
const crypto = require('crypto');
const { db, getSetting, token } = require('./db');
const views = require('./views');
const email = require('./email');

const router = express.Router();
const esc = views.esc;
const base = () => (process.env.SITE_URL || process.env.BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
const INTERESTS = [['rav4', 'Gen 1 RAV4 parts'], ['toyota', 'Other Toyota / MR2 / pickup'], ['gridfinity', 'Gridfinity & shop organizing'], ['molle', 'Vehicle MOLLE & overland'], ['mesh', 'Meshtastic / off-grid radio'], ['stl', 'STL files to print yourself']];
const okEmail = e => /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/i.test(e);

function mailingAddress() {
  const a = [getSetting('ship_from_name') || getSetting('store_name'), getSetting('ship_from_street'), [getSetting('ship_from_city'), getSetting('ship_from_state'), getSetting('ship_from_zip')].filter(Boolean).join(' ')].filter(Boolean);
  return a.length >= 3 ? a.join(', ') : null;
}
const footer = s => `<p style="color:#777;font-size:12px;margin-top:28px;border-top:1px solid #eee;padding-top:10px">You're getting this because you joined the ${esc(getSetting('store_name') || 'Black Swamp Fab Lab')} list.
  <a href="${base()}/club/unsubscribe/${s.token}">Unsubscribe</a> (one click).<br>${esc(mailingAddress() || '')}</p>`;

function form(msg = '', vals = {}) {
  return views.layout('Join the list', `<h1 class="page">First dibs on new parts</h1>
  <div class="lede"><p>New parts, restocks and STL files: one short email when something launches. No spam, unsubscribe in one click.</p>
  ${msg ? `<p class="notice">${msg}</p>` : ''}
  <form method="post" action="/club" class="card" style="max-width:520px">
    <label>Email<input type="email" name="email" required maxlength="254" value="${esc(vals.email || '')}"></label>
    <fieldset><legend>What are you into? (optional)</legend>${INTERESTS.map(([k, l]) => `<label class="check"><input type="checkbox" name="i_${k}"${vals.i === k ? ' checked' : ''}> ${esc(l)}</label>`).join('')}</fieldset>
    <input type="hidden" name="src" value="${esc(vals.src || '')}"><div style="position:absolute;left:-9999px"><label>Leave empty<input name="website" tabindex="-1" autocomplete="off"></label></div>
    <button class="btn">Join</button></form></div>`);
}

const hits = new Map();
router.get('/', (req, res) => res.send(form('', { src: String(req.query.src || '').slice(0, 30), i: String(req.query.i || '') })));
router.post('/', async (req, res) => {
  const ip = req.ip || 'x', now = Date.now(), h = (hits.get(ip) || []).filter(t => now - t < 3600e3);
  if (h.length >= 5) return res.status(429).send(form('Too many tries. Try again in an hour.'));
  hits.set(ip, [...h, now]);
  const b = req.body || {}, e = String(b.email || '').trim().toLowerCase();
  if (b.website) return res.send(views.message('Check your email', '<p>Almost done: tap the link we sent to confirm.</p>')); // bot
  if (!okEmail(e)) return res.status(400).send(form('That email doesn\'t look right.', b));
  const interests = INTERESTS.map(([k]) => k).filter(k => b[`i_${k}`]).join(',');
  let s = db.prepare('SELECT * FROM subscribers WHERE email = ?').get(e);
  if (s?.status === 'active') { db.prepare('UPDATE subscribers SET interests = ? WHERE id = ?').run(interests || s.interests, s.id); return res.send(views.message('You\'re already in', '<p>Thanks! You\'re on the list.</p>')); }
  if (!s) { db.prepare('INSERT INTO subscribers (email, interests, token, source) VALUES (?, ?, ?, ?)').run(e, interests, token(24), String(b.src || 'site').slice(0, 30)); s = db.prepare('SELECT * FROM subscribers WHERE email = ?').get(e); }
  else db.prepare(`UPDATE subscribers SET status = 'pending', interests = ? WHERE id = ?`).run(interests, s.id);
  try {
    await email.send(e, 'Confirm: new parts from Black Swamp Fab Lab', `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto"><p>Tap to confirm you want launch emails (about one a month):</p>
      <p><a href="${base()}/club/confirm/${s.token}" style="background:#24453a;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none">Yes, add me</a></p><p style="color:#777;font-size:12px">Didn't sign up? Ignore this and you won't hear from us.</p></div>`);
  } catch (err) { console.error('club confirm email', err.message); }
  res.send(views.message('Check your email', '<p>Almost done: tap the link we sent to confirm.</p>'));
});
router.get('/confirm/:token', (req, res) => {
  const s = db.prepare('SELECT * FROM subscribers WHERE token = ?').get(req.params.token);
  if (!s) return res.status(404).send(views.message('Link not found', '<p>Try signing up again.</p>'));
  db.prepare(`UPDATE subscribers SET status = 'active', confirmed_at = COALESCE(confirmed_at, CURRENT_TIMESTAMP) WHERE id = ?`).run(s.id);
  res.send(views.message('You\'re in', '<p>Thanks! You\'ll hear from us when something new launches.</p><p><a class="btn" href="/shop">Browse the shop</a></p>'));
});
const unsub = (req, res) => {
  const s = db.prepare('SELECT * FROM subscribers WHERE token = ?').get(req.params.token);
  if (s) db.prepare(`UPDATE subscribers SET status = 'unsubscribed', unsubscribed_at = CURRENT_TIMESTAMP WHERE id = ?`).run(s.id);
  if (req.method === 'POST') return res.sendStatus(200); // List-Unsubscribe-Post one-click
  res.send(views.message('Unsubscribed', '<p>You won\'t get any more emails from us.</p>'));
};
router.get('/unsubscribe/:token', unsub);
router.post('/unsubscribe/:token', unsub);

// ---- ops (Trend-to-Print). Auth: HMAC(ETSY_SHARED_SECRET or ETSY_TOKEN_SHARE_KEY, tag)
function opsOk(req, tag) {
  const key = process.env.ETSY_TOKEN_SHARE_KEY || process.env.ETSY_SHARED_SECRET;
  if (!key) return false;
  const want = crypto.createHmac('sha256', key.trim()).update(tag).digest();
  const got = Buffer.from(String(req.get('x-ops-token') || ''), 'hex');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}
const ops = express.Router();
ops.get('/club', (req, res) => {
  if (!opsOk(req, 'club-v1')) return res.sendStatus(401);
  const rows = db.prepare(`SELECT interests FROM subscribers WHERE status = 'active'`).all();
  const by = {}; for (const r of rows) for (const i of String(r.interests || '').split(',').filter(Boolean)) by[i] = (by[i] || 0) + 1;
  res.json({ active: rows.length, pending: db.prepare(`SELECT count(*) n FROM subscribers WHERE status = 'pending'`).get().n, by_interest: by,
    can_send: Boolean(process.env.RESEND_API_KEY) && Boolean(mailingAddress()), missing: [!process.env.RESEND_API_KEY && 'RESEND_API_KEY', !mailingAddress() && 'return address (Admin > Settings)'].filter(Boolean) });
});
ops.post('/broadcast', express.json({ limit: '1mb' }), (req, res) => {
  if (!opsOk(req, 'broadcast-v1')) return res.sendStatus(401);
  const { subject, html, interest, test_to } = req.body || {};
  if (!subject || !html) return res.status(400).json({ error: 'subject and html required' });
  if (!mailingAddress()) return res.status(409).json({ error: 'Set the return address in site Admin > Settings first (required in marketing email).' });
  if (!process.env.RESEND_API_KEY) return res.status(409).json({ error: 'RESEND_API_KEY is not set on the site, so email can\'t be sent.' });
  const list = test_to ? [{ email: String(test_to), token: 'test' }]
    : db.prepare(`SELECT email, token FROM subscribers WHERE status = 'active' ${interest ? `AND (',' || interests || ',') LIKE ?` : ''}`).all(...(interest ? [`%,${interest},%`] : []));
  const b = db.prepare('INSERT INTO broadcasts (subject, interest) VALUES (?, ?)').run(String(subject).slice(0, 200), interest || null).lastInsertRowid;
  res.json({ queued: list.length, broadcast_id: b });
  (async () => {
    let sent = 0, failed = 0;
    for (const s of list) {
      try {
        await email.send(s.email, subject, `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#1d1a16">${html}${footer(s)}</div>`,
          { 'List-Unsubscribe': `<${base()}/club/unsubscribe/${s.token}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' });
        sent++;
      } catch (e) { failed++; console.error('broadcast', e.message); }
      await new Promise(r => setTimeout(r, 600)); // Resend: 2 req/s
    }
    db.prepare('UPDATE broadcasts SET sent = ?, failed = ?, finished_at = CURRENT_TIMESTAMP WHERE id = ?').run(sent, failed, b);
  })();
});

module.exports = { router, ops, INTERESTS, mailingAddress };
