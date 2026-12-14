import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import AdmZip from 'adm-zip';
import { measureFile } from '../src/estimate/mesh.js';
import { estimate, calibrate } from '../src/estimate/index.js';

const fx = n => fs.readFileSync(new URL(`./fixtures/${n}`, import.meta.url));
// PrusaSlicer 2.7 at 2 walls / 15% grid / 0.2 mm / PLA 1.24: cube20 3.67 g, bin1 8.98 g, cup 47.76 g
test('grams estimate within 25% of a real slicer', () => {
  for (const [n, g] of [['cube20.stl', 3.67], ['bin1.stl', 8.98], ['cup.stl', 47.76]]) {
    const { metrics } = measureFile(fx(n), n);
    const e = estimate(metrics);
    assert.ok(Math.abs(e.grams / g - 1) < 0.25, `${n}: ${e.grams} vs ${g}`);
    assert.equal(e.confidence, 'rough');
  }
  const m = measureFile(fx('cube20.stl'), 'cube20.stl').metrics;
  assert.equal(m.volume_cm3, 8); assert.equal(m.area_cm2, 24); assert.deepEqual(m.bbox_mm, [20, 20, 20]);
});

test('binary STL, 3MF mesh and Bambu sliced data', () => {
  const tris = [[0,0,0, 10,0,0, 0,10,0], [0,0,0, 0,0,10, 10,0,0], [0,0,0, 0,10,0, 0,0,10], [10,0,0, 0,0,10, 0,10,0]];
  const b = Buffer.alloc(84 + tris.length * 50); b.writeUInt32LE(tris.length, 80);
  tris.forEach((t, i) => t.forEach((v, k) => b.writeFloatLE(v, 84 + i * 50 + 12 + k * 4)));
  const s = measureFile(b, 'tet.stl').metrics;
  assert.equal(s.triangles, 4); assert.ok(Math.abs(s.volume_cm3 - 0.17) < 0.01);
  const z = new AdmZip();
  z.addFile('3D/3dmodel.model', Buffer.from(`<model><resources><object id="1"><mesh><vertices>${[[0,0,0],[10,0,0],[0,10,0],[0,0,10]].map(([x,y,zz]) => `<vertex x="${x}" y="${y}" z="${zz}"/>`).join('')}</vertices><triangles><triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="1" v3="3"/><triangle v1="0" v2="3" v3="2"/><triangle v1="1" v2="2" v3="3"/></triangles></mesh></object></resources></model>`));
  z.addFile('Metadata/slice_info.config', Buffer.from('<config><plate><metadata key="index" value="1"/><metadata key="prediction" value="1800"/><metadata key="weight" value="4.20"/><filament id="1" type="PETG" color="#000000" used_m="1.4" used_g="4.20"/><object identify_id="9" name="tet" skipped="false"/></plate></config>'));
  const r = measureFile(z.toBuffer(), 'tet.gcode.3mf');
  assert.equal(r.metrics.triangles, 4);
  assert.deepEqual(r.sliced, { seconds: 1800, grams: 4.2, material: 'PETG', objects: 1 });
});

test('calibration scales to the shop and tightens the range', () => {
  const m = measureFile(fx('cup.stl'), 'cup.stl').metrics, m2 = measureFile(fx('bin1.stl'), 'bin1.stl').metrics, m3 = measureFile(fx('cube20.stl'), 'cube20.stl').metrics;
  const raw = [m, m2, m3].map(x => estimate(x));
  const pairs = [m, m2, m3].map((x, i) => ({ metrics: x, grams: raw[i].grams * 1.1, minutes: raw[i].minutes * 0.5 }));
  const c = calibrate(pairs);
  assert.equal(c.samples, 3); assert.ok(Math.abs(c.grams_k - 1.1) < 0.01 && Math.abs(c.time_k - 0.5) < 0.02);
  const e = estimate(m, { calib: c });
  assert.equal(e.confidence, 'calibrated'); assert.ok(Math.abs(e.minutes - raw[0].minutes * 0.5) <= 1);
  assert.ok(e.range_pct.minutes < 40);
  assert.deepEqual(calibrate([]), { samples: 0 });
});
