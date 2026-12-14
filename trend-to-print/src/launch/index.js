// Phase 4 launch: photographed product -> AI listing copy (PC radar) -> Etsy DRAFT with photos ->
// Eric taps Publish -> live. Then a first-photo A/B test runs automatically; price tests need his OK.
import crypto from 'node:crypto';
import { q, one, rows, tx, logAction } from '../db.js';
import { etsy, shopId, money } from '../etsy/client.js';
import { upsertEtsyListing } from '../etsy/import.js';
import { ipRisk, tokens, norm } from '../signals/text.js';
import { publicUrl } from '../opps/index.js';

const r2 = n => Math.round(n * 100) / 100;
const mode = a => { const c = new Map(); for (const x of a.filter(v => v != null)) c.set(String(x), (c.get(String(x)) || 0) + 1); return [...c.entries()].sort((x, y) => y[1] - x[1])[0]?.[0] ?? null; };

// ------------------------------------------------------------------ copy rules (pure, tested)
const BANNED_TITLE = /\b(best|cheap|free shipping|sale|discount|top quality)\b/gi;

/** Clean model copy into something Etsy accepts and that follows the shop's rules. */
export function validateCopy(c, { keyword = '', fallbackPrice = null, taxonomyIds = [] } = {}) {
  const problems = [];
  let title = String(c.title || '').replace(/\s+/g, ' ').replace(BANNED_TITLE, '').replace(/\s+([,|-])/g, '$1').replace(/^[\s,|-]+|[\s,|-]+$/g, '').trim();
  if (title === title.toUpperCase() && /[A-Z]{4}/.test(title)) title = title.toLowerCase().replace(/\b\w/g, m => m.toUpperCase());
  if (title.length > 140) title = title.slice(0, 140).replace(/[\s,|-]+\S*$/, '');
  if (title.length < 20) problems.push('title too short');
  if (ipRisk(title) === 'high') problems.push('title uses a protected name');
  const seen = new Set();
  let tags = (Array.isArray(c.tags) ? c.tags : String(c.tags || '').split(','))
    .map(t => norm(t).slice(0, 20).trim()).filter(t => t.length >= 2 && !seen.has(t) && seen.add(t) && ipRisk(t) !== 'high');
  for (const w of [norm(keyword).slice(0, 20), ...tokens(keyword)]) { if (tags.length >= 13) break; if (w && !seen.has(w)) { seen.add(w); tags.push(w); } }
  tags = tags.slice(0, 13);
  if (tags.length < 13) problems.push(`only ${tags.length} tags`);
  const materials = [...new Set((Array.isArray(c.materials) ? c.materials : String(c.materials || '').split(',')).map(m => norm(m).slice(0, 45)).filter(Boolean))].slice(0, 13);
  let description = String(c.description || '').replace(/\r/g, '').trim();
  if (description.length < 120) problems.push('description too short');
  if (ipRisk(description) === 'high') problems.push('description uses a protected name');
  let price = Number(c.price);
  if (!(price > 0)) price = Number(fallbackPrice) || 0;
  price = r2(price);
  if (!(price >= 3)) problems.push('no usable price');
  let taxonomy_id = Number(c.taxonomy_id) || null;
  if (taxonomyIds.length && !taxonomyIds.includes(taxonomy_id)) taxonomy_id = taxonomyIds[0];
  return { title, tags, materials: materials.length ? materials : ['pla plastic'], description, price, taxonomy_id,
    content: { video_scripts: (c.video_scripts || []).slice(0, 3), captions: c.captions || {}, pinterest: c.pinterest || null }, problems };
}

// ------------------------------------------------------------------ shop defaults (from Eric's own listings)
let taxCache = null;
async function taxonomyNodes() {
  if (taxCache) return taxCache;
  const r = await etsy('GET', '/application/seller-taxonomy/nodes', { auth: false });
  const flat = [];
  const walk = (nodes, path) => { for (const n of nodes || []) { const p = [...path, n.name]; flat.push({ id: n.id, name: n.name, path: p.join(' > '), leaf: !(n.children || []).length }); walk(n.children, p); } };
  walk(r.results, []);
  taxCache = flat;
  return flat;
}

