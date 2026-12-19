const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads'); // public images
const FILE_DIR = path.join(DATA_DIR, 'files');     // private STL files
const REQUEST_DIR = path.join(DATA_DIR, 'requests'); // private customer uploads
for (const d of [DATA_DIR, UPLOAD_DIR, FILE_DIR, REQUEST_DIR]) fs.mkdirSync(d, { recursive: true });

const db = new Database(path.join(DATA_DIR, 'store.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT UNIQUE NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'misc',
  description TEXT DEFAULT '',
  images TEXT DEFAULT '[]',
  colors TEXT DEFAULT '',
  pricing_mode TEXT DEFAULT 'fixed',       -- fixed | sqft
  physical_enabled INTEGER DEFAULT 1,
  physical_price INTEGER DEFAULT 0,        -- cents
  sqft_price INTEGER DEFAULT 0,            -- cents per sq ft
  min_price INTEGER DEFAULT 0,             -- cents, sqft minimum
  stock INTEGER,                           -- NULL = made to order
  lead_time TEXT DEFAULT '',
  digital_enabled INTEGER DEFAULT 0,
  digital_price INTEGER DEFAULT 0,
  stl_path TEXT,
  stl_name TEXT,
  featured INTEGER DEFAULT 0,
  active INTEGER DEFAULT 1,
  sort INTEGER DEFAULT 0,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  number TEXT UNIQUE NOT NULL,
  access_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',  -- pending | paid | printing | shipped | complete | cancelled
  email TEXT, name TEXT, phone TEXT,
  items TEXT NOT NULL,
  subtotal INTEGER, shipping INTEGER, total INTEGER,
  has_physical INTEGER DEFAULT 0,
  request_id INTEGER,
  stripe_session TEXT, stripe_payment_intent TEXT,
  shipping_address TEXT,
  carrier TEXT, tracking TEXT, admin_notes TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  paid_at TEXT, shipped_at TEXT
);
CREATE TABLE IF NOT EXISTS downloads (
  token TEXT PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id INTEGER,
  file_path TEXT NOT NULL,
  file_name TEXT NOT NULL,
  count INTEGER DEFAULT 0,
  max_count INTEGER DEFAULT 5,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  number TEXT UNIQUE NOT NULL,
  access_key TEXT NOT NULL,
  type TEXT NOT NULL,                      -- custom_print | organizer | part_request | scan | design
  status TEXT NOT NULL DEFAULT 'new',      -- new | reviewing | quoted | accepted | paid | in_progress | done | declined
  name TEXT, email TEXT, phone TEXT,
  title TEXT, details TEXT,
  vehicle TEXT, dimensions TEXT, material TEXT, color TEXT, quantity INTEGER DEFAULT 1,
  deadline TEXT, budget TEXT, delivery TEXT DEFAULT 'ship',
  files TEXT DEFAULT '[]',
  quote_price INTEGER, quote_shipping INTEGER, quote_message TEXT, quote_lead TEXT,
  admin_notes TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  quoted_at TEXT
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS subscribers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT UNIQUE NOT NULL,
  interests TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',   -- pending | active | unsubscribed
  token TEXT NOT NULL,
  source TEXT DEFAULT '',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  confirmed_at TEXT, unsubscribed_at TEXT
);
CREATE TABLE IF NOT EXISTS broadcasts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  subject TEXT NOT NULL, interest TEXT, sent INTEGER DEFAULT 0, failed INTEGER DEFAULT 0,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP, finished_at TEXT
);
`);

// migrations for columns added after first release
const pcols = db.prepare('PRAGMA table_info(products)').all().map(c => c.name);
if (!pcols.includes('fitment')) db.exec("ALTER TABLE products ADD COLUMN fitment TEXT DEFAULT ''");
if (!pcols.includes('oem_part')) db.exec("ALTER TABLE products ADD COLUMN oem_part TEXT DEFAULT ''");

const DEFAULTS = {
  store_name: 'Black Swamp Fab Lab',
  tagline: '3D scanning and printing in Toledo.',
  announcement: '',
  categories: "parts|Replacement Parts\nauto|Automotive\norganizers|Gridfinity Organizers\nmesh|Meshtastic & Mesh Radios\nhome|Home & Shop\nprints|Prints & Gadgets",
  scout_price_built: '109', scout_price_kit: '29', scout_price_stl: '8', scout_colors: 'Black, Green, Orange, White',
  scout_etsy_built: '', scout_etsy_kit: '', scout_etsy_stl: '',
  shipping_flat: '800',
  free_shipping_over: '7500',
  download_days: '30',
  download_max: '5',
  local_pickup: 'Toledo, OH',
  ship_from_name: 'Black Swamp Fab Lab',
  ship_from_street: '4710 S Detroit Ave',
  ship_from_city: 'Toledo',
  ship_from_state: 'OH',
  ship_from_zip: '43614',
  ship_from_phone: '4192622837',
  parcel_default: '8x4x3, 0.5',
  about: "Black Swamp Fab Lab is a 3D scanning and printing shop in Toledo, Ohio, named for the Great Black Swamp that once covered this corner of the state.\n\nMost of our work is replacement parts: the clip, knob, bracket or cover that broke and can't be bought anymore. We also model prototypes, print short runs for small businesses, and sell Gridfinity organizers and printable files in the shop.",
  intro: "We scan, model and print parts: replacements for things that aren't made anymore, prototypes and short runs. For shops, restorers and anyone with a part that needs making.",
  contact_email: '',
  contact_phone: '(419) 262-2837',
  bin_colors: 'Red, Blue, Gray, White',
  bin_prices: '1x1|3.50\n1x2|5.00\n1x3|6.50\n2x2|8.00\n2x3|11.00\n2x4|14.00',
  drawer_rate_full: '60.00',
  drawer_rate_plate: '25.00',
  drawer_min: '30.00',
  drawer_rate_magnets: '10.00',
  gf_bed: '250',
  gf_fit: '1',
  gf_floor: '0',
};
const ins = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
for (const [k, v] of Object.entries(DEFAULTS)) ins.run(k, v);

function getSetting(k) {
  const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(k);
  return r ? r.value : DEFAULTS[k];
}
function setSetting(k, v) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, String(v));
}
function getCategories() {
  return getSetting('categories').split('\n').map(l => l.trim()).filter(Boolean).map(l => {
    const [key, label] = l.split('|');
    return { key: key.trim(), label: (label || key).trim() };
  });
}
function parseProduct(p) {
  if (!p) return p;
  return {
    ...p,
    images: JSON.parse(p.images || '[]'),
    colors: (p.colors || '').split(',').map(s => s.trim()).filter(Boolean),
  };
}
function token(n = 24) { return crypto.randomBytes(n).toString('base64url'); }
function shortCode(prefix) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (const b of crypto.randomBytes(6)) s += chars[b % chars.length];
  return `${prefix}-${s}`;
}
function slugify(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'item';
}

// One-time: add the mesh radio category to stores whose category list predates it (won't re-add if removed later).
if (getSetting('mesh_category_added') !== '1') {
  const cur = String(getSetting('categories') || '');
  if (!/^\s*mesh\|/m.test(cur)) setSetting('categories', cur.replace(/\s+$/, '') + '\nmesh|Meshtastic & Mesh Radios');
  setSetting('mesh_category_added', '1');
}

module.exports = { db, DATA_DIR, UPLOAD_DIR, FILE_DIR, REQUEST_DIR, getSetting, setSetting, getCategories, parseProduct, token, shortCode, slugify };
