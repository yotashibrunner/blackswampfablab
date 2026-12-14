import test from 'node:test';
import assert from 'node:assert/strict';
import { classify, rankMoves, outcomeOf, keyWeights, discountPrice } from '../src/analyst/index.js';
import { heuristicScore } from '../src/opps/index.js';

const base = { days_live: 90, views_7: 30, views_prev7: 30, orders_30: 1, orders_60: 1, pph: 10, evergreen: false };
test('grades: launching, winner, dead, fading, low pph, evergreen', () => {
  assert.equal(classify({ ...base, days_live: 10, orders_60: 0 }), 'launching');
  assert.equal(classify({ ...base, orders_30: 4 }), 'winner');
  assert.equal(classify({ ...base, orders_30: 0, orders_60: 0 }), 'dead');
  assert.equal(classify({ ...base, orders_30: 0, orders_60: 0, evergreen: true }), 'steady');
  assert.equal(classify({ ...base, views_7: 8, views_prev7: 40 }), 'fading');
  assert.equal(classify({ ...base, orders_30: 2, pph: 2 }), 'low_pph');
  assert.equal(classify({ ...base, orders_30: 0, orders_60: 0, days_live: 45 }), 'steady', 'not dead before exit_days');
});

test('3 moves: drafts first, winners before fading, never empty', () => {
  const m = rankMoves({ drafts: [{ title: 'Cupholder', age: 2 }], cards: [{ grade: 'winner', title: 'Bin', orders_30: 6, net_30: 120, pph: 14 }, { grade: 'fading', title: 'Hook', views_prev7: 50, views_7: 10 }], goWaiting: 3, exits: 1 });
  assert.equal(m.length, 3); assert.match(m[0], /Publish/); assert.match(m[1], /Winner/); assert.match(m[2], /GO idea/);
  assert.equal(rankMoves({}).length, 1);
});

test('outcome, discount, learned weights', () => {
  assert.equal(outcomeOf({ days: 30, units: 3, net: 40 }), 'winner');
  assert.equal(outcomeOf({ days: 90, units: 3, net: 40 }), 'ok');
  assert.equal(outcomeOf({ days: 30, units: 0, net: 0 }), 'miss');
  assert.equal(discountPrice(24), 19.99);
  const w = keyWeights([{ keys: ['amazon'], win: true }, { keys: ['amazon'], win: true }, { keys: ['reddit'], win: false }, { keys: ['reddit'], win: false }, { keys: ['amazon', 'reddit'], win: true }]);
  assert.ok(w.amazon > 1 && w.reddit < 1 && w.amazon <= 1.6 && w.reddit >= 0.6);
  const o = { features: { radar: { keys: ['amazon', 'reddit'] } }, sources: [] };
  assert.ok(heuristicScore(o, 0, { amazon: 1.6 }).score > heuristicScore(o, 0, {}).score);
  assert.ok(heuristicScore(o, 0, { amazon: 0.6, reddit: 0.6 }).score < heuristicScore(o, 0, {}).score);
});
