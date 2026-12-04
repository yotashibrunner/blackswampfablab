// Drawing photo -> cookie cutter outline + inner stamp lines.
// Pipeline: grayscale, flatten paper lighting, threshold ink, drop specks and
// anything touching the photo edge, close gaps until the drawing is one piece,
// fill it -> silhouette; interior ink -> stamp lines. Contours by marching squares.
const sharp = require('sharp');

const MAXPX = 700;

function otsu(vals) {
  const hist = new Array(256).fill(0); for (const v of vals) hist[v]++;
  const n = vals.length; let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sB = 0, wB = 0, best = 0, th = 0;
  for (let t = 0; t < 256; t++) {
    wB += hist[t]; if (!wB) continue; const wF = n - wB; if (!wF) break;
    sB += t * hist[t]; const mB = sB / wB, mF = (sum - sB) / wF, v = wB * wF * (mB - mF) ** 2;
    if (v > best) { best = v; th = t; }
  }
  return th;
}

// 4-connected components of mask (Uint8 0/1). Returns { lab: Int32Array, comps: [{ id, n, edge }] }
function components(mask, W, H, margin = 0) {
  const lab = new Int32Array(W * H).fill(-1), comps = [], q = new Int32Array(W * H);
  for (let s = 0; s < W * H; s++) {
    if (!mask[s] || lab[s] >= 0) continue;
    const id = comps.length; let qh = 0, qt = 0, n = 0, edge = false; q[qt++] = s; lab[s] = id;
    while (qh < qt) {
      const p = q[qh++], x = p % W, y = (p / W) | 0; n++;
      if (x <= margin || y <= margin || x >= W - 1 - margin || y >= H - 1 - margin) edge = true;
      for (const r of [x > 0 ? p - 1 : -1, x < W - 1 ? p + 1 : -1, y > 0 ? p - W : -1, y < H - 1 ? p + W : -1])
        if (r >= 0 && mask[r] && lab[r] < 0) { lab[r] = id; q[qt++] = r; }
    }
    comps.push({ id, n, edge });
  }
  return { lab, comps };
}

// distance (px, chamfer 5-7-11 / 5) from every pixel to the nearest pixel where mask === val
function dist(mask, W, H, val) {
  const INF = 1e9, d = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) d[i] = mask[i] === val ? 0 : INF;
  const K = [[-1, 0, 5], [0, -1, 5], [-1, -1, 7], [1, -1, 7], [-2, -1, 11], [-1, -2, 11], [1, -2, 11], [2, -1, 11]];
  const pass = (fwd) => {
    for (let yy = 0; yy < H; yy++) {
      const y = fwd ? yy : H - 1 - yy;
      for (let xx = 0; xx < W; xx++) {
        const x = fwd ? xx : W - 1 - xx, i = y * W + x; let v = d[i]; if (!v) continue;
        for (const [dx0, dy0, c] of K) {
          const dx = fwd ? dx0 : -dx0, dy = fwd ? dy0 : -dy0, nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const t = d[ny * W + nx] + c; if (t < v) v = t;
        }
        d[i] = v;
      }
    }
  };
  pass(true); pass(false);
  for (let i = 0; i < W * H; i++) d[i] /= 5;
  return d;
}
// grow (r > 0) or shrink (r < 0) a mask by |r| px
async function morph(mask, W, H, r) {
  if (!r) return mask;
  const out = new Uint8Array(W * H);
  if (r > 0) { const d = dist(mask, W, H, 1); for (let i = 0; i < W * H; i++) out[i] = d[i] <= r ? 1 : 0; }
  else { const d = dist(mask, W, H, 0); for (let i = 0; i < W * H; i++) out[i] = mask[i] && d[i] > -r ? 1 : 0; }
  return out;
}

