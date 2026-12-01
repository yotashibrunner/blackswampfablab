'use strict';
// Trend radar: what is rising this week, and is there room on Etsy for a simple print that rides it?
//  1. Every few hours: collect Google "trending now" searches (US) into a 7-day log.
//  2. Monday: if ANTHROPIC_API_KEY is set, Claude turns the week's trends into IP-safe product ideas
//     (no brands, games, characters, celebrities), mapped to an existing template where possible.
//  3. Every idea keyword + a watchlist for our own products + seasonal keywords is checked on Etsy:
//     active listing count (competition), median favorites of the top results (demand),
//     week-over-week change in listing count (sellers piling in = demand rising).
//  4. One Telegram message with the ranked results.
const { getSetting, setSetting } = require('./db');
const T = require('./templates');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const h = s => String(s ?? '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const median = a => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// keywords buyers type for things we already sell
const WATCH = {
  neon_keychain: ['neon keychain', 'gamer tag keychain'],
  gamer_hook: ['headset hook', 'controller holder'],
  pet_tag: ['3d printed pet tag'],
  name_keychain: ['name keychain'],
  desk_plate: ['teacher desk name plate'],
  door_sign: ['kids door sign'],
  plant_markers: ['plant markers personalized'],
  cake_topper: ['custom cake topper'],
  couples_keychain: ['couples keychain'],
  gi_ornament: ['karate ornament'],
  bag_charm: ['sports bag tag'],
  badge_buddy: ['badge buddy'],
  bookmark: ['personalized bookmark'],
};
// month (1-12) -> seasonal searches worth checking ~6-8 weeks ahead
const SEASON = {
  1: ['valentines keychain', 'galentines gift'], 2: ['valentines keychain', 'st patricks day gift'],
  3: ['easter basket tag', 'mothers day keychain'], 4: ['mothers day keychain', 'graduation gift 2027', 'teacher appreciation gift'],
  5: ['graduation gift 2027', 'fathers day keychain', 'teacher appreciation gift'], 6: ['fathers day keychain', 'back to school name tag'],
  7: ['back to school name tag', 'backpack name tag'], 8: ['backpack name tag', 'teacher name sign', 'halloween keychain'],
  9: ['halloween keychain', 'personalized christmas ornament'], 10: ['personalized christmas ornament', 'stocking stuffer gamer'],
  11: ['stocking stuffer gamer', 'personalized christmas ornament', 'new years cake topper'], 12: ['new years cake topper', 'valentines keychain'],
};
// last-line IP guard on Claude's ideas (it is told the same thing)
const IP = /\b(gta|grand theft|rockstar|nintendo|mario|zelda|pokemon|pikachu|disney|marvel|dc comics|star wars|minecraft|fortnite|roblox|playstation|xbox|call of duty|nfl|nba|mlb|nhl|taylor swift|swiftie|barbie|lego|sanrio|hello kitty|stanley|bluey|labubu)\b/i;

// ---------- 1. collect Google trending searches ----------
async function collect() {
  const r = await fetch('https://trends.google.com/trending/rss?geo=US', { headers: { 'User-Agent': 'Mozilla/5.0 BSFL-trend-radar' } });
  if (!r.ok) throw new Error('Google Trends RSS ' + r.status);
  const xml = await r.text();
  const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(m => {
    const g = t => (m[1].match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`)) || [])[1] || '';
    return { q: g('title').replace(/<!\[CDATA\[|\]\]>/g, '').trim(), traffic: parseInt(g('ht:approx_traffic').replace(/\D/g, ''), 10) || 0 };
  }).filter(i => i.q);
  const log = JSON.parse(getSetting('trend_log') || '{}'), now = Date.now();
  for (const i of items) { const e = log[i.q.toLowerCase()] || { q: i.q, first: now, max: 0, seen: 0 }; e.max = Math.max(e.max, i.traffic); e.seen++; e.last = now; log[i.q.toLowerCase()] = e; }
  for (const k of Object.keys(log)) if (now - log[k].last > 8 * 86400e3) delete log[k];
  setSetting('trend_log', JSON.stringify(log));
  return items.length;
}
const weekTrends = () => Object.values(JSON.parse(getSetting('trend_log') || '{}')).sort((a, b) => (b.max * b.seen) - (a.max * a.seen)).slice(0, 60);

// ---------- 2. Claude: trends -> IP-safe product ideas ----------
async function ideas(trends) {
  const key = (process.env.ANTHROPIC_API_KEY || '').trim();
  if (!key || !trends.length) return [];
  const tpls = Object.entries(T.TEMPLATES).filter(([k]) => !/node|tdeck|light_box/.test(k)).map(([k, t]) => `${k}: ${t.name}`).join('\n');
  const prompt = `I sell simple personalized 2-3 color 3D-printed items on Etsy (flat, under 25 cm, print in under 2 hours). My templates:\n${tpls}\n\n` +
    `Searches trending in the US this week (approx. peak searches):\n${trends.map(t => `- ${t.q} (${t.traffic || t.max})`).join('\n')}\n\n` +
    `Pick up to 6 trends that a small, quick print could ride (a vibe, aesthetic, hobby, event, season, meme phrase, fandom-adjacent style). ` +
    `HARD RULE: no trademarks, brand, game, team, show or celebrity names, characters, logos or copyrighted phrases in the product or its keywords. ` +
    `Capture the style generically (e.g. "retro 80s neon gamer tag", not a game title). Skip news, deaths, politics, sports scores. ` +
    `Prefer ideas that fit an existing template; otherwise template "new" with a one-line build note.\n` +
    `Reply with JSON only: [{"trend":"…","idea":"…","template":"<key or new>","note":"…","keywords":["etsy search 1","etsy search 2"]}]`;
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5', max_tokens: 1500, messages: [{ role: 'user', content: prompt }] }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('Claude ' + r.status + ': ' + (j.error?.message || ''));
  const txt = (j.content || []).map(c => c.text || '').join('');
  let arr = []; try { arr = JSON.parse(txt.slice(txt.indexOf('['), txt.lastIndexOf(']') + 1)); } catch { return []; }
  return arr.filter(i => i && i.idea && Array.isArray(i.keywords))
    .map(i => ({ ...i, keywords: i.keywords.filter(k => !IP.test(k)).slice(0, 2) }))
    .filter(i => !IP.test(i.idea) && i.keywords.length).slice(0, 6);
}

// ---------- 3. Etsy competition / demand ----------
async function etsyCheck(etsyGet, kw) {
  const j = await etsyGet(`/listings/active?keywords=${encodeURIComponent(kw)}&limit=25&sort_on=score`);
  const favs = (j.results || []).map(l => l.num_favorers || 0);
  return { kw, count: j.count || 0, fav: median(favs) };
}
// favorites per log10(listings): high = buyers care and the shelf is not packed
const score = r => r.fav / Math.max(1, Math.log10(Math.max(10, r.count)));
const k = n => n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'k' : String(n);

async function radar({ etsyGet, send }) {
  try { await collect(); } catch (e) { console.warn('trend collect', e.message); }
  const trends = weekTrends();
  let idea = [], ideaErr = '';
  try { idea = await ideas(trends.slice(0, 40)); } catch (e) { ideaErr = e.message; }

  const prev = JSON.parse(getSetting('trend_counts') || '{}'), snap = {};
  const check = async kw => {
    const key = kw.toLowerCase();
    if (snap[key]) return snap[key];
    try { const r = await etsyCheck(etsyGet, kw); r.wow = prev[key] ? (r.count - prev[key]) / prev[key] : null; snap[key] = r; await sleep(150); return r; }
    catch (e) { return { kw, err: e.message }; }
  };
  const ideaRows = [];
  for (const i of idea) { const rs = []; for (const kw of i.keywords) rs.push(await check(kw)); ideaRows.push({ ...i, rs }); }
  const own = [];
  for (const [tpl, kws] of Object.entries(WATCH)) for (const kw of kws) own.push({ tpl, ...(await check(kw)) });
  const month = new Date().getMonth() + 1, seasonal = [];
  for (const kw of [...new Set([...(SEASON[month] || []), ...(SEASON[month % 12 + 1] || [])])]) seasonal.push(await check(kw));
  setSetting('trend_counts', JSON.stringify({ ...prev, ...Object.fromEntries(Object.entries(snap).filter(([, r]) => !r.err).map(([q, r]) => [q, r.count])) }));

  const wow = r => r.wow == null ? '' : ` ${r.wow >= 0 ? '▲' : '▼'}${Math.abs(r.wow * 100).toFixed(0)}%`;
  const fmt = r => r.err ? `${h(r.kw)}: ⚠️ ${h(r.err.slice(0, 60))}` : `${h(r.kw)}: ${k(r.count)} listings · ${r.fav}♥ median${wow(r)}`;
  const flag = r => !r.err && r.fav >= 50 && r.count < 20000 ? '🟢 ' : !r.err && r.count > 100000 ? '🔴 ' : '';
  const parts = ['📡 <b>Trend radar</b>'];
  if (ideaRows.length) {
    parts.push('<b>Ride these</b>\n' + ideaRows.sort((a, b) => Math.max(0, ...b.rs.map(r => r.err ? 0 : score(r))) - Math.max(0, ...a.rs.map(r => r.err ? 0 : score(r))))
      .map(i => `• <b>${h(i.idea)}</b> (${h(i.trend)}) → ${i.template === 'new' ? 'new: ' + h(i.note || '') : '<code>' + h(i.template) + '</code>'}\n   ${i.rs.map(r => flag(r) + fmt(r)).join('\n   ')}`).join('\n'));
  } else {
    parts.push(trends.length ? '<b>Trending searches</b> (set ANTHROPIC_API_KEY on Railway for product ideas' + (ideaErr ? ': ' + h(ideaErr.slice(0, 80)) : '') + ')\n' +
      trends.slice(0, 15).map(t => `• ${h(t.q)} (${k(t.max)})`).join('\n') : '<i>No Google trends collected yet. They build up over the week.</i>');
  }
  parts.push('<b>Coming season</b>\n' + seasonal.map(r => flag(r) + fmt(r)).join('\n'));
  parts.push('<b>Your products</b>\n' + own.sort((a, b) => (b.err ? -1 : score(b)) - (a.err ? -1 : score(a))).map(r => flag(r) + fmt(r)).join('\n'));
  parts.push('🟢 buyers care, shelf not crowded · 🔴 crowded: win on photos/price, not search\n▲ = more listings than last week (sellers piling in)');
  const text = parts.join('\n\n');
  // Telegram caps a message at 4096 chars; split on line breaks so HTML tags stay whole
  let chunk = '';
  for (const line of text.split('\n')) { if (chunk.length + line.length > 3900) { await send(chunk); chunk = ''; } chunk += (chunk ? '\n' : '') + line; }
  if (chunk) await send(chunk);
  return { ideas: ideaRows.length, trends: trends.length, checked: Object.keys(snap).length };
}

module.exports = { collect, radar, weekTrends };
