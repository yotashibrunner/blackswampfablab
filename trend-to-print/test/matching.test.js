import test from 'node:test';
import assert from 'node:assert/strict';
import { tokens, matchScore } from '../src/ingest/slicer.js';

// real file names from the PC vs plausible Etsy titles
const titles = {
  cup: 'Gen 1 RAV4 Rear Cupholder Insert for 1996-2000 Toyota RAV4 2 Door, Drop In Replacement',
  bezel: '1996-2000 Toyota RAV4 Radio Bezel Replacement, Double DIN Dash Trim',
  console: 'RAV4 Center Console Insert 1996-2000, Scan Fit Organizer Tray',
  mirror: 'RAV4 Mirror Corner Trim with Tweeter Cutout 1.5 in, 2000 Toyota',
  shroud: 'Twin Gauge Steering Column Shroud for 2000 RAV4',
  bin: 'Gridfinity Bit Bin 1x2 Drawer Organizer',
};
const best = (file) => Object.entries(titles).map(([k, t]) => ({ k, ...matchScore(tokens(file), tokens(t)) })).sort((a, b) => b.score - a.score || b.hits - a.hits);
const ok = (file, want) => { const [a, b] = best(file); assert.equal(a.k, want, `${file} -> ${a.k} (${a.score}) vs ${b.k} (${b.score})`); assert.ok(a.score >= 0.6 && a.hits >= 2, `${file} confident: ${JSON.stringify(a)}`); };

test('your file names find the right listing', () => {
  ok('2 dr rear cupholder rav4.stl', 'cup');
  ok('2000 RAV4 RADIO BEZEL.stl', 'bezel');
  ok('2000 rav4 Radio Bezel.stl', 'bezel');
  ok('1996-2000 RAV4 center console insert.stl', 'console');
  ok('LF_MIRROR_TRIM_RAV4_tweeter_1.5in_cutout_v16.stl', 'mirror');
  ok('rear_cup_holder_rav4_FINAL.stl', 'cup');
});
test('unrelated files stay unmatched instead of guessing', () => {
  for (const f of ['CASE_2x4_deep_lid.stl', 'INSERT_single_0.35_M5nut.stl', '1_fit_gauge_PRINT.stl', '2000 TOYOTA RAV4 door hand cup.stl']) {
    const [a] = best(f);
    assert.ok(!(a.score >= 0.6 && a.hits >= 2) || a.k === 'cup' && false, `${f} should not match (${a.k} ${a.score} hits ${a.hits})`);
  }
});
test('tokens: underscores, camelCase, plurals, joined words, noise', () => {
  const t = tokens('HS_papertowelArm_v06_PRINT_bins.stl');
  assert.ok(t.has('papertowel') && t.has('arm') && t.has('bin') && !t.has('v06') && !t.has('print'));
  assert.ok(tokens('cup holder').has('cupholder'));
});
