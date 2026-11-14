// Gridfinity baseplate core: layout, mesh, STL, ZIP.
// Same math as the Gridfinity Baseplate Builder. Loaded by the browser
// (window.GFCore) for the drawer preview and by the server (require) to
// price orders and build the STL tile files.
(function (root) {
const GRID = 42.0, PROFILE_H = 4.65;

function roundedRect(w, r, k) {
  const h = w / 2 - r, pts = [];
  const corners = [[h, h, 0], [-h, h, 90], [-h, -h, 180], [h, -h, 270]];
  for (const [cx, cy, a0] of corners) {
    for (let i = 0; i <= k; i++) {
      const a = (a0 + 90 * i / k) * Math.PI / 180;
      pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
  }
  return pts;
}

function orient(tri, want) {
  const [a, b, c] = tri;
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const cen = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
  return want(n, cen) ? tri : [a, c, b];
}

function cellMesh(cx, cy, floor, K = 8) {
  const H = floor + PROFILE_H, tris = [];
  const lv = [[floor, 36.3, 0.8], [floor + 0.7, 37.7, 1.5], [floor + 2.5, 37.7, 1.5], [H, 41.8, 3.9]];
  const rings = lv.map(([z, s, r]) => roundedRect(s, r, K).map(([x, y]) => [cx + x, cy + y, z]));
  const N = rings[0].length;
  const g = GRID / 2;
  const sq = z => [[cx + g, cy + g, z], [cx - g, cy + g, z], [cx - g, cy - g, z], [cx + g, cy - g, z]];
  const add = (t, want) => tris.push(orient(t, want));
  const up = n => n[2] > 0, down = n => n[2] < 0;
  const toAxis = (n, c) => n[0] * (cx - c[0]) + n[1] * (cy - c[1]) > 0;
  const outward = (n, c) => n[0] * (c[0] - cx) + n[1] * (c[1] - cy) > 0;
  const annulus = (S, R, want) => {
    for (let c = 0; c < 4; c++) {
      const o = S[c], base = c * (K + 1);
      for (let i = 0; i < K; i++) add([o, R[base + i], R[base + i + 1]], want);
      const nc = (c + 1) % 4, last = R[base + K], nextFirst = R[nc * (K + 1)];
      add([o, last, nextFirst], want); add([o, nextFirst, S[nc]], want);
    }
  };
  annulus(sq(H), rings[3], up);
  for (let l = 0; l < 3; l++) for (let i = 0; i < N; i++) {
    const j = (i + 1) % N, a = rings[l][i], b = rings[l][j], c = rings[l + 1][j], d = rings[l + 1][i];
    add([a, b, c], toAxis); add([a, c, d], toAxis);
  }
  if (floor > 0) {
    const ctr = [cx, cy, floor];
    for (let i = 0; i < N; i++) add([ctr, rings[0][i], rings[0][(i + 1) % N]], up);
    const B = sq(0); add([B[0], B[1], B[2]], down); add([B[0], B[2], B[3]], down);
  } else annulus(sq(0), rings[0], down);
  const T = sq(H), B = sq(0);
  for (let c = 0; c < 4; c++) { const d = (c + 1) % 4; add([B[c], B[d], T[d]], outward); add([B[c], T[d], T[c]], outward); }
  return tris;
}

function boxMesh(x0, y0, x1, y1, z1) {
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, cz = z1 / 2, tris = [];
  const p = (x, y, z) => [x, y, z];
  const v = [p(x0, y0, 0), p(x1, y0, 0), p(x1, y1, 0), p(x0, y1, 0), p(x0, y0, z1), p(x1, y0, z1), p(x1, y1, z1), p(x0, y1, z1)];
  const faces = [[0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
  const out = (n, c) => n[0] * (c[0] - cx) + n[1] * (c[1] - cy) + n[2] * (c[2] - cz) > 0;
  for (const [a, b, c, d] of faces) { tris.push(orient([v[a], v[b], v[c]], out)); tris.push(orient([v[a], v[c], v[d]], out)); }
  return tris;
}

function splitRuns(n, padLo, padHi, bed) {
  for (let k = 1; k <= n; k++) {
    const base = Math.floor(n / k), extra = n % k;
    const runs = Array.from({ length: k }, (_, i) => base + (i < extra ? 1 : 0)).sort((a, b) => a - b);
    const w = runs.map(r => r * GRID); w[0] += padLo; w[w.length - 1] += padHi;
    if (Math.max(...w) <= bed) return runs;
  }
  return null;
}

// Lin/Win: drawer inside size in mm (L along the front edge, W front to back).
function plan(Lin, Win, opts) {
  const L = Lin - opts.fit, W = Win - opts.fit;
  const nx = Math.floor(L / GRID), ny = Math.floor(W / GRID);
  if (nx < 1 || ny < 1) return { error: 'That drawer is smaller than one 42 mm grid square.' };
  const padx = (L - nx * GRID) / 2, pady = (W - ny * GRID) / 2;
  const rx = splitRuns(nx, padx, padx, opts.bed), ry = splitRuns(ny, pady, pady, opts.bed);
  if (!rx || !ry) return { error: 'Bed size too small.' };
  const cuts = (runs, pad, total) => { const a = [0]; let acc = pad; for (const r of runs.slice(0, -1)) { acc += r * GRID; a.push(acc); } a.push(total); return a; };
  const xs = cuts(rx, padx, L), ys = cuts(ry, pady, W);
  const tiles = [];
  let cellStartX = 0;
  for (let a = 0; a < rx.length; a++) {
    let cellStartY = 0;
    for (let b = 0; b < ry.length; b++) {
      tiles.push({ row: b + 1, col: a + 1, cx: rx[a], cy: ry[b], x: xs[a], y: ys[b], w: xs[a + 1] - xs[a], h: ys[b + 1] - ys[b],
        gx0: padx + cellStartX * GRID - xs[a], gy0: pady + cellStartY * GRID - ys[b] });
      cellStartY += ry[b];
    }
    cellStartX += rx[a];
  }
  return { L, W, nx, ny, padx, pady, tiles, H: opts.floor + PROFILE_H, floor: opts.floor };
}

function tileMesh(t, floor) {
  const H = floor + PROFILE_H, tris = [];
  const gx1 = t.gx0 + t.cx * GRID, gy1 = t.gy0 + t.cy * GRID;
  for (let i = 0; i < t.cx; i++) for (let j = 0; j < t.cy; j++)
    tris.push(...cellMesh(t.gx0 + (i + 0.5) * GRID, t.gy0 + (j + 0.5) * GRID, floor));
  const e = 0.05;
  if (t.gx0 > e) tris.push(...boxMesh(0, 0, t.gx0, t.h, H));
  if (t.w - gx1 > e) tris.push(...boxMesh(gx1, 0, t.w, t.h, H));
  if (t.gy0 > e) tris.push(...boxMesh(Math.max(t.gx0, 0), 0, Math.min(gx1, t.w), t.gy0, H));
  if (t.h - gy1 > e) tris.push(...boxMesh(Math.max(t.gx0, 0), gy1, Math.min(gx1, t.w), t.h, H));
  return tris;
}

function meshVolume(tris) {
  let v = 0;
  for (const [a, b, c] of tris) v += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
  return v;
}

function stlBinary(tris, name) {
  const buf = new ArrayBuffer(84 + tris.length * 50), dv = new DataView(buf);
  const hdr = ('gridfinity baseplate ' + name).slice(0, 80);
  for (let i = 0; i < hdr.length; i++) dv.setUint8(i, hdr.charCodeAt(i));
  dv.setUint32(80, tris.length, true);
  let o = 84;
  for (const [a, b, c] of tris) {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const l = Math.hypot(...n) || 1; n = n.map(x => x / l);
    for (const p of [n, a, b, c]) for (const x of p) { dv.setFloat32(o, x, true); o += 4; }
    dv.setUint16(o, 0, true); o += 2;
  }
  return new Uint8Array(buf);
}

const CRC_T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(d) { let c = 0xFFFFFFFF; for (let i = 0; i < d.length; i++) c = CRC_T[(c ^ d[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }

function zipStore(files) {
  const enc = new TextEncoder(), parts = [], central = []; let off = 0;
  for (const f of files) {
    const nm = enc.encode(f.name), crc = crc32(f.data), sz = f.data.length;
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(8, 0, true);
    lh.setUint32(14, crc, true); lh.setUint32(18, sz, true); lh.setUint32(22, sz, true); lh.setUint16(26, nm.length, true);
    parts.push(new Uint8Array(lh.buffer), nm, f.data);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true);
    ch.setUint32(16, crc, true); ch.setUint32(20, sz, true); ch.setUint32(24, sz, true); ch.setUint16(28, nm.length, true); ch.setUint32(42, off, true);
    central.push(new Uint8Array(ch.buffer), nm);
    off += 30 + nm.length + sz;
  }
  const csize = central.reduce((s, a) => s + a.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, csize, true); end.setUint32(16, off, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((s, a) => s + a.length, 0)); let p = 0;
  for (const a of all) { out.set(a, p); p += a.length; }
  return out;
}

// Rough PLA grams for the whole baseplate, same estimate as the builder.
function plateGrams(p) {
  let vol = 0; for (const t of p.tiles) vol += meshVolume(tileMesh(t, p.floor));
  return vol / 1000 * 1.24 * 0.85;
}

const api = { GRID, PROFILE_H, roundedRect, orient, cellMesh, boxMesh, splitRuns, plan, tileMesh, meshVolume, stlBinary, crc32, zipStore, plateGrams };
if (typeof module === 'object' && module.exports) module.exports = api; else root.GFCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
