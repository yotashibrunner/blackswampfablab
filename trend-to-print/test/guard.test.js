import { test } from 'node:test';
import assert from 'node:assert/strict';
import { guardVerdict, isGeneric, heuristicScore } from '../src/opps/index.js';
import { firstListed } from '../src/etsy/import.js';

test('generic phrases are not products', () => {
  for (const g of ['funny christmas gift', 'unique gift ideas', '3d printed', 'gift ideas for dad']) assert.ok(isGeneric(g), g);
  for (const p of ['wall broom holder', 'bath bomb mold', 'filament spool holder']) assert.ok(!isGeneric(p), p);
});

test('model GO is capped by the rules', () => {
  const h = { score: 40, verdict: 'watch' };
  assert.equal(guardVerdict({ keyword: 'funny christmas gift', features: { etsy: { count: 1414700 } } }, { score: 78, verdict: 'go' }, h).verdict, 'kill');
  const crowd = guardVerdict({ keyword: 'bath bomb mold', features: { etsy: { count: 13400 } } }, { score: 72, verdict: 'go' }, { score: 55, verdict: 'watch' });
  assert.equal(crowd.score, 64); assert.equal(crowd.verdict, 'go'); // 13k is busy but allowed
  const huge = guardVerdict({ keyword: 'phone stand desk', features: { etsy: { count: 60000 } } }, { score: 90, verdict: 'go' }, { score: 70, verdict: 'go' });
  assert.equal(huge.verdict, 'watch');
  const weak = guardVerdict({ keyword: 'synth knob cap', features: { etsy: { count: 11 } } }, { score: 70, verdict: 'go' }, { score: 30, verdict: 'kill' });
  assert.notEqual(weak.verdict, 'go');
  assert.equal(heuristicScore({ keyword: 'unique gift ideas', features: {} }).verdict, 'kill');
});

test('first listing date survives Etsy renewals', () => {
  assert.equal(firstListed({ created_timestamp: 1797000000, original_creation_timestamp: 1780000000 }).getTime(), 1780000000000);
  assert.equal(firstListed({}), null);
});
