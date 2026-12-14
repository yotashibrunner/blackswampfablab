import test from 'node:test';
import assert from 'node:assert/strict';
import { validateCopy, pickWinner } from '../src/launch/index.js';

test('copy validation: title, 13 tags, IP and price rules', () => {
  const v = validateCopy({ title: 'BEST RAV4 CUPHOLDER INSERT FOR 1996-2000 TOYOTA RAV4 2 DOOR | FREE SHIPPING | PETG', tags: ['rav4 cupholder', 'RAV4 CUPHOLDER', 'gen 1 rav4 parts', 'a very long tag that goes past twenty', 'pokemon cup'],
    description: 'x'.repeat(200), price: 24.004, taxonomy_id: 999 }, { keyword: 'rav4 cupholder insert', taxonomyIds: [123, 456] });
  assert.ok(!/best|free shipping/i.test(v.title)); assert.notEqual(v.title, v.title.toUpperCase());
  assert.ok(v.title.length <= 140);
  assert.ok(v.tags.every(t => t.length <= 20 && t === t.toLowerCase()));
  assert.equal(new Set(v.tags).size, v.tags.length, 'no duplicate tags');
  assert.ok(!v.tags.some(t => /pokemon/.test(t)), 'IP tags dropped');
  assert.equal(v.price, 24);
  assert.equal(v.taxonomy_id, 123, 'unknown taxonomy replaced by a candidate');
  const bad = validateCopy({ title: 'Baby Yoda Planter for Desk Plants and Succulents', description: 'short', price: 0 }, { keyword: 'planter' });
  assert.ok(bad.problems.some(p => /protected/.test(p)) && bad.problems.some(p => /price/.test(p)));
});

test('A/B winner: conversion when there are orders, else views per day', () => {
  assert.equal(pickWinner([{ arm: 0, views: 300, orders: 0 }, { arm: 1, views: 200, orders: 3 }, { arm: 0, views: 280, orders: 1 }, { arm: 1, views: 210, orders: 2 }], 2), 1);
  assert.equal(pickWinner([{ arm: 0, views: 100, orders: 0 }, { arm: 1, views: 160, orders: 0 }, { arm: 0, views: 90, orders: 0 }, { arm: 1, views: 150, orders: 0 }], 2), 1);
});
