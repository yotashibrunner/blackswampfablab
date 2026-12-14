-- Models the PC found (numbers only; files stay on the PC) and their estimates.
CREATE TABLE IF NOT EXISTS models (
  id        serial PRIMARY KEY,
  sha       text UNIQUE NOT NULL,
  name      text NOT NULL,
  path      text,
  bytes     bigint,
  mtime     timestamptz,
  metrics   jsonb,             -- volume_cm3, area_cm2, bbox_mm, height_mm, triangles
  sliced    jsonb,             -- Bambu prediction from a .gcode.3mf: seconds, grams, material, objects
  source    text NOT NULL DEFAULT 'pc',
  sku_ids   integer[],
  seen_at   timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS models_name ON models (lower(name));
