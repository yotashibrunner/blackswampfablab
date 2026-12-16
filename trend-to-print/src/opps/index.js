// Opportunity engine: signals -> opportunities -> enrichment (Etsy gap, review pains, requests, own sales)
// -> scoring (local LLM / Claude / heuristic) -> go / watch / kill cards.
import crypto from 'node:crypto';
import { q, one, rows, tx, logAction } from '../db.js';
import { getSettings } from '../settings.js';
import { norm, tokens, jaccard, ipRisk, titleToKeyword, qhash, painScore, painQuote } from '../signals/text.js';
import { searchGap, reviewPains } from '../signals/etsy.js';
import { chatJson } from '../llm.js';

const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const r2 = n => Math.round(n * 100) / 100;

// ------------------------------------------------------------------ signals + opportunities
export async function addSignal(s) {
  await q(`INSERT INTO signals(source, entity, metric, value, velocity, url, raw) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [s.source, s.entity, s.metric, s.value ?? null, s.velocity ?? null, s.url ?? null, JSON.stringify(s.raw || {})]);
}

/** Create or merge an opportunity keyed by its normalized keyword. */
/** Same idea, different word order or filler ("cupholder insert rav4" = "rav4 cupholder insert"): reuse the existing keyword. */
export async function canonicalKeyword(kw) {
  const t = tokens(kw);
  if (!t.length) return kw;
  const cands = await rows(`SELECT keyword FROM opportunities WHERE keyword ~ $1 LIMIT 200`, [`\\m(${t.map(w => w.replace(/[^a-z0-9]/g, '')).join('|')})\\M`]);
  let best = null, bestSim = 0;
  for (const c of cands) {
    const sim = jaccard(t, tokens(c.keyword));
    if (sim > bestSim) { bestSim = sim; best = c.keyword; }
  }
  return best && bestSim >= 0.75 ? best : kw;
}

export async function upsertOpportunity({ keyword, idea, source, category, features = {}, launch_date, ip }) {
  let kw = norm(keyword);
  if (!kw || kw.split(' ').length > 8) return null;
  kw = await canonicalKeyword(kw);
  const risk = ip || ipRisk(`${kw} ${idea || ''}`);
  return one(`
    INSERT INTO opportunities(name, keyword, idea, category, sources, features, ip_risk, launch_date, needs_score, updated_at)
    VALUES ($1,$1,$2,$3,ARRAY[$4]::text[],$5,$6,$7,true,now())
    ON CONFLICT (keyword) DO UPDATE SET
      idea = COALESCE(NULLIF(EXCLUDED.idea,''), opportunities.idea),
      category = COALESCE(EXCLUDED.category, opportunities.category),
      sources = (SELECT array_agg(DISTINCT x) FROM unnest(opportunities.sources || EXCLUDED.sources) x),
      features = opportunities.features || EXCLUDED.features,
      ip_risk = CASE WHEN EXCLUDED.ip_risk='high' OR opportunities.ip_risk='high' THEN 'high'
                     WHEN EXCLUDED.ip_risk='medium' OR opportunities.ip_risk='medium' THEN 'medium' ELSE 'low' END,
      launch_date = COALESCE(EXCLUDED.launch_date, opportunities.launch_date),
      needs_score = true, updated_at = now()
    RETURNING *`, [kw, idea || '', category || null, source, JSON.stringify(features), risk, launch_date || null]);
}

export async function addPains(oppId, pains) {
  let n = 0;
  for (const p of pains) {
    const quote = painQuote(p.quote);
    if (!quote || quote.length < 12) continue;
    const r = await q(`INSERT INTO pain_points(opportunity_id, quote, source_url, theme, source, rating, qhash)
                       VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (opportunity_id, qhash) DO UPDATE SET frequency = pain_points.frequency + 1`,
      [oppId, quote, p.url || null, p.theme || null, p.source || null, p.rating ?? null, qhash(quote)]);
    n += r.rowCount;
  }
  return n;
}

// ------------------------------------------------------------------ ingest from trend-radar
/**
 * payload: { candidates:[{keyword, idea, fit, ip_risk, makeable, score, signals[], keys[], competition, trends, links[]}],
 *            launches:[{product, brand, launch_date, date_confidence, accessory_ideas:[{idea, keyword}]}],
 *            pains:[{keyword, quote, url, source, theme}] }
 */
export async function ingestRadar(payload, origin = 'radar') {
  let opps = 0, sig = 0, pains = 0;
  for (const c of payload.candidates || []) {
    if (!c.keyword || c.makeable === false) continue;
    for (const k of c.keys || []) { await addSignal({ source: `${origin}:${k}`, entity: norm(c.keyword), metric: 'seen', value: c.score ?? null, url: c.links?.[0], raw: { signals: c.signals } }); sig++; }
    const o = await upsertOpportunity({
      keyword: c.keyword, idea: c.idea, source: origin, ip: c.ip_risk === 'high' ? 'high' : undefined, category: c.category || null,
      features: { radar: { score: c.score ?? null, fit: c.fit ?? null, keys: c.keys || [], signals: c.signals || [], competition: c.competition || null, trends: c.trends || null, at: new Date().toISOString() } }
    });
    if (o) opps++;
  }
  for (const l of payload.launches || []) {
    for (const a of (l.accessory_ideas || []).slice(0, 3)) {
      const o = await upsertOpportunity({
        keyword: a.keyword || `${l.product} accessory`, idea: a.idea, source: 'launch', launch_date: l.launch_date, category: 'launch',
        features: { launch: { product: `${l.brand || ''} ${l.product}`.trim(), date: l.launch_date, confidence: l.date_confidence || null } }
      });
      if (o) opps++;
    }
  }
  for (const p of payload.pains || []) {
    const o = await upsertOpportunity({ keyword: p.keyword, idea: p.idea || '', source: p.source || 'reddit', features: {} });
    if (o) pains += await addPains(o.id, [p]);
  }
  await logAction(origin, 'ingest', { opportunities: opps, signals: sig, pains });
  return { opportunities: opps, signals: sig, pains };
}

// ------------------------------------------------------------------ internal candidate sources
/** Competitor new listings / favorite surges and repeated custom requests become candidates. */
export async function harvestInternalCandidates() {
  let n = 0;
  const comp = await rows(`SELECT entity, metric, value, url, raw FROM signals WHERE source='competitor' AND metric IN ('new_listing','fav_gain')
                           AND seen_at > now() - interval '2 days'`);
  for (const s of comp) {
    const kw = titleToKeyword(s.entity);
    if (kw.split(' ').length < 2) continue;
    if (await upsertOpportunity({ keyword: kw, idea: '', source: 'competitor', features: { competitor: { title: s.entity, metric: s.metric, value: s.value, url: s.url, shop: s.raw?.shop } } })) n++;
  }
  const clusters = await rows(`SELECT * FROM request_clusters WHERE size >= 2`);
  for (const c of clusters) {
    const o = await upsertOpportunity({ keyword: c.label, idea: '', source: 'requests', category: 'custom', features: { requests: { size: c.size, terms: c.terms } } });
    if (o) {
      await q('UPDATE request_clusters SET opportunity_id=$2 WHERE id=$1', [c.id, o.id]); n++;
      const ex = await rows(`SELECT text FROM custom_requests WHERE cluster_id=$1 ORDER BY id DESC LIMIT 3`, [c.id]);
      await addPains(o.id, ex.map(e => ({ quote: e.text, source: 'request' })));
    }
  }
  const s = await getSettings();
  for (const kw of s.seed_keywords || []) if (await upsertOpportunity({ keyword: kw, source: 'seed', features: {} })) n++;
  return n;
}

// ------------------------------------------------------------------ enrichment
export async function enrich({ limit = 40, staleDays = 3, ids } = {}) {
  const list = ids?.length
    ? await rows(`SELECT * FROM opportunities WHERE id = ANY($1)`, [ids])
    : await rows(`SELECT * FROM opportunities WHERE status IN ('new','watch','go')
                    AND (features->'etsy' IS NULL OR (features->'etsy'->>'at')::timestamptz < now() - make_interval(days => $2))
                  ORDER BY updated_at DESC LIMIT $1`, [limit, staleDays]);
  const clusters = await rows('SELECT id, label, terms, size FROM request_clusters');
  const own = await rows(`SELECT p.name, sum(o.qty) AS units FROM orders o JOIN skus s ON s.id=o.sku_id JOIN products p ON p.id=s.product_id
                          WHERE o.ordered_at > now() - interval '90 days' AND o.status NOT IN ('cancelled','refunded') GROUP BY p.name`);
  let done = 0, errors = 0;
  for (const o of list) {
    const f = {};
    try {
      const g = await searchGap(o.keyword);
      f.etsy = { at: new Date().toISOString(), count: g.count, fav_median: g.fav_median, price_median: g.price_median, price_p25: g.price_p25, weakness: g.weakness, gap: g.gap, top: g.top.slice(0, 3) };
      const pains = await reviewPains(g.top, { maxListings: 4 });
      await addPains(o.id, pains.slice(0, 8));
      const prev = o.features?.etsy;
      if (prev?.count) f.etsy.count_growth = r2(g.count / prev.count);
      await addSignal({ source: 'etsy_gap', entity: o.keyword, metric: 'gap', value: g.gap, raw: { count: g.count, fav: g.fav_median, weakness: g.weakness } });
    } catch (e) { errors++; f.etsy_error = e.message.slice(0, 160); }
    const kt = tokens(o.keyword);
    const match = clusters.map(c => ({ c, s: jaccard(kt, c.terms) })).filter(x => x.s >= 0.34).sort((a, b) => b.s - a.s)[0];
    if (match) f.requests = { size: match.c.size, label: match.c.label };
    const mine = own.filter(p => jaccard(kt, tokens(p.name)) >= 0.34);
    if (mine.length) f.own_sales = { units_90d: mine.reduce((a, p) => a + Number(p.units), 0), products: mine.map(p => p.name).slice(0, 3) };
    await q(`UPDATE opportunities SET features = features || $2::jsonb, needs_score = true, updated_at = now() WHERE id=$1`, [o.id, JSON.stringify(f)]);
    done++;
  }
  await logAction('scout', 'enriched', { opportunities: done, etsy_errors: errors });
  return { enriched: done, errors };
}

// ------------------------------------------------------------------ scoring
const KEY_W = { google_trend: 0.22, google_rising: 0.22, youtube: 0.2, amazon: 0.2, makerworld: 0.12, thingiverse: 0.1, repeat: 0.1, reddit: 0.15, launch: 0.25, competitor: 0.12, requests: 0.18 };

/** Deterministic score so the digest works with no LLM at all. Pure (tested). */
export function heuristicScore(o, painCount = 0, learned = {}) {
  const f = o.features || {};
  const keys = new Set([...(f.radar?.keys || []), ...(o.sources || []).filter(s => s in KEY_W)]);
  if (f.launch) keys.add('launch');
  if (f.requests?.size >= 2) keys.add('requests');
  // learned: per-signal multipliers from launch post-mortems (Phase 5)
  let momentum = [...keys].reduce((a, k) => a + (KEY_W[k] || 0.05) * (Number(learned[k]) || 1), 0);
  if (f.etsy?.count_growth > 1.15) momentum += 0.1;
  const daysToLaunch = f.launch?.date ? (new Date(f.launch.date) - Date.now()) / 864e5 : null;
  if (daysToLaunch != null && daysToLaunch >= -14 && daysToLaunch <= 75) momentum += 0.15;
  const gapN = f.etsy ? clamp(Math.log10(1 + f.etsy.gap) / 1.5) : 0.35;
  const comp = f.etsy?.count;
  const compAdj = comp == null ? 0 : comp > 60000 ? -0.15 : comp > 15000 ? -0.05 : comp < 2000 ? 0.08 : 0;
  const painN = clamp(painCount * 0.05, 0, 0.25);
  const fit = f.radar?.fit ?? 0.6;
  const price = f.etsy?.price_median;
  const priceAdj = price == null ? 0 : price < 8 ? -0.1 : price > 15 && price < 70 ? 0.05 : 0;
  let score = 100 * clamp(0.38 * clamp(momentum) + 0.27 * gapN + 0.15 * (painN / 0.25) + 0.2 * fit + compAdj + priceAdj);
  if (o.ip_risk === 'high' || isGeneric(o.keyword)) score = 0;
  score = Math.round(score);
  const verdict = o.ip_risk === 'high' || isGeneric(o.keyword) ? 'kill' : score >= 62 ? 'go' : score >= 40 ? 'watch' : 'kill';
  const window_weeks = daysToLaunch != null ? Math.max(4, Math.round((Math.max(0, daysToLaunch) + 70) / 7))
    : keys.has('google_trend') || keys.has('google_rising') || keys.has('amazon') ? 6 : keys.has('requests') ? 26 : 12;
  return { score, verdict, window_weeks, keys: [...keys] };
}

const SYSTEM = `You score product opportunities for Black Swamp Fab Lab: a one-person 3D-print farm in Toledo, Ohio
(Bambu X2D, H2S and X1C printers, multicolor; PLA/PETG/ASA/TPU; a 3D scanner; sells on Etsy, its own site, TikTok Shop, Facebook).
The only goal is money. Every category is fair game: toys, fidgets, flexi/articulated figures, party favors and classroom packs,
desk buddies, personalized name items, home decor, kitchen, pets, gaming, seasonal, car and truck parts, organizers.
Rank by expected profit: demand x sales volume x margin per print hour x how fast it can launch. Cheap fast prints that sell by the
hundreds (multipacks, personalized $5-15 impulse items) beat slow $40 items. Seasonal spikes count if there is time to launch before them.
Etsy only allows the shop's OWN designs, so the idea must be an original take (never a copy of a known model).
Never: licensed characters, logos, team or celebrity names. Brand names are OK only as fitment ("for RAV4").
For each opportunity decide GO (design it this week), WATCH (promising, check again), or KILL. Be decisive and skeptical:
at most a third should be GO. Use the evidence given; don't invent numbers.
Reply ONLY with a JSON array: [{"id":<id>,"score":0-100,"verdict":"go|watch|kill","window_weeks":<int weeks the trend will sell>,
"est_price":<usd>,"est_margin":<0-1 share of price kept after fees+filament>,"ip_risk":"low|medium|high",
"idea":"<the specific product to make, one line>","rationale":"<one line: why>"}]`;

export function scoringPrompt(items, track = []) {
  const lines = items.map(o => {
    const f = o.features || {};
    return JSON.stringify({
      id: o.id, keyword: o.keyword, idea: o.idea || undefined, sources: o.sources,
      signals: f.radar?.signals, radar_fit: f.radar?.fit,
      etsy: f.etsy && { listings: f.etsy.count, median_favorites_top: f.etsy.fav_median, median_price: f.etsy.price_median, weak_results_share: f.etsy.weakness, listing_growth: f.etsy.count_growth },
      launch: f.launch, custom_requests: f.requests?.size, our_sales_90d: f.own_sales?.units_90d, competitor: f.competitor && { metric: f.competitor.metric, value: f.competitor.value },
      pains: (o.pains || []).slice(0, 4), heuristic_score: o.heuristic?.score
    });
  });
  const record = track.length ? `\n\nTrack record of this shop's past launches (learn from it; signals that keep missing deserve less weight):\n${track.join('\n')}` : '';
  return { system: SYSTEM + record, user: `Opportunities:\n${lines.join('\n')}` };
}

export async function loadForScoring({ limit = 25, onlyNeeds = true } = {}) {
  const list = await rows(`SELECT * FROM opportunities WHERE status IN ('new','watch','go') ${onlyNeeds ? 'AND needs_score' : ''}
                           ORDER BY updated_at DESC LIMIT $1`, [limit]);
  const learned = (await one(`SELECT value FROM settings WHERE key='learned_key_weights'`))?.value || {};
  for (const o of list) {
    o.pains = (await rows(`SELECT quote FROM pain_points WHERE opportunity_id=$1 ORDER BY frequency DESC, rating NULLS LAST, id LIMIT 4`, [o.id])).map(p => p.quote);
    o.heuristic = heuristicScore(o, o.pains.length, learned);
  }
  return list;
}

/** Post-mortem lines for the scorer prompt (latest checkpoint per launched product). */
export async function scoringTrack(limit = 8) {
  return (await rows(`SELECT * FROM (SELECT DISTINCT ON (product_id) predicted, actual, outcome, lessons, created_at FROM postmortems ORDER BY product_id, checkpoint DESC) t ORDER BY created_at DESC LIMIT $1`, [limit]))
    .map(r => `${r.predicted?.keyword}: ${r.outcome} (${r.actual?.units} sold in ${r.actual?.days}d; signals ${(r.predicted?.signals || []).join('+') || 'none'})${/Lesson:/.test(r.lessons || '') ? ' ' + r.lessons.split('Lesson:')[1].trim() : ''}`);
}

// Search phrases that aren't a product ("funny christmas gift", "unique gift ideas", "3d printed").
const GENERIC = /^(?:3d[ -]?print(?:ed|ing|s)?(?: (?:ideas?|stuff|things|gifts?|accessories|projects?))?|(?:unique |cool |cheap |best |good |funny )?(?:christmas |holiday |birthday )?(?:gift|present)s?(?: ideas?)?(?: for \w+)?|(?:unique |cool |fun )?\w+ ideas?|things to (?:3d )?print|what to (?:3d )?print)$/i;
export const isGeneric = kw => GENERIC.test(String(kw || '').trim());

/**
 * Guardrails on the model's verdict. Pure (tested). The local model calls almost everything GO with "low competition",
 * so the rule-based score is blended in and hard limits apply: generic phrases die, crowded markets can't be GO.
 */
export function guardVerdict(o, r, h) {
  const count = o.features?.etsy?.count;
  let score = Math.round(0.5 * clamp(Number(r.score) || 0, 0, 100) + 0.5 * (h?.score ?? Number(r.score) ?? 0));
  let verdict = ['go', 'watch', 'kill'].includes(r.verdict) ? r.verdict : 'watch';
  const why = [];
  if (isGeneric(o.keyword)) { verdict = 'kill'; score = Math.min(score, 15); why.push('not a specific product'); }
  if (count != null && count > 20000 && verdict === 'go') { verdict = 'watch'; score = Math.min(score, 55); why.push(`${count.toLocaleString('en-US')} Etsy listings`); }
  if (verdict === 'go' && score < 62) verdict = score >= 40 ? 'watch' : 'kill';
  if (verdict === 'go' && h?.verdict === 'kill') { verdict = 'watch'; why.push('signals too weak'); }
  return { score, verdict, why };
}

/** Apply model scores. The IP validator and the rule-based guardrails always run after the model. */
export async function applyScores(results, scorer) {
  let n = 0;
  for (const r of results || []) {
    const o = await one('SELECT * FROM opportunities WHERE id=$1', [Number(r.id)]);
    if (!o) continue;
    const ipFinal = [o.ip_risk, r.ip_risk, ipRisk(`${o.keyword} ${r.idea || ''}`)].includes('high') ? 'high'
      : [o.ip_risk, r.ip_risk].includes('medium') ? 'medium' : 'low';
    let verdict, score, rationale = String(r.rationale || '');
    if (scorer === 'heuristic') { verdict = ['go', 'watch', 'kill'].includes(r.verdict) ? r.verdict : 'watch'; score = clamp(Number(r.score) || 0, 0, 100); }
    else {
      const g = guardVerdict(o, r, heuristicScore(o, 0, {}));
      ({ verdict, score } = g);
      if (g.why.length) rationale = `${rationale} [capped: ${g.why.join(', ')}]`.trim();
    }
    if (ipFinal === 'high') { verdict = 'kill'; score = Math.min(score, 10); }
    await q(`UPDATE opportunities SET score=$2, verdict=$3, window_weeks=$4, est_margin=$5, ip_risk=$6,
               idea=COALESCE(NULLIF($7,''), idea), rationale=$8, scorer=$9, scored_at=now(), needs_score=false,
               features = features || jsonb_build_object('est_price', $10::numeric)
             WHERE id=$1`,
      [o.id, score, verdict, r.window_weeks ?? null, r.est_margin != null ? clamp(Number(r.est_margin)) : null, ipFinal,
       String(r.idea || '').slice(0, 300), (rationale ?? String(r.rationale || '')).slice(0, 400), scorer, r.est_price ?? null]);
    n++;
  }
  return n;
}

export async function scoreHeuristic(list) {
  return applyScores(list.map(o => ({ id: o.id, ...o.heuristic, ip_risk: o.ip_risk,
    rationale: `rule-based: ${o.heuristic.keys.join(', ') || 'no momentum signals'}${o.features?.etsy ? `, ${o.features.etsy.count} Etsy listings, gap ${o.features.etsy.gap}` : ''}` })), 'heuristic');
}

/** Server-side scoring: LLM if this process can reach one, else heuristic. */
export async function scorePending({ limit = 40 } = {}) {
  const list = await loadForScoring({ limit });
  if (!list.length) return { scored: 0 };
  const track = await scoringTrack();
  for (let i = 0; i < list.length; i += 12) {
    const batch = list.slice(i, i + 12);
    let out = null;
    try { out = await chatJson(scoringPrompt(batch, track)); } catch (e) { console.error('scorer LLM failed, using heuristic:', e.message); }
    if (out && Array.isArray(out.data)) {
      await applyScores(out.data, out.scorer);
      const missed = batch.filter(o => !out.data.some(r => Number(r.id) === o.id));
      if (missed.length) await scoreHeuristic(missed);
    } else await scoreHeuristic(batch);
  }
  return { scored: list.length };
}

// ------------------------------------------------------------------ cards + decisions
const secret = () => process.env.DASHBOARD_PASSWORD || process.env.TELEGRAM_BOT_TOKEN || process.env.ETSY_SHARED_SECRET || 'dev';
export const decisionSig = (id, v) => crypto.createHmac('sha256', secret()).update(`decide:${id}:${v}`).digest('hex').slice(0, 24);
export const publicUrl = () => (process.env.PUBLIC_URL || (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : 'http://localhost:3000')).replace(/\/$/, '');
export const decisionUrl = (id, v) => `${publicUrl()}/d/${id}/${v}?s=${decisionSig(id, v)}`;

export async function decide(id, verdict, actor = 'eric') {
  if (!['go', 'watch', 'kill'].includes(verdict)) throw new Error('bad verdict');
  return tx(async c => {
    const o = (await c.query(`UPDATE opportunities SET status=$2, decided_at=now() WHERE id=$1 RETURNING *`, [id, verdict])).rows[0];
    if (!o) throw new Error('not found');
    if (verdict === 'go' && !(await c.query('SELECT 1 FROM briefs WHERE opportunity_id=$1', [id])).rowCount) {
      const pains = (await c.query(`SELECT quote FROM pain_points WHERE opportunity_id=$1 ORDER BY frequency DESC LIMIT 5`, [id])).rows.map(p => p.quote);
      await c.query(`INSERT INTO briefs(opportunity_id, problem, must_haves, price_target, print_limits, due_at, stage_at)
                     VALUES ($1,$2,$3,$4,$5, now() + interval '48 hours', jsonb_build_object('brief', now()))`, [id, o.idea || o.keyword, JSON.stringify(pains),
        o.features?.est_price ?? o.features?.etsy?.price_median ?? null, JSON.stringify({ max_hours: 6, max_grams: 250 })]);
    }
    await c.query(`INSERT INTO action_log(actor, action, detail) VALUES ($1,'opportunity_decided',$2)`, [actor, { id, keyword: o.keyword, verdict }]);
    return o;
  });
}

export async function pickForDigest({ size } = {}) {
  const s = await getSettings();
  const n = size || s.digest_size || 8;
  const list = await rows(`
    SELECT * FROM opportunities
    WHERE status='new' AND scored_at IS NOT NULL AND verdict IN ('go','watch') AND ip_risk <> 'high'
      AND (carded_at IS NULL OR carded_at < now() - interval '7 days')
    ORDER BY (verdict='go') DESC, score DESC NULLS LAST LIMIT $1`, [n]);
  for (const o of list) o.pains = await rows(`SELECT quote, source, rating FROM pain_points WHERE opportunity_id=$1 ORDER BY frequency DESC, (source='request') DESC, rating NULLS LAST, id LIMIT 2`, [o.id]);
  return list;
}

const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const k = n => n >= 1e6 ? `${Math.round(n / 1e5) / 10}M` : n >= 1e3 ? `${Math.round(n / 100) / 10}k` : String(n);

export function cardText(o) {
  const f = o.features || {};
  const badge = o.verdict === 'go' ? '🟢 GO' : '🟡 WATCH';
  const days = f.launch?.date ? Math.round((new Date(f.launch.date) - Date.now()) / 864e5) : null;
  const why = [
    ...(f.radar?.signals || []).slice(0, 3),
    f.launch && `${f.launch.product} ${days >= 0 ? `launches in ${days}d` : `launched ${-days}d ago`}`,
    f.requests?.size >= 2 && `${f.requests.size} custom requests`,
    f.competitor && `competitor ${f.competitor.metric === 'fav_gain' ? `+${f.competitor.value} favorites` : 'new listing'}`,
    f.own_sales && `we sold ${f.own_sales.units_90d} similar in 90d`
  ].filter(Boolean);
  const etsy = f.etsy ? `🏪 Etsy: ${k(f.etsy.count)} listings · top ♥ ${f.etsy.fav_median} · median $${f.etsy.price_median} · ${Math.round(f.etsy.weakness * 100)}% weak results` : null;
  return [
    `${badge} <b>${esc(o.keyword)}</b> · ${Math.round(o.score)}/100`,
    o.idea ? `💡 ${esc(o.idea)}` : null,
    why.length ? `📈 ${esc(why.join(' · '))}` : null,
    etsy,
    o.window_weeks ? `⏳ window ~${o.window_weeks} wk${o.est_margin ? ` · margin ~${Math.round(o.est_margin * 100)}%` : ''}${f.est_price ? ` · ~$${f.est_price}` : ''}` : null,
    ...o.pains.map(p => `💬 “${esc(p.quote)}”${p.source === 'etsy_review' && p.rating ? ` (${p.rating}★)` : p.source === 'request' ? ' (custom request)' : p.source ? ` (${esc(p.source)})` : ''}`),
    o.rationale ? `<i>${esc(o.rationale)}</i>` : null,
    o.ip_risk === 'medium' ? '⚠️ brand name: list as "fits …" only' : null
  ].filter(Boolean).join('\n');
}

export const cardButtons = o => [[
  { text: '✅ Go', url: decisionUrl(o.id, 'go') }, { text: '👀 Watch', url: decisionUrl(o.id, 'watch') }, { text: '🗑 Kill', url: decisionUrl(o.id, 'kill') }
]];

export async function sendDigest(send, { force = false } = {}) {
  const day = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  if (!force) {
    const claimed = await one('INSERT INTO alerts_sent(dedupe_key) VALUES ($1) ON CONFLICT DO NOTHING RETURNING 1', [`opps:${day}`]);
    if (!claimed) return { sent: 0, skipped: 'already sent today' };
  }
  const list = await pickForDigest();
  const totals = await one(`SELECT count(*) FILTER (WHERE updated_at > now() - interval '1 day') AS fresh, count(*) FILTER (WHERE status='go') AS go_total,
                            count(*) FILTER (WHERE status='new' AND verdict='kill' AND scored_at > now() - interval '1 day') AS auto_killed FROM opportunities`);
  await send(`🎯 <b>Opportunities</b> · ${list.length} card(s) · ${totals.fresh} looked at today, ${totals.auto_killed} auto-killed\nTap Go / Watch / Kill on each card. Go creates a design brief.`);
  for (const o of list) {
    await send(cardText(o), { buttons: cardButtons(o) });
    await q('UPDATE opportunities SET carded_at=now() WHERE id=$1', [o.id]);
  }
  await logAction('scorer', 'digest_sent', { cards: list.length });
  return { sent: list.length };
}
