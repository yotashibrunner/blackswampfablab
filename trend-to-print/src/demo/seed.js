// Demo shop: Etsy-shaped listings, receipts and ledger entries pushed through the REAL importer,
// so the dashboard can be tested before Etsy is connected. Wipe with `node src/cli.js demo:clear`.
import { q, rows } from '../db.js';
import { getSettings, setSetting } from '../settings.js';
import { upsertEtsyListing, upsertEtsyReceipt, upsertLedgerEntry, reconcileFees, rollupListingStats } from '../etsy/import.js';
import { syncPaidOrderJobs, syncRestockJobs, pickEvergreen } from '../queue/index.js';

let seed = 42;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
const pick = a => a[Math.floor(rnd() * a.length)];
const poisson = l => { let L = Math.exp(-l), k = 0, p = 1; do { k++; p *= rnd(); } while (p > L); return k - 1; };
const M = d => ({ amount: Math.round(d * 100), divisor: 100, currency_code: 'USD' });

// [title, price, variants, material, min/unit, g/unit, units/plate, views/day, conv, extra$, ageDays, shipping, printData]
const CATALOG = [
  ['Gridfinity 6U Storage Bin 1x1 with Scoop – Drawer Organizer, Flush Rim, Color Rim Options', 4.5, ['Red rim', 'Blue rim', 'Gray rim', 'White rim'], 'PLA', 35, 18, 12, 38, 0.028, 0, 240, 4.5, true],
  ['Gridfinity 6U Storage Bin 2x1 – Tool Drawer Organizer Bin, Scoop or Plain', 6.5, ['Red rim', 'Blue rim', 'Gray rim'], 'PLA', 55, 30, 8, 30, 0.024, 0, 240, 4.5, true],
  ['Gridfinity 6U Bin 2x2 – Deep Toolbox Organizer, Made in Ohio', 9.99, ['Gray rim', 'Black rim'], 'PLA', 95, 55, 4, 22, 0.02, 0, 200, 4.5, true],
  ['Custom Fitted Gridfinity Drawer Baseplate – Made to Your Drawer Size (per sq ft)', 18, ['default'], 'PLA', 180, 120, 1, 14, 0.018, 0, 180, 6.95, true],
  ['Gridfinity Starter Set – 8 Bins + Baseplate, Workshop Drawer Organizer Kit', 34.99, ['Mixed rims', 'Gray rims'], 'PLA', 420, 240, 1, 18, 0.012, 0, 150, 6.95, true],
  ['96-00 Toyota RAV4 Top of Dash Phone Mount – 1" Ball, Screw or 3M Tape Install', 29.99, ['1-ball', '2-ball', '3-ball'], 'PETG', 150, 85, 2, 26, 0.03, 2.1, 160, 5.95, true],
  ['Gen 1 RAV4 Center Console Insert – Scan-Fit Storage Tray 96-00', 44.99, ['Black'], 'ASA', 540, 310, 1, 12, 0.035, 0, 120, 7.95, true],
  ['RAV4 XA10 2-Door Rear Cupholder – Gen 1 Replacement Cup Holder', 24.99, ['Black'], 'PETG', 200, 95, 1, 9, 0.03, 0, 140, 5.95, true],
  ['2000 RAV4 Twin Gauge Steering Column Shroud – 52mm Pod, Top Cover', 39.99, ['Black'], 'ASA', 300, 140, 1, 7, 0.028, 0, 100, 6.95, true],
  ['Gen 1 RAV4 Tweeter Panels (Pair) – Door Sail Speaker Pods 96-00', 27.99, ['Black'], 'ASA', 260, 110, 2, 10, 0.022, 0, 60, 5.95, true],
  ['Personalized License Plate Keychain – Custom Text Mini Plate', 12.99, ['White/Black', 'Black/White', 'Red/White'], 'PLA', 40, 12, 6, 55, 0.032, 0.35, 90, 0, false],
  ['Personalized License Plate Christmas Ornament – Custom Name Plate', 14.99, ['White/Black', 'Red/White'], 'PLA', 55, 22, 4, 48, 0.04, 0.4, 45, 0, false],
  ['RAV4 Rear Window MOLLE Accessory Bin – Tool-Free Snap Mount', 16.99, ['Black'], 'PETG', 120, 70, 2, 8, 0.02, 0, 50, 4.95, true],
  ['MOLLE Radio Holster – Snap Mount for Handheld Radios / GMRS', 14.99, ['Black'], 'PETG', 90, 45, 2, 11, 0.018, 0, 50, 4.95, true],
  ['MOLLE Paper Towel Bar – Overland Truck Accessory', 12.99, ['Black'], 'PETG', 90, 50, 2, 6, 0.01, 0, 50, 4.95, true],
  ['Desk Cable Clips 10 Pack – Adhesive Cord Organizer', 7.99, ['Black', 'White'], 'PLA', 45, 20, 1, 40, 0.012, 0.6, 210, 0, true],
  ['Under Desk Headphone Hook – Screw Mount Headset Hanger', 11.99, ['Black', 'Gray'], 'PLA', 110, 60, 2, 25, 0.01, 0.2, 200, 0, true],
  ['Wall Mount Cordless Drill Holder – Garage Tool Storage', 15.99, ['Black', 'Red'], 'PLA', 260, 160, 1, 16, 0.016, 0.3, 190, 5.95, true],
  ['Spice Jar Drawer Insert – Tiered Kitchen Organizer', 19.99, ['White', 'Gray'], 'PLA', 300, 190, 1, 9, 0.01, 0, 170, 5.95, true],
  ['Garlic Braid Hanger – Farmhouse Kitchen Rack', 13.99, ['Black'], 'PLA', 150, 80, 1, 1.2, 0, 0, 220, 4.95, true],
  ['Self Watering Planter – Minimalist Herb Pot', 16.99, ['White', 'Gray'], 'PLA', 240, 150, 1, 14, 0.004, 0, 160, 5.95, false],
  ['Minimalist Phone Stand – Desk Cell Phone Holder', 9.99, ['Black', 'White', 'Gray'], 'PLA', 60, 35, 3, 60, 0.004, 0, 230, 0, true],
  ['MR2 Shifter Bezel Trim – AW11 Replacement', 21.99, ['Black'], 'ASA', 160, 60, 1, 0.8, 0, 0, 250, 4.95, true],
  ['Toyota Pickup Cup Holder – 89-95 Dash Mount', 22.99, ['Black'], 'PETG', 210, 110, 1, 5, 0.012, 0, 130, 5.95, true]
];

