// Text helpers shared by scouts, the opportunity builder and the scorer.
import crypto from 'node:crypto';

export const norm = s => String(s || '').toLowerCase().replace(/&amp;/g, '&').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

// Hard IP guard (the validator). Anything matching is never carded as GO.
export const IP_RE = /\b(gta|grand theft|rockstar|nintendo|mario|zelda|pokemon|pikachu|disney|pixar|marvel|avengers|spider ?man|batman|dc comics|star wars|mandalorian|baby yoda|grogu|harry potter|hogwarts|minecraft|fortnite|roblox|playstation|ps5|xbox|call of duty|halo|nfl|nba|mlb|nhl|ncaa|fifa|taylor swift|swiftie|barbie|lego|sanrio|hello kitty|kuromi|stanley|yeti|owala|bluey|labubu|pop mart|squishmallow|stitch|mickey|minnie|frozen|elsa|shrek|sonic|kirby|hot wheels|transformers|peppa|paw patrol|cocomelon|john deere|harley|ferrari|lamborghini|porsche|jeep|ford|chevy|chevrolet|toyota|honda|tesla|apple|iphone|airpods|samsung|galaxy|google pixel|dewalt|milwaukee|makita|ryobi|bambu|prusa|creality)\b/i;
// Brands that are fine as FITMENT ("for Toyota RAV4", "fits DeWalt 20V") but not as product identity.
export const FITMENT_OK = /\b(toyota|honda|ford|jeep|chevy|chevrolet|tesla|apple|iphone|airpods|samsung|galaxy|google pixel|dewalt|milwaukee|makita|ryobi|bambu|prusa|creality|ps5|xbox|playstation|yeti|stanley|owala)\b/i;
const LICENSED = /\b(gta|nintendo|mario|zelda|pokemon|pikachu|disney|pixar|marvel|avengers|spider ?man|batman|dc comics|star wars|mandalorian|grogu|harry potter|hogwarts|minecraft|fortnite|roblox|call of duty|halo|nfl|nba|mlb|nhl|ncaa|fifa|taylor swift|swiftie|barbie|lego|sanrio|hello kitty|kuromi|bluey|labubu|pop mart|squishmallow|stitch|mickey|minnie|frozen|elsa|shrek|sonic|kirby|hot wheels|transformers|peppa|paw patrol|cocomelon)\b/i;

/** low: generic · fitment: names a brand only as compatibility (fine with "fits"/"for") · high: licensed character/team/celebrity */
export function ipRisk(text) {
  const t = String(text || '');
  if (LICENSED.test(t)) return 'high';
  if (FITMENT_OK.test(t)) return 'medium';
  return IP_RE.test(t) ? 'high' : 'low';
}

const STOP = new Set(('a an the and or for with of to in on at by from your my our this that these those is are be it its as new set pack pcs piece pieces ' +
  'gift gifts idea ideas custom personalized handmade 3d printed print printing etsy free shipping best top quality premium sale ' +
  'small large medium mini xl inch in cm mm x 1 2 3 4 5 6 7 8 9 10 lot black white red blue gray grey green').split(' '));

export const tokens = s => norm(s).split(' ').filter(w => w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w));

/** Product title -> short generic keyword (heuristic; the LLM does this better when available). */
export function titleToKeyword(title, max = 4) {
  return tokens(String(title).split(/[|,–—:(]/)[0]).slice(0, max).join(' ');
}

export function jaccard(a, b) {
  const A = new Set(a), B = new Set(b);
  if (!A.size || !B.size) return 0;
  let i = 0; for (const x of A) if (B.has(x)) i++;
  return i / (A.size + B.size - i);
}

// Phrases that signal an unmet need or a product failing its buyer.
const PAIN = [
  /\bwish (there was|it had|it were|they made|someone made)\b/i, /\b(can'?t|cannot|couldn'?t) find\b/i, /\bdoes anyone (make|sell|know)\b/i,
  /\b(broke|snapped|cracked|fell apart|falls? off|keeps? falling|keeps? sliding|rattles?|loose|flimsy|cheap(ly)? made|wobbl)/i,
  /\b(doesn'?t|didn'?t|does not|did not|won'?t) (fit|stay|hold|stick|work|close|line up)\b/i, /\btoo (small|big|large|tight|loose|thin|short|long|heavy)\b/i,
  /\b(annoying|frustrat|useless|waste of money|disappoint|returned it|junk)\b/i, /\bif only\b/i, /\bno (good )?(way|place) to\b/i,
  /\blooking for (a|an|some)\b/i, /\b(would|will) pay\b/i
];
export const painScore = text => PAIN.reduce((n, re) => n + (re.test(text) ? 1 : 0), 0);

export const qhash = s => crypto.createHash('sha1').update(norm(s).slice(0, 300)).digest('hex').slice(0, 16);

/** Cut a long review/post down to the sentence that carries the pain (<= 220 chars). */
export function painQuote(text) {
  const parts = String(text || '').replace(/\s+/g, ' ').split(/(?<=[.!?])\s+/);
  const best = parts.map(p => [painScore(p), p]).sort((a, b) => b[0] - a[0])[0];
  const q = (best && best[0] > 0 ? best[1] : parts[0] || '').trim();
  return q.length > 220 ? q.slice(0, 217) + '…' : q;
}
