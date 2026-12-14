// Phase 5b: sell the STL of products that already sell. One card a day; Approve puts the download on the site
// and creates an Etsy *draft* (digital); Publish makes it live. The file comes from the brief (designed here) or
// from the PC, which uploads it on its next run when asked. Nothing goes live without Eric's tap.
import crypto from 'node:crypto';
import { q, one, rows, logAction } from '../db.js';
import { getSettings } from '../settings.js';
import { etsy, shopId, killSwitchOn } from '../etsy/client.js';
import { upsertEtsyListing } from '../etsy/import.js';
import { publicUrl } from '../opps/index.js';
import { send, sendPhoto } from '../notify/telegram.js';

const esc = s => String(s ?? '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const secret = () => process.env.DASHBOARD_PASSWORD || process.env.TELEGRAM_BOT_TOKEN || process.env.ETSY_SHARED_SECRET || 'dev';
export const digSig = (id, a) => crypto.createHmac('sha256', secret()).update(`digital:${id}:${a}`).digest('hex').slice(0, 24);
export const digUrl = (id, a) => `${publicUrl()}/g/${id}/${a}?s=${digSig(id, a)}`;

/** Pure (tested): ~30% of the physical price, $3.99–$12.99, ending .99. */
export function digitalPrice(physical, pct = 0.3) {
  const p = Math.round(Number(physical || 0) * pct);
  return Math.min(12.99, Math.max(3.99, p - 0.01));
}

/** Pure (tested): listing copy from the physical listing + real print data. */
export function digitalCopy({ title, tags = [], description = '' }, sku = {}, shopName = 'Black Swamp Fab Lab') {
  const base = String(title).replace(/\s*[|,-]\s*(free shipping|handmade|3d printed|made to order)\b.*$/i, '').replace(/\s+/g, ' ').trim();
  const t = `${base.slice(0, 140 - 30).replace(/[\s,|-]+$/, '')} STL File, 3D Print File`.slice(0, 140);
  const extra = ['stl file', '3d print file', 'digital download', '3d printing'];
  const keep = tags.map(x => String(x).toLowerCase().trim()).filter(x => x && x.length <= 20 && !/shipping|gift for/.test(x));
  const out = [...new Set([...extra, ...keep])].slice(0, 13);
  const hrs = sku.print_minutes ? `${Math.max(1, Math.round(sku.print_minutes / 6) / 10)} h` : null;
  const lines = [
    `Digital download: the STL file for ${base}. No physical item will be shipped.`,
    '',
    'The same file we print and sell in our shop, tested on our own printers.',
    '',
    'Print settings we use:',
    `• Material: ${sku.material || 'PLA'}${sku.material === 'PETG' ? ' (better heat resistance)' : ''}`,
    '• 0.2 mm layers, 2 walls, 15% infill',
    hrs || sku.grams ? `• About ${[hrs, sku.grams ? `${Math.round(sku.grams)} g of filament` : null].filter(Boolean).join(', ')} per part` : null,
    '• Supports: printed as oriented in the file',
    '',
    'Personal use only. Please don\'t share or resell the file or prints made from it.',
    `Want it printed instead? Order the finished part from ${shopName}.`,
    description ? `\nAbout the part:\n${String(description).split(/\n\s*\n/)[0].slice(0, 600)}` : null
  ].filter(l => l !== null);
  return { title: t, tags: out, description: lines.join('\n') };
}

// ------------------------------------------------------------------ proposals
export async function proposeDigital({ max = 1 } = {}) {
  const s = await getSettings();
  if (s.digital_offers === false) return [];
  const cands = await rows(`
    SELECT p.id product_id, p.name, l.id listing_id, l.title, l.price, b.id brief_id, (b.stl IS NOT NULL) has_brief_stl,
           (SELECT m.id FROM models m WHERE m.sku_ids && ARRAY(SELECT id FROM skus WHERE product_id=p.id) ORDER BY (m.name ILIKE '%.stl') DESC, m.mtime DESC NULLS LAST LIMIT 1) model_id,
           (SELECT COALESCE(sum(o.qty),0) FROM orders o JOIN skus k ON k.id=o.sku_id WHERE k.product_id=p.id AND o.status NOT IN ('cancelled','refunded'))::int sold
    FROM products p JOIN listings l ON l.product_id=p.id AND l.channel='etsy' AND l.status='active'
    LEFT JOIN LATERAL (SELECT id, stl FROM briefs WHERE product_id=p.id ORDER BY id DESC LIMIT 1) b ON true
    WHERE p.status <> 'retired' AND NOT EXISTS (SELECT 1 FROM digital_offers d WHERE d.product_id=p.id AND (d.status <> 'declined' OR d.decided_at > now() - interval '120 days'))
      AND NOT EXISTS (SELECT 1 FROM skus k WHERE k.product_id=p.id AND k.digital)`);
  const ready = cands.filter(c => c.sold >= (s.digital_min_sales ?? 3) && (c.has_brief_stl || c.model_id))
    .sort((a, b) => b.sold - a.sold).slice(0, max);
  const out = [];
  for (const c of ready) {
    const m = c.model_id ? await one(`SELECT name, path FROM models WHERE id=$1`, [c.model_id]) : null;
    const r = await one(`INSERT INTO digital_offers(product_id, source_listing, model_id, brief_id, file_name, price) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING id`,
      [c.product_id, c.listing_id, c.has_brief_stl ? null : c.model_id, c.has_brief_stl ? c.brief_id : null, c.has_brief_stl ? `${slug(c.name)}.stl` : m?.name, digitalPrice(c.price, s.digital_price_pct ?? 0.3)]);
    if (r) out.push({ id: r.id, ...c, file: c.has_brief_stl ? 'designed here (brief STL)' : m?.path || m?.name });
  }
  return out;
}
const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);

