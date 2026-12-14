import test from 'node:test';
import assert from 'node:assert/strict';
import { shotList, scanSubject } from '../src/product/index.js';

test('shot list is specific to the product', () => {
  const l = shotList({ interfaces_with: '1998 Toyota RAV4 rear console', features: ['drop-in fit with crush ribs'] });
  assert.equal(l.length, 7);
  assert.ok(l.every(x => x.done === false));
  assert.match(l[2].shot, /RAV4 rear console/);
  assert.match(l[4].shot, /crush ribs/);
  assert.match(shotList({})[2].shot, /real setting/);
});

test('scan subjects from free text', () => {
  assert.deepEqual(scanSubject('need a cupholder for my 97 rav4 2 door rear'), { subject: 'Toyota RAV4 2-door', kind: 'vehicle', year: 1997 });
  assert.equal(scanSubject('2024 Tacoma grab handle phone mount').subject, 'Toyota Tacoma');
  assert.equal(scanSubject('vehicle: 2019 Jeep Wrangler · dash tray').subject, 'Jeep Wrangler');
  assert.deepEqual(scanSubject('DeWalt 20V battery wall mount'), { subject: 'DeWalt 20v', kind: 'tool' });
  assert.equal(scanSubject('wall mount for iPhone 17 pro').kind, 'device');
  assert.equal(scanSubject('gridfinity screwdriver bin'), null);
});
