// Human-readable summaries used by Telegram, the CLI and the dashboard.
import { rows, one } from '../db.js';
import { esc } from '../notify/telegram.js';
import { filamentAlerts } from '../queue/index.js';

const $ = n => (n == null ? '—' : `$${Number(n).toFixed(2)}`);
const hm = m => { m = Math.round(m); return m >= 60 ? `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}` : `${m}m`; };
const time = (d, tz) => new Date(d).toLocaleTimeString('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' });

export async function farmKpis() {
  return one(`
    SELECT round(sum(profit) / NULLIF(sum(print_hours),0), 2) AS pph,
           sum(units) AS units, round(sum(net_revenue),2) AS net_revenue, round(sum(profit),2) AS profit,
           round(sum(print_hours),1) AS print_hours,
           count(*) FILTER (WHERE NOT has_print_data) AS skus_missing_data,
           count(*) AS skus
    FROM profit_per_print_hour`);
}

export function planText(plan, tz = 'America/New_York') {
  const lines = [`<b>🖨 Print queue</b> · utilization next 24h: <b>${Math.round(plan.utilization * 100)}%</b> (target ${Math.round(plan.settings.low * 100)}–${Math.round(plan.settings.high * 100)}%)`];
  for (const p of plan.printers) {
    const a = plan.assignments[p.id] || [];
    lines.push(`\n<b>${esc(p.name)}</b> ${p.status !== 'idle' ? `(${p.status})` : ''}`);
    if (!a.length) lines.push('  — nothing queued');
    for (const x of a.slice(0, 4)) {
      lines.push(`  ${x.overnight ? '🌙' : '☀️'} ${time(x.start, tz)}–${time(x.end, tz)} T${x.job.tier} #${x.job.id} ${esc(x.job.label)} · ${esc(x.job.material)} ${esc(x.job.color)} · ${hm(x.minutes)}`);
    }
    if (a.length > 4) lines.push(`  … +${a.length - 4} more`);
  }
  if (plan.blocked.length) lines.push(`\n⛔ Blocked: ${plan.blocked.map(b => `#${b.job.id} ${esc(b.reason)}`).join('; ')}`);
  if (plan.unscheduled.length) lines.push(`\n⏳ ${plan.unscheduled.length} job(s) beyond the 24h horizon`);
  lines.push(`\n<i>${esc(plan.note)}</i>`);
  return lines.join('\n');
}

export async function profitText(limit = 5) {
  const k = await farmKpis();
  const top = await rows(`SELECT * FROM profit_per_print_hour WHERE pph IS NOT NULL ORDER BY pph DESC LIMIT $1`, [limit]);
  const bottom = await rows(`SELECT * FROM profit_per_print_hour WHERE pph IS NOT NULL ORDER BY pph ASC LIMIT $1`, [limit]);
  const name = r => `${esc(r.product_name || r.sku_code)}${r.variant && r.variant !== 'default' ? ` (${esc(r.variant)})` : ''}`;
  return [
    `<b>💰 Profit per print hour</b> (90d): <b>${$(k.pph)}/h</b> · profit ${$(k.profit)} on ${k.units ?? 0} units, ${k.print_hours ?? 0} print h`,
    k.skus_missing_data ? `⚠️ ${k.skus_missing_data}/${k.skus} SKUs have no print time/grams yet: drop sliced files in the dashboard` : '',
    '\n<b>Best</b>', ...top.map(r => `  ${$(r.pph)}/h · ${name(r)} · ${r.pph_basis}`),
    '\n<b>Worst</b>', ...bottom.map(r => `  ${$(r.pph)}/h · ${name(r)} · ${r.pph_basis}`)
  ].filter(Boolean).join('\n');
}

export async function filamentText() {
  const a = await filamentAlerts();
  if (!a.length) return '🧵 Filament OK';
  return ['<b>🧵 Filament reorder</b>', ...a.map(f => `  ${f.will_stall ? '⛔ WILL STALL' : '⚠️'} ${esc(f.material_name)} ${esc(f.color_name)}: ${Math.round(f.grams_left)}g on hand, ${Math.round(f.grams_reserved)}g reserved (reorder at ${Math.round(f.reorder_at)}g)`)].join('\n');
}

export async function auditText(audit, n = 8) {
  const s = audit.summary;
  const worst = audit.listings.filter(l => l.action === 'KILL' || l.action === 'FIX').slice(-n).reverse();
  return [`<b>🔎 Listing audit</b>: ${s.listings} active · keep ${s.keep} · tune ${s.tune} · fix ${s.fix} · kill ${s.kill}`,
    ...worst.map(l => `  ${l.action === 'KILL' ? '🗑' : '🔧'} ${esc(l.title.slice(0, 60))}\n     ${l.views_per_day} views/day · ${(l.conversion * 100).toFixed(1)}% conv · ${esc(l.fixes[0] || '')}`)].join('\n');
}

export async function dailyDigest(plan, audit) {
  const openOrders = await one(`SELECT count(DISTINCT external_order_id) AS n FROM orders WHERE status='paid'`);
  const parts = [`<b>☀️ Fab Lab morning brief</b> · ${openOrders.n} open order(s) to ship`, await profitText(3), planText(plan, plan.settings.tz), await filamentText()];
  if (audit) parts.push(await auditText(audit, 5));
  return parts.join('\n\n');
}