export async function taxonomyCandidates(text) {
  const used = await rows(`SELECT taxonomy_id, count(*) n FROM listings WHERE channel='etsy' AND taxonomy_id IS NOT NULL GROUP BY 1 ORDER BY 2 DESC LIMIT 8`);
  let nodes = [];
  try { nodes = await taxonomyNodes(); } catch { /* fall back to the shop's own categories */ }
  const t = tokens(text);
  // compound-aware: "cupholder" matches the "Cup Holders" node
  const flat = t.join(''), squash = x => String(x).toLowerCase().replace(/[^a-z0-9]/g, '').replace(/s$/, '');
  const scored = nodes.filter(n => n.leaf).map(n => ({ ...n, s: tokens(n.path).filter(w => t.includes(w) || t.includes(w.replace(/s$/, ''))).length
      + (squash(n.name || n.path.split(' > ').pop()).length > 3 && flat.includes(squash(n.name || n.path.split(' > ').pop())) ? 2 : 0) }))
    .filter(n => n.s > 0).sort((a, b) => b.s - a.s || a.path.length - b.path.length).slice(0, 10);
  const byId = new Map(nodes.map(n => [Number(n.id), n.path]));
  const out = [...used.map(u => ({ id: Number(u.taxonomy_id), path: byId.get(Number(u.taxonomy_id)) || 'used by your existing listings' })), ...scored.map(n => ({ id: Number(n.id), path: n.path }))];
  const seen = new Set();
  return out.filter(x => !seen.has(x.id) && seen.add(x.id));
}

export async function shopDefaults() {
  const sid = await shopId();
  const best = await rows(`SELECT l.shipping_profile_id, l.return_policy_id, l.readiness_state_id FROM listings l
                           LEFT JOIN orders o ON o.listing_id=l.id WHERE l.channel='etsy' AND l.status='active'
                           GROUP BY l.id ORDER BY count(o.id) DESC, l.views DESC LIMIT 25`);
  let shipping_profile_id = mode(best.map(b => b.shipping_profile_id));
  let return_policy_id = mode(best.map(b => b.return_policy_id));
  let readiness_state_id = mode(best.map(b => b.readiness_state_id));
  if (!shipping_profile_id) shipping_profile_id = (await etsy('GET', `/application/shops/${sid}/shipping-profiles`)).results?.[0]?.shipping_profile_id ?? null;
  if (!return_policy_id) { try { return_policy_id = (await etsy('GET', `/application/shops/${sid}/policies/return`)).results?.[0]?.return_policy_id ?? null; } catch { /* optional until publish */ } }
  if (!readiness_state_id) {
    const defs = (await etsy('GET', `/application/shops/${sid}/readiness-state-definitions`)).results || [];
    readiness_state_id = (defs.find(d => d.readiness_state === 'made_to_order') || defs[0])?.readiness_state_id ?? null;
  }
  return { shop_id: sid, shipping_profile_id: shipping_profile_id && Number(shipping_profile_id), return_policy_id: return_policy_id && Number(return_policy_id), readiness_state_id: readiness_state_id && Number(readiness_state_id) };
}

// ------------------------------------------------------------------ pipeline
/** Photographed briefs with photos get a listing draft row (waiting for copy). */
export async function ensureDrafts() {
  const r = await q(`INSERT INTO listing_drafts(brief_id, price)
    SELECT b.id, NULLIF(b.spec->>'price_usd','')::numeric FROM briefs b
    WHERE b.stage='photographed' AND EXISTS (SELECT 1 FROM brief_photos p WHERE p.brief_id=b.id)
      AND NOT EXISTS (SELECT 1 FROM listing_drafts d WHERE d.brief_id=b.id)`);
  return r.rowCount;
}