export function offerCard(o) {
  return { text: `📦 <b>Sell the STL?</b> ${esc(o.title || o.name)}\nSold ${o.sold} printed. Download price $${digitalPrice(o.price)} (site + Etsy digital).\nFile: <code>${esc(o.file)}</code>\nOnly approve if this is your own design. Approve puts it on your site now and makes an Etsy draft you publish separately.`,
    buttons: [[{ text: '✅ Approve', url: digUrl(o.id, 'approve') }, { text: '✖ No', url: digUrl(o.id, 'decline') }]] };
}

// ------------------------------------------------------------------ file
async function offerFile(o) {
  if (o.brief_id) { const b = await one(`SELECT stl FROM briefs WHERE id=$1`, [o.brief_id]); return b?.stl || null; }
  if (o.model_id) { const m = await one(`SELECT file FROM models WHERE id=$1`, [o.model_id]); return m?.file || null; }
  return null;
}

/** PC side: which files to upload. */
export async function wantedFiles() {
  return rows(`SELECT sha, name FROM models WHERE want_file AND file IS NULL LIMIT 10`);
}

/** PC uploaded a file: store and continue any offer waiting on it. */
export async function receiveFile(sha, buf) {
  const m = await one(`UPDATE models SET file=$2, want_file=false WHERE sha=$1 RETURNING id`, [sha, buf]);
  if (!m) return { stored: false };
  const waiting = await rows(`SELECT id FROM digital_offers WHERE model_id=$1 AND status='waiting_file'`, [m.id]);
  const done = [];
  for (const w of waiting) done.push(await build(w.id).catch(e => ({ id: w.id, error: e.message })));
  return { stored: true, continued: done };
}

