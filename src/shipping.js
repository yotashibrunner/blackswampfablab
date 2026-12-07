// Shippo shipping labels. Needs SHIPPO_API_KEY.
// Test keys (shippo_test_...) make free fake labels; live keys (shippo_live_...) buy real postage.
const { db, getSetting } = require('./db');

for (const col of ['label_url TEXT', 'shippo_tx TEXT']) {
  try { db.exec(`ALTER TABLE orders ADD COLUMN ${col}`); } catch { /* already there */ }
}

const API = 'https://api.goshippo.com';
const enabled = () => !!process.env.SHIPPO_API_KEY;
const isTest = () => String(process.env.SHIPPO_API_KEY || '').startsWith('shippo_test_');

async function call(path, body) {
  const res = await fetch(API + path, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `ShippoToken ${process.env.SHIPPO_API_KEY}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Shippo ${res.status}: ${JSON.stringify(j.detail || j).slice(0, 300)}`);
  return j;
}

function fromAddress() {
  return {
    name: getSetting('ship_from_name') || getSetting('store_name'),
    street1: getSetting('ship_from_street'),
    city: getSetting('ship_from_city'),
    state: getSetting('ship_from_state'),
    zip: getSetting('ship_from_zip'),
    country: 'US',
    phone: getSetting('ship_from_phone') || '',
    email: getSetting('contact_email') || process.env.ADMIN_EMAIL || '',
  };
}
const missingFrom = () => ['street1', 'city', 'state', 'zip'].filter(k => !fromAddress()[k]);

function toAddress(order) {
  const a = order.shipping_address ? JSON.parse(order.shipping_address) : null;
  if (!a?.address) return null;
  return {
    name: a.name || order.name || '',
    street1: a.address.line1, street2: a.address.line2 || '',
    city: a.address.city, state: a.address.state || '', zip: a.address.postal_code,
    country: a.address.country || 'US',
    phone: order.phone || '', email: order.email || '',
  };
}

// "8x4x3, 0.5" -> { l, w, h, lb }
function defaultParcel() {
  const m = String(getSetting('parcel_default') || '10x8x4, 1').match(/([\d.]+)\s*x\s*([\d.]+)\s*x\s*([\d.]+)\s*,?\s*([\d.]+)?/i);
  return m ? { l: m[1], w: m[2], h: m[3], lb: m[4] || '1' } : { l: '10', w: '8', h: '4', lb: '1' };
}

async function rates(order, p) {
  const to = toAddress(order);
  if (!to) throw new Error('This order has no shipping address.');
  const missing = missingFrom();
  if (missing.length) throw new Error('Fill in the return address in Admin > Settings first.');
  const s = await call('/shipments/', {
    address_from: fromAddress(), address_to: to, async: false,
    parcels: [{ length: String(p.l), width: String(p.w), height: String(p.h), distance_unit: 'in', weight: String(p.lb), mass_unit: 'lb' }],
    metadata: order.number,
  });
  const list = (s.rates || []).map(r => ({
    id: r.object_id, provider: r.provider, service: r.servicelevel?.name || '', days: r.estimated_days,
    amount: Math.round(parseFloat(r.amount) * 100),
  })).sort((a, b) => a.amount - b.amount);
  if (!list.length) throw new Error('No rates came back. ' + ((s.messages || []).map(m => m.text).join(' ') || 'Check the address and box size.'));
  return list;
}

async function buy(order, rateId) {
  if (order.shippo_tx) throw new Error('This order already has a label. Void it in the Shippo dashboard first.');
  const t = await call('/transactions/', { rate: rateId, label_file_type: 'PDF_4x6', async: false, metadata: order.number });
  if (t.status !== 'SUCCESS') throw new Error('Label failed: ' + ((t.messages || []).map(m => m.text).join(' ') || t.status));
  const rate = await call('/rates/' + rateId).catch(() => null);
  const carrier = rate?.provider || 'USPS';
  db.prepare(`UPDATE orders SET label_url = ?, shippo_tx = ?, tracking = ?, carrier = ? WHERE id = ?`)
    .run(t.label_url, t.object_id, t.tracking_number, carrier, order.id);
  return { label: t.label_url, tracking: t.tracking_number, carrier };
}

// Same thing for any address (Etsy orders): returns rates / the bought label without touching the orders table
// International: a CN22-style declaration (3D printed plastic decorations, HS 3926.40)
async function customsFor(to, p) {
  const g = to._goods || { value: 10, qty: 1 };
  const from = fromAddress();
  const d = await call('/customs/declarations/', {
    contents_type: 'MERCHANDISE', non_delivery_option: 'RETURN', certify: true, certify_signer: from.name || 'Black Swamp Fab Lab', incoterm: 'DDU',
    items: [{ description: 'Personalized 3D printed plastic decoration', quantity: g.qty, net_weight: String(Math.max(0.05, +p.lb * 0.8).toFixed(2)), mass_unit: 'lb',
      value_amount: String(Math.max(1, g.value).toFixed(2)), value_currency: 'USD', origin_country: 'US', tariff_number: '392640' }],
  });
  return d.object_id;
}

async function ratesTo(to, p, ref) {
  if (missingFrom().length) throw new Error('Fill in the return address in Admin > Settings first.');
  const customs = to.country && to.country !== 'US' ? await customsFor(to, p) : undefined;
  const addr = { ...to }; delete addr._goods;
  const s = await call('/shipments/', { address_from: fromAddress(), address_to: addr, async: false, customs_declaration: customs,
    parcels: [{ length: String(p.l), width: String(p.w), height: String(p.h), distance_unit: 'in', weight: String(p.lb), mass_unit: 'lb' }], metadata: String(ref || '') });
  const list = (s.rates || []).map(r => ({ id: r.object_id, provider: r.provider, service: r.servicelevel?.name || '', days: r.estimated_days,
    amount: Math.round(parseFloat(r.amount) * 100) })).sort((a, b) => a.amount - b.amount);
  if (!list.length) throw new Error('No rates came back. ' + ((s.messages || []).map(m => m.text).join(' ') || 'Check the address and box size.'));
  return list;
}
async function buyRate(rateId, ref) {
  const t = await call('/transactions/', { rate: rateId, label_file_type: 'PDF_4x6', async: false, metadata: String(ref || '') });
  if (t.status !== 'SUCCESS') throw new Error('Label failed: ' + ((t.messages || []).map(m => m.text).join(' ') || t.status));
  const rate = await call('/rates/' + rateId).catch(() => null);
  return { label: t.label_url, tracking: t.tracking_number, carrier: rate?.provider || 'USPS' };
}

module.exports = { enabled, isTest, rates, buy, ratesTo, buyRate, defaultParcel, missingFrom };