const COPY_SYSTEM = `You write Etsy listings for Black Swamp Fab Lab (Toledo, Ohio; original 3D-printed products; ships fast).
Write for a buyer searching Etsy, not for a robot: plain, specific, honest.
- title: up to 140 characters. Lead with the exact phrase a buyer types, then fit/size/material/use. No ALL CAPS, no "best/cheap/sale", no emoji, at most two separators.
- tags: exactly 13, each 20 characters or fewer, lowercase, multi-word buyer phrases, no repeats of the title's first words more than twice, no brand or character names (fitment like "rav4" is fine).
- description: first 2 lines restate the problem it solves in the buyer's words (use the complaints given). Then short sections: What it fits / Features / Material & print / Size / Care / Shipping. Bulleted with "•". Mention it is designed and printed in Toledo, Ohio. Never claim it is injection molded, OEM, or made by the brand it fits.
- materials: 2-4 items.
- price: USD, use the target unless the evidence says otherwise.
- taxonomy_id: pick from the candidates given.
- video_scripts: 2 scripts for 15-second vertical videos: hook (first 2 seconds), 3 shots, on-screen text, call to action.
- captions: {"tiktok": "...", "instagram": "...", "facebook": "..."} with 3-6 relevant hashtags each.
- pinterest: {"title": "<=100 chars", "description": "<=300 chars"}.
Reply ONLY with JSON: {"title":"","tags":[],"description":"","materials":[],"price":0,"taxonomy_id":0,"video_scripts":[{"hook":"","shots":[],"text":"","cta":""}],"captions":{},"pinterest":{}}`;

export async function copyContext(d) {
  const b = await one(`SELECT b.*, o.keyword, o.idea, o.features FROM briefs b JOIN opportunities o ON o.id=b.opportunity_id WHERE b.id=$1`, [d.brief_id]);
  const pains = (await rows(`SELECT quote FROM pain_points WHERE opportunity_id=$1 ORDER BY frequency DESC LIMIT 5`, [b.opportunity_id])).map(p => p.quote);
  const ownTop = await rows(`SELECT title, tags FROM listings WHERE channel='etsy' AND status='active' ORDER BY views DESC LIMIT 3`);
  const cands = await taxonomyCandidates(`${b.keyword} ${b.spec?.product_name || ''} ${b.spec?.interfaces_with || ''}`);
  const user = JSON.stringify({
    keyword: b.keyword, product: b.spec, target_price: d.price ?? b.spec?.price_usd ?? b.price_target,
    buyer_complaints: pains, competitor_titles: (b.features?.etsy?.top || []).map(t => t.title).slice(0, 5),
    our_best_listings_for_style: ownTop, taxonomy_candidates: cands.slice(0, 15)
  }, null, 1);
  return { brief: b, prompt: { system: COPY_SYSTEM, user }, taxonomyIds: cands.map(c => c.id) };
}

export async function pendingCopy(limit = 3) {
  await ensureDrafts();
  const list = await rows(`SELECT * FROM listing_drafts WHERE (state='needs_copy' OR (state='writing' AND updated_at < now() - interval '3 hours')) AND attempts < 3 ORDER BY id LIMIT $1`, [limit]);
  const out = [];
  for (const d of list) {
    await q(`UPDATE listing_drafts SET state='writing', attempts=attempts+1, updated_at=now() WHERE id=$1`, [d.id]);
    const ctx = await copyContext(d);
    out.push({ id: d.id, brief_id: d.brief_id, keyword: ctx.brief.keyword, prompt: ctx.prompt });
  }
  return out;
}

