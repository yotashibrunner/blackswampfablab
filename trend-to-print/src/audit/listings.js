// Listing audit: rank every active listing by traffic, conversion and profit per print hour,
// then tell Eric exactly what to fix (or kill) in the bottom third.
import { rows, logAction } from '../db.js';

const pct = (arr, v) => (arr.length ? arr.filter(x => x <= v).length / arr.length : 0);

export async function listingAudit({ channel = 'etsy' } = {}) {
  const data = await rows(`
    WITH o AS (
      SELECT listing_id, count(DISTINCT external_order_id) AS orders_90d, sum(qty) AS units_90d, sum(gross + shipping_charged) AS revenue_90d
      FROM orders WHERE status NOT IN ('cancelled','refunded') AND ordered_at >= now() - interval '90 days' GROUP BY listing_id
    ), st AS (
      SELECT listing_id, count(*) FILTER (WHERE views_total > 0) AS snapshot_days,
             sum(views) FILTER (WHERE date >= current_date - 30 AND views_total > 0) AS views_30d
      FROM listing_stats GROUP BY listing_id
    ), pp AS (
      SELECT ls.listing_id, avg(p.pph) AS pph, bool_and(p.has_print_data) AS has_print_data, sum(p.profit) AS profit_90d
      FROM listing_skus ls JOIN profit_per_print_hour p ON p.sku_id = ls.sku_id GROUP BY ls.listing_id
    )
    SELECT l.id, l.external_id, l.title, l.url, l.price, l.views AS views_total, l.favorites, l.photo_count,
           cardinality(l.tags) AS tag_count, length(l.title) AS title_len, l.listed_at,
           GREATEST(1, EXTRACT(epoch FROM now() - COALESCE(l.listed_at, now() - interval '365 days')) / 86400)::int AS age_days,
           COALESCE(o.orders_90d,0) AS orders_90d, COALESCE(o.units_90d,0) AS units_90d, COALESCE(o.revenue_90d,0) AS revenue_90d,
           COALESCE(st.snapshot_days,0) AS snapshot_days, COALESCE(st.views_30d,0) AS views_30d,
           pp.pph, pp.has_print_data, COALESCE(pp.profit_90d,0) AS profit_90d
    FROM listings l
    LEFT JOIN o ON o.listing_id = l.id LEFT JOIN st ON st.listing_id = l.id LEFT JOIN pp ON pp.listing_id = l.id
    WHERE l.channel = $1 AND l.status = 'active'`, [channel]);

  for (const d of data) {
    const windowDays = Math.min(90, d.age_days);
    // Etsy only reports lifetime views; until we have 30 days of our own snapshots, estimate the 90d window
    d.views_90d_est = d.snapshot_days >= 30 ? d.views_30d * 3 : Math.round(d.views_total / d.age_days * windowDays);
    d.views_per_day = Math.round(d.views_total / d.age_days * 100) / 100;
    d.conversion = d.views_90d_est > 0 ? d.orders_90d / d.views_90d_est : 0;
    d.fav_rate = d.views_total > 0 ? d.favorites / d.views_total : 0;
  }
  const vpd = data.map(d => d.views_per_day), conv = data.map(d => d.conversion), pph = data.map(d => d.pph ?? 0);
  for (const d of data) {
    d.score = Math.round((0.4 * pct(vpd, d.views_per_day) + 0.35 * pct(conv, d.conversion) + 0.25 * pct(pph, d.pph ?? 0)) * 100);
  }
  data.sort((a, b) => b.score - a.score);
  const cut = Math.ceil(data.length * 2 / 3);
  const medVpd = [...vpd].sort((a, b) => a - b)[Math.floor(vpd.length / 2)] || 0;

  data.forEach((d, i) => {
    d.rank = i + 1;
    d.bottom_third = i >= cut;
    const major = [], hygiene = [];
    if (d.views_per_day < medVpd * 0.5) major.push('traffic problem: rewrite title + first 3 tags around one search phrase; test a new first photo');
    else if (d.views_90d_est >= 100 && d.conversion < 0.01) major.push('conversion problem: views are there but nobody buys: check price vs competitors, first photo, description, shipping price');
    if (d.pph != null && d.pph < 0) major.push(`loses money per print hour ($${d.pph}/h): raise price or cut print time`);
    else if (d.pph != null && d.pph < 3) major.push(`low profit per print hour ($${d.pph}/h): raise price, shrink the part or fit more per plate`);
    if (d.has_print_data === false) major.push('set print minutes + grams so profit can be measured');
    if (d.tag_count < 13) hygiene.push(`use all 13 tags (has ${d.tag_count})`);
    if (d.photo_count < 7) hygiene.push(`add photos (${d.photo_count}; aim 7-10 incl. scale + in-use shots)`);
    if (d.title_len < 60) hygiene.push('title too short for search: lead with the exact buyer phrase, then fitment/size');
    const fixes = [...major, ...hygiene];
    const kill = d.bottom_third && d.orders_90d === 0 && d.age_days > 60 && d.views_per_day < Math.max(1, medVpd * 0.5);
    d.action = kill ? 'KILL' : d.bottom_third ? 'FIX' : fixes.length ? 'TUNE' : 'KEEP';
    d.fixes = kill ? ['no sales in 90 days and low traffic: deactivate (or relist as a fresh listing with new title/photos)', ...fixes] : fixes;
  });

  const summary = {
    listings: data.length,
    keep: data.filter(d => d.action === 'KEEP').length,
    tune: data.filter(d => d.action === 'TUNE').length,
    fix: data.filter(d => d.action === 'FIX').length,
    kill: data.filter(d => d.action === 'KILL').length,
    views_basis: data.some(d => d.snapshot_days >= 30) ? 'daily snapshots' : 'lifetime views (estimated 90d window until 30 days of snapshots exist)'
  };
  await logAction('auditor', 'listing_audit', summary);
  return { summary, listings: data };
}

export function auditToCsv(audit) {
  const cols = ['rank', 'action', 'score', 'title', 'price', 'views_total', 'views_per_day', 'views_90d_est', 'orders_90d', 'conversion', 'favorites', 'pph', 'profit_90d', 'tag_count', 'photo_count', 'url', 'fixes'];
  const esc = v => { const s = Array.isArray(v) ? v.join('; ') : v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [cols.join(','), ...audit.listings.map(d => cols.map(c => esc(c === 'conversion' ? (d.conversion * 100).toFixed(2) + '%' : d[c])).join(','))].join('\n');
}
