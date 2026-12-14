-- Phase 5a: analyst, exit manager, post-mortems.
ALTER TABLE postmortems ADD COLUMN IF NOT EXISTS checkpoint integer;          -- days after launch: 30, 90
ALTER TABLE postmortems ADD COLUMN IF NOT EXISTS opportunity_id integer REFERENCES opportunities(id) ON DELETE SET NULL;
ALTER TABLE postmortems ADD COLUMN IF NOT EXISTS outcome text;                -- winner | ok | miss
CREATE UNIQUE INDEX IF NOT EXISTS postmortems_once ON postmortems (product_id, checkpoint);

-- One review per tired listing. Eric picks: retire, discount, redesign or keep. Nothing happens until he taps.
CREATE TABLE IF NOT EXISTS exit_reviews (
  id           serial PRIMARY KEY,
  listing_id   integer REFERENCES listings(id) ON DELETE CASCADE,
  product_id   integer REFERENCES products(id) ON DELETE SET NULL,
  reason       text NOT NULL,                  -- dead | fading | low_pph
  metrics      jsonb NOT NULL DEFAULT '{}',
  status       text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','retire','discount','redesign','keep','error')),
  result       text,
  snooze_until timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  decided_at   timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS exit_reviews_open ON exit_reviews (listing_id) WHERE status = 'proposed';
