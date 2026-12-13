import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateEtsyFees, allocate, classifyLedger } from '../src/profit/fees.js';
import { DEFAULT_SETTINGS as S } from '../src/settings.js';

test('Etsy fees match published US rates on a $50 + $5 shipping single-item order', () => {
  const [f] = estimateEtsyFees([{ itemTotal: 50, shipping: 5, tax: 0, qty: 1 }], S);
  assert.equal(f.transaction, 3.58);           // 6.5% of 55
  assert.equal(f.processing, 1.9);             // 3% of 55 + 0.25
  assert.equal(f.listing, 0.2);
  assert.equal(f.total, 5.68);
});

test('offsite ads fee is capped at $100', () => {
  const [f] = estimateEtsyFees([{ itemTotal: 1000, shipping: 0, tax: 0, qty: 1 }], S, { offsiteAd: true });
  assert.equal(f.offsite, 100);
});

test('processing fixed fee is split across lines of one receipt', () => {
  const f = estimateEtsyFees([{ itemTotal: 10, shipping: 0, qty: 1 }, { itemTotal: 10, shipping: 0, qty: 1 }], S);
  assert.equal(f[0].processing + f[1].processing, 0.85);
});

test('allocate splits cents exactly', () => {
  const a = allocate(10, [1, 1, 1]);
  assert.equal(Math.round(a.reduce((x, y) => x + y, 0) * 100), 1000);
  assert.deepEqual(allocate(0.05, [3, 1]), [0.04, 0.01]);
});

test('ledger classification', () => {
  assert.equal(classifyLedger({ ledger_type: 'offsite_ads_fee' }), 'offsite');
  assert.equal(classifyLedger({ ledger_type: 'PAYMENT_PROCESSING_FEE' }), 'processing');
  assert.equal(classifyLedger({ ledger_type: 'renew_sold_auto' }), 'listing');
  assert.equal(classifyLedger({ ledger_type: 'transaction' }), 'transaction');
  assert.equal(classifyLedger({ ledger_type: 'shipping_label' }), 'label');
  assert.equal(classifyLedger({ ledger_type: 'DISBURSE' }), null);
});
