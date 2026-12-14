-- Phase 5b: STL downloads of proven products (site + Etsy), each on Eric's tap.
ALTER TABLE skus ADD COLUMN IF NOT EXISTS digital boolean NOT NULL DEFAULT false;   -- download SKUs never print
ALTER TABLE models ADD COLUMN IF NOT EXISTS want_file boolean NOT NULL DEFAULT false; -- hub asked the PC for the file
ALTER TABLE models ADD COLUMN IF NOT EXISTS file bytea;
CREATE TABLE IF NOT EXISTS digital_offers (
  id              serial PRIMARY KEY,
  product_id      integer NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  source_listing  integer REFERENCES listings(id) ON DELETE SET NULL,   -- the physical listing (photos, tags, category)
  model_id        integer REFERENCES models(id) ON DELETE SET NULL,
  brief_id        integer REFERENCES briefs(id) ON DELETE SET NULL,
  file_name       text,
  price           numeric(10,2) NOT NULL,
  status          text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','waiting_file','creating','draft','live','declined','error')),
  site_url        text,
  etsy_listing_id text,
  copy            jsonb,
  error           text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  decided_at      timestamptz,
  published_at    timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS digital_offers_one ON digital_offers (product_id) WHERE status <> 'declined';
