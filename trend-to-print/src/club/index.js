// Phase 5b: launch emails to the buyer list kept on the site (double opt-in, one-click unsubscribe).
// When a listing goes live, a draft is written and Eric gets Send / Skip. Nothing is emailed without the tap.
import crypto from 'node:crypto';
import { q, one, logAction } from '../db.js';
import { killSwitchOn } from '../etsy/client.js';
import { publicUrl } from '../opps/index.js';
import { send } from '../notify/telegram.js';

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const secret = () => process.env.DASHBOARD_PASSWORD || process.env.TELEGRAM_BOT_TOKEN || process.env.ETSY_SHARED_SECRET || 'dev';
export const mailSig = (id, a) => crypto.createHmac('sha256', secret()).update(`mail:${id}:${a}`).digest('hex').slice(0, 24);
export const mailUrl = (id, a) => `${publicUrl()}/m/${id}/${a}?s=${mailSig(id, a)}`;
const opsSig = tag => crypto.createHmac('sha256', String(process.env.ETSY_TOKEN_SHARE_KEY || process.env.ETSY_SHARED_SECRET || '').trim()).update(tag).digest('hex');
const site = () => String(process.env.SITE_URL || '').replace(/\/$/, '');

/** Pure (tested): which list segment a product belongs to (null = everyone). */
export function interestFor(text, digital = false) {
  const t = String(text).toLowerCase();
  if (digital) return 'stl';
  if (/rav4|rav 4|xa10/.test(t)) return 'rav4';
  if (/toyota|mr2|tacoma|pickup|4runner|hilux/.test(t)) return 'toyota';
  if (/gridfinity|drawer|organizer|bin\b/.test(t)) return 'gridfinity';
  if (/molle|overland/.test(t)) return 'molle';
  if (/meshtastic|lora|mesh/.test(t)) return 'mesh';
  return null;
}

/** Pure (tested): short launch email from the listing. */
export function launchEmail({ title, description = '', url, price, image }, { digital = false } = {}) {
  const name = String(title).replace(/\s*[|,].*$/, '').trim();
  const blurb = String(description).split(/\n\s*\n/)[0].replace(/\s+/g, ' ').slice(0, 280);
  return {
    subject: `${digital ? 'New STL' : 'New'}: ${name}`.slice(0, 120),
    html: `<h2 style="margin:0 0 8px">${esc(name)}</h2>${image ? `<p><a href="${esc(url)}"><img src="${esc(image)}" alt="" style="max-width:100%;border-radius:8px"></a></p>` : ''}
<p>${esc(blurb)}</p><p><b>$${Number(price || 0).toFixed(2)}</b>${digital ? ' (file download)' : ''}</p>
<p><a href="${esc(url)}" style="background:#24453a;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none">See it</a></p>
<p style="color:#555">You're hearing first because you're on the list. Thanks for supporting a small shop in Toledo.</p>`
  };
}

export async function clubStatus() {
  if (!site()) return null;
  const r = await fetch(`${site()}/ops/club`, { headers: { 'x-ops-token': opsSig('club-v1') }, signal: AbortSignal.timeout(15_000) });
  return r.ok ? r.json() : null;
}

/** After a listing goes live: draft the email and ask (only when there's someone to send to). */
export async function proposeLaunchEmail(listingId, { digital = false } = {}) {
  const st = await clubStatus().catch(() => null);
  if (!st?.active) return null;
  const l = await one(`SELECT id, title, description, url, price, photo_set FROM listings WHERE id=$1`, [listingId]);
  if (!l) return null;
  const image = Array.isArray(l.photo_set) ? l.photo_set[0] : (typeof l.photo_set === 'string' ? (JSON.parse(l.photo_set || '[]')[0]) : null);
  const interest = interestFor(`${l.title} ${l.description || ''}`, digital);
  const audience = interest ? (st.by_interest?.[interest] || 0) : st.active;
  const target = audience > 0 ? interest : null, n = audience > 0 ? audience : st.active;
  const m = launchEmail({ ...l, image }, { digital });
  const d = await one(`INSERT INTO email_drafts(listing_id, kind, subject, html, interest, audience) VALUES ($1,'launch',$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id`, [listingId, m.subject, m.html, target, n]);
  if (!d) return null;
  const warn = st.can_send ? '' : `\n⚠️ Can't send yet: ${st.missing.join(', ')} missing on the site.`;
  await send(`✉️ <b>Email the list?</b> "${esc(m.subject)}"\nTo ${n} subscriber${n === 1 ? '' : 's'}${target ? ` interested in ${target}` : ''}.${warn}`,
    { buttons: [[{ text: `📨 Send to ${n}`, url: mailUrl(d.id, 'send') }, { text: 'Skip', url: mailUrl(d.id, 'skip') }]] });
  return { id: d.id, audience: n };
}

export async function decideEmail(id, action, actor = 'eric') {
  const d = await one(`SELECT * FROM email_drafts WHERE id=$1`, [id]);
  if (!d) throw new Error('not found');
  if (d.status !== 'proposed') return { already: d.status, result: d.result };
  if (action === 'skip') { await q(`UPDATE email_drafts SET status='skipped', decided_at=now() WHERE id=$1`, [id]); return { result: 'Skipped.' }; }
  if (action !== 'send') throw new Error('bad action');
  if (await killSwitchOn()) throw new Error('Kill switch is on: nothing was emailed. Send /resume, then tap Send again.');
  const r = await fetch(`${site()}/ops/broadcast`, { method: 'POST', signal: AbortSignal.timeout(30_000), headers: { 'content-type': 'application/json', 'x-ops-token': opsSig('broadcast-v1') },
    body: JSON.stringify({ subject: d.subject, html: d.html, interest: d.interest || undefined }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `site ${r.status}`);
  const result = `Sending to ${j.queued} subscriber${j.queued === 1 ? '' : 's'}.`;
  await q(`UPDATE email_drafts SET status='sent', result=$2, decided_at=now() WHERE id=$1`, [id, result]);
  await logAction(actor, 'email_sent', { id, queued: j.queued, subject: d.subject });
  return { result };
}
