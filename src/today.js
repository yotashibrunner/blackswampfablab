// "Today": one page (and a 7 AM Telegram brief) with everything that needs Eric, across
// Fab Lab orders, Etsy/manual print jobs, RAV4 Retro (via its signed /ops/summary), requests and Books.
const express = require('express');
const crypto = require('crypto');
const { db, getSetting, setSetting } = require('./db');
const { layout, esc, money } = require('./views');

const router = express.Router();
const TZ = 'America/New_York';
const RR_BASE = () => (process.env.RR_BASE || 'https://www.rav4retro.net').replace(/\/$/, '');
const localDate = (d = new Date()) => d.toLocaleDateString('en-CA', { timeZone: TZ }); // YYYY-MM-DD
const localHour = (d = new Date()) => +d.toLocaleString('en-US', { timeZone: TZ, hour: 'numeric', hour12: false }) % 24;
const ts = s => (s ? new Date(String(s).replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? '' : 'Z')) : null);
const daysSince = s => { const t = ts(s); return t ? Math.floor((Date.now() - t) / 864e5) : 0; };
const daysUntil = ymd => (ymd ? Math.ceil((new Date(ymd + 'T23:59:00') - Date.now()) / 864e5) : null);

async function rrSummary() {
  const key = process.env.OPS_TOKEN || process.env.STRIPE_SECRET_KEY;
  if (!key) return { error: 'no shared key' };
  const t = crypto.createHmac('sha256', key).update('ops-summary-v1').digest('hex');
  try {
    const r = await fetch(`${RR_BASE()}/ops/summary?t=${t}`, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) return { error: `RAV4 Retro answered ${r.status}` };
    return await r.json();
  } catch (e) { return { error: e.message }; }
}

async function gather() {
  const ship = [], print = [], answer = [], notes = [];
  // Fab Lab site orders
  for (const o of db.prepare("SELECT * FROM orders WHERE status IN ('paid','printing') AND has_physical = 1 ORDER BY paid_at").all()) {
    const age = daysSince(o.paid_at || o.created_at);
    ship.push({ where: 'Fab Lab site', label: `${o.number} · ${o.name || ''} · ${money(o.total)}`, age, late: age >= 5, status: o.status, href: `/admin/orders/${o.id}` });
  }
  // Etsy + manual print jobs
  let jobs = [];
  try { jobs = db.prepare("SELECT id, source, ref, title, status, qty, ship_by, buyer, created_at, note FROM print_jobs WHERE status IN ('photo','ready','review','printed') ORDER BY COALESCE(ship_by, '9999'), id").all(); } catch {}
  for (const j of jobs) {
    const due = daysUntil(j.ship_by), what = `${j.title || 'Print'}${j.qty > 1 ? ` ×${j.qty}` : ''}`;
    const who = j.source === 'etsy' ? `Etsy ${j.ref}` : 'manual';
    if (j.status === 'printed') ship.push({ where: who, label: what, due, late: due != null && due <= 1, href: '/admin/jobs' });
    else print.push({ where: who, label: what, due, late: due != null && due <= 2, status: j.status, note: j.status === 'photo' ? 'waiting for buyer photo' : j.status === 'review' ? (j.note || 'needs review').slice(0, 80) : '', href: '/admin/jobs' });
  }
  // RAV4 Retro
  const rr = await rrSummary();
  if (rr.error) notes.push(`Couldn't reach RAV4 Retro (${rr.error}).`);
  for (const o of rr.orders || []) {
    const age = daysSince(o.paid_at);
    ship.push({ where: 'RAV4 Retro', label: `${o.number} · ${o.name || ''} · ${money(o.total)}${o.items?.length ? ' · ' + o.items.join(', ') : ''}`, age, late: age >= 5, status: o.status, ext: `${RR_BASE()}/admin/orders/${o.id}` });
  }
  // RAV4 Retro "request a part" is an idea box, not a to-do: shown as ideas, never counted as work
  const ideas = (rr.requests || []).filter(q => ['new', 'reviewing'].includes(q.status)).sort((a, b) => b.id - a.id)
    .map(q => ({ where: 'RAV4 Retro idea', label: `${q.title || 'Part request'} (${q.name || 'someone'})`, age: daysSince(q.created_at), ext: `${RR_BASE()}/admin/requests/${q.id}` }));
  // Fab Lab requests (incl. /fix photos)
  for (const q of db.prepare("SELECT * FROM requests WHERE status IN ('new','reviewing') ORDER BY id").all()) {
    answer.push({ where: /\/fix page/.test(q.details || '') ? 'Broken-part photo' : 'Fab Lab request', label: `${q.number} · ${q.title || ''} · ${q.name || ''}${q.phone ? ' · ' + q.phone : ''}`, age: daysSince(q.created_at), late: daysSince(q.created_at) >= 1, href: `/admin/requests/${q.id}` });
  }
  // Books
  let books = null;
  try {
    const y = localDate().slice(0, 4), r = require('./books').report(y);
    const qs = [[`${y}-01-15`], [`${y}-04-15`], [`${y}-06-15`], [`${y}-09-15`], [`${+y + 1}-01-15`]].map(x => x[0]);
    const next = qs.find(d => d >= localDate());
    books = { uncat: r.uncat, noReceipt: r.noReceipt, nextTax: next, taxDays: daysUntil(next), perQ: Math.max(0, Math.round(r.owed / 4)) };
  } catch (e) { notes.push('Books: ' + e.message); }
  ship.sort((a, b) => (b.late - a.late) || ((b.age || 0) - (a.age || 0)) || ((a.due ?? 99) - (b.due ?? 99)));
  print.sort((a, b) => (a.due ?? 99) - (b.due ?? 99));
  const first = ship.find(s => s.late) || print.find(p => p.late) || answer.find(a => a.late) || ship[0] || print[0] || answer[0] || null;
  const parking = JSON.parse(getSetting('today_parking') || '[]'), focus = JSON.parse(getSetting('today_focus') || '[]');
  return { ship, print, answer, books, parking, focus, first, notes, ideas };
}

