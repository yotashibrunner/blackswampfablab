-- Trend-to-Print: full data model (all phases). Phase 1 uses the "core" block;
-- later-phase tables are created now so agents can be added without migrations.

-- ============================================================ settings / infra
CREATE TABLE IF NOT EXISTS settings (
  key         text PRIMARY KEY,
  value       jsonb NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS oauth_tokens (
  provider      text PRIMARY KEY,            -- 'etsy'
  access_token  text NOT NULL,
  refresh_token text NOT NULL,
  expires_at    timestamptz NOT NULL,
  meta          jsonb NOT NULL DEFAULT '{}', -- shop_id, user_id, scopes
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS oauth_state (
  state         text PRIMARY KEY,
  code_verifier text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- Every agent action is logged (guardrail: audit trail + kill switch lives in settings.kill_switch)
CREATE TABLE IF NOT EXISTS action_log (
  id      bigserial PRIMARY KEY,
  at      timestamptz NOT NULL DEFAULT now(),
  actor   text NOT NULL,        -- 'importer', 'scheduler', 'eric', ...
  action  text NOT NULL,
  detail  jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS action_log_at ON action_log (at DESC);

CREATE TABLE IF NOT EXISTS alerts_sent (
  dedupe_key text PRIMARY KEY,
  sent_at    timestamptz NOT NULL DEFAULT now()
);

-- ============================================================ core (phase 1)
CREATE TABLE IF NOT EXISTS printers (
  id           serial PRIMARY KEY,
  name         text UNIQUE NOT NULL,
  model        text NOT NULL,
  status       text NOT NULL DEFAULT 'idle'
               CHECK (status IN ('idle','printing','plate_full','maintenance','offline')),
  current_job  integer,
  hours_used   numeric(10,2) NOT NULL DEFAULT 0,
  avg_watts    numeric(8,1) NOT NULL DEFAULT 150,
  materials    text[] NOT NULL DEFAULT '{PLA,PETG}',   -- what it can run
  loaded       jsonb NOT NULL DEFAULT '[]',            -- [{"material":"PLA","color":"Black"}] currently in AMS/spool
  speed_factor numeric(4,2) NOT NULL DEFAULT 1.00,     -- est_minutes * factor (X1C baseline = 1.0)
  busy_until   timestamptz,
  active       boolean NOT NULL DEFAULT true
);

CREATE TABLE IF NOT EXISTS filament (
  id           serial PRIMARY KEY,
  material     text NOT NULL,
  color        text NOT NULL,
  brand        text,
  grams_left   numeric(10,1) NOT NULL DEFAULT 1000,
  spool_grams  numeric(10,1) NOT NULL DEFAULT 1000,
  cost_per_kg  numeric(8,2) NOT NULL,
  reorder_at   numeric(10,1) NOT NULL DEFAULT 1500,     -- grams across all spools of this material+color
  on_order     boolean NOT NULL DEFAULT false,
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS filament_mc ON filament (lower(material), lower(color));

CREATE TABLE IF NOT EXISTS products (
  id           serial PRIMARY KEY,
  name         text NOT NULL,
  brief_id     integer,
  design_file  text,
  parametric   boolean NOT NULL DEFAULT false,
  scan_ref     text,
  material     text NOT NULL DEFAULT 'PLA',
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active','watch','retired')),
  evergreen    boolean NOT NULL DEFAULT false,
  launched_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS skus (
  id              serial PRIMARY KEY,
  product_id      integer REFERENCES products(id) ON DELETE CASCADE,
  sku_code        text UNIQUE NOT NULL,
  variant         text NOT NULL DEFAULT 'default',
  material        text NOT NULL DEFAULT 'PLA',
  color           text NOT NULL DEFAULT 'Black',
  print_minutes   numeric(10,1),                 -- per unit, effective (plate time / units per plate)
  grams           numeric(10,1),                 -- per unit incl. supports
  units_per_plate integer NOT NULL DEFAULT 1,
  material_cost   numeric(10,2),                 -- optional override, else computed from filament
  extra_cost      numeric(10,2) NOT NULL DEFAULT 0, -- hardware, magnets, inserts, screws per unit
  price           numeric(10,2),
  shelf_qty       integer NOT NULL DEFAULT 0,    -- finished units on hand
  made_to_order   boolean NOT NULL DEFAULT false, -- personalized/custom: never stocked, restocked or used as filler
  restock_min     integer,                        -- null = auto from velocity
  restock_max     integer,
  data_source     text NOT NULL DEFAULT 'unset',  -- 'unset' | 'manual' | 'slicer' | 'learned'
  active          boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS listings (
  id            serial PRIMARY KEY,
  sku_id        integer REFERENCES skus(id) ON DELETE SET NULL,   -- primary sku (single-variant listings)
  product_id    integer REFERENCES products(id) ON DELETE SET NULL,
  channel       text NOT NULL,                  -- etsy | ebay | shopify | site | tiktok | amazon
  external_id   text NOT NULL,
  url           text,
  title         text,
  description   text,
  tags          text[] NOT NULL DEFAULT '{}',
  photo_set     jsonb NOT NULL DEFAULT '[]',
  photo_count   integer NOT NULL DEFAULT 0,
  price         numeric(10,2),
  quantity      integer,
  views         integer NOT NULL DEFAULT 0,     -- lifetime, as reported by channel
  favorites     integer NOT NULL DEFAULT 0,
  status        text NOT NULL DEFAULT 'active',
  listed_at     timestamptz,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (channel, external_id)
);

-- Variants of a channel listing -> our SKUs
CREATE TABLE IF NOT EXISTS listing_skus (
  listing_id           integer REFERENCES listings(id) ON DELETE CASCADE,
  sku_id               integer REFERENCES skus(id) ON DELETE CASCADE,
  external_product_id  text,
  external_sku         text,
  PRIMARY KEY (listing_id, sku_id)
);

CREATE TABLE IF NOT EXISTS listing_stats (
  listing_id  integer REFERENCES listings(id) ON DELETE CASCADE,
  date        date NOT NULL,
  views       integer NOT NULL DEFAULT 0,   -- views gained that day (delta of lifetime counter)
  views_total integer NOT NULL DEFAULT 0,   -- lifetime counter snapshot
  favorites   integer NOT NULL DEFAULT 0,
  orders      integer NOT NULL DEFAULT 0,
  revenue     numeric(12,2) NOT NULL DEFAULT 0,
  ad_spend    numeric(12,2) NOT NULL DEFAULT 0,
  PRIMARY KEY (listing_id, date)
);

-- One row per order LINE (an Etsy transaction). Money in USD.
CREATE TABLE IF NOT EXISTS orders (
  id                 serial PRIMARY KEY,
  channel            text NOT NULL,
  external_order_id  text NOT NULL,
  external_line_id   text NOT NULL,
  listing_id         integer REFERENCES listings(id) ON DELETE SET NULL,
  sku_id             integer REFERENCES skus(id) ON DELETE SET NULL,
  qty                integer NOT NULL DEFAULT 1,
  gross              numeric(12,2) NOT NULL DEFAULT 0,  -- item price * qty - discount share
  shipping_charged   numeric(12,2) NOT NULL DEFAULT 0,  -- buyer-paid shipping share
  tax_collected      numeric(12,2) NOT NULL DEFAULT 0,  -- marketplace-collected (affects processing fee only)
  fees               numeric(12,2) NOT NULL DEFAULT 0,  -- all channel fees for this line
  fee_detail         jsonb NOT NULL DEFAULT '{}',
  fee_source         text NOT NULL DEFAULT 'estimated', -- 'estimated' | 'ledger'
  shipping           numeric(12,2) NOT NULL DEFAULT 0,  -- label cost we paid (line share)
  net                numeric(12,2) NOT NULL DEFAULT 0,  -- gross + shipping_charged - fees - shipping
  offsite_ad         boolean NOT NULL DEFAULT false,
  buyer_ref          text,                              -- channel buyer id, for repeat-buyer share
  status             text NOT NULL DEFAULT 'paid'
                     CHECK (status IN ('paid','shipped','completed','cancelled','refunded')),
  ordered_at         timestamptz NOT NULL,
  shipped_at         timestamptz,
  fulfillment        text,                              -- 'shelf' | 'print' once decided
  UNIQUE (channel, external_line_id)
);
CREATE INDEX IF NOT EXISTS orders_sku_time ON orders (sku_id, ordered_at);
CREATE INDEX IF NOT EXISTS orders_order ON orders (channel, external_order_id);

CREATE TABLE IF NOT EXISTS ledger_entries (       -- raw Etsy payment ledger for fee reconciliation
  entry_id        text PRIMARY KEY,
  channel         text NOT NULL DEFAULT 'etsy',
  created_at      timestamptz NOT NULL,
  amount          numeric(12,2) NOT NULL,       -- negative = charge
  ledger_type     text,
  reference_type  text,
  reference_id    text,
  description     text
);
CREATE INDEX IF NOT EXISTS ledger_ref ON ledger_entries (reference_type, reference_id);

CREATE TABLE IF NOT EXISTS print_jobs (
  id              serial PRIMARY KEY,
  sku_id          integer REFERENCES skus(id) ON DELETE CASCADE,
  order_id        integer REFERENCES orders(id) ON DELETE SET NULL,
  qty             integer NOT NULL DEFAULT 1,
  tier            smallint NOT NULL CHECK (tier BETWEEN 1 AND 4),  -- 1 paid, 2 restock, 3 launch, 4 filler
  printer_id      integer REFERENCES printers(id) ON DELETE SET NULL,
  material        text NOT NULL,
  color           text NOT NULL,
  est_minutes     numeric(10,1) NOT NULL,
  est_grams       numeric(10,1) NOT NULL DEFAULT 0,
  actual_minutes  numeric(10,1),
  actual_grams    numeric(10,1),
  status          text NOT NULL DEFAULT 'queued'
                  CHECK (status IN ('queued','assigned','printing','done','failed','cancelled')),
  plate_group     text,                  -- jobs sharing one plate
  shelf_extra     integer NOT NULL DEFAULT 0, -- extra units added to fill the plate; go to the shelf when done
  reason          text,                  -- why the job exists ("order #123", "restock to 6")
  due_by          timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  started_at      timestamptz,
  finished_at     timestamptz
);
CREATE INDEX IF NOT EXISTS print_jobs_open ON print_jobs (status, tier, created_at);

-- ============================================================ phase 2+ (created now, used later)
CREATE TABLE IF NOT EXISTS signals (
  id        bigserial PRIMARY KEY,
  source    text NOT NULL,
  entity    text NOT NULL,
  metric    text NOT NULL,
  value     numeric,
  velocity  numeric,
  url       text,
  raw       jsonb NOT NULL DEFAULT '{}',
  seen_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS signals_entity ON signals (entity, seen_at DESC);

CREATE TABLE IF NOT EXISTS opportunities (
  id            serial PRIMARY KEY,
  name          text NOT NULL,
  category      text,
  score         numeric(5,2),
  window_weeks  numeric(5,1),
  est_margin    numeric(6,2),
  ip_risk       text CHECK (ip_risk IN ('low','medium','high')),
  status        text NOT NULL DEFAULT 'new' CHECK (status IN ('new','go','watch','kill','launched','retired')),
  rationale     text,
  decided_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS pain_points (
  id              serial PRIMARY KEY,
  opportunity_id  integer REFERENCES opportunities(id) ON DELETE CASCADE,
  quote           text NOT NULL,
  source_url      text,
  theme           text,
  frequency       integer NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS briefs (
  id              serial PRIMARY KEY,
  opportunity_id  integer REFERENCES opportunities(id) ON DELETE SET NULL,
  problem         text,
  buyer           text,
  must_haves      jsonb NOT NULL DEFAULT '[]',
  price_target    numeric(10,2),
  print_limits    jsonb NOT NULL DEFAULT '{}',
  variants        jsonb NOT NULL DEFAULT '[]',
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS custom_requests (
  id          serial PRIMARY KEY,
  text        text NOT NULL,
  channel     text,
  category    text,
  cluster_id  integer,
  quoted      numeric(10,2),
  won         boolean,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS postmortems (
  id          serial PRIMARY KEY,
  product_id  integer REFERENCES products(id) ON DELETE CASCADE,
  predicted   jsonb NOT NULL DEFAULT '{}',
  actual      jsonb NOT NULL DEFAULT '{}',
  lessons     text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
