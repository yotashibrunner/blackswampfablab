import test from 'node:test';
import assert from 'node:assert/strict';
import { digitalPrice, digitalCopy } from '../src/digital/index.js';

test('STL price: ~30% of printed, $3.99-$12.99, .99 ending', () => {
  assert.equal(digitalPrice(24), 6.99);
  assert.equal(digitalPrice(8), 3.99);
  assert.equal(digitalPrice(120), 12.99);
});

test('STL copy: honest title, digital tags first, real print settings, license', () => {
  const c = digitalCopy({ title: 'Gen 1 RAV4 Rear Cupholder Insert | Free Shipping | Handmade', tags: ['rav4 cupholder', 'gen 1 rav4', 'free shipping', 'a tag that is far too long to keep'] }, { print_minutes: 95, grams: 44, material: 'PETG' });
  assert.equal(c.title, 'Gen 1 RAV4 Rear Cupholder Insert STL File, 3D Print File');
  assert.ok(c.title.length <= 140);
  assert.deepEqual(c.tags.slice(0, 3), ['stl file', '3d print file', 'digital download']);
  assert.ok(c.tags.includes('rav4 cupholder') && !c.tags.includes('free shipping') && c.tags.length <= 13 && c.tags.every(t => t.length <= 20));
  assert.match(c.description, /No physical item will be shipped/);
  assert.match(c.description, /PETG/); assert.match(c.description, /1\.6 h, 44 g/);
  assert.match(c.description, /Personal use only/);
});
