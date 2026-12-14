-- Phase 3: product machine. A GO decision creates a brief; the brief moves through
-- brief -> designing -> designed -> printing -> printed -> photographed (-> listed in Phase 4) within 48 hours.
ALTER TABLE briefs ADD COLUMN IF NOT EXISTS stage        text NOT NULL DEFAULT 'brief'
  CHECK (stage IN ('brief','designing','designed','printing','printed','photographed','listed','rejected'));
ALTER TABLE briefs ADD COLUMN IF NOT EXISTS stage_at     jsonb NOT NULL DEFAULT '{}';   -- {"brief": ts, "designed": ts, ...}
ALTER TABLE briefs ADD COLUMN IF NOT EXISTS due_at       timestamptz;                   -- GO + 48h
ALTER TABLE briefs ADD COLUMN IF NOT EXISTS spec         jsonb;                         -- design brief from the radar's brief writer
ALTER TABLE briefs ADD COLUMN IF NOT EXISTS design       jsonb;                         -- {scores, size, issues, base, file names}
ALTER TABLE briefs ADD COLUMN IF NOT EXISTS stl          bytea;
ALTER TABLE briefs ADD COLUMN IF NOT EXISTS scad         text;
ALTER TABLE briefs ADD COLUMN IF NOT EXISTS preview_png  bytea;
ALTER TABLE briefs ADD COLUMN IF NOT EXISTS reject_reason text;
ALTER TABLE briefs ADD COLUMN IF NOT EXISTS attempts     integer NOT NULL DEFAULT 0;
ALTER TABLE briefs ADD COLUMN IF NOT EXISTS product_id   integer REFERENCES products(id) ON DELETE SET NULL;
ALTER TABLE briefs ADD COLUMN IF NOT EXISTS sku_id       integer REFERENCES skus(id) ON DELETE SET NULL;
ALTER TABLE briefs ADD COLUMN IF NOT EXISTS shot_list    jsonb NOT NULL DEFAULT '[]';   -- [{shot, done}]
ALTER TABLE briefs ADD COLUMN IF NOT EXISTS updated_at   timestamptz NOT NULL DEFAULT now();
UPDATE briefs SET due_at = created_at + interval '48 hours' WHERE due_at IS NULL;
UPDATE briefs SET stage_at = jsonb_build_object('brief', created_at) WHERE stage_at = '{}';

-- Scan library: the vehicles, tools and devices most worth having exact-fit scans of
CREATE TABLE IF NOT EXISTS scans (
  id          serial PRIMARY KEY,
  subject     text UNIQUE NOT NULL,          -- "1998 Toyota RAV4 2-door", "DeWalt 20V battery"
  kind        text NOT NULL DEFAULT 'vehicle' CHECK (kind IN ('vehicle','tool','device','other')),
  demand      integer NOT NULL DEFAULT 0,     -- custom requests + opportunities that need it
  sources     jsonb NOT NULL DEFAULT '[]',
  status      text NOT NULL DEFAULT 'wanted' CHECK (status IN ('wanted','scheduled','scanned','modeled')),
  areas       text,                           -- which parts to scan (dash, console, cupholder...)
  file_path   text,                           -- where the scan lives on the PC / NAS
  notes       text,
  pinned      boolean NOT NULL DEFAULT false, -- Eric's own vehicles etc. stay on the list
  updated_at  timestamptz NOT NULL DEFAULT now()
);
