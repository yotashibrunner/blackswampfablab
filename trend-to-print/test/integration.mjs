// End-to-end test against a mock Etsy API + real Postgres.
if (process.env.ALLOW_WIPE !== '1') { console.error('Refusing: this test wipes business tables. Point DATABASE_URL at a scratch DB and set ALLOW_WIPE=1.'); process.exit(1); }
// Usage: DATABASE_URL=... node test/integration.mjs
import http from 'node:http';
import assert from 'node:assert/strict';
import AdmZip from 'adm-zip';
import fs from 'node:fs';

const BROKER = process.env.BROKER_SITE_URL; // run against the real site's /ops/etsy-token
const seen = { apiKey: new Set(), auth: new Set(), refreshes: 0 };
let tokenN = 0;
const now = Math.floor(Date.now() / 1000);
const M = d => ({ amount: Math.round(d * 100), divisor: 100, currency_code: 'USD' });
const listings = Array.from({ length: 130 }, (_, i) => ({ listing_id: 100 + i, title: `Test Widget ${i} Gridfinity Bin PLA`, state: 'active', tags: ['a', 'b'],
  views: 1000 + i, num_favorers: 10, price: M(10 + i % 5), quantity: 5, created_timestamp: now - 200 * 86400, images: [{ url_570xN: 'x' }],
  inventory: { products: [{ product_id: 5000 + i, sku: i === 0 ? 'GF-1X1-RED' : '', property_values: [{ values: [i % 2 ? 'Red' : 'Blue'] }], offerings: [{ price: M(10 + i % 5) }] }] } }));
const receipts = Array.from({ length: 150 }, (_, i) => ({ receipt_id: 9000 + i, status: i < 3 ? 'Paid' : 'Completed', is_paid: true, is_shipped: i >= 3,
  buyer_user_id: 1 + (i % 40), created_timestamp: now - i * 3600 * 12, discount_amt: M(0), total_shipping_cost: M(4), total_tax_cost: M(0.7),
  transactions: [{ transaction_id: 70000 + i, listing_id: 100 + (i % 10), product_id: 5000 + (i % 10), title: 'x', quantity: 1, price: M(10 + (i % 10) % 5), shipping_cost: M(4), created_timestamp: now - i * 3600 * 12, variations: [] }] }));
// one sale of a listing that no longer exists (must create stubs)
receipts.push({ receipt_id: 99999, status: 'Completed', is_paid: true, is_shipped: true, created_timestamp: now - 86400, total_shipping_cost: M(0),
  transactions: [{ transaction_id: 79999, listing_id: 777, product_id: 7777, title: 'Old Retired Thing', quantity: 2, price: M(15), shipping_cost: M(0), variations: [{ formatted_value: 'Black' }] }] });
const ledger = receipts.slice(0, 50).flatMap((r, i) => [
  { entry_id: 1e6 + i * 3, amount: -95, ledger_type: 'transaction', reference_type: 'transaction', reference_id: r.transactions[0].transaction_id, created_timestamp: r.created_timestamp },
  { entry_id: 1e6 + i * 3 + 1, amount: -70, ledger_type: 'PAYMENT_PROCESSING_FEE', reference_type: 'receipt', reference_id: r.receipt_id, created_timestamp: r.created_timestamp },
  { entry_id: 1e6 + i * 3 + 2, amount: -380, ledger_type: 'shipping_label', reference_type: 'receipt', reference_id: r.receipt_id, created_timestamp: r.created_timestamp }]);

const page = (arr, u) => { const off = +u.searchParams.get('offset') || 0, lim = +u.searchParams.get('limit') || 25; return { count: arr.length, results: arr.slice(off, off + lim) }; };
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  seen.apiKey.add(req.headers['x-api-key']); seen.auth.add(req.headers.authorization);
  const send = (o, c = 200) => { res.writeHead(c, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (u.pathname === '/token') { let b = ''; req.on('data', d => b += d); req.on('end', () => { const p = new URLSearchParams(b); if (p.get('grant_type') === 'refresh_token') seen.refreshes++; send({ access_token: `123.tok${++tokenN}`, refresh_token: 'r1', expires_in: 3600 }); }); return; }
  if (req.headers['x-api-key'] !== 'KEY:SECRET') return send({ error: 'bad key' }, 403);
  if (u.pathname === '/application/users/me') return send({ user_id: 123, shop_id: 456 });
  if (u.pathname === '/application/shops/456/listings') {
    if (BROKER) return send({ error: 'insufficient scope listings_r' }, 403);   // site token predates listings_r
    return send(u.searchParams.get('state') === 'active' ? page(listings, u) : { count: 0, results: [] });
  }
  if (u.pathname === '/application/shops/456/listings/active') return send(page(listings.map(({ inventory, ...l }) => l), u));
  if (u.pathname === '/application/shops/456/receipts') return send(page(receipts.filter(r => r.created_timestamp >= +u.searchParams.get('min_created')), u));
  if (u.pathname === '/application/shops/456/payment-account/ledger-entries') return send(page(ledger.filter(e => e.created_timestamp >= +u.searchParams.get('min_created') && e.created_timestamp < +u.searchParams.get('max_created')), u));
  send({ error: 'not found ' + u.pathname }, 404);
});
await new Promise(r => srv.listen(0, r));
const base = `http://127.0.0.1:${srv.address().port}`;
Object.assign(process.env, { ETSY_API_BASE: base, ETSY_TOKEN_URL: `${base}/token`, ETSY_KEYSTRING: 'KEY', ETSY_SHARED_SECRET: 'SECRET', PUBLIC_URL: 'http://localhost:3000' });
if (BROKER) process.env.SITE_URL = BROKER; // signed with ETSY_SHARED_SECRET, same as the site