/** Store the copy, then build the Etsy draft right away. */
export async function acceptCopy(id, copy, writer) {
  const d = await one('SELECT * FROM listing_drafts WHERE id=$1', [id]);
  if (!d) throw new Error('draft not found');
  const ctx = await copyContext(d);
  const v = validateCopy(copy, { keyword: ctx.brief.keyword, fallbackPrice: d.price ?? ctx.brief.spec?.price_usd, taxonomyIds: ctx.taxonomyIds });
  const fatal = v.problems.filter(p => /protected|no usable price|title too short/.test(p));
  await q(`UPDATE listing_drafts SET title=$2, description=$3, tags=$4, materials=$5, price=$6, taxonomy_id=$7, content=$8, writer=$9,
             state=$10, error=$11, updated_at=now() WHERE id=$1`,
    [id, v.title, v.description, v.tags, v.materials, v.price, v.taxonomy_id, JSON.stringify(v.content), writer,
     fatal.length ? 'needs_copy' : 'copy_ready', v.problems.join('; ') || null]);
  return { problems: v.problems, ready: !fatal.length };
}

const secret = () => process.env.DASHBOARD_PASSWORD || process.env.TELEGRAM_BOT_TOKEN || process.env.ETSY_SHARED_SECRET || 'dev';
export const launchSig = (id, a) => crypto.createHmac('sha256', secret()).update(`launch:${id}:${a}`).digest('hex').slice(0, 24);
export const launchUrl = (id, a) => `${publicUrl()}/l/${id}/${a}?s=${launchSig(id, a)}`;

/** Create the Etsy draft listing and upload the photos. Never publishes. */
export async function createEtsyDraft(id) {
  const d = await one('SELECT * FROM listing_drafts WHERE id=$1', [id]);
  if (!['copy_ready', 'error'].includes(d.state) || !d.title) throw new Error(`draft #${id} is not ready (${d.state})`);
  await q(`UPDATE listing_drafts SET state='drafting', updated_at=now() WHERE id=$1`, [id]);
  try {
    const def = await shopDefaults();
    if (!def.shipping_profile_id) throw new Error('no shipping profile in the Etsy shop');
    if (!def.readiness_state_id) throw new Error('no processing profile in the Etsy shop (Shop Manager > Settings > Processing)');
    const form = {
      quantity: String(d.quantity || 10), title: d.title, description: d.description, price: String(d.price),
      who_made: 'i_did', when_made: 'made_to_order', taxonomy_id: String(d.taxonomy_id), type: 'physical',
      shipping_profile_id: String(def.shipping_profile_id), readiness_state_id: String(def.readiness_state_id),
      tags: d.tags.join(','), materials: d.materials.join(','), should_auto_renew: 'true', is_supply: 'false'
    };
    if (def.return_policy_id) form.return_policy_id = String(def.return_policy_id);
    const listing = d.etsy_listing_id ? { listing_id: d.etsy_listing_id } : await etsy('POST', `/application/shops/${def.shop_id}/listings`, { form });
    const lid = String(listing.listing_id);
    await q(`UPDATE listing_drafts SET etsy_listing_id=$2, shipping_profile_id=$3, return_policy_id=$4, readiness_state_id=$5 WHERE id=$1`,
      [id, lid, def.shipping_profile_id, def.return_policy_id, def.readiness_state_id]);
    const photos = await rows(`SELECT id, data, mime, rank, etsy_image_id FROM brief_photos WHERE brief_id=$1 ORDER BY rank, id LIMIT 10`, [d.brief_id]);
    let rank = 1;
    for (const p of photos) {
      if (!p.etsy_image_id) {
        const img = await etsy('POST', `/application/shops/${def.shop_id}/listings/${lid}/images`, { multipart: () => {
          const fd = new FormData();
          fd.append('image', new Blob([p.data], { type: p.mime }), `photo-${rank}.${p.mime.includes('png') ? 'png' : 'jpg'}`);
          fd.append('rank', String(rank));
          return fd;
        } });
        await q('UPDATE brief_photos SET etsy_image_id=$2 WHERE id=$1', [p.id, img.listing_image_id]);
      }
      rank++;
    }
    await q(`UPDATE listing_drafts SET state='draft', error=NULL, updated_at=now() WHERE id=$1`, [id]);
    await logAction('lister', 'etsy_draft_created', { draft: id, listing: lid, photos: photos.length });
    return { listing_id: lid, photos: photos.length };
  } catch (e) {
    await q(`UPDATE listing_drafts SET state='error', error=$2, updated_at=now() WHERE id=$1`, [id, e.message.slice(0, 500)]);
    throw e;
  }
}

