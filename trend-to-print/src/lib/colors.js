const COLORS = ['black','white','gray','grey','silver','red','blue','navy','green','olive','yellow','orange','purple','pink',
  'brown','tan','beige','gold','bronze','copper','teal','cyan','magenta','clear','transparent','natural','glow','galaxy','marble','wood','carbon'];
const MATERIALS = ['PLA+','PLA','PETG','ABS','ASA','TPU','PA','PC','CF'];

export function detectColor(text, fallback = 'Black') {
  const t = String(text || '').toLowerCase();
  for (const c of COLORS) if (new RegExp(`\\b${c}\\b`).test(t)) return c === 'grey' ? 'Gray' : c[0].toUpperCase() + c.slice(1);
  return fallback;
}
export function detectMaterial(text, fallback = 'PLA') {
  const t = String(text || '').toUpperCase();
  for (const m of MATERIALS) if (new RegExp(`(^|[^A-Z])${m.replace('+', '\\+')}([^A-Z]|$)`).test(t)) return m === 'PLA+' ? 'PLA' : m;
  return fallback;
}