const { migrate, q, one, rows, closeDb } = await import('../src/db.js');
const { seedDefaults } = await import('../src/settings.js');
const { loadFarm } = await import('../src/farm.js');
const { clearAll } = await import('../src/demo/seed.js');
const { buildAuthUrl, handleCallback } = await import('../src/etsy/client.js');
const { importAll } = await import('../src/etsy/import.js');
const { buildPlan, commitNext, startJob, completeJob } = await import('../src/queue/index.js');
const { ingestSlicedFile } = await import('../src/ingest/slicer.js');
const { importSkuCsv } = await import('../src/ingest/skucsv.js');
const { listingAudit } = await import('../src/audit/listings.js');

await migrate(); await seedDefaults(); await loadFarm(); await clearAll();
await q(`DELETE FROM oauth_tokens`); await q('DELETE FROM action_log');

if (!BROKER) {
// OAuth: auth URL has PKCE + read-only scopes; callback stores token + shop
const url = new URL(await buildAuthUrl());
assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
assert.match(url.searchParams.get('scope'), /transactions_r/);
assert.doesNotMatch(url.searchParams.get('scope'), /_w\b/);
const me = await handleCallback({ code: 'abc', state: url.searchParams.get('state') });
assert.equal(me.shop_id, 456);
await assert.rejects(handleCallback({ code: 'abc', state: url.searchParams.get('state') }), /state/); // state single-use

// force refresh path
await q(`UPDATE oauth_tokens SET expires_at = now() - interval '1 minute'`);
} else {
  const { isConnected } = await import('../src/etsy/client.js');
  const c = await isConnected();
  assert.equal(c.via, 'site'); assert.equal(c.connected, true); assert.equal(String(c.shop_id), '456');
  assert.match(await buildAuthUrl(), /\/admin\/etsy\/connect$/);
}
const r = await importAll({ days: 90 });
console.log('import', r);
if (!BROKER) assert.equal(seen.refreshes >= 1, true, 'token refreshed');
else { assert.equal(seen.refreshes, 0, 'never refreshes the site token itself'); assert.ok([...seen.auth].every(a => a === 'Bearer 123.abc'), 'uses the site token'); }
assert.deepEqual([...seen.apiKey].filter(Boolean), ['KEY:SECRET'], 'x-api-key is keystring:secret');
assert.equal(r.listings, 130, 'paginates past 100');
assert.equal((await one(`SELECT count(*) n FROM orders`)).n, 150 - 0 + 1 - receipts.filter(x => x.created_timestamp < now - 90 * 86400).length);
assert.equal((await one(`SELECT count(*) n FROM orders WHERE fee_source='ledger'`)).n, 50);
const led = await one(`SELECT fees, shipping, net, gross, shipping_charged FROM orders WHERE external_order_id='9000'`);
assert.equal(led.fees, 1.65); assert.equal(led.shipping, 3.8);
assert.equal(Math.round(led.net * 100), Math.round((led.gross + led.shipping_charged - 1.65 - 3.8) * 100));
const stub = await one(`SELECT o.qty, s.color, l.status FROM orders o JOIN skus s ON s.id=o.sku_id JOIN listings l ON l.id=o.listing_id WHERE o.external_line_id='79999'`);
assert.deepEqual(stub, { qty: 2, color: 'Black', status: 'inactive' });
if (!BROKER) assert.equal((await one(`SELECT count(*) n FROM skus WHERE sku_code='GF-1X1-RED'`)).n, 1, 'Etsy SKU code kept');
else { assert.equal((await one(`SELECT count(*) n FROM action_log WHERE action='listings_limited'`)).n, 1); await q(`UPDATE skus SET sku_code='GF-1X1-RED' WHERE id=(SELECT ls.sku_id FROM listing_skus ls JOIN listings l ON l.id=ls.listing_id WHERE l.external_id='100')`); }

