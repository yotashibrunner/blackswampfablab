import { rows, q } from './db.js';

// Defaults. Every value is editable from the dashboard (Settings tab) or `node src/cli.js set key value`.
export const DEFAULT_SETTINGS = {
  // --- money in
  etsy_transaction_rate: 0.065,      // 6.5% of item + shipping
  etsy_processing_rate: 0.03,        // US Etsy Payments: 3% + $0.25 of order total incl. tax
  etsy_processing_fixed: 0.25,
  etsy_listing_fee: 0.20,            // charged on every sold unit (auto-renew)
  etsy_offsite_ads_rate: 0.15,       // 12% once trailing-12-month sales > $10k
  etsy_offsite_ads_cap: 100,
  expected_offsite_ad_share: 0.05,   // share of sales attributed to offsite ads, used for expected pph only
  // --- costs
  electricity_rate_kwh: 0.16,        // $/kWh (Toledo Edison residential all-in ~ $0.15-0.17)
  packaging_cost_per_order: 0.85,    // mailer/box + insert card + tape
  default_filament_cost_per_kg: 20,
  waste_factor: 1.10,                // purge, brims, failed prints
  expected_shipping_loss: 0,         // avg label cost minus shipping charged (0 if buyers pay shipping)
  // --- profit engine
  profit_window_days: 90,
  min_units_for_actual: 3,
  // --- print queue
  utilization_target_low: 0.75,
  utilization_target_high: 0.85,
  overnight_start_hour: 21,          // local hour long prints may start
  overnight_end_hour: 7,
  long_print_minutes: 240,           // prints this long or longer are steered overnight
  color_swap_penalty_minutes: 15,    // cost of a filament change when ranking jobs
  restock_top_n: 20,
  restock_min_units: 3,
  restock_max_units: 10,
  restock_days_cover: 14,
  paid_order_sla_hours: 48,          // paid orders older than this jump the color batching
  timezone: 'America/New_York',
  // --- guardrails
  kill_switch: false,                // true = nothing is written to Etsy/channels (drafts, publish, prices, retire); Telegram alerts to you continue
  // --- signal engine (phase 2)
  digest_size: 8,                    // opportunity cards per morning (plan: 5-10)
  digest_fallback_hour: 9,           // send cards by this hour even if the PC radar didn't report in
  judge_days: 30,                    // analyst: a listing is graded only after this many days live
  exit_days: 60,                     // exit review if no sales after this many days
  min_pph: 4,
  digital_offers: true,              // propose STL downloads of proven products (each needs your tap)
  digital_min_sales: 3,              // sold at least this many printed before offering the STL
  digital_price_pct: 0.3,            // STL price as a share of the printed price ($3.99-$12.99)                        // exit review if profit per print hour stays under this ($)
  seed_keywords: [],
  competitor_auto_max: 10,           // auto-watch up to this many shops that rank page one for our searches
  competitor_names: [],              // extra Etsy shop names to always watch                 // always-watched searches, e.g. ["rav4 accessories","gridfinity bins"]
  // --- shop
  shop_name: 'Black Swamp Fab Lab'
};

let cache = null, cacheAt = 0;
export async function getSettings(force = false) {
  if (!force && cache && Date.now() - cacheAt < 10_000) return cache;
  const r = await rows('SELECT key, value FROM settings');
  const s = { ...DEFAULT_SETTINGS };
  for (const { key, value } of r) s[key] = value;
  cache = s; cacheAt = Date.now();
  return s;
}

export async function setSetting(key, value) {
  await q(`INSERT INTO settings(key, value, updated_at) VALUES ($1, $2::jsonb, now())
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [key, JSON.stringify(value)]);
  cache = null;
}

export async function seedDefaults() {
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    await q(`INSERT INTO settings(key, value) VALUES ($1, $2::jsonb) ON CONFLICT DO NOTHING`, [k, JSON.stringify(v)]);
  }
  cache = null;
}
