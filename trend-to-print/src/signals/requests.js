// Custom request logging + clustering. Pulls the site's request-form submissions (no names, emails or
// phones leave the site) and groups similar asks: three people asking for the same part is a product.
import crypto from 'node:crypto';
import { q, rows, tx, logAction } from '../db.js';
import { tokens, jaccard } from './text.js';

const siteKey = () => (process.env.OPS_TOKEN || process.env.ETSY_SHARED_SECRET || '').trim();

export async function pullSiteRequests() {
  if (!process.env.SITE_URL || !siteKey()) return 0;
  const sig = crypto.createHmac('sha256', siteKey()).update('requests-v1').digest('hex');
  const res = await fetch(`${process.env.SITE_URL.replace(/\/$/, '')}/ops/requests?days=365`, { headers: { 'x-ops-token': sig }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`site /ops/requests ${res.status}`);
  const { requests = [] } = await res.json();
  for (const r of requests) {
    const text = [r.title, r.details, r.vehicle && `vehicle: ${r.vehicle}`, r.dimensions && `size: ${r.dimensions}`, r.material && `material: ${r.material}`]
      .filter(Boolean).join(' · ');
    await q(`INSERT INTO custom_requests(text, channel, category, quoted, won, created_at, external_id)
             VALUES ($1,'site',$2,$3,$4,$5,$6)
             ON CONFLICT (channel, external_id) DO UPDATE SET text=EXCLUDED.text, quoted=EXCLUDED.quoted, won=EXCLUDED.won`,
      [text.slice(0, 2000), r.type || null, r.quote_price != null ? r.quote_price / 100 : null,
       ['paid', 'in_progress', 'done', 'accepted'].includes(r.status) ? true : r.status === 'declined' ? false : null,
       r.created_at ? new Date(String(r.created_at).replace(' ', 'T') + 'Z') : new Date(), String(r.id)]);
  }
  return requests.length;
}

/** Greedy single-link clustering on token overlap. Pure function (tested). */
export function clusterTexts(items, threshold = 0.22) {
  const toks = items.map(i => tokens(i.text));
  const clusters = [];
  toks.forEach((t, i) => {
    let best = null, bestSim = 0;
    for (const c of clusters) {
      const sim = Math.max(...c.members.map(m => jaccard(t, toks[m])));
      if (sim > bestSim) { bestSim = sim; best = c; }
    }
    if (best && bestSim >= threshold) best.members.push(i); else clusters.push({ members: [i] });
  });
  return clusters.map(c => {
    const freq = new Map();
    for (const m of c.members) for (const w of new Set(toks[m])) freq.set(w, (freq.get(w) || 0) + 1);
    const terms = [...freq.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([w]) => w);
    const common = terms.filter(w => freq.get(w) >= Math.max(2, Math.ceil(c.members.length / 2)));
    return { ids: c.members.map(m => items[m].id), size: c.members.length, terms: terms.slice(0, 8), label: (common.length ? common : terms).slice(0, 3).join(' ') };
  }).sort((a, b) => b.size - a.size);
}

export async function clusterRequests() {
  const items = await rows(`SELECT id, text FROM custom_requests WHERE created_at > now() - interval '365 days' ORDER BY id`);
  const clusters = clusterTexts(items);
  await tx(async c => {
    await c.query('UPDATE custom_requests SET cluster_id=NULL, cluster_label=NULL');
    await c.query('DELETE FROM request_clusters');
    for (const cl of clusters) {
      const id = (await c.query('INSERT INTO request_clusters(label, terms, size) VALUES ($1,$2,$3) RETURNING id', [cl.label, cl.terms, cl.size])).rows[0].id;
      await c.query('UPDATE custom_requests SET cluster_id=$1, cluster_label=$2 WHERE id = ANY($3)', [id, cl.label, cl.ids]);
    }
  });
  await logAction('scout', 'requests_clustered', { requests: items.length, clusters: clusters.length, repeated: clusters.filter(c => c.size > 1).length });
  return clusters;
}