// re-import is idempotent
const before = (await one('SELECT count(*) n, sum(fees) f FROM orders'));
await importAll({ days: 90 });
const after = (await one('SELECT count(*) n, sum(fees) f FROM orders'));
assert.deepEqual(after, before);

// slicer: synthetic Bambu sliced 3mf with 4 objects, 2h plate, 48g
const zip = new AdmZip();
zip.addFile('Metadata/slice_info.config', Buffer.from(`<?xml version="1.0"?><config><plate>
  <metadata key="index" value="1"/><metadata key="prediction" value="7200"/><metadata key="weight" value="48.00"/>
  <object identify_id="1" name="bin" skipped="false"/><object identify_id="2" name="bin" skipped="false"/><object identify_id="3" name="bin" skipped="false"/><object identify_id="4" name="bin" skipped="false"/>
  <filament id="1" type="PLA" color="#FF0000" used_m="15" used_g="48.00"/></plate></config>`));
fs.writeFileSync('/tmp/GF-1X1-RED.gcode.3mf', zip.toBuffer());
const sl = await ingestSlicedFile('/tmp/GF-1X1-RED.gcode.3mf');
assert.deepEqual([sl.ok, sl.print_minutes, sl.grams, sl.units_per_plate], [true, 30, 12, 4]);
fs.writeFileSync('/tmp/plain.gcode', '; generated by OrcaSlicer\n; total estimated time: 1h 30m 0s\n; total filament weight [g] : 22.5\n; filament_type = PETG\nG1 X0\n');
const sl2 = await ingestSlicedFile('/tmp/plain.gcode', { skuCode: 'GF-1X1-RED' });
assert.deepEqual([sl2.print_minutes, sl2.grams], [90, 22.5]);

// CSV bulk print data for everything else
const skuRows = await rows(`SELECT sku_code FROM skus WHERE print_minutes IS NULL`);
const csv = await importSkuCsv(['sku_code,print_minutes,grams,units_per_plate', ...skuRows.map(s => `${s.sku_code},40,15,4`), 'NOPE,1,1,1'].join('\n'));
assert.equal(csv.updated, skuRows.length); assert.deepEqual(csv.missing, ['NOPE']);

// queue: 3 open paid orders -> tier 1 jobs, plate-filled; lifecycle learns
const plan = await buildPlan({ now: new Date() });
const t1 = await rows(`SELECT * FROM print_jobs WHERE tier=1`);
assert.equal(t1.length, 3);
const t1Sku = await rows(`SELECT j.id, j.qty, j.shelf_extra, s.units_per_plate FROM print_jobs j JOIN skus s ON s.id=j.sku_id WHERE j.tier=1`);
assert.ok(t1Sku.every(j => j.qty === j.units_per_plate && j.shelf_extra === j.units_per_plate - 1), 'paid jobs filled to plate');
const assigned = await commitNext(plan);
assert.equal(assigned.length, 3);
const j = t1.find(x => x.shelf_extra === 3);
const fBefore = await one(`SELECT sum(grams_left) g FROM filament WHERE lower(material)=lower($1) AND lower(color)=lower($2)`, [j.material, j.color]);
await startJob(j.id, assigned.find(a => a.job.id === j.id)?.printer || 'X1C');
const shelfBefore = (await one('SELECT shelf_qty FROM skus WHERE id=$1', [j.sku_id])).shelf_qty;
await completeJob(j.id, { actualMinutes: 100, actualGrams: 50 });
const fAfter = await one(`SELECT sum(grams_left) g FROM filament WHERE lower(material)=lower($1) AND lower(color)=lower($2)`, [j.material, j.color]);
assert.equal(fBefore.g - fAfter.g, 50, 'filament consumed');
assert.equal((await one('SELECT shelf_qty FROM skus WHERE id=$1', [j.sku_id])).shelf_qty - shelfBefore, 3, 'plate extras to shelf');
const pr = await one(`SELECT status, hours_used FROM printers WHERE id=(SELECT printer_id FROM print_jobs WHERE id=$1)`, [j.id]);
assert.equal(pr.status, 'idle'); assert.ok(pr.hours_used > 1.6);
await completeJob(t1.find(x => x.id !== j.id).id, { ok: false, actualGrams: 10 });
assert.equal((await one(`SELECT count(*) n FROM print_jobs WHERE reason LIKE 'reprint after failure%'`)).n, 1);

// profit view sanity: every sku with data has pph; manual math for one line
const pp = await rows('SELECT * FROM profit_per_print_hour');
assert.ok(pp.every(p => p.pph !== null));
const audit = await listingAudit();
assert.equal(audit.listings.length, 130);
console.log('profit sample', pp.slice(0, 2).map(p => ({ sku: p.sku_code, pph: p.pph, basis: p.pph_basis })));
console.log('ALL INTEGRATION CHECKS PASSED');
await clearAll(); await q('DELETE FROM oauth_tokens'); await closeDb(); srv.close();
