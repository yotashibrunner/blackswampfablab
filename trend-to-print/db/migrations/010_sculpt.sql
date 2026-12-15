-- ComfyUI sculpt route: the concept image the 3D model was made from.
ALTER TABLE briefs ADD COLUMN IF NOT EXISTS concept_png bytea;