/** Eric's Publish tap: make it live (Etsy charges the $0.20 listing fee here), link it into the profit engine. */
export async function publish(id) {
  const d = await one('SELECT * FROM listing_drafts WHERE id=$1', [id]);
  if (!d?.etsy_listing_id || !['draft', 'error'].includes(d.state)) throw new Error(`draft #${id} is not an Etsy draft (${d?.state})`);
  const sid = await shopId();
  await q(`UPDATE listing_drafts SET state='publishing' WHERE id=$1`, [id]);
  try {
    await etsy('PATCH', `/application/shops/${sid}/listings/${d.etsy_listing_id}`, { form: { state: 'active', ...(d.return_policy_id ? { return_policy_id: String(d.return_policy_id) } : {}) } });
  } catch (e) {
    await q(`UPDATE listing_drafts SET state='error', error=$2 WHERE id=$1`, [id, e.message.slice(0, 500)]);
    throw e;
  }
  const b = await one('SELECT * FROM briefs WHERE id=$1', [d.brief_id]);
  // pull the live listing through the normal importer, pointing it at the brief's product
  await q(`INSERT INTO listings(product_id, channel, external_id, title, status) VALUES ($1,'etsy',$2,$3,'active')
           ON CONFLICT (channel, external_id) DO UPDATE SET product_id=EXCLUDED.product_id`, [b.product_id, d.etsy_listing_id, d.title]);
  try {
    const L = await etsy('GET', `/application/listings/${d.etsy_listing_id}`, { query: { includes: 'Images,Inventory' } });
    await upsertEtsyListing(L);
    // carry the prototype's print data onto the live SKU(s)
    await q(`UPDATE skus s SET print_minutes=p.print_minutes, grams=p.grams, units_per_plate=p.units_per_plate, data_source=p.data_source
             FROM skus p, listing_skus ls, listings l WHERE p.id=$1 AND ls.sku_id=s.id AND ls.listing_id=l.id AND l.external_id=$2 AND s.print_minutes IS NULL`,
      [b.sku_id, d.etsy_listing_id]);
  } catch (e) { console.error('post-publish import', e.message); }
  await q(`UPDATE products SET status='active', launched_at=now() WHERE id=$1`, [b.product_id]);
  await q(`UPDATE skus SET active=false WHERE id=$1 AND sku_code LIKE 'PROTO-%'`, [b.sku_id]);
  await q(`UPDATE listing_drafts SET state='live', published_at=now(), error=NULL WHERE id=$1`, [id]);
  await q(`UPDATE briefs SET stage='listed', stage_at = stage_at || jsonb_build_object('listed', now()), updated_at=now() WHERE id=$1`, [d.brief_id]);
  await startPhotoTest(id).catch(e => console.error('photo test', e.message));
  await logAction('eric', 'listing_published', { draft: id, listing: d.etsy_listing_id });
  const live = await one(`SELECT id FROM listings WHERE channel='etsy' AND external_id=$1`, [String(d.etsy_listing_id)]);
  if (live) await import('../club/index.js').then(c => c.proposeLaunchEmail(live.id)).catch(e => console.error('launch email', e.message));
  return { listing_id: d.etsy_listing_id, url: `https://www.etsy.com/listing/${d.etsy_listing_id}` };
}

