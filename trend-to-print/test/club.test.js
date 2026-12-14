import test from 'node:test';
import assert from 'node:assert/strict';
import { interestFor, launchEmail } from '../src/club/index.js';

test('list segment by product', () => {
  assert.equal(interestFor('Gen 1 RAV4 Rear Cupholder Insert'), 'rav4');
  assert.equal(interestFor('MR2 shifter bezel'), 'toyota');
  assert.equal(interestFor('Gridfinity Bit Bin 2x3'), 'gridfinity');
  assert.equal(interestFor('Gridfinity Bit Bin', true), 'stl');
  assert.equal(interestFor('Plant marker'), null);
});
test('launch email is short, escaped and links the listing', () => {
  const m = launchEmail({ title: 'Cup <Insert> | Free Shipping', description: 'Drops right in.\n\nMore text', url: 'https://etsy.com/l/1', price: 24, image: 'https://i/x.jpg' });
  assert.equal(m.subject, 'New: Cup <Insert>');
  assert.match(m.html, /Cup &lt;Insert&gt;/); assert.match(m.html, /Drops right in\./); assert.ok(!/More text/.test(m.html));
  assert.match(m.html, /href="https:\/\/etsy.com\/l\/1"/); assert.match(m.html, /\$24\.00/);
});