// ------------------------------------------------------------------ decide / build / publish
export async function decideOffer(id, action, actor = 'eric') {
  const o = await one(`SELECT * FROM digital_offers WHERE id=$1`, [id]);
  if (!o) throw new Error('not found');
  if (action === 'decline') {
    if (o.status !== 'proposed') return { already: o.status };
    await q(`UPDATE digital_offers SET status='declined', decided_at=now() WHERE id=$1`, [id]);
    await logAction(actor, 'digital_declined', { id });
    return { result: 'Skipped. Not asked again for this product for 120 days.' };
  }
  if (action === 'approve') {
    if (o.status !== 'proposed') return { already: o.status };
    await q(`UPDATE digital_offers SET decided_at=now() WHERE id=$1`, [id]);
    await logAction(actor, 'digital_approved', { id });
    const file = await offerFile(o);
    if (!file) {
      await q(`UPDATE models SET want_file=true WHERE id=$1`, [o.model_id]);
      await q(`UPDATE digital_offers SET status='waiting_file' WHERE id=$1`, [id]);
      return { result: 'Approved. Your PC will send the file on its next run (within 2 hours), then it goes on the site and the Etsy draft is made.' };
    }
    return build(id);
  }
  if (action === 'publish') return publishOffer(id, actor);
  throw new Error('bad action');
}

const siteSig = tag => crypto.createHmac('sha256', String(process.env.ETSY_TOKEN_SHARE_KEY || process.env.ETSY_SHARED_SECRET || '').trim()).update(tag).digest('hex');

async function listingImages(etsyListingId, max = 4) {
  try {
    const r = await etsy('GET', `/application/listings/${etsyListingId}/images`, { auth: false });
    const out = [];
    for (const im of (r.results || []).sort((a, b) => a.rank - b.rank).slice(0, max)) {
      const res = await fetch(im.url_fullxfull || im.url_570xN, { signal: AbortSignal.timeout(30_000) });
      if (res.ok) out.push({ b64: Buffer.from(await res.arrayBuffer()).toString('base64'), mime: res.headers.get('content-type') || 'image/jpeg' });
    }
    return out;
  } catch { return []; }
}

const WHEN_MADE = ['made_to_order', '2020_2026', '2020_2025'];

