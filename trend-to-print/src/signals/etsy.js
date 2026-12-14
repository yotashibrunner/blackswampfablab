// Etsy-side scouts. All of these use public endpoints (API key only), so they run in the cloud.
//  - searchGap: how hungry is a search and how weak are the results? (search-gap finder)
//  - reviewPains: 1-3 star reviews on the top results (pain miner)
//  - competitor watch: daily shop snapshots + new listings + price moves
import { etsy, money, shopId } from '../etsy/client.js';
import { q, one, rows, logAction } from '../db.js';
import { tokens, norm, painQuote, painScore, qhash, titleToKeyword } from './text.js';

const median = a => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const days = ts => (Date.now() / 1000 - ts) / 86400;

/**
 * Search-gap finder for one keyword.
 * demand  = favorites on the top results (buyers saving things = intent)
 * weakness = share of top results that don't actually match the search, are stale, or are thinly photographed
 * gap = demand x (0.5 + weakness) / log10(listing count)
 */
export async function searchGap(keyword) {
  const j = await etsy('GET', '/application/listings/active', { auth: false, query: { keywords: keyword, limit: 25, sort_on: 'score' } });
  const res = j.results || [];
  const kw = tokens(keyword);
  const favs = res.map(l => l.num_favorers || 0);
  const prices = res.map(l => money(l.price)).filter(p => p > 0);
  const weak = res.map(l => {
    const t = tokens(l.title);
    const match = kw.length ? kw.filter(w => t.includes(w)).length / kw.length : 1;
    const stale = l.original_creation_timestamp || l.created_timestamp ? days(l.original_creation_timestamp || l.created_timestamp) > 730 : false;
    return match < 0.6 || stale;
  });
  const weakness = res.length ? weak.filter(Boolean).length / res.length : 1;
  const fav = median(favs);
  const count = j.count || 0;
  const gap = (fav + 1) * (0.5 + weakness) / Math.log10(Math.max(10, count));
  return {
    keyword, count, fav_median: fav, price_median: Math.round(median(prices) * 100) / 100,
    price_p25: Math.round((prices.sort((a, b) => a - b)[Math.floor(prices.length / 4)] || 0) * 100) / 100,
    weakness: Math.round(weakness * 100) / 100, gap: Math.round(gap * 100) / 100,
    top: res.slice(0, 8).map(l => ({ id: String(l.listing_id), title: l.title, url: l.url, fav: l.num_favorers || 0, shop_id: l.shop_id }))
  };
}

/** 1-3 star reviews on the top listings for a keyword -> pain quotes. */
export async function reviewPains(top, { maxListings = 5 } = {}) {
  const out = [];
  for (const l of top.slice(0, maxListings)) {
    let r;
    try { r = await etsy('GET', `/application/listings/${l.id}/reviews`, { auth: false, query: { limit: 100 } }); } catch { continue; }
    for (const rv of r.results || []) {
      const text = rv.review || '';
      if (!text || rv.rating > 3) continue;
      out.push({ quote: painQuote(text), rating: rv.rating, source: 'etsy_review', url: l.url, weight: 1 + painScore(text) });
    }
  }
  return out.sort((a, b) => b.weight - a.weight || a.rating - b.rating);
}

// ---------------------------------------------------------------- competitor watch
export async function addCompetitor(nameOrId) {
  const isId = /^\d+$/.test(String(nameOrId));
  const s = isId ? await etsy('GET', `/application/shops/${nameOrId}`, { auth: false })
    : (await etsy('GET', '/application/shops', { auth: false, query: { shop_name: nameOrId, limit: 1 } })).results?.[0];
  if (!s?.shop_id) throw new Error(`Etsy shop "${nameOrId}" not found`);
  await q(`INSERT INTO competitor_shops(shop_id, shop_name) VALUES ($1,$2) ON CONFLICT (shop_id) DO UPDATE SET shop_name=EXCLUDED.shop_name, active=true`,
    [String(s.shop_id), s.shop_name]);
  return { shop_id: String(s.shop_id), shop_name: s.shop_name };
}

