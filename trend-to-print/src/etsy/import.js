// Etsy -> Postgres importer. Works on raw Etsy v3 objects so the demo generator
// and the live API go through the exact same mapping code.
import { q, one, rows, tx, logAction } from '../db.js';
import { getSettings } from '../settings.js';
import { etsy, paginate, shopId, money } from './client.js';
import { estimateEtsyFees, classifyLedger, allocate } from '../profit/fees.js';
import { detectColor, detectMaterial } from '../lib/colors.js';

const r2 = n => Math.round(n * 100) / 100;
const MTO = /personali[sz]|custom (text|name|fit|size)|made to (order|your)|your (text|name|drawer)/i;
const ts = s => new Date((s || 0) * 1000);
// Etsy resets created_timestamp on every renewal (auto-renew after a sale or 4 months); the first listing date is original_creation_timestamp.
export const firstListed = L => { const t = L.original_creation_timestamp || L.created_timestamp; return t ? ts(t) : null; };

// ------------------------------------------------------------------ listings
export async function upsertEtsyListing(L) {
  const listingId = String(L.listing_id);
  const images = (L.images || []).map(i => i.url_fullxfull || i.url_570xN).filter(Boolean);
  const price = money(L.price);
  const status = L.state || 'active';

  return tx(async c => {
    let lrow = (await c.query(`SELECT id, product_id FROM listings WHERE channel='etsy' AND external_id=$1`, [listingId])).rows[0];
    let productId = lrow?.product_id;
    if (!productId) {
      const mat = detectMaterial(`${L.title} ${(L.tags || []).join(' ')} ${(L.materials || []).join(' ')}`);
      productId = (await c.query(`INSERT INTO products(name, material, launched_at) VALUES ($1,$2,$3) RETURNING id`,
        [L.title, mat, firstListed(L)])).rows[0].id;
    }
    const lvals = [productId, listingId, L.url || `https://www.etsy.com/listing/${listingId}`, L.title, L.description || null,
      L.tags || [], JSON.stringify(images), images.length, price, L.quantity ?? null, L.views ?? 0, L.num_favorers ?? 0, status,
      firstListed(L)];
    lrow = (await c.query(`
      INSERT INTO listings(product_id, channel, external_id, url, title, description, tags, photo_set, photo_count, price, quantity, views, favorites, status, listed_at, updated_at,
                           taxonomy_id, shipping_profile_id, return_policy_id, readiness_state_id)
      VALUES ($1,'etsy',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14, now(), $15,$16,$17,$18)
      ON CONFLICT (channel, external_id) DO UPDATE SET url=EXCLUDED.url, title=EXCLUDED.title, description=EXCLUDED.description,
        tags=EXCLUDED.tags, photo_set=EXCLUDED.photo_set, photo_count=EXCLUDED.photo_count, price=EXCLUDED.price,
        quantity=EXCLUDED.quantity, views=EXCLUDED.views, favorites=EXCLUDED.favorites, status=EXCLUDED.status, updated_at=now(),
        listed_at=LEAST(listings.listed_at, EXCLUDED.listed_at),
        taxonomy_id=COALESCE(EXCLUDED.taxonomy_id, listings.taxonomy_id), shipping_profile_id=COALESCE(EXCLUDED.shipping_profile_id, listings.shipping_profile_id),
        return_policy_id=COALESCE(EXCLUDED.return_policy_id, listings.return_policy_id), readiness_state_id=COALESCE(EXCLUDED.readiness_state_id, listings.readiness_state_id)
      RETURNING id, product_id`, [...lvals, L.taxonomy_id ?? null, L.shipping_profile_id ?? null, L.return_policy_id ?? null,
        L.readiness_state_id ?? L.inventory?.products?.[0]?.offerings?.[0]?.readiness_state_id ?? null])).rows[0];

    const products = L.inventory?.products?.length ? L.inventory.products
      : [{ product_id: `L${listingId}`, sku: L.skus?.[0] || null, property_values: [], offerings: [{ price: L.price, quantity: L.quantity }] }];
    const productMaterial = (await c.query('SELECT material FROM products WHERE id=$1', [productId])).rows[0].material;
    let firstSku = null;
    for (const p of products) {
      if (p.is_deleted) continue;
      const variant = (p.property_values || []).map(v => (v.values || []).join('/')).filter(Boolean).join(' · ') || 'default';
      const skuCode = (p.sku && String(p.sku).trim()) || `ETSY-${listingId}-${p.product_id}`;
      const vprice = money(p.offerings?.[0]?.price) || price;
      const color = detectColor(variant, detectColor(L.title, 'Black'));
      const material = detectMaterial(variant, productMaterial);
      const skuId = (await c.query(`
        INSERT INTO skus(product_id, sku_code, variant, material, color, price, made_to_order)
        VALUES ($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT (sku_code) DO UPDATE SET price=EXCLUDED.price, variant=EXCLUDED.variant,
          product_id=COALESCE(skus.product_id, EXCLUDED.product_id),
          -- keep Eric's manual/slicer data, only refresh guesses
          color = CASE WHEN skus.data_source='unset' THEN EXCLUDED.color ELSE skus.color END,
          material = CASE WHEN skus.data_source='unset' THEN EXCLUDED.material ELSE skus.material END,
          active = true
        RETURNING id`, [productId, skuCode, variant, material, color, vprice, MTO.test(`${L.title} ${variant}`) || Boolean(L.personalization_is_required)])).rows[0].id;
      await c.query(`INSERT INTO listing_skus(listing_id, sku_id, external_product_id, external_sku) VALUES ($1,$2,$3,$4)
                     ON CONFLICT (listing_id, sku_id) DO UPDATE SET external_product_id=EXCLUDED.external_product_id, external_sku=EXCLUDED.external_sku`,
        [lrow.id, skuId, String(p.product_id), p.sku || null]);
      firstSku ??= skuId;
    }
    await c.query('UPDATE listings SET sku_id = COALESCE(sku_id, $2) WHERE id=$1', [lrow.id, firstSku]);
    // STL download listings: sales never become print jobs
    if (L.listing_type === 'download') await c.query(`UPDATE skus SET digital=true, made_to_order=false WHERE id IN (SELECT sku_id FROM listing_skus WHERE listing_id=$1)`, [lrow.id]);

    // daily stats snapshot (Etsy only exposes lifetime counters; we store the daily delta)
    const prev = (await c.query(`SELECT views_total FROM listing_stats WHERE listing_id=$1 AND date < current_date AND views_total > 0 ORDER BY date DESC LIMIT 1`, [lrow.id])).rows[0];
    const delta = prev ? Math.max(0, (L.views ?? 0) - prev.views_total) : 0;
    await c.query(`INSERT INTO listing_stats(listing_id, date, views, views_total, favorites) VALUES ($1, current_date, $2, $3, $4)
                   ON CONFLICT (listing_id, date) DO UPDATE SET views=EXCLUDED.views, views_total=EXCLUDED.views_total, favorites=EXCLUDED.favorites`,
      [lrow.id, delta, L.views ?? 0, L.num_favorers ?? 0]);
    return lrow.id;
  });
}