async function build(id) {
  if (await killSwitchOn()) throw new Error('Kill switch is on: nothing was put on the site or Etsy. Send /resume, then tap Approve again.');
  await q(`UPDATE digital_offers SET status='creating', error=NULL WHERE id=$1`, [id]);
  try {
    const o = await one(`SELECT d.*, l.external_id, l.title, l.tags, l.description, l.taxonomy_id FROM digital_offers d JOIN listings l ON l.id=d.source_listing WHERE d.id=$1`, [id]);
    const sku = await one(`SELECT print_minutes::float, grams::float, material FROM skus WHERE product_id=$1 AND NOT digital AND active ORDER BY (data_source='slicer') DESC, id LIMIT 1`, [o.product_id]) || {};
    const s = await getSettings();
    const copy = digitalCopy({ title: o.title, tags: o.tags || [], description: o.description || '' }, sku, s.shop_name || 'Black Swamp Fab Lab');
    const file = await offerFile(o);
    if (!file) throw new Error('file missing');
    const images = await listingImages(o.external_id);
    // site: live download now (Eric approved)
    let site = null;
    if (process.env.SITE_URL) {
      const r = await fetch(`${process.env.SITE_URL.replace(/\/$/, '')}/ops/digital`, { method: 'POST', signal: AbortSignal.timeout(120_000),
        headers: { 'content-type': 'application/json', 'x-ops-token': siteSig('digital-v1') },
        body: JSON.stringify({ title: o.title.replace(/\s*[|,].*$/, '').slice(0, 120), description: copy.description, price: Number(o.price), file_b64: file.toString('base64'), file_name: o.file_name || 'model.stl', images, category: 'misc' }) });
      site = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`site: ${site.error || r.status}`);
    }
    // Etsy: digital draft
    const sid = await shopId();
    let listing, lastErr;
    for (const when of WHEN_MADE) {
      try {
        listing = await etsy('POST', `/application/shops/${sid}/listings`, { form: { quantity: 999, title: copy.title, description: copy.description, price: Number(o.price), who_made: 'i_did', when_made: when, taxonomy_id: o.taxonomy_id || 1, type: 'download', tags: copy.tags.join(','), is_supply: false } });
        break;
      } catch (e) { lastErr = e; if (!/when_made/i.test(e.message)) throw e; }
    }
    if (!listing) throw lastErr;
    for (const [i, im] of images.entries())
      await etsy('POST', `/application/shops/${sid}/listings/${listing.listing_id}/images`, { multipart: () => { const f = new FormData(); f.append('image', new Blob([Buffer.from(im.b64, 'base64')], { type: im.mime }), `p${i + 1}.jpg`); f.append('rank', String(i + 1)); return f; } });
    await etsy('POST', `/application/shops/${sid}/listings/${listing.listing_id}/files`, { multipart: () => { const f = new FormData(); f.append('file', new Blob([file]), o.file_name || 'model.stl'); f.append('name', o.file_name || 'model.stl'); f.append('rank', '1'); return f; } });
    await q(`UPDATE digital_offers SET status='draft', site_url=$2, etsy_listing_id=$3, copy=$4 WHERE id=$1`, [id, site?.url || null, String(listing.listing_id), JSON.stringify(copy)]);
    await logAction('system', 'digital_draft', { id, site: site?.url, etsy: listing.listing_id });
    const text = `📦 <b>STL ready</b>: ${esc(copy.title)}\n${site?.url ? `Live on your site: ${esc(site.url)}\n` : ''}Etsy digital draft made ($${Number(o.price)}). Publish it? (Etsy charges $0.20)`;
    const buttons = [[{ text: '🚀 Publish on Etsy', url: digUrl(id, 'publish') }]];
    if (images[0]) await sendPhoto(Buffer.from(images[0].b64, 'base64'), text, { buttons }).catch(() => send(text, { buttons }));
    else await send(text, { buttons });
    return { result: `On your site${site?.url ? ` (${site.url})` : ''}; Etsy draft ready to publish.`, site: site?.url, etsy: 'draft' };
  } catch (e) {
    await q(`UPDATE digital_offers SET status='error', error=$2 WHERE id=$1`, [id, String(e.message).slice(0, 500)]);
    throw e;
  }
}

async function publishOffer(id, actor) {
  const o = await one(`SELECT * FROM digital_offers WHERE id=$1`, [id]);
  if (o.status === 'live') return { already: 'live' };
  if (o.status !== 'draft') throw new Error(`not ready (${o.status})`);
  const sid = await shopId();
  await etsy('PATCH', `/application/shops/${sid}/listings/${o.etsy_listing_id}`, { form: { state: 'active' } });
  const L = await etsy('GET', `/application/listings/${o.etsy_listing_id}`, { query: { includes: 'Images,Inventory' } });
  // pre-link so the import attaches the download listing to the same product (no orphan product)
  await q(`INSERT INTO listings(product_id, channel, external_id, title, status) VALUES ($1,'etsy',$2,$3,'active') ON CONFLICT (channel, external_id) DO UPDATE SET product_id=EXCLUDED.product_id`, [o.product_id, String(o.etsy_listing_id), L.title]);
  const lid = await upsertEtsyListing({ ...L, listing_type: 'download' });
  await q(`UPDATE skus SET product_id=$2, digital=true, made_to_order=false WHERE id IN (SELECT sku_id FROM listing_skus WHERE listing_id=$1)`, [lid, o.product_id]);
  await q(`UPDATE digital_offers SET status='live', published_at=now() WHERE id=$1`, [id]);
  await logAction(actor, 'digital_published', { id, etsy: o.etsy_listing_id });
  await import('../club/index.js').then(c => c.proposeLaunchEmail(lid, { digital: true })).catch(e => console.error('launch email', e.message));
  return { result: 'Live on Etsy.', url: L.url };
}

export async function retryOffer(id) {
  const o = await one(`SELECT status FROM digital_offers WHERE id=$1`, [id]);
  if (o?.status !== 'error') throw new Error('only failed offers can be retried');
  return build(id);
}
