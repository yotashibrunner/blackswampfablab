-- One-tap links from a model file name to a product (Eric links once; same-named files match after that).
CREATE TABLE IF NOT EXISTS model_aliases (
  name_norm  text PRIMARY KEY,
  product_id integer NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