// ------------------------------------------------------------------ orders
function receiptStatus(R) {
  const s = String(R.status || '').toLowerCase();
  if (s.includes('cancel')) return 'cancelled';
  if (s.includes('fully refunded')) return 'refunded';
  if (s === 'completed') return 'completed';
  if (R.is_shipped || (R.shipments || []).length) return 'shipped';
  return 'paid';
}

async function resolveSku(c, T) {
  const listing = (await c.query(`SELECT id, sku_id, product_id FROM listings WHERE channel='etsy' AND external_id=$1`, [String(T.listing_id)])).rows[0];
  if (listing) {
    const bySkuMap = (await c.query(`SELECT sku_id FROM listing_skus WHERE listing_id=$1 AND external_product_id=$2`, [listing.id, String(T.product_id)])).rows[0];
    if (bySkuMap) return { listingId: listing.id, skuId: bySkuMap.sku_id };
  }
  if (T.sku) {
    const s = (await c.query('SELECT id FROM skus WHERE sku_code=$1', [T.sku])).rows[0];
    if (s) return { listingId: listing?.id ?? null, skuId: s.id };
  }
  if (listing?.sku_id && !(T.variations || []).length) return { listingId: listing.id, skuId: listing.sku_id };

  // Sold listing no longer active (or new variant): create stubs so the sale still counts.
  const variant = (T.variations || []).map(v => v.formatted_value).filter(Boolean).join(' · ') || 'default';
  let productId = listing?.product_id;
  if (!productId) productId = (await c.query(`INSERT INTO products(name, material) VALUES ($1,$2) RETURNING id`, [T.title, detectMaterial(T.title)])).rows[0].id;
  let listingId = listing?.id;
  if (!listingId) listingId = (await c.query(`INSERT INTO listings(product_id, channel, external_id, title, status, url)
      VALUES ($1,'etsy',$2,$3,'inactive',$4) ON CONFLICT (channel, external_id) DO UPDATE SET title=EXCLUDED.title RETURNING id`,
      [productId, String(T.listing_id), T.title, `https://www.etsy.com/listing/${T.listing_id}`])).rows[0].id;
  const code = (T.sku && String(T.sku).trim()) || `ETSY-${T.listing_id}-${T.product_id}`;
  const skuId = (await c.query(`INSERT INTO skus(product_id, sku_code, variant, material, color, price, active, made_to_order)
      VALUES ($1,$2,$3,$4,$5,$6,true,$7) ON CONFLICT (sku_code) DO UPDATE SET product_id=COALESCE(skus.product_id, EXCLUDED.product_id) RETURNING id`,
      [productId, code, variant, detectMaterial(`${variant} ${T.title}`), detectColor(variant, detectColor(T.title)), money(T.price), MTO.test(T.title)])).rows[0].id;
  await c.query(`INSERT INTO listing_skus(listing_id, sku_id, external_product_id, external_sku) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
    [listingId, skuId, String(T.product_id), T.sku || null]);
  await c.query('UPDATE listings SET sku_id = COALESCE(sku_id, $2) WHERE id=$1', [listingId, skuId]);
  return { listingId, skuId };
}

export async function upsertEtsyReceipt(R, settings) {
  const s = settings || await getSettings();
  if (R.is_paid === false && !String(R.status || '').toLowerCase().includes('cancel')) return 0;
  const status = receiptStatus(R);
  const T = R.transactions || [];
  if (!T.length) return 0;

  const itemRaw = T.map(t => money(t.price) * (t.quantity || 1));
  const discounts = allocate(money(R.discount_amt), itemRaw);
  let ship = T.map(t => money(t.shipping_cost));
  const receiptShip = money(R.total_shipping_cost);
  if (receiptShip > 0 && ship.reduce((a, b) => a + b, 0) === 0) ship = allocate(receiptShip, itemRaw);
  const taxes = allocate(money(R.total_tax_cost), itemRaw);
  const lines = T.map((t, i) => ({ itemTotal: r2(itemRaw[i] - discounts[i]), shipping: r2(ship[i]), tax: taxes[i], qty: t.quantity || 1 }));
  const est = estimateEtsyFees(lines, s);
  const shippedAt = R.shipments?.[0]?.shipment_notification_timestamp ? ts(R.shipments[0].shipment_notification_timestamp) : null;

  return tx(async c => {
    let n = 0;
    for (let i = 0; i < T.length; i++) {
      const t = T[i];
      const { listingId, skuId } = await resolveSku(c, t);
      if (t.is_digital && skuId) await c.query(`UPDATE skus SET digital=true, made_to_order=false WHERE id=$1`, [skuId]);
      const existing = (await c.query(`SELECT id, fee_source, status, fulfillment, sku_id, qty FROM orders WHERE channel='etsy' AND external_line_id=$1`, [String(t.transaction_id)])).rows[0];
      const keepLedger = existing?.fee_source === 'ledger';
      const label = lines[i].shipping; // assume label ~= shipping charged until ledger says otherwise
      const vals = [String(R.receipt_id), String(t.transaction_id), listingId, skuId, lines[i].qty, lines[i].itemTotal, lines[i].shipping,
        lines[i].tax, est[i].total, JSON.stringify(est[i]), label, r2(lines[i].itemTotal + lines[i].shipping - est[i].total - label),
        R.buyer_user_id ? String(R.buyer_user_id) : null, status, ts(t.created_timestamp || R.created_timestamp), shippedAt];
      if (!existing) {
        await c.query(`INSERT INTO orders(channel, external_order_id, external_line_id, listing_id, sku_id, qty, gross, shipping_charged, tax_collected,
                        fees, fee_detail, shipping, net, buyer_ref, status, ordered_at, shipped_at)
                       VALUES ('etsy',$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`, vals);
      } else {
        await c.query(`UPDATE orders SET listing_id=$3, sku_id=$4, qty=$5, gross=$6, shipping_charged=$7, tax_collected=$8,
                         fees = CASE WHEN $17 THEN fees ELSE $9::numeric END,
                         fee_detail = CASE WHEN $17 THEN fee_detail ELSE $10::jsonb END,
                         shipping = CASE WHEN $17 THEN shipping ELSE $11::numeric END,
                         net = CASE WHEN $17 THEN $6::numeric + $7::numeric - fees - shipping ELSE $12::numeric END,
                         buyer_ref=$13, status=$14, ordered_at=$15, shipped_at=COALESCE($16, shipped_at)
                       WHERE channel='etsy' AND external_line_id=$2 AND external_order_id=$1`, [...vals, keepLedger]);
        // Shipped from shelf: decrement finished stock once.
        if (existing.status === 'paid' && ['shipped', 'completed'].includes(status) && existing.fulfillment === 'shelf') {
          await c.query('UPDATE skus SET shelf_qty = GREATEST(0, shelf_qty - $2) WHERE id=$1', [skuId, lines[i].qty]);
          await c.query(`UPDATE orders SET fulfillment='shelf_shipped' WHERE id=$1`, [existing.id]);
        }
        if (['cancelled', 'refunded'].includes(status)) {
          await c.query(`UPDATE print_jobs SET status='cancelled' WHERE order_id=$1 AND status IN ('queued','assigned')`, [existing.id]);
        }
      }
      n++;
    }
    return n;
  });
}

// ------------------------------------------------------------------ ledger (true fees)
export async function upsertLedgerEntry(e) {
  await q(`INSERT INTO ledger_entries(entry_id, created_at, amount, ledger_type, reference_type, reference_id, description)
           VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (entry_id) DO NOTHING`,
    [String(e.entry_id), ts(e.created_timestamp || e.create_date), (e.amount ?? 0) / 100, e.ledger_type || null,
     e.reference_type || null, e.reference_id != null ? String(e.reference_id) : null, e.description || null]);
}

/** Replace estimated fees with actual ledger fees wherever the ledger references the order. */
export async function reconcileFees() {
  const receipts = await rows(`SELECT DISTINCT external_order_id FROM orders WHERE channel='etsy'`);
  let updated = 0;
  for (const { external_order_id: rid } of receipts) {
    const lines = await rows(`SELECT id, external_line_id, gross, shipping_charged FROM orders WHERE channel='etsy' AND external_order_id=$1 ORDER BY id`, [rid]);
    const ids = lines.map(l => l.external_line_id);
    const entries = await rows(`SELECT * FROM ledger_entries WHERE (reference_type ILIKE '%receipt%' AND reference_id=$1)
                                 OR (reference_type ILIKE '%transaction%' AND reference_id = ANY($2))`, [rid, ids]);
    if (!entries.length) continue;
    const bucket = { transaction: 0, processing: 0, listing: 0, offsite: 0, label: 0, ads: 0, other_fee: 0 };
    let any = false;
    for (const e of entries) {
      const b = classifyLedger(e);
      if (!b) continue;
      bucket[b] += -e.amount; // charges are negative in the ledger
      any = true;
    }
    if (!any) continue;
    const weights = lines.map(l => l.gross + l.shipping_charged);
    const per = Object.fromEntries(Object.entries(bucket).map(([k, v]) => [k, allocate(r2(v), weights)]));
    await tx(async c => {
      for (let i = 0; i < lines.length; i++) {
        const d = Object.fromEntries(Object.keys(bucket).map(k => [k, per[k][i]]));
        const fees = r2(d.transaction + d.processing + d.listing + d.offsite + d.ads + d.other_fee);
        const hasLabel = bucket.label > 0;
        await c.query(`UPDATE orders SET fees=$2, fee_detail=$3, fee_source='ledger', offsite_ad=$4,
                         shipping = CASE WHEN $5 THEN $6 ELSE shipping END,
                         net = gross + shipping_charged - $2 - (CASE WHEN $5 THEN $6 ELSE shipping END)
                       WHERE id=$1`, [lines[i].id, fees, JSON.stringify({ ...d, total: fees }), d.offsite > 0, hasLabel, d.label]);
      }
    });
    updated++;
  }
  return updated;
}

// ------------------------------------------------------------------ live import
const LISTING_STATES = ['active', 'sold_out', 'inactive', 'expired'];

export async function importListings() {
  const sid = await shopId();
  let n = 0;
  try {
    for (const state of LISTING_STATES) {
      try {
        for await (const L of paginate(`/application/shops/${sid}/listings`, { state, includes: 'Images,Inventory' })) {
          if (!L.inventory) {
            try { L.inventory = await etsy('GET', `/application/listings/${L.listing_id}/inventory`); } catch { /* single-variant */ }
          }
          await upsertEtsyListing(L); n++;
        }
      } catch (e) {
        if (state === 'active') throw e; // other states may be unavailable for some shops
      }
    }
  } catch (e) {
    // No listings_r on the token yet (site connected before it asked for it): active listings are
    // readable with the API key alone, so import those and say how to get variants/inactive ones.
    if (!/\b(401|403)\b/.test(e.message)) throw e;
    for await (const L of paginate(`/application/shops/${sid}/listings/active`, { includes: 'Images' })) { await upsertEtsyListing(L); n++; }
    await logAction('importer', 'listings_limited', { reason: 'token lacks listings_r: reconnect Etsy on the site admin to import variants' });
  }
  return n;
}

export async function importOrders(days = 90) {
  const sid = await shopId();
  const s = await getSettings();
  const min = Math.floor(Date.now() / 1000) - days * 86400;
  let n = 0;
  for await (const R of paginate(`/application/shops/${sid}/receipts`, { min_created: min, sort_on: 'created', sort_order: 'desc' })) {
    n += await upsertEtsyReceipt(R, s);
  }
  return n;
}

export async function importLedger(days = 90) {
  const sid = await shopId();
  const now = Math.floor(Date.now() / 1000) + 3600; // window end in the future so just-created entries are included
  let n = 0;
  for (let start = now - 3600 - days * 86400; start < now; start += 30 * 86400) {
    const end = Math.min(now, start + 30 * 86400);
    for await (const e of paginate(`/application/shops/${sid}/payment-account/ledger-entries`, { min_created: start, max_created: end })) {
      await upsertLedgerEntry(e); n++;
    }
  }
  return n;
}

export async function importAll({ days = 90 } = {}) {
  const t0 = Date.now();
  const listings = await importListings();
  const orders = await importOrders(days);
  let ledger = 0, reconciled = 0, ledgerError = null;
  try { ledger = await importLedger(days); reconciled = await reconcileFees(); }
  catch (e) { ledgerError = e.message; } // ledger needs transactions_r; fees stay estimated if unavailable
  await rollupListingStats();
  const r = { listings, order_lines: orders, ledger_entries: ledger, receipts_reconciled: reconciled, ledgerError, seconds: Math.round((Date.now() - t0) / 1000) };
  await logAction('importer', 'etsy_import', r);
  return r;
}

/** Fill orders/revenue on listing_stats from order lines (per listing per day). */
export async function rollupListingStats() {
  await q(`
    INSERT INTO listing_stats(listing_id, date, orders, revenue)
    SELECT listing_id, (ordered_at AT TIME ZONE 'America/New_York')::date, sum(qty), sum(gross + shipping_charged)
    FROM orders WHERE listing_id IS NOT NULL AND status NOT IN ('cancelled','refunded')
    GROUP BY 1, 2
    ON CONFLICT (listing_id, date) DO UPDATE SET orders=EXCLUDED.orders, revenue=EXCLUDED.revenue`);
}
