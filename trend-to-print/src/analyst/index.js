// Phase 5a: the analyst. Grades every live listing, writes the morning "3 moves", proposes exits
// (retire / discount / redesign / keep, each only on Eric's tap) and writes post-mortems at 30 and 90 days
// that feed back into opportunity scoring and the PC radar's signal weights.
import crypto from 'node:crypto';
import { q, one, rows, tx, logAction } from '../db.js';
import { getSettings } from '../settings.js';
import { etsy, shopId } from '../etsy/client.js';
import { setPrice } from '../launch/index.js';
import { publicUrl } from '../opps/index.js';
import { chatJson, llmAvailable } from '../llm.js';

const esc = s => String(s ?? '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const money = n => `$${Number(n || 0).toFixed(0)}`;
const secret = () => process.env.DASHBOARD_PASSWORD || process.env.TELEGRAM_BOT_TOKEN || process.env.ETSY_SHARED_SECRET || 'dev';
export const exitSig = (id, a) => crypto.createHmac('sha256', secret()).update(`exit:${id}:${a}`).digest('hex').slice(0, 24);
export const exitUrl = (id, a) => `${publicUrl()}/x/${id}/${a}?s=${exitSig(id, a)}`;

// ------------------------------------------------------------------ grading
/**
 * Pure (tested). launching: too new to judge. winner: selling well. dead: judged and no sales.
 * fading: traffic has halved and it barely sells. low_pph: sells but earns too little per print hour.
 */
export function classify(r, s = {}) {
  const judge = s.judge_days ?? 30, exitDays = s.exit_days ?? 60, minPph = s.min_pph ?? 4;
  if (r.days_live < judge) return 'launching';
  if (r.orders_30 >= 3 && (r.pph == null || r.pph >= minPph)) return 'winner';
  if (r.evergreen) return 'steady';
  if (r.days_live >= exitDays && r.orders_60 === 0) return 'dead';
  if (r.views_prev7 >= 20 && r.views_7 < 0.5 * r.views_prev7 && r.orders_30 <= 1) return 'fading';
  if (r.orders_30 >= 2 && r.pph != null && r.pph < minPph) return 'low_pph';
  return 'steady';
}

export async function scorecard() {
  const s = await getSettings();
  const list = await rows(`
    SELECT l.id, l.external_id, l.title, l.price, l.url, l.product_id, l.channel,
           COALESCE(p.evergreen,false) evergreen, p.name product_name,
           GREATEST(0, current_date - COALESCE(l.listed_at, p.launched_at, l.updated_at)::date) days_live,
           COALESCE((SELECT sum(views) FROM listing_stats WHERE listing_id=l.id AND date > current_date-7),0)::int views_7,
           COALESCE((SELECT sum(views) FROM listing_stats WHERE listing_id=l.id AND date > current_date-14 AND date <= current_date-7),0)::int views_prev7,
           COALESCE((SELECT sum(views) FROM listing_stats WHERE listing_id=l.id AND date > current_date-30),0)::int views_30,
           COALESCE((SELECT sum(qty) FROM orders WHERE listing_id=l.id AND status NOT IN ('cancelled','refunded') AND ordered_at > now()-interval '30 days'),0)::int orders_30,
           COALESCE((SELECT sum(qty) FROM orders WHERE listing_id=l.id AND status NOT IN ('cancelled','refunded') AND ordered_at > now()-interval '60 days'),0)::int orders_60,
           COALESCE((SELECT sum(net) FROM orders WHERE listing_id=l.id AND status NOT IN ('cancelled','refunded') AND ordered_at > now()-interval '30 days'),0)::numeric net_30,
           (SELECT COALESCE(actual_pph, expected_pph) FROM product_profit_per_print_hour pp WHERE pp.product_id=l.product_id) pph
    FROM listings l LEFT JOIN products p ON p.id=l.product_id
    WHERE l.status='active'`);
  return list.map(r => ({ ...r, price: r.price == null ? null : Number(r.price), net_30: Number(r.net_30), pph: r.pph == null ? null : Number(r.pph),
    grade: classify(r, { judge_days: s.judge_days, exit_days: s.exit_days, min_pph: s.min_pph }) }));
}

// ------------------------------------------------------------------ morning report
async function totals(fromDays, toDays) {
  return one(`SELECT count(DISTINCT external_order_id)::int orders, COALESCE(sum(qty),0)::int units, COALESCE(sum(gross+shipping_charged),0)::numeric gross, COALESCE(sum(net),0)::numeric net
              FROM orders WHERE status NOT IN ('cancelled','refunded') AND ordered_at >= now() - make_interval(days => $1) AND ordered_at < now() - make_interval(days => $2)`, [fromDays, toDays]);
}

/** Candidate moves ranked by value; the top 3 go in the report. Pure (tested). */
export function rankMoves(ctx) {
  const m = [];
  for (const d of ctx.drafts || []) m.push({ p: 95, text: `Tap Publish on "${d.title}" (draft ready since ${d.age}d).` });
  for (const b of ctx.stalled || []) m.push({ p: 85, text: `${b.what} for "${b.name}" (48h clock ${b.left >= 0 ? `${b.left}h left` : `${-b.left}h past`}).` });
  for (const w of (ctx.cards || []).filter(c => c.grade === 'winner').sort((a, b) => b.net_30 - a.net_30).slice(0, 2))
    m.push({ p: 70 + Math.min(20, w.orders_30), text: `Winner: "${w.title}" sold ${w.orders_30} in 30d${w.pph ? ` at $${w.pph}/print hr` : ''}. Make variants (colors, sizes, other vehicles).` });
  if (ctx.goWaiting > 0) m.push({ p: 65, text: `${ctx.goWaiting} scored GO idea${ctx.goWaiting > 1 ? 's' : ''} waiting for your call. Tap GO or KILL.` });
  for (const f of (ctx.cards || []).filter(c => c.grade === 'fading').slice(0, 2))
    m.push({ p: 55, text: `"${f.title}" traffic fell from ${f.views_prev7} to ${f.views_7} views/wk. New hero photo or seasonal title.` });
  if (ctx.exits > 0) m.push({ p: 50, text: `${ctx.exits} listing${ctx.exits > 1 ? 's' : ''} need a keep/retire call (exit review cards).` });
  for (const l of (ctx.cards || []).filter(c => c.grade === 'low_pph').slice(0, 1))
    m.push({ p: 45, text: `"${l.title}" sells but earns only $${l.pph}/print hr. Raise price or batch more per plate.` });
  if (!m.length) m.push({ p: 10, text: 'Nothing urgent. Queue is set; let it print.' });
  return m.sort((a, b) => b.p - a.p).slice(0, 3).map(x => x.text);
}

export async function analystReport() {
  const cards = await scorecard();
  const [y, d7, p7] = await Promise.all([totals(1, 0), totals(7, 0), totals(14, 7)]);
  const drafts = (await rows(`SELECT title, GREATEST(0, current_date - updated_at::date) age FROM listing_drafts WHERE state='draft' ORDER BY updated_at LIMIT 3`)).map(d => ({ title: String(d.title || '').slice(0, 50), age: d.age }));
  const stalled = (await rows(`SELECT b.stage, COALESCE(b.spec->>'product_name', o.keyword) name, round(extract(epoch FROM b.due_at - now())/3600)::int "left"
                               FROM briefs b LEFT JOIN opportunities o ON o.id=b.opportunity_id
                               WHERE b.stage IN ('designed','printing','printed') AND b.due_at < now() + interval '12 hours' LIMIT 2`))
    .map(b => ({ ...b, what: { designed: 'Start the prototype', printing: 'Finish the prototype print', printed: 'Shoot the photos' }[b.stage] }));
  const goWaiting = Number((await one(`SELECT count(*) n FROM opportunities WHERE status='new' AND verdict='go'`)).n);
  const exits = Number((await one(`SELECT count(*) n FROM exit_reviews WHERE status='proposed'`)).n);
  const grades = cards.reduce((a, c) => (a[c.grade] = (a[c.grade] || 0) + 1, a), {});
  const pct = (a, b) => Number(b) > 0 ? ` (${Number(a) >= Number(b) ? '+' : ''}${Math.round((Number(a) / Number(b) - 1) * 100)}% vs prior wk)` : '';
  const moves = rankMoves({ drafts, stalled, cards, goWaiting, exits });
  const top = cards.filter(c => c.orders_30 > 0).sort((a, b) => b.net_30 - a.net_30).slice(0, 3);
  return [
    `📊 <b>Analyst</b> · yesterday ${y.orders} order${y.orders === 1 ? '' : 's'}, ${money(y.net)} net · 7d ${money(d7.net)} net${pct(d7.net, p7.net)}`,
    `Listings: ${['winner', 'steady', 'launching', 'fading', 'low_pph', 'dead'].filter(g => grades[g]).map(g => `${grades[g]} ${g.replace('_', ' ')}`).join(' · ') || 'none yet'}`,
    top.length ? `Top 30d: ${top.map(t => `${esc(t.title.slice(0, 32))} ${money(t.net_30)}`).join(' · ')}` : '',
    `<b>3 moves today</b>\n${moves.map((t, i) => `${i + 1}. ${esc(t)}`).join('\n')}`
  ].filter(Boolean).join('\n');
}

// ------------------------------------------------------------------ exit manager
/** Propose reviews for dead / fading / low-pph listings (max 2 new per day, never re-asked while snoozed). */
export async function proposeExits({ max = 2 } = {}) {
  const cards = (await scorecard()).filter(c => ['dead', 'fading', 'low_pph'].includes(c.grade) && c.channel === 'etsy');
  const out = [];
  for (const c of cards.sort((a, b) => ({ dead: 0, fading: 1, low_pph: 2 }[a.grade] - { dead: 0, fading: 1, low_pph: 2 }[b.grade]))) {
    if (out.length >= max) break;
    const recent = await one(`SELECT 1 FROM exit_reviews WHERE listing_id=$1 AND (status='proposed' OR snooze_until > now() OR (status IN ('discount','redesign') AND decided_at > now() - interval '45 days'))`, [c.id]);
    if (recent) continue;
    const metrics = { days_live: c.days_live, views_30: c.views_30, views_7: c.views_7, views_prev7: c.views_prev7, orders_30: c.orders_30, orders_60: c.orders_60, pph: c.pph, price: c.price };
    const r = await one(`INSERT INTO exit_reviews(listing_id, product_id, reason, metrics) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id`, [c.id, c.product_id, c.grade, JSON.stringify(metrics)]);
    if (r) out.push({ id: r.id, ...c });
  }
  return out;
}

export const discountPrice = p => Math.max(5, Number((Math.floor(p * 0.85 + 0.01) - 0.01).toFixed(2)));

export function exitCard(e) {
  const why = { dead: `No sales in ${e.orders_60 === 0 ? '60' : '30'} days after ${e.days_live} days live (${e.views_30} views/30d).`,
    fading: `Views fell from ${e.views_prev7} to ${e.views_7} a week; ${e.orders_30} sale(s) in 30d.`,
    low_pph: `Sells (${e.orders_30} in 30d) but earns only $${e.pph}/print hr.` }[e.grade || e.reason];
  return { text: `🪦 <b>Exit review</b>: ${esc(String(e.title).slice(0, 80))}\n${why}\nRetire deactivates it on Etsy (you can reactivate anytime, saves the $0.20 renewal). Discount sets $${discountPrice(e.price || 0)}. Redesign opens a new 48h brief with the buyer complaints.`,
    buttons: [[{ text: '🗑 Retire', url: exitUrl(e.id, 'retire') }, { text: `💲 $${discountPrice(e.price || 0)}`, url: exitUrl(e.id, 'discount') }],
      [{ text: '🔁 Redesign', url: exitUrl(e.id, 'redesign') }, { text: '✋ Keep 60d', url: exitUrl(e.id, 'keep') }]] };
}

export async function decideExit(id, action, actor = 'eric') {
  if (!['retire', 'discount', 'redesign', 'keep'].includes(action)) throw new Error('bad action');
  const e = await one(`SELECT e.*, l.external_id, l.price, l.title, l.product_id lp FROM exit_reviews e JOIN listings l ON l.id=e.listing_id WHERE e.id=$1`, [id]);
  if (!e) throw new Error('not found');
  if (e.status !== 'proposed') return { already: e.status, result: e.result };
  let result;
  if (action === 'retire') {
    await etsy('PATCH', `/application/shops/${await shopId()}/listings/${e.external_id}`, { form: { state: 'inactive' } });
    await q(`UPDATE listings SET status='inactive', updated_at=now() WHERE id=$1`, [e.listing_id]);
    if (e.lp && !(await one(`SELECT 1 FROM listings WHERE product_id=$1 AND status='active' AND id<>$2`, [e.lp, e.listing_id]))) {
      await q(`UPDATE products SET status='retired' WHERE id=$1`, [e.lp]);
      await q(`UPDATE skus SET active=false, restock_max=0 WHERE product_id=$1`, [e.lp]);
    }
    result = 'Deactivated on Etsy; stock and restocks stopped.';
  } else if (action === 'discount') {
    const to = discountPrice(Number(e.price));
    await setPrice(e.external_id, to);
    await q(`UPDATE listings SET price=$2, updated_at=now() WHERE id=$1`, [e.listing_id, to]);
    result = `Price $${Number(e.price)} → $${to}.`;
  } else if (action === 'redesign') {
    const opp = await one(`SELECT o.* FROM products p JOIN briefs b ON b.product_id=p.id JOIN opportunities o ON o.id=b.opportunity_id WHERE p.id=$1 ORDER BY b.id DESC LIMIT 1`, [e.lp]);
    const pains = opp ? (await rows(`SELECT quote FROM pain_points WHERE opportunity_id=$1 ORDER BY frequency DESC LIMIT 5`, [opp.id])).map(p => p.quote) : [];
    const must = [...pains, `Redesign of "${e.title}": ${JSON.stringify(e.metrics)}. Fix what kept it from selling.`];
    const b = await one(`INSERT INTO briefs(opportunity_id, problem, must_haves, price_target, print_limits, due_at, stage_at)
                         VALUES ($1,$2,$3,$4,$5, now() + interval '48 hours', jsonb_build_object('brief', now())) RETURNING id`,
      [opp?.id ?? null, `Redesign: ${opp?.idea || e.title}`, JSON.stringify(must), e.price, JSON.stringify({ max_hours: 6, max_grams: 250 })]);
    result = `New brief #${b.id} queued for the PC designer (48h clock).`;
  } else {
    await q(`UPDATE exit_reviews SET snooze_until = now() + interval '60 days' WHERE id=$1`, [id]);
    result = 'Kept. Not asked again for 60 days.';
  }
  await q(`UPDATE exit_reviews SET status=$2, result=$3, decided_at=now() WHERE id=$1`, [id, action, result]);
  await logAction(actor, 'exit_decided', { id, listing: e.external_id, action, result });
  return { action, result, title: e.title };
}

// ------------------------------------------------------------------ post-mortems
/** Pure (tested). winner: 3+ sales/month or $50+ net; ok: some sales; miss: none. */
export function outcomeOf(a) {
  const perMonth = a.units / Math.max(1, a.days / 30);
  return perMonth >= 3 || a.net / Math.max(1, a.days / 30) >= 50 ? 'winner' : a.units > 0 ? 'ok' : 'miss';
}

export async function runPostmortems() {
  const due = await rows(`
    SELECT p.id product_id, p.name, b.opportunity_id, o.keyword, o.score, o.verdict, o.est_margin, o.window_weeks, o.sources, o.features, b.price_target, b.spec,
           min(l.listed_at) listed_at, cp.checkpoint
    FROM products p JOIN briefs b ON b.product_id=p.id LEFT JOIN opportunities o ON o.id=b.opportunity_id
    JOIN listings l ON l.product_id=p.id AND l.channel='etsy'
    CROSS JOIN (VALUES (30),(90)) cp(checkpoint)
    WHERE l.listed_at IS NOT NULL
    GROUP BY p.id, p.name, b.opportunity_id, o.id, b.price_target, b.spec, cp.checkpoint
    HAVING min(l.listed_at) <= now() - make_interval(days => cp.checkpoint)
       AND NOT EXISTS (SELECT 1 FROM postmortems pm WHERE pm.product_id=p.id AND pm.checkpoint=cp.checkpoint)`);
  const done = [];
  for (const d of due) {
    const a = await one(`SELECT COALESCE(sum(o.qty),0)::int units, COALESCE(sum(o.net),0)::numeric net, COALESCE(avg(o.gross/NULLIF(o.qty,0)),0)::numeric avg_price
                         FROM orders o JOIN listings l ON l.id=o.listing_id WHERE l.product_id=$1 AND o.status NOT IN ('cancelled','refunded') AND o.ordered_at < $2::timestamptz + make_interval(days => $3)`,
      [d.product_id, d.listed_at, d.checkpoint]);
    const v = await one(`SELECT COALESCE(sum(s.views),0)::int views FROM listing_stats s JOIN listings l ON l.id=s.listing_id WHERE l.product_id=$1 AND s.date < ($2::timestamptz + make_interval(days => $3))::date`, [d.product_id, d.listed_at, d.checkpoint]);
    const pp = await one(`SELECT COALESCE(actual_pph, expected_pph) pph FROM product_profit_per_print_hour WHERE product_id=$1`, [d.product_id]);
    const actual = { days: d.checkpoint, units: a.units, net: Number(a.net), avg_price: Number(Number(a.avg_price).toFixed(2)), views: v.views, conversion: v.views ? Number((a.units / v.views).toFixed(4)) : null, pph: pp?.pph == null ? null : Number(pp.pph) };
    const keys = [...new Set([...(d.features?.radar?.keys || []), ...(d.sources || [])])];
    const predicted = { keyword: d.keyword, score: d.score == null ? null : Number(d.score), verdict: d.verdict, est_margin: d.est_margin == null ? null : Number(d.est_margin), window_weeks: d.window_weeks == null ? null : Number(d.window_weeks), price_target: d.price_target == null ? null : Number(d.price_target), signals: keys, etsy_competition: d.features?.etsy?.count ?? null };
    const outcome = outcomeOf(actual);
    let lessons = `${outcome.toUpperCase()}: ${actual.units} sold, $${actual.net.toFixed(0)} net in ${d.checkpoint}d from ${actual.views} views. Predicted score ${predicted.score ?? '?'} from ${keys.join(', ') || 'no signals'}.`;
    if (llmAvailable()) {
      try {
        const r = await chatJson({ maxTokens: 400, system: 'You review product launches for a one-person 3D-print Etsy shop. Reply ONLY with JSON {"lesson":"<one sentence: what to do differently or repeat when scoring similar ideas>"}', user: JSON.stringify({ product: d.name, predicted, actual, outcome }) });
        if (r?.data?.lesson) lessons += ` Lesson: ${String(r.data.lesson).slice(0, 300)}`;
      } catch { /* the numbers are the post-mortem; the lesson is a bonus */ }
    }
    await q(`INSERT INTO postmortems(product_id, opportunity_id, checkpoint, predicted, actual, outcome, lessons) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
      [d.product_id, d.opportunity_id, d.checkpoint, JSON.stringify(predicted), JSON.stringify(actual), outcome, lessons]);
    done.push({ name: d.name, checkpoint: d.checkpoint, outcome, lessons });
  }
  if (done.length) await learnKeyWeights();
  return done;
}

/**
 * Per-signal multiplier from post-mortems: smoothed hit rate with that signal / overall hit rate, clamped 0.6-1.6.
 * Uses the latest checkpoint per product. Pure core in keyWeights (tested).
 */
export function keyWeights(items, prior = 3) {
  const N = items.length, W = items.filter(i => i.win).length;
  const p0 = (W + 1) / (N + 2), out = {};
  const stats = {};
  for (const i of items) for (const k of i.keys) { stats[k] ??= { n: 0, w: 0 }; stats[k].n++; if (i.win) stats[k].w++; }
  for (const [k, s] of Object.entries(stats)) out[k] = Math.round(Math.min(1.6, Math.max(0.6, ((s.w + prior * p0) / (s.n + prior)) / p0)) * 100) / 100;
  return out;
}

export async function learnKeyWeights() {
  const items = (await rows(`SELECT DISTINCT ON (product_id) predicted, outcome FROM postmortems ORDER BY product_id, checkpoint DESC`))
    .map(r => ({ keys: r.predicted?.signals || [], win: r.outcome !== 'miss' }));
  const w = keyWeights(items);
  await q(`INSERT INTO settings(key, value) VALUES ('learned_key_weights', $1) ON CONFLICT (key) DO UPDATE SET value=$1`, [JSON.stringify(w)]);
  return w;
}

/** For the PC radar's own learner: launched products with their signals and results. */
export async function outcomesForRadar() {
  return (await rows(`
    SELECT p.id, o.keyword, o.sources, o.features, min(l.listed_at) listed_on, sum(l.price)/count(*) price,
           (SELECT COALESCE(sum(qty),0) FROM orders x JOIN listings y ON y.id=x.listing_id WHERE y.product_id=p.id AND x.status NOT IN ('cancelled','refunded'))::int sales,
           (SELECT COALESCE(sum(net),0) FROM orders x JOIN listings y ON y.id=x.listing_id WHERE y.product_id=p.id AND x.status NOT IN ('cancelled','refunded'))::numeric revenue,
           p.status, p.name
    FROM products p JOIN briefs b ON b.product_id=p.id JOIN opportunities o ON o.id=b.opportunity_id JOIN listings l ON l.product_id=p.id
    WHERE l.listed_at IS NOT NULL GROUP BY p.id, o.id`)).map(r => ({
    id: `ttp-${r.id}`, keyword: r.keyword, product: r.name, source: 'trend-to-print',
    signals: [...new Set([...(r.features?.radar?.keys || []), ...(r.sources || [])])].join('|'),
    listed_on: new Date(r.listed_on).toISOString().slice(0, 10), channel: 'etsy', price: r.price == null ? '' : Number(r.price).toFixed(2),
    sales: String(r.sales), revenue: Number(r.revenue).toFixed(2), status: r.status === 'retired' ? 'killed' : r.sales >= 3 ? 'winner' : 'listed'
  }));
}