// fill holes: everything not reachable from the border through 0-pixels
function fillHoles(mask, W, H) {
  const out = new Uint8Array(W * H).fill(1), q = new Int32Array(W * H); let qh = 0, qt = 0;
  const push = p => { if (!mask[p] && out[p]) { out[p] = 0; q[qt++] = p; } };
  for (let x = 0; x < W; x++) { push(x); push((H - 1) * W + x); }
  for (let y = 0; y < H; y++) { push(y * W); push(y * W + W - 1); }
  while (qh < qt) {
    const p = q[qh++], x = p % W, y = (p / W) | 0;
    if (x > 0) push(p - 1); if (x < W - 1) push(p + 1); if (y > 0) push(p - W); if (y < H - 1) push(p + W);
  }
  return out;
}

// marching squares on a 0..255 field (padded with 0) at iso -> closed loops in px coords
function contours(field, W, H, iso = 128) {
  const PW = W + 2, PH = H + 2, f = new Float32Array(PW * PH);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) f[(y + 1) * PW + x + 1] = field[y * W + x];
  const Hk = (x, y) => (y * PW + x) * 2, Vk = (x, y) => (y * PW + x) * 2 + 1;
  const pos = new Map(), adj = new Map();
  const ept = k => {
    if (pos.has(k)) return;
    const c = k >> 1, x = c % PW, y = (c / PW) | 0, a = f[c];
    if (k & 1) { const b = f[c + PW], t = (iso - a) / (b - a); pos.set(k, [x - 1, y - 1 + t]); }
    else { const b = f[c + 1], t = (iso - a) / (b - a); pos.set(k, [x - 1 + t, y - 1]); }
  };
  const seg = (k1, k2) => { ept(k1); ept(k2); (adj.get(k1) || adj.set(k1, []).get(k1)).push(k2); (adj.get(k2) || adj.set(k2, []).get(k2)).push(k1); };
  for (let y = 0; y < PH - 1; y++) for (let x = 0; x < PW - 1; x++) {
    const a = f[y * PW + x] >= iso, b = f[y * PW + x + 1] >= iso, c = f[(y + 1) * PW + x + 1] >= iso, d = f[(y + 1) * PW + x] >= iso;
    const cs = (a << 3) | (b << 2) | (c << 1) | d; if (cs === 0 || cs === 15) continue;
    const T = Hk(x, y), R = Vk(x + 1, y), B = Hk(x, y + 1), L = Vk(x, y);
    switch (cs) {
      case 1: case 14: seg(L, B); break;
      case 2: case 13: seg(B, R); break;
      case 3: case 12: seg(L, R); break;
      case 4: case 11: seg(T, R); break;
      case 6: case 9: seg(T, B); break;
      case 7: case 8: seg(L, T); break;
      case 5: seg(L, B); seg(T, R); break;
      case 10: seg(L, T); seg(B, R); break;
    }
  }
  const seen = new Set(), loops = [];
  for (const start of adj.keys()) {
    if (seen.has(start)) continue;
    const loop = []; let prev = -1, cur = start;
    while (!seen.has(cur)) {
      seen.add(cur); loop.push(pos.get(cur));
      const nx = adj.get(cur).find(k => k !== prev && !seen.has(k)); if (nx === undefined) break;
      prev = cur; cur = nx;
    }
    if (loop.length >= 3) loops.push(loop);
  }
  return loops;
}
const area = pts => { let a = 0; for (let i = 0; i < pts.length; i++) { const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % pts.length]; a += x1 * y2 - x2 * y1; } return a / 2; };

async function fieldOf(mask, W, H, sigma) {
  const { data } = await sharp(Buffer.from(mask.map(v => v ? 255 : 0)), { raw: { width: W, height: H, channels: 1 } }).blur(sigma).extractChannel(0).raw().toBuffer({ resolveWithObject: true });
  return data;
}

