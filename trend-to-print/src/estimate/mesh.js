// Measure a model from its mesh: volume, surface area, bounding box. Reads binary/ASCII STL and 3MF
// (Bambu/Orca project or sliced .gcode.3mf). Pure; the same file ships in trend-radar/src/mesh.js.
import zlib from 'node:zlib';

function* stlTriangles(buf) {
  const n = buf.length >= 84 ? buf.readUInt32LE(80) : 0;
  const isBinary = buf.length >= 84 && 84 + n * 50 === buf.length;
  if (isBinary) {
    for (let i = 0, o = 84; i < n; i++, o += 50)
      yield [buf.readFloatLE(o + 12), buf.readFloatLE(o + 16), buf.readFloatLE(o + 20), buf.readFloatLE(o + 24), buf.readFloatLE(o + 28), buf.readFloatLE(o + 32), buf.readFloatLE(o + 36), buf.readFloatLE(o + 40), buf.readFloatLE(o + 44)];
    return;
  }
  const v = [];
  for (const m of buf.toString('latin1').matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)) {
    v.push(+m[1], +m[2], +m[3]);
    if (v.length === 9) { yield v.slice(); v.length = 0; }
  }
}

// minimal zip reader (3MF is a zip): returns {name: Buffer}
export function unzip(buf, want = () => true) {
  const out = {};
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error('not a zip');
  let p = buf.readUInt32LE(eocd + 16);
  const count = buf.readUInt16LE(eocd + 10);
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), lho = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    p += 46 + nlen + xlen + clen;
    if (!want(name)) continue;
    const ds = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
    const data = buf.subarray(ds, ds + csize);
    out[name] = method === 8 ? zlib.inflateRawSync(data) : data;
  }
  return out;
}

function* modelTriangles(xml) {
  // every <object> mesh; components/build transforms are rare for single-part prints and ignored
  for (const mesh of xml.split(/<mesh\b/).slice(1)) {
    const verts = [];
    for (const m of mesh.matchAll(/<vertex\s+x="([^"]+)"\s+y="([^"]+)"\s+z="([^"]+)"/g)) verts.push([+m[1], +m[2], +m[3]]);
    for (const m of mesh.matchAll(/<triangle\s+v1="(\d+)"\s+v2="(\d+)"\s+v3="(\d+)"/g)) {
      const a = verts[m[1]], b = verts[m[2]], c = verts[m[3]];
      if (a && b && c) yield [...a, ...b, ...c];
    }
  }
}

/** Accumulate metrics; mm in, cm³ / cm² / mm out. */
export function measureTriangles(tris) {
  let vol = 0, area = 0, n = 0;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const t of tris) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = t;
    vol += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
    const ux = bx - ax, uy = by - ay, uz = bz - az, wx = cx - ax, wy = cy - ay, wz = cz - az;
    area += Math.hypot(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx) / 2;
    for (let k = 0; k < 9; k++) { const d = k % 3; if (t[k] < lo[d]) lo[d] = t[k]; if (t[k] > hi[d]) hi[d] = t[k]; }
    n++;
  }
  if (!n) return null;
  const bbox = hi.map((h, i) => Math.round((h - lo[i]) * 10) / 10);
  return { volume_cm3: Math.round(Math.abs(vol) / 10) / 100, area_cm2: Math.round(area) / 100, bbox_mm: bbox, footprint_cm2: Math.round(bbox[0] * bbox[1]) / 100, height_mm: bbox[2], triangles: n };
}

/** Metrics for one model file (STL or 3MF). For 3MF also returns Bambu's sliced numbers when present. */
export function measureFile(buf, name = '') {
  if (/\.3mf$/i.test(name) || buf.readUInt32LE(0) === 0x04034b50) {
    const parts = unzip(buf, n => /\.model$/i.test(n) || /slice_info\.config$/i.test(n));
    const xmls = Object.entries(parts).filter(([n]) => /\.model$/i.test(n)).map(([, b]) => b.toString('utf8'));
    function* all() { for (const x of xmls) yield* modelTriangles(x); }
    const metrics = measureTriangles(all());
    let sliced = null;
    const info = Object.entries(parts).find(([n]) => /slice_info\.config$/i.test(n))?.[1]?.toString('utf8');
    if (info) {
      const plates = info.split(/<plate>/).slice(1).map(block => {
        const meta = k => (block.match(new RegExp(`key="${k}"\\s+value="([^"]*)"`)) || [])[1];
        const fil = [...block.matchAll(/<filament [^>]*type="([^"]*)"[^>]*used_g="([^"]*)"/g)];
        return { seconds: Number(meta('prediction') || 0), grams: Number(meta('weight') || fil.reduce((a, f) => a + Number(f[2] || 0), 0)), material: fil[0]?.[1] || null,
          objects: [...block.matchAll(/<object [^>]*skipped="false"/g)].length || [...block.matchAll(/<object /g)].length || 1 };
      }).filter(p => p.seconds > 0);
      if (plates.length) sliced = plates[0];
    }
    return { metrics, sliced };
  }
  return { metrics: measureTriangles(stlTriangles(buf)), sliced: null };
}
