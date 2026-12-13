import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { q, one } from './db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export async function loadFarm(file = path.join(__dirname, '..', 'config', 'farm.json')) {
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const p of cfg.printers || []) {
    await q(`INSERT INTO printers(name, model, avg_watts, materials, loaded, speed_factor)
             VALUES ($1,$2,$3,$4,$5,$6)
             ON CONFLICT (name) DO UPDATE SET model=EXCLUDED.model, avg_watts=EXCLUDED.avg_watts,
               materials=EXCLUDED.materials, speed_factor=EXCLUDED.speed_factor`,
      [p.name, p.model, p.avg_watts ?? 150, p.materials ?? ['PLA'], JSON.stringify(p.loaded ?? []), p.speed_factor ?? 1]);
  }
  for (const f of cfg.filament || []) {
    const ex = await one('SELECT id FROM filament WHERE lower(material)=lower($1) AND lower(color)=lower($2) LIMIT 1', [f.material, f.color]);
    if (!ex) {
      await q(`INSERT INTO filament(material, color, brand, grams_left, spool_grams, cost_per_kg, reorder_at)
               VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [f.material, f.color, f.brand ?? null, f.grams_left ?? 1000, f.spool_grams ?? 1000, f.cost_per_kg, f.reorder_at ?? 1000]);
    }
  }
  return { printers: cfg.printers?.length ?? 0, filament: cfg.filament?.length ?? 0 };
}