// photoPath -> { outline: [[x,y]] px, details: [[[x,y]]] px, W, H, notes: [] }
// targetMM: longest side of the finished cookie, used to size the minimum line width.
async function trace(photoPath, targetMM = 90) {
  const notes = [];
  const img = sharp(photoPath, { failOn: 'none' }).rotate().resize(MAXPX, MAXPX, { fit: 'inside' }).grayscale();
  const { data: g, info } = await img.clone().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height, N = W * H;
  const { data: bg } = await img.clone().blur(Math.max(W, H) / 25).raw().toBuffer({ resolveWithObject: true });
  const diff = new Uint8Array(N); for (let i = 0; i < N; i++) diff[i] = Math.max(0, Math.min(255, (bg[i] - g[i]) * 2));
  const th = Math.max(28, otsu(diff));
  let ink = new Uint8Array(N); for (let i = 0; i < N; i++) ink[i] = diff[i] > th ? 1 : 0;
  // drop specks and anything touching the photo edge (table, paper edge, shadows)
  { const { lab, comps } = components(ink, W, H, Math.round(Math.min(W, H) * 0.03)), keep = comps.map(c => !c.edge && c.n > N * 0.0004);
    for (let i = 0; i < N; i++) ink[i] = ink[i] && keep[lab[i]] ? 1 : 0; }
  let inkN = 0; for (let i = 0; i < N; i++) inkN += ink[i];
  if (inkN < N * 0.002) throw new Error('Could not find a drawing in that photo. Use dark marker on white paper and photograph the whole page flat, with a little space around the drawing.');

  // silhouette: close gaps until one main piece
  const pxPerMM = Math.max(W, H) / targetMM; // rough: drawing fills most of the photo
  let sil = null, closeR = 0;
  for (const frac of [0.012, 0.025]) { // bridge small gaps (about 1-3 mm); farther parts stay separate
    closeR = Math.max(2, Math.round(Math.max(W, H) * frac));
    const filled = fillHoles(await morph(ink, W, H, closeR), W, H);
    const shrunk = await morph(filled, W, H, -closeR);
    const { lab, comps } = components(shrunk, W, H);
    const big = comps.filter(c => c.n > N * 0.002).sort((a, b) => b.n - a.n);
    if (process.env.CUTTER_DEBUG) console.log('close', frac, closeR, big.map(c => c.n));
    if (!big.length) continue;
    const main = big[0], rest = big.slice(1).reduce((s, c) => s + c.n, 0);
    sil = new Uint8Array(N); for (let i = 0; i < N; i++) sil[i] = lab[i] === main.id ? 1 : 0;
    if (rest < main.n * 0.03) break;
    if (frac === 0.025) notes.push('The drawing has separate pieces; the cutter uses the biggest one and leaves the rest off. Check the proof with the buyer.');
  }
  if (!sil) throw new Error('Could not make one cutter shape from that drawing.');
  const silF = await fieldOf(sil, W, H, 1.2);
  const outline = contours(silF, W, H).sort((a, b) => Math.abs(area(b)) - Math.abs(area(a)))[0];

  // stamp lines: ink well inside the silhouette, thickened to a printable width
  const margin = Math.round(2.6 * pxPerMM), minLine = Math.max(1, Math.round(0.7 * pxPerMM));
  const inner = await morph(sil, W, H, -margin);
  let det = new Uint8Array(N); for (let i = 0; i < N; i++) det[i] = ink[i] && inner[i] ? 1 : 0;
  det = await morph(det, W, H, minLine);
  for (let i = 0; i < N; i++) det[i] = det[i] && inner[i] ? 1 : 0;
  const detF = await fieldOf(det, W, H, 0.8);
  const details = contours(detF, W, H).filter(l => Math.abs(area(l)) > (1.2 * pxPerMM) ** 2);
  let detN = 0; for (let i = 0; i < N; i++) detN += det[i];
  return { outline, details: detN > N * 0.004 ? details : [], W, H, notes };
}

module.exports = { trace, contours, area };
