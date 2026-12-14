import test from 'node:test';
import assert from 'node:assert/strict';
import { ipRisk, titleToKeyword, painQuote, painScore, tokens } from '../src/signals/text.js';
import { clusterTexts } from '../src/signals/requests.js';
import { heuristicScore, cardText, cardButtons, decisionSig } from '../src/opps/index.js';

test('IP validator: licensed = high, fitment brands = medium, generic = low', () => {
  assert.equal(ipRisk('baby yoda planter'), 'high');
  assert.equal(ipRisk('pokemon card display'), 'high');
  assert.equal(ipRisk('rav4 cupholder insert for toyota'), 'medium');
  assert.equal(ipRisk('dewalt battery wall mount'), 'medium');
  assert.equal(ipRisk('harley davidson keychain'), 'high');
  assert.equal(ipRisk('gridfinity screwdriver bin'), 'low');
});

test('title to generic keyword', () => {
  assert.equal(titleToKeyword('Magnetic Cable Organizer for Desk – 3D Printed, Custom Colors'), 'magnetic cable organizer desk');
});

test('pain quote picks the sentence with the complaint', () => {
  const t = 'Arrived fast. The clip snapped the first week and the mount keeps falling off my dash. Seller was nice.';
  assert.match(painQuote(t), /snapped/);
  assert.ok(painScore(t) >= 1);
  assert.equal(painScore('Arrived fast, looks great.'), 0);
});

test('request clustering groups the same ask', () => {
  const items = [
    { id: 1, text: 'RAV4 rear cupholder replacement 2 door 1998' },
    { id: 2, text: 'need a cupholder for my 97 rav4 2 door rear' },
    { id: 3, text: 'gridfinity bins for snap-on drawer' },
    { id: 4, text: 'replacement rear cupholder rav4 two door' },
    { id: 5, text: 'custom gridfinity drawer snap on' }
  ];
  const c = clusterTexts(items);
  assert.equal(c[0].size, 3);
  assert.deepEqual(c[0].ids.sort(), [1, 2, 4]);
  assert.match(c[0].label, /cupholder|rav4|rear/);
  assert.equal(c[1].size, 2);
});

test('heuristic: momentum + gap beat a crowded, signal-less search; IP high is always killed', () => {
  const hot = heuristicScore({ sources: ['radar', 'launch'], ip_risk: 'low', features: {
    radar: { keys: ['google_rising', 'amazon'], fit: 0.85 }, launch: { date: new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10) },
    etsy: { gap: 40, count: 900, price_median: 24 } } }, 3);
  const cold = heuristicScore({ sources: ['seed'], ip_risk: 'low', features: { etsy: { gap: 0.5, count: 250000, price_median: 6 } } }, 0);
  const ip = heuristicScore({ sources: ['radar'], ip_risk: 'high', features: { radar: { keys: ['amazon', 'google_trend'], fit: 1 } } }, 5);
  assert.equal(hot.verdict, 'go'); assert.ok(hot.score > 62);
  assert.equal(cold.verdict, 'kill');
  assert.equal(ip.verdict, 'kill'); assert.equal(ip.score, 0);
});

test('cards carry pain quotes and signed one-tap buttons', () => {
  const o = { id: 7, keyword: 'rav4 cupholder insert', verdict: 'go', score: 77, idea: 'drop-in cupholder for gen1 rear console', window_weeks: 20,
    ip_risk: 'medium', features: { etsy: { count: 312, fav_median: 41, price_median: 22, weakness: 0.6 }, requests: { size: 3 } },
    pains: [{ quote: 'the factory one snapped and nobody sells it', source: 'request' }] };
  const t = cardText(o);
  assert.match(t, /🟢 GO/); assert.match(t, /snapped/); assert.match(t, /3 custom requests/); assert.match(t, /fits/);
  const b = cardButtons(o)[0];
  assert.equal(b.length, 3);
  assert.ok(b[0].url.endsWith(`/d/7/go?s=${decisionSig(7, 'go')}`));
  assert.notEqual(decisionSig(7, 'go'), decisionSig(7, 'kill'));
});
