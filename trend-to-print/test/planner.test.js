import test from 'node:test';
import assert from 'node:assert/strict';
import { planSchedule, restockLevels, fillPlate, makeClock } from '../src/queue/planner.js';
import { DEFAULT_SETTINGS as S } from '../src/settings.js';

const at = (h, m = 0) => new Date(Date.UTC(2026, 11, 14, h + 5, m)); // America/New_York in December = UTC-5
const printer = (id, extra = {}) => ({ id, name: `P${id}`, status: 'idle', materials: ['PLA', 'PETG'], loaded: [{ material: 'PLA', color: 'Black' }], speed_factor: 1, ...extra });
const job = (id, tier, minutes, extra = {}) => ({ id, tier, est_minutes: minutes, est_grams: 10, material: 'PLA', color: 'Black', created_at: at(8).toISOString(), label: `job${id}`, ...extra });
const fil = [{ material: 'PLA', color: 'Black', grams_left: 10000 }, { material: 'PLA', color: 'Red', grams_left: 10000 }, { material: 'PETG', color: 'Black', grams_left: 10000 }];

test('clock: overnight window and next morning in New York time', () => {
  const c = makeClock(S, at(12));
  assert.equal(c.isOvernight(at(22)), true);
  assert.equal(c.isOvernight(at(12)), false);
  assert.equal(c.nextMorning(at(23)).getTime(), at(31).getTime()); // 7am next day
  assert.equal(c.minutesUntilOvernight(at(20)), 60);
});

test('paid orders go before restock, oldest first', () => {
  const jobs = [job(1, 2, 60), job(2, 1, 60, { created_at: at(9).toISOString() }), job(3, 1, 60, { created_at: at(7).toISOString() })];
  const p = planSchedule({ printers: [printer(1)], jobs, filament: fil, settings: S, now: at(10) });
  assert.deepEqual(p.assignments[1].map(x => x.job.id), [3, 2, 1]);
});

test('evening load: the long job goes overnight, not the short one', () => {
  const jobs = [job(1, 2, 60), job(2, 2, 600)];
  const p = planSchedule({ printers: [printer(1)], jobs, filament: fil, settings: S, now: at(20, 30) });
  assert.equal(p.assignments[1][0].job.id, 2);
});

test('daytime: short jobs before long ones when the long one fits the night', () => {
  const jobs = [job(1, 2, 600), job(2, 2, 45), job(3, 2, 45)];
  const p = planSchedule({ printers: [printer(1)], jobs, filament: fil, settings: S, now: at(17) });
  const order = p.assignments[1].map(x => x.job.id);
  assert.equal(order[order.length - 1], 1);
});

test('only one job per printer overnight (plate must be cleared)', () => {
  const jobs = [job(1, 2, 30), job(2, 2, 30), job(3, 2, 30)];
  const p = planSchedule({ printers: [printer(1)], jobs, filament: fil, settings: S, now: at(23) });
  const a = p.assignments[1];
  assert.equal(a[1].start.getTime(), at(31).getTime()); // second job waits until 7am
});

test('color batching: stays on the loaded color within a tier', () => {
  const jobs = [job(1, 2, 60, { color: 'Red' }), job(2, 2, 60), job(3, 2, 60, { color: 'Red' }), job(4, 2, 60)];
  const p = planSchedule({ printers: [printer(1)], jobs, filament: fil, settings: S, now: at(9) });
  assert.equal(p.swaps, 1);
});

test('filament shortage blocks the job and never over-commits', () => {
  const jobs = [job(1, 1, 60, { est_grams: 900 }), job(2, 2, 60, { est_grams: 200 })];
  const p = planSchedule({ printers: [printer(1)], jobs, filament: [{ material: 'PLA', color: 'Black', grams_left: 1000 }], settings: S, now: at(9) });
  assert.equal(p.blocked.length, 1);
  assert.equal(p.blocked[0].job.id, 2);
});

test('material compatibility', () => {
  const jobs = [job(1, 1, 60, { material: 'ASA' })];
  const p = planSchedule({ printers: [printer(1)], jobs, filament: [{ material: 'ASA', color: 'Black', grams_left: 1000 }], settings: S, now: at(9) });
  assert.match(p.blocked[0].reason, /no printer/);
});

test('restock levels clamp to 3..10 and plates fill up', () => {
  assert.deepEqual(restockLevels(0.1, S), { reorder: 3, target: 3 });
  assert.deepEqual(restockLevels(5, S), { reorder: 10, target: 10 });
  assert.equal(fillPlate(1, 12), 12);
  assert.equal(fillPlate(13, 12), 24);
});

test('assigned jobs stay pinned to their printer', () => {
  const jobs = [job(1, 1, 60, { status: 'assigned', printer_id: 2 }), job(2, 1, 60, { created_at: at(1).toISOString() })];
  const p = planSchedule({ printers: [printer(1), printer(2)], jobs, filament: fil, settings: S, now: at(9) });
  assert.equal(p.assignments[2][0].job.id, 1);
  assert.equal(p.assignments[1][0].job.id, 2);
});