export async function clearAll() {
  await q(`TRUNCATE print_jobs, orders, ledger_entries, listing_stats, listing_skus, listings, skus, products,
           postmortems, briefs, pain_points, opportunities, signals, custom_requests, alerts_sent RESTART IDENTITY CASCADE`);
  await q(`UPDATE printers SET status='idle', current_job=NULL, busy_until=NULL, hours_used=0`);
  await setSetting('demo_mode', false);
}

export async function seedDemo() {
  seed = 42;
  await clearAll();
  const s = await getSettings(true);
  const now = Math.floor(Date.now() / 1000);
  let lid = 1500000000, pid = 9000000000, tid = 4000000000, rid = 3000000000, eid = 70000000;
  const listings = [];

  for (const [title, price, variants, material, mins, grams, upp, vpd, conv, extra, age, ship, hasData] of CATALOG) {
    const listing_id = lid++;
    const words = title.toLowerCase().replace(/[^a-z0-9 ]/g, '').split(' ').filter(w => w.length > 3);
    const L = {
      listing_id, title, description: `${title}. Printed in ${material} in Toledo, Ohio by Black Swamp Fab Lab.`,
      tags: [...new Set(words)].slice(0, 5 + Math.floor(rnd() * 9)), materials: [material], state: 'active',
      url: `https://www.etsy.com/listing/${listing_id}`, views: Math.round(vpd * age * (0.8 + rnd() * 0.4)),
      num_favorers: Math.round(vpd * age * 0.03 * (0.5 + rnd())), price: M(price), quantity: 50,
      created_timestamp: now - age * 86400,
      images: Array.from({ length: 3 + Math.floor(rnd() * 8) }, (_, i) => ({ url_570xN: `https://example.invalid/${listing_id}/${i}.jpg` })),
      inventory: { products: variants.map((v, i) => ({
        product_id: pid++, sku: '', is_deleted: false,
        property_values: v === 'default' ? [] : [{ property_name: 'Style', values: [v] }],
        offerings: [{ price: M(price + (variants.length > 1 && /ball/.test(v) ? i * 5 : 0)), quantity: 50, is_enabled: true }]
      })) }
    };
    await upsertEtsyListing(L);
    listings.push({ L, price, vpd, conv, ship, age, extra, mins, grams, upp, hasData, material });
  }

  // print data + extra costs (some deliberately left blank to show the data-gap workflow)
  for (const x of listings) {
    const skus = await rows(`SELECT s.id FROM skus s JOIN listing_skus ls ON ls.sku_id=s.id JOIN listings l ON l.id=ls.listing_id WHERE l.external_id=$1`, [String(x.L.listing_id)]);
    for (const k of skus) {
      await q(`UPDATE skus SET extra_cost=$2, units_per_plate=$3, material=$4 ${x.hasData ? `, print_minutes=$5, grams=$6, data_source='slicer'` : ''} WHERE id=$1`,
        x.hasData ? [k.id, x.extra, x.upp, x.material, x.mins, x.grams] : [k.id, x.extra, x.upp, x.material]);
    }
  }

  // 90 days of receipts
  let receipts = 0;
  const buyers = Array.from({ length: 2500 }, (_, i) => 80000000 + i);
  for (let d = 90; d >= 0; d--) {
    for (const x of listings) {
      if (x.age < d) continue;
      const seasonal = /ornament/i.test(x.L.title) ? (d < 40 ? 2.5 : 0.2) : 1;
      const n = poisson(x.vpd * x.conv * seasonal * 0.5);
      for (let k = 0; k < n; k++) {
        const created = now - d * 86400 - Math.floor(rnd() * 86000);
        const prods = x.L.inventory.products;
        const p = pick(prods);
        const qty = rnd() < 0.85 ? 1 : 2 + Math.floor(rnd() * 3);
        const unit = p.offerings[0].price.amount / 100;
        const lines = [{ listing_id: x.L.listing_id, product_id: p.product_id, title: x.L.title, qty, unit, ship: x.ship }];
        if (rnd() < 0.15) { // add-on item from another listing
          const y = pick(listings); const p2 = pick(y.L.inventory.products);
          lines.push({ listing_id: y.L.listing_id, product_id: p2.product_id, title: y.L.title, qty: 1, unit: p2.offerings[0].price.amount / 100, ship: 0 });
        }
        const sub = lines.reduce((a, l) => a + l.unit * l.qty, 0);
        const discount = rnd() < 0.1 ? Math.round(sub * 0.1 * 100) / 100 : 0;
        const shipTotal = lines.reduce((a, l) => a + l.ship, 0);
        const open = d === 0 || (d <= 1 && rnd() < 0.6);
        const receipt_id = rid++;
        const R = {
          receipt_id, status: open ? 'Paid' : 'Completed', is_paid: true, is_shipped: !open,
          buyer_user_id: rnd() < 0.18 ? pick(buyers.slice(0, 25)) : pick(buyers),
          created_timestamp: created, discount_amt: M(discount), total_shipping_cost: M(shipTotal),
          total_tax_cost: M(Math.round((sub - discount + shipTotal) * 0.0725 * 100) / 100),
          shipments: open ? [] : [{ shipment_notification_timestamp: created + 86400 * 2 }],
          transactions: lines.map(l => ({ transaction_id: tid++, listing_id: l.listing_id, product_id: l.product_id, title: l.title,
            quantity: l.qty, price: M(l.unit), shipping_cost: M(l.ship), created_timestamp: created, sku: '', variations: [] }))
        };
        if (rnd() < 0.02) R.status = 'Canceled';
        await upsertEtsyReceipt(R, s);
        receipts++;
        // ledger entries for ~70% of receipts (the rest stay "estimated")
        if (rnd() < 0.7 && R.status !== 'Canceled') {
          const total = sub - discount + shipTotal;
          for (const t of R.transactions) {
            const base = t.price.amount / 100 * t.quantity + t.shipping_cost.amount / 100;
            await upsertLedgerEntry({ entry_id: eid++, created_timestamp: created, amount: -Math.round(base * 0.065 * 100), ledger_type: 'transaction', reference_type: 'transaction', reference_id: t.transaction_id, description: 'Transaction fee' });
            await upsertLedgerEntry({ entry_id: eid++, created_timestamp: created, amount: -20 * t.quantity, ledger_type: 'renew_sold_auto', reference_type: 'transaction', reference_id: t.transaction_id, description: 'Auto-renew sold' });
          }
          await upsertLedgerEntry({ entry_id: eid++, created_timestamp: created, amount: -Math.round((total * 1.0725 * 0.03 + 0.25) * 100), ledger_type: 'PAYMENT_PROCESSING_FEE', reference_type: 'receipt', reference_id: receipt_id, description: 'Processing fee' });
          if (rnd() < 0.06) await upsertLedgerEntry({ entry_id: eid++, created_timestamp: created, amount: -Math.round(Math.min(100, total * 0.15) * 100), ledger_type: 'offsite_ads_fee', reference_type: 'receipt', reference_id: receipt_id, description: 'Offsite Ads fee' });
          if (shipTotal > 0) await upsertLedgerEntry({ entry_id: eid++, created_timestamp: created, amount: -Math.round(shipTotal * (0.85 + rnd() * 0.35) * 100), ledger_type: 'shipping_label', reference_type: 'receipt', reference_id: receipt_id, description: 'USPS shipping label' });
        }
      }
    }
  }
  const reconciled = await reconcileFees();
  await rollupListingStats();

  // realistic farm stock for the demo (a few spools per common color)
  await q(`UPDATE filament SET grams_left = CASE WHEN material='PLA' AND color IN ('Black','Gray') THEN 5000 WHEN color='Black' THEN 3000 ELSE 2000 END`);
  // finished stock on the shelf for a few fast movers
  await q(`UPDATE skus SET shelf_qty = (2 + floor(random()*6))::int WHERE id IN (SELECT id FROM skus WHERE NOT made_to_order ORDER BY id LIMIT 6)`);
  // a couple of printers already busy
  await q(`UPDATE printers SET status='idle'`);
  await pickEvergreen(10);
  const paid = await syncPaidOrderJobs();
  const restock = await syncRestockJobs();
  // one trend-launch prototype job
  const proto = await rows(`SELECT id, material, color FROM skus WHERE sku_code LIKE 'ETSY-%' AND print_minutes IS NOT NULL ORDER BY random() LIMIT 1`);
  if (proto[0]) await q(`INSERT INTO print_jobs(sku_id, qty, tier, material, color, est_minutes, est_grams, reason)
                         SELECT id, 2, 3, material, color, print_minutes*2, grams*2*1.1, 'launch: photo samples' FROM skus WHERE id=$1`, [proto[0].id]);
  await setSetting('demo_mode', true);
  return { listings: listings.length, receipts, receipts_reconciled: reconciled, paid_jobs: paid, restock_jobs: restock };
}