const when = it => it.due != null ? (it.due < 0 ? `${-it.due}d overdue` : it.due === 0 ? 'due today' : `due in ${it.due}d`) : it.age != null ? (it.age === 0 ? 'today' : `${it.age}d old`) : '';
const line = it => `<li class="${it.late ? 'late' : ''}"><span class="where">${esc(it.where)}</span> ${it.href ? `<a href="${it.href}">${esc(it.label)}</a>` : it.ext ? `<a href="${esc(it.ext)}" target="_blank" rel="noopener">${esc(it.label)} ↗</a>` : esc(it.label)}
  <span class="when">${esc(when(it))}${it.status && it.status !== 'paid' ? ' · ' + esc(it.status) : ''}${it.note ? ' · ' + esc(it.note) : ''}</span></li>`;
const section = (title, items, empty) => `<section class="td-sec"><h2>${title} <span class="n">${items.length}</span></h2>${items.length ? `<ul>${items.map(line).join('')}</ul>` : `<p class="muted">${empty}</p>`}</section>`;

router.get('/', async (req, res) => {
  const g = await gather();
  const b = g.books;
  res.send(layout('Today', `
  <style>
    .td-first{background:#2E4A3B;color:#F4F1EA;padding:16px 20px;border-radius:4px;margin:0 0 20px}
    .td-first b{display:block;font-size:13px;letter-spacing:.08em;text-transform:uppercase;opacity:.8;margin-bottom:4px}
    .td-first a{color:#F4F1EA}
    .td-sec{margin:0 0 22px}.td-sec h2{border-bottom:2px solid #151816;padding-bottom:4px;margin:0 0 8px;font-size:20px}
    .td-sec .n{font-weight:400;color:#5B605A}.td-sec ul{list-style:none;margin:0;padding:0}
    .td-sec li{padding:8px 0;border-bottom:1px solid #D7D1C4;line-height:1.35}
    .td-sec li.late{border-left:4px solid #B3322A;padding-left:8px}
    .td-sec .where{display:inline-block;font-size:12px;letter-spacing:.04em;text-transform:uppercase;color:#5B605A;min-width:120px}
    .td-sec .when{display:block;font-size:13px;color:#5B605A}
    .td-park form{display:flex;gap:8px;margin-top:8px}.td-park input{flex:1}
    .td-park li{display:flex;justify-content:space-between;gap:8px;align-items:center}
  </style>
  <h1 class="page">Today</h1>
  ${g.first ? `<div class="td-first"><b>Do this first</b>${esc(g.first.where)}: ${g.first.href ? `<a href="${g.first.href}">${esc(g.first.label)}</a>` : g.first.ext ? `<a href="${esc(g.first.ext)}" target="_blank" rel="noopener">${esc(g.first.label)} ↗</a>` : esc(g.first.label)} <span>(${esc(when(g.first))})</span></div>` : `<div class="td-first"><b>All clear</b>Nothing is waiting on you. Go make something.</div>`}
  <section class="td-sec td-park"><h2>Current focus <span class="n">${g.focus.length}</span></h2>
    <p class="muted small">Finish these before anything new.</p>
    ${g.focus.length ? `<ol style="padding-left:20px;margin:0">${g.focus.map((p, i) => `<li style="display:list-item"><span style="display:flex;justify-content:space-between;gap:8px;align-items:center"><span>${esc(p)}</span><form method="post" action="/admin/today/focus/del" style="margin:0"><input type="hidden" name="i" value="${i}"><button class="btn sm ghost">Done</button></form></span></li>`).join('')}</ol>` : '<p class="muted">Nothing set.</p>'}
    <form method="post" action="/admin/today/focus"><input name="text" maxlength="200" placeholder="Add a focus item…" required><button class="btn sm">Add</button></form>
  </section>
  ${section('Ship', g.ship, 'Nothing to ship.')}
  ${section('Print', g.print, 'Print queue is empty.')}
  ${section('Answer', g.answer, 'No requests or part photos waiting.')}
  <section class="td-sec"><h2>Money</h2>${b ? `<ul>
    <li>${b.uncat ? `<a href="/admin/books/sort">${b.uncat} transactions to sort</a>` : 'Books: all sorted'}</li>
    ${b.noReceipt ? `<li><a href="/admin/books/txns?noreceipt=1">${b.noReceipt} purchases over $75 need a receipt</a></li>` : ''}
    <li>Next estimated tax payment: ${new Date(b.nextTax + 'T12:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} (${b.taxDays} days)${b.perQ ? `, about ${money(b.perQ)}` : ''}. <a href="/admin/books/taxes">Taxes →</a></li></ul>` : '<p class="muted">Books unavailable.</p>'}</section>
  <section class="td-sec"><h2>Part ideas from RAV4 owners <span class="n">${g.ideas.length}</span></h2><p class="muted small">What people asked for on rav4retro.net. Not a to-do: pick from here when you choose the next part to build.</p>${g.ideas.length ? `<ul>${g.ideas.map(line).join('')}</ul>` : ''}</section>
  <section class="td-sec td-park"><h2>Parking lot <span class="n">${g.parking.length}</span></h2>
    <p class="muted small">Ideas you're not doing yet. Write them here, not in your head.</p>
    ${g.parking.length ? `<ul>${g.parking.map((p, i) => `<li><span>${esc(p)}</span><form method="post" action="/admin/today/park/del" style="margin:0"><input type="hidden" name="i" value="${i}"><button class="btn sm ghost">Done</button></form></li>`).join('')}</ul>` : ''}
    <form method="post" action="/admin/today/park"><input name="text" maxlength="200" placeholder="New idea…" required><button class="btn sm">Park it</button></form>
  </section>
  ${g.notes.length ? `<p class="muted small">${g.notes.map(esc).join(' ')}</p>` : ''}
  <p class="muted small">eBay orders aren't on this page yet: check eBay's app. A summary of this page goes to Telegram at 7 AM.</p>
  <form method="post" action="/admin/today/brief"><button class="btn sm ghost">Send the brief to Telegram now</button></form>`, { admin: true }));
});

router.post('/park', express.urlencoded({ extended: false }), (req, res) => {
  const p = JSON.parse(getSetting('today_parking') || '[]'), t = String(req.body.text || '').trim().slice(0, 200);
  if (t) { p.push(t); setSetting('today_parking', JSON.stringify(p.slice(-100))); }
  res.redirect('/admin/today');
});
router.post('/park/del', express.urlencoded({ extended: false }), (req, res) => {
  const p = JSON.parse(getSetting('today_parking') || '[]'); p.splice(parseInt(req.body.i, 10), 1);
  setSetting('today_parking', JSON.stringify(p)); res.redirect('/admin/today');
});
router.post('/focus', express.urlencoded({ extended: false }), (req, res) => {
  const p = JSON.parse(getSetting('today_focus') || '[]'), t = String(req.body.text || '').trim().slice(0, 200);
  if (t) { p.push(t); setSetting('today_focus', JSON.stringify(p.slice(-20))); }
  res.redirect('/admin/today');
});
router.post('/focus/del', express.urlencoded({ extended: false }), (req, res) => {
  const p = JSON.parse(getSetting('today_focus') || '[]'); p.splice(parseInt(req.body.i, 10), 1);
  setSetting('today_focus', JSON.stringify(p)); res.redirect('/admin/today');
});
router.post('/brief', async (req, res) => { await sendBrief().catch(e => console.error('brief', e.message)); res.redirect('/admin/today'); });

async function sendBrief() {
  const g = await gather(), base = (process.env.BASE_URL || '').replace(/\/$/, '');
  const top = (arr, n = 4) => arr.slice(0, n).map(it => `• ${esc(it.where)}: ${esc(it.label).slice(0, 70)} (${esc(when(it))})`).join('\n');
  const parts = [`☀️ <b>Today</b>: ship ${g.ship.length} · print ${g.print.length} · answer ${g.answer.length}`];
  if (g.focus.length) parts.push(`\n<b>Focus:</b> ${g.focus.slice(0, 4).map(esc).join(' → ')}`);
  if (g.first) parts.push(`\n<b>Do first:</b> ${esc(g.first.where)}: ${esc(g.first.label).slice(0, 80)} (${esc(when(g.first))})`);
  if (g.ship.length) parts.push(`\n<b>Ship</b>\n${top(g.ship)}`);
  if (g.print.length) parts.push(`\n<b>Print</b>\n${top(g.print)}`);
  if (g.answer.length) parts.push(`\n<b>Answer</b>\n${top(g.answer)}`);
  if (g.books && (g.books.uncat || g.books.taxDays <= 14)) parts.push(`\n<b>Money</b>${g.books.uncat ? `\n• ${g.books.uncat} transactions to sort` : ''}${g.books.taxDays <= 14 ? `\n• Estimated tax due in ${g.books.taxDays} days` : ''}`);
  if (!g.ship.length && !g.print.length && !g.answer.length) parts.push('\nNothing waiting on you. Go make something.');
  const freshIdeas = g.ideas.filter(i => i.age <= 1);
  if (freshIdeas.length) parts.push(`\n💡 New part idea${freshIdeas.length > 1 ? 's' : ''}: ${freshIdeas.map(i => esc(i.label)).join('; ').slice(0, 200)}`);
  if (g.notes.length) parts.push(`\n<i>${esc(g.notes.join(' '))}</i>`);
  parts.push(`\n${base}/admin/today`);
  return require('./jobs').tgSend(parts.join('\n'));
}

// 7 AM Eastern, once a day
if (process.env.NODE_ENV !== 'test') setInterval(() => {
  if (localHour() !== 7 || getSetting('today_brief_last') === localDate()) return;
  setSetting('today_brief_last', localDate());
  sendBrief().catch(e => console.error('brief', e.message));
}, 5 * 60e3);

module.exports = router;
module.exports.gather = gather;
module.exports.sendBrief = sendBrief;
