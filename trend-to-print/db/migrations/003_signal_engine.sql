-- Phase 2: signal engine. Extends the tables created in 001 and adds competitor / request tracking.

-- opportunities: one row per product keyword
ALTER TABLE opportunities ADD COLUMN IF NOT EXISTS keyword      text;
ALTER TABLE opportunities ADD COLUMN IF NOT EXISTS idea         text;
ALTER TABLE opportunities ADD COLUMN IF NOT EXISTS features     jsonb NOT NULL DEFAULT '{}';
ALTER TABLE opportunities ADD COLUMN IF NOT EXISTS sources      text[] NOT NULL DEFAULT '{}';
ALTER TABLE opportunities ADD COLUMN IF NOT EXISTS verdict      text CHECK (verdict IN ('go','watch','kill'));  -- scorer's call
ALTER TABLE opportunities ADD COLUMN IF NOT EXISTS scorer       text;          -- 'local:<model>' | 'claude:<model>' | 'heuristic'
ALTER TABLE opportunities ADD COLUMN IF NOT EXISTS scored_at    timestamptz;
ALTER TABLE opportunities ADD COLUMN IF NOT EXISTS needs_score  boolean NOT NULL DEFAULT true;
ALTER TABLE opportunities ADD COLUMN IF NOT EXISTS carded_at    timestamptz;   -- last sent as a Telegram card
ALTER TABLE opportunities ADD COLUMN IF NOT EXISTS launch_date  date;
ALTER TABLE opportunities ADD COLUMN IF NOT EXISTS updated_at   timestamptz NOT NULL DEFAULT now();
CREATE UNIQUE INDEX IF NOT EXISTS opportunities_keyword ON opportunities (keyword);

ALTER TABLE pain_points ADD COLUMN IF NOT EXISTS source   text;               -- etsy_review | reddit | request | amazon_review
ALTER TABLE pain_points ADD COLUMN IF NOT EXISTS rating   smallint;
ALTER TABLE pain_points ADD COLUMN IF NOT EXISTS seen_at  timestamptz NOT NULL DEFAULT now();
ALTER TABLE pain_points ADD COLUMN IF NOT EXISTS qhash    text;
CREATE UNIQUE INDEX IF NOT EXISTS pain_points_dedupe ON pain_points (opportunity_id, qhash);

CREATE INDEX IF NOT EXISTS signals_source_time ON signals (source, seen_at DESC);

-- competitor watch
CREATE TABLE IF NOT EXISTS competitor_shops (
  shop_id     text PRIMARY KEY,
  shop_name   text UNIQUE NOT NULL,
  active      boolean NOT NULL DEFAULT true,
  note        text,
  added_at    timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS competitor_snapshots (
  shop_id       text REFERENCES competitor_shops(shop_id) ON DELETE CASCADE,
  date          date NOT NULL,
  sold_total    integer,          -- Etsy lifetime transaction_sold_count
  active_count  integer,
  favorers      integer,
  review_count  integer,
  review_avg    numeric(3,2),
  PRIMARY KEY (shop_id, date)
);
CREATE TABLE IF NOT EXISTS competitor_listings (
  listing_id    text PRIMARY KEY,
  shop_id       text REFERENCES competitor_shops(shop_id) ON DELETE CASCADE,
  title         text,
  url           text,
  price         numeric(10,2),
  favorites     integer,
  views         integer,
  listed_at     timestamptz,
  first_seen    timestamptz NOT NULL DEFAULT now(),
  last_seen     timestamptz NOT NULL DEFAULT now(),
  history       jsonb NOT NULL DEFAULT '[]'   -- [{d, price, favorites}]
);

-- custom requests (from the site's request form and Etsy messages later)
ALTER TABLE custom_requests ADD COLUMN IF NOT EXISTS external_id   text;
ALTER TABLE custom_requests ADD COLUMN IF NOT EXISTS cluster_label text;
CREATE UNIQUE INDEX IF NOT EXISTS custom_requests_ext ON custom_requests (channel, external_id);
CREATE TABLE IF NOT EXISTS request_clusters (
  id              serial PRIMARY KEY,
  label           text NOT NULL,
  terms           text[] NOT NULL DEFAULT '{}',
  size            integer NOT NULL DEFAULT 0,
  opportunity_id  integer REFERENCES opportunities(id) ON DELETE SET NULL,
  updated_at      timestamptz NOT NULL DEFAULT now()
);
