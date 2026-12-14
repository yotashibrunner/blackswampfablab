-- Phase 4: launch. Photos -> AI listing copy -> Etsy draft -> Eric taps Publish -> live, then A/B tests.
ALTER TABLE listings ADD COLUMN IF NOT EXISTS taxonomy_id          bigint;
ALTER TABLE listings ADD COLUMN IF NOT EXISTS shipping_profile_id  bigint;
ALTER TABLE listings ADD COLUMN IF NOT EXISTS return_policy_id     bigint;
ALTER TABLE listings ADD COLUMN IF NOT EXISTS readiness_state_id   bigint;

CREATE TABLE IF NOT EXISTS brief_photos (
  id          serial PRIMARY KEY,
  brief_id    integer REFERENCES briefs(id) ON DELETE CASCADE,
  data        bytea NOT NULL,
  mime        text NOT NULL DEFAULT 'image/jpeg',
  rank        integer NOT NULL DEFAULT 99,          -- 1 = first photo on the listing
  etsy_image_id bigint,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS brief_photos_brief ON brief_photos (brief_id, rank);

CREATE TABLE IF NOT EXISTS listing_drafts (
  id                   serial PRIMARY KEY,
  brief_id             integer UNIQUE REFERENCES briefs(id) ON DELETE CASCADE,
  state                text NOT NULL DEFAULT 'needs_copy'
                       CHECK (state IN ('needs_copy','writing','copy_ready','drafting','draft','publishing','live','discarded','error')),
  title                text,
  description          text,
  tags                 text[] NOT NULL DEFAULT '{}',
  materials            text[] NOT NULL DEFAULT '{}',
  price                numeric(10,2),
  quantity             integer NOT NULL DEFAULT 10,
  taxonomy_id          bigint,
  shipping_profile_id  bigint,
  return_policy_id     bigint,
  readiness_state_id   bigint,
  etsy_listing_id      text,
  content              jsonb NOT NULL DEFAULT '{}',  -- video scripts, captions, pinterest text
  writer               text,                         -- which model wrote the copy
  attempts             integer NOT NULL DEFAULT 0,
  error                text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  published_at         timestamptz
);

-- A/B tests on live listings: first photo (automatic) and price (each change approved by Eric)
CREATE TABLE IF NOT EXISTS ab_tests (
  id               serial PRIMARY KEY,
  listing_id       integer REFERENCES listings(id) ON DELETE CASCADE,
  etsy_listing_id  text NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('photo','price')),
  arms             jsonb NOT NULL,                  -- photo: [{image_id}], price: [{price}]
  current          integer NOT NULL DEFAULT 0,      -- index of the arm that is live
  period_days      integer NOT NULL DEFAULT 7,
  periods          jsonb NOT NULL DEFAULT '[]',     -- [{arm, from, to, views, orders}]
  status           text NOT NULL DEFAULT 'running' CHECK (status IN ('proposed','running','done','cancelled')),
  winner           integer,
  started_at       timestamptz,
  switched_at      timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ab_tests_one_running ON ab_tests (etsy_listing_id, kind) WHERE status IN ('proposed','running');