// ------------------------------------------------------------------ A/B tests
export async function startPhotoTest(draftId) {
  const d = await one('SELECT * FROM listing_drafts WHERE id=$1', [draftId]);
  const imgs = await rows(`SELECT etsy_image_id FROM brief_photos WHERE brief_id=$1 AND etsy_image_id IS NOT NULL ORDER BY rank, id LIMIT 2`, [d.brief_id]);
  if (imgs.length < 2) return null;
  const l = await one(`SELECT id FROM listings WHERE channel='etsy' AND external_id=$1`, [d.etsy_listing_id]);
  return one(`INSERT INTO ab_tests(listing_id, etsy_listing_id, kind, arms, current, status, started_at, switched_at)
              VALUES ($1,$2,'photo',$3,0,'running',now(),now()) ON CONFLICT DO NOTHING RETURNING *`,
    [l?.id ?? null, d.etsy_listing_id, JSON.stringify(imgs.map(i => ({ image_id: String(i.etsy_image_id) })))]);
}

/** Views/day and orders for a listing between two times, from the nightly snapshots and order lines. */
async function armStats(listingId, etsyId, from, to) {
  const v = await one(`SELECT COALESCE(sum(ls.views),0) v FROM listing_stats ls JOIN listings l ON l.id=ls.listing_id
                       WHERE l.external_id=$1 AND ls.date > $2::date AND ls.date <= $3::date`, [etsyId, from, to]);
  const o = await one(`SELECT COALESCE(sum(qty),0) n FROM orders o JOIN listings l ON l.id=o.listing_id WHERE l.external_id=$1 AND o.ordered_at >= $2 AND o.ordered_at < $3`, [etsyId, from, to]);
  return { views: Number(v.v), orders: Number(o.n) };
}

/** Pick the winner: orders per view first (needs at least 2 orders), else views per day. Pure (tested). */
export function pickWinner(periods, nArms) {
  const agg = Array.from({ length: nArms }, () => ({ views: 0, orders: 0, days: 0 }));
  for (const p of periods) { const a = agg[p.arm]; a.views += p.views; a.orders += p.orders; a.days += p.days || 7; }
  const totalOrders = agg.reduce((s, a) => s + a.orders, 0);
  const score = a => totalOrders >= 2 ? (a.orders + 0.5) / (a.views + 50) : a.views / Math.max(1, a.days);
  return agg.map((a, i) => [score(a), i]).sort((x, y) => y[0] - x[0])[0][1];
}

async function setFirstPhoto(etsyId, imageId) {
  const sid = await shopId();
  await etsy('POST', `/application/shops/${sid}/listings/${etsyId}/images`, { multipart: () => { const fd = new FormData(); fd.append('listing_image_id', String(imageId)); fd.append('rank', '1'); return fd; } });
}

export async function setPrice(etsyId, price) {
  const inv = await etsy('GET', `/application/listings/${etsyId}/inventory`);
  const products = (inv.products || []).filter(p => !p.is_deleted).map(p => ({
    sku: p.sku || '', property_values: (p.property_values || []).map(v => ({ property_id: v.property_id, value_ids: v.value_ids, scale_id: v.scale_id ?? null, property_name: v.property_name, values: v.values })),
    offerings: (p.offerings || []).filter(o => !o.is_deleted).map(o => ({ price, quantity: o.quantity, is_enabled: o.is_enabled, ...(o.readiness_state_id ? { readiness_state_id: o.readiness_state_id } : {}) }))
  }));
  await etsy('PUT', `/application/listings/${etsyId}/inventory`, { body: { products, price_on_property: inv.price_on_property || [], quantity_on_property: inv.quantity_on_property || [], sku_on_property: inv.sku_on_property || [] } });
}