/** Daily: shop sales velocity, new listings, price changes. Returns signal rows. */
export async function watchCompetitors() {
  const shops = await rows(`SELECT * FROM competitor_shops WHERE active`);
  const signals = [];
  for (const sh of shops) {
    let s;
    try { s = await etsy('GET', `/application/shops/${sh.shop_id}`, { auth: false }); } catch (e) { continue; }
    const prev = await one(`SELECT *, (current_date - date) AS days_ago FROM competitor_snapshots WHERE shop_id=$1 AND date < current_date ORDER BY date DESC LIMIT 1`, [sh.shop_id]);
    await q(`INSERT INTO competitor_snapshots(shop_id, date, sold_total, active_count, favorers, review_count, review_avg)
             VALUES ($1, current_date, $2,$3,$4,$5,$6) ON CONFLICT (shop_id, date) DO UPDATE SET sold_total=EXCLUDED.sold_total,
             active_count=EXCLUDED.active_count, favorers=EXCLUDED.favorers, review_count=EXCLUDED.review_count, review_avg=EXCLUDED.review_avg`,
      [sh.shop_id, s.transaction_sold_count ?? null, s.listing_active_count ?? null, s.num_favorers ?? null, s.review_count ?? null, s.review_average ?? null]);
    if (prev?.sold_total != null && s.transaction_sold_count != null) {
      const d = Math.max(1, Number(prev.days_ago) || 1);
      signals.push({ source: 'competitor', entity: sh.shop_name, metric: 'sales_per_day', value: Math.round((s.transaction_sold_count - prev.sold_total) / d * 10) / 10 });
    }
    let page;
    try { page = await etsy('GET', `/application/shops/${sh.shop_id}/listings/active`, { auth: false, query: { limit: 100, sort_on: 'created', sort_order: 'desc' } }); } catch { continue; }
    const known = await rows(`SELECT listing_id, price, favorites, history FROM competitor_listings WHERE shop_id=$1`, [sh.shop_id]);
    const firstRun = known.length === 0;
    const byId = new Map(known.map(k => [k.listing_id, k]));
    for (const l of page.results || []) {
      const id = String(l.listing_id), price = money(l.price), fav = l.num_favorers || 0;
      const k = byId.get(id);
      if (!k) {
        await q(`INSERT INTO competitor_listings(listing_id, shop_id, title, url, price, favorites, views, listed_at, history)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,to_timestamp($8),$9) ON CONFLICT DO NOTHING`,
          [id, sh.shop_id, l.title, l.url, price, fav, l.views ?? null, l.original_creation_timestamp || l.created_timestamp || Date.now() / 1000,
           JSON.stringify([{ d: new Date().toISOString().slice(0, 10), price, fav }])]);
        if (!firstRun) signals.push({ source: 'competitor', entity: l.title, metric: 'new_listing', value: price, url: l.url, raw: { shop: sh.shop_name } });
      } else {
        const h = [...(k.history || []), { d: new Date().toISOString().slice(0, 10), price, fav }].slice(-60);
        await q(`UPDATE competitor_listings SET title=$2, price=$3, favorites=$4, views=$5, last_seen=now(), history=$6 WHERE listing_id=$1`,
          [id, l.title, price, fav, l.views ?? null, JSON.stringify(h)]);
        if (k.price && Math.abs(price - k.price) / k.price >= 0.1) signals.push({ source: 'competitor', entity: l.title, metric: 'price_change', value: price, url: l.url, raw: { from: k.price, shop: sh.shop_name } });
        const favGain = fav - (k.favorites || 0);
        if (favGain >= 10) signals.push({ source: 'competitor', entity: l.title, metric: 'fav_gain', value: favGain, url: l.url, raw: { shop: sh.shop_name } });
      }
    }
  }
  await logAction('scout', 'competitors_watched', { shops: shops.length, signals: signals.length });
  return signals;
}

export { median };

/**
 * Competitor auto-discovery: the shops that keep ranking on page one for the searches our own listings
 * (and our live opportunities) compete in. Shops Eric removed are never re-added.
 */
export async function discoverCompetitors({ max = 10, minHits } = {}) {
  const have = await rows('SELECT shop_id, active FROM competitor_shops');
  const activeCount = have.filter(h => h.active).length;
  if (activeCount >= max) return { added: [] };
  let own = null; try { own = String(await shopId()); } catch { /* Etsy not connected: still discover */ }
  const mine = await rows(`SELECT title FROM listings WHERE channel='etsy' AND status='active' ORDER BY views DESC LIMIT 15`);
  const opps = await rows(`SELECT keyword FROM opportunities WHERE status IN ('new','watch','go') AND COALESCE(verdict,'watch') <> 'kill'
                           ORDER BY (status='go') DESC, score DESC NULLS LAST LIMIT 10`);
  const kws = [...new Set([...mine.map(m => titleToKeyword(m.title)), ...opps.map(o => o.keyword)].filter(k => k && k.split(' ').length >= 2))].slice(0, 25);
  minHits ??= kws.length >= 4 ? 2 : 1; // with few searches, page one once is enough
  const hits = new Map();
  for (const kw of kws) {
    let g; try { g = await searchGap(kw); } catch { continue; }
    for (const t of g.top) {
      const id = String(t.shop_id || '');
      if (!id || id === own) continue;
      const h = hits.get(id) || { hits: 0, fav: 0, kws: new Set() };
      if (!h.kws.has(kw)) { h.kws.add(kw); h.hits++; }
      h.fav += t.fav; hits.set(id, h);
    }
  }
  const known = new Set(have.map(h => h.shop_id));
  const pick = [...hits.entries()].filter(([id, h]) => h.hits >= minHits && !known.has(id))
    .sort((a, b) => b[1].hits - a[1].hits || b[1].fav - a[1].fav).slice(0, max - activeCount);
  const added = [];
  for (const [id, h] of pick) {
    try { const s = await addCompetitor(id); await q('UPDATE competitor_shops SET note=$2 WHERE shop_id=$1', [id, `auto: page one for ${[...h.kws].slice(0, 3).join(', ')}`]); added.push(s.shop_name); } catch { /* skip */ }
  }
  await logAction('scout', 'competitors_discovered', { searched: kws.length, added });
  return { searched: kws.length, added };
}
