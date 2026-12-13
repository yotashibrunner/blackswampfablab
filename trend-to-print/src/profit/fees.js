// Pure fee math (no DB) so it is unit-testable.
const r2 = n => Math.round(n * 100) / 100;

/**
 * Estimate Etsy fees for every line of one receipt.
 * lines: [{ itemTotal (price*qty after discount), shipping, tax, qty }]
 * Returns array of { transaction, processing, listing, offsite, total }
 */
export function estimateEtsyFees(lines, s, { offsiteAd = false } = {}) {
  const orderTotal = lines.reduce((a, l) => a + l.itemTotal + l.shipping, 0);
  const offsiteTotal = offsiteAd ? Math.min(orderTotal * s.etsy_offsite_ads_rate, s.etsy_offsite_ads_cap) : 0;
  const fixed = allocate(s.etsy_processing_fixed, lines.map(() => 1));
  return lines.map((l, i) => {
    const base = l.itemTotal + l.shipping;
    const transaction = base * s.etsy_transaction_rate;
    const processing = r2((base + (l.tax || 0)) * s.etsy_processing_rate) + fixed[i];
    const listing = s.etsy_listing_fee * (l.qty || 1);
    const offsite = orderTotal > 0 ? offsiteTotal * (base / orderTotal) : 0;
    const total = transaction + processing + listing + offsite;
    return { transaction: r2(transaction), processing: r2(processing), listing: r2(listing), offsite: r2(offsite), total: r2(total) };
  });
}

/** Classify an Etsy payment-ledger entry into a fee bucket (or null if not a fee). */
export function classifyLedger(e) {
  const t = `${e.ledger_type || ''} ${e.description || ''}`.toLowerCase();
  if (/offsite/.test(t)) return 'offsite';
  if (/process/.test(t)) return 'processing';
  if (/shipping[_ ]?label|postage|label/.test(t)) return 'label';
  if (/renew|listing/.test(t)) return 'listing';
  if (/transaction/.test(t)) return 'transaction';
  if (/(etsy[_ ]?ads|prolist|promoted)/.test(t)) return 'ads';
  if (/vat|tax|regulatory/.test(t)) return 'other_fee';
  return null;
}

/** Spread an amount across lines proportional to weights (sums exactly to amount in cents). */
export function allocate(amount, weights) {
  const total = weights.reduce((a, b) => a + b, 0);
  if (!weights.length) return [];
  const cents = Math.round(amount * 100);
  const raw = weights.map(w => (total > 0 ? (w / total) * cents : cents / weights.length));
  const out = raw.map(Math.floor);
  let rem = cents - out.reduce((a, b) => a + b, 0);
  const order = raw.map((v, i) => [v - Math.floor(v), i]).sort((a, b) => b[0] - a[0]);
  for (let k = 0; rem > 0; k = (k + 1) % out.length, rem--) out[order[k][1]]++;
  return out.map(c => c / 100);
}