/** Nightly: rotate arms after each period; after 2 periods per arm keep the winner. Returns messages for Telegram. */
export async function runAbTests() {
  const msgs = [];
  for (const t of await rows(`SELECT * FROM ab_tests WHERE status='running' AND switched_at < now() - make_interval(days => period_days)`)) {
    const st = await armStats(t.listing_id, t.etsy_listing_id, t.switched_at, new Date());
    const periods = [...t.periods, { arm: t.current, from: t.switched_at, to: new Date().toISOString(), days: t.period_days, ...st }];
    const arms = t.arms;
    if (periods.length >= arms.length * 2) {
      const w = pickWinner(periods, arms.length);
      try {
        if (t.kind === 'photo') await setFirstPhoto(t.etsy_listing_id, arms[w].image_id); else await setPrice(t.etsy_listing_id, arms[w].price);
      } catch (e) { msgs.push(`⚠️ A/B ${t.kind} test on listing ${t.etsy_listing_id}: could not apply the winner (${e.message})`); continue; }
      await q(`UPDATE ab_tests SET periods=$2, status='done', winner=$3, current=$3 WHERE id=$1`, [t.id, JSON.stringify(periods), w]);
      msgs.push(`🧪 ${t.kind === 'photo' ? 'First-photo' : 'Price'} test finished on <a href="https://www.etsy.com/listing/${t.etsy_listing_id}">listing ${t.etsy_listing_id}</a>: kept ${t.kind === 'photo' ? `photo ${w + 1}` : `$${arms[w].price}`}.`);
    } else {
      const next = (t.current + 1) % arms.length;
      try {
        if (t.kind === 'photo') await setFirstPhoto(t.etsy_listing_id, arms[next].image_id); else await setPrice(t.etsy_listing_id, arms[next].price);
      } catch (e) { msgs.push(`⚠️ A/B ${t.kind} test on listing ${t.etsy_listing_id}: switch failed (${e.message})`); continue; }
      await q(`UPDATE ab_tests SET periods=$2, current=$3, switched_at=now() WHERE id=$1`, [t.id, JSON.stringify(periods), next]);
    }
  }
  return msgs;
}

/** Propose price tests on live listings that get traffic but don't convert. Each needs Eric's OK. */
export async function proposePriceTests() {
  const cands = await rows(`
    SELECT l.id, l.external_id, l.title, l.price, l.views,
           (SELECT count(*) FROM orders o WHERE o.listing_id=l.id AND o.ordered_at > now() - interval '30 days') AS orders_30d,
           (SELECT COALESCE(sum(views),0) FROM listing_stats s WHERE s.listing_id=l.id AND s.date > current_date - 30) AS views_30d
    FROM listings l WHERE l.channel='etsy' AND l.status='active' AND l.price >= 8
      AND l.listed_at < now() - interval '21 days'
      AND NOT EXISTS (SELECT 1 FROM ab_tests t WHERE t.etsy_listing_id=l.external_id AND t.kind='price' AND (t.status IN ('proposed','running') OR t.created_at > now() - interval '60 days'))`);
  const out = [];
  for (const c of cands) {
    if (Number(c.views_30d) < 150 || Number(c.orders_30d) / Number(c.views_30d) >= 0.01) continue;
    const lower = Math.max(5, Number((Math.floor(c.price * 0.9 + 0.01) - 0.01).toFixed(2)));
    const t = await one(`INSERT INTO ab_tests(listing_id, etsy_listing_id, kind, arms, status, period_days) VALUES ($1,$2,'price',$3,'proposed',7)
                         ON CONFLICT DO NOTHING RETURNING id`, [c.id, c.external_id, JSON.stringify([{ price: Number(c.price) }, { price: lower }])]);
    if (t) out.push({ test: t.id, title: c.title, from: Number(c.price), to: lower, views: Number(c.views_30d), orders: Number(c.orders_30d) });
  }
  return out;
}

export async function approvePriceTest(id) {
  const t = await one(`SELECT * FROM ab_tests WHERE id=$1 AND status='proposed'`, [id]);
  if (!t) throw new Error('test not found or already decided');
  await setPrice(t.etsy_listing_id, t.arms[1].price);
  await q(`UPDATE ab_tests SET status='running', current=1, started_at=now(), switched_at=now() WHERE id=$1`, [id]);
  await logAction('eric', 'price_test_started', { test: id, listing: t.etsy_listing_id, price: t.arms[1].price });
  return t;
}
