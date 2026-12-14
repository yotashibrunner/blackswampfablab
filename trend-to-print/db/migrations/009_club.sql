-- Phase 5b: launch emails to the site's opt-in list, each sent only on Eric's tap.
CREATE TABLE IF NOT EXISTS email_drafts (
  id          serial PRIMARY KEY,
  listing_id  integer REFERENCES listings(id) ON DELETE SET NULL,
  kind        text NOT NULL DEFAULT 'launch',
  subject     text NOT NULL,
  html        text NOT NULL,
  interest    text,                       -- null = everyone
  audience    integer,
  status      text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','sent','skipped','error')),
  result      text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  decided_at  timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS email_drafts_once ON email_drafts (listing_id, kind);
