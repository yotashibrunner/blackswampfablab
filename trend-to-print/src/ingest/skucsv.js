// Bulk-set SKU print data: sku_code,print_minutes,grams,units_per_plate,extra_cost,material,color,restock_min,restock_max,shelf_qty
import { q } from '../db.js';

export async function importSkuCsv(text) {
  const [head, ...lines] = text.trim().split(/\r?\n/);
  const cols = head.split(',').map(s => s.trim().toLowerCase());
  const allowed = ['print_minutes', 'grams', 'units_per_plate', 'extra_cost', 'material', 'color', 'restock_min', 'restock_max', 'shelf_qty', 'price'];
  let updated = 0, missing = [];
  for (const line of lines) {
    const v = line.split(',').map(s => s.trim()); const row = Object.fromEntries(cols.map((c, i) => [c, v[i]]));
    if (!row.sku_code) continue;
    const sets = [], params = [row.sku_code];
    for (const c of allowed) if (row[c] !== undefined && row[c] !== '') { params.push(row[c]); sets.push(`${c}=$${params.length}`); }
    if (!sets.length) continue;
    if (row.print_minutes || row.grams) sets.push(`data_source='manual'`);
    const r = await q(`UPDATE skus SET ${sets.join(', ')} WHERE sku_code=$1`, params);
    r.rowCount ? updated++ : missing.push(row.sku_code);
  }
  return { updated, missing };
}
