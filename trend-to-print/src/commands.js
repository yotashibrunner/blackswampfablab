// Text commands (Telegram polling, Telegram webhook relay, or CLI `node src/cli.js cmd "/queue"`)
import { buildPlan, commitNext, startJob, completeJob, addJob } from './queue/index.js';
import { planText, profitText, filamentText, auditText } from './reports/digest.js';
import { listingAudit } from './audit/listings.js';
import { importAll } from './etsy/import.js';
import { one, logAction } from './db.js';
import { setSetting } from './settings.js';
import { resetKillSwitchCache } from './etsy/client.js';
import { analystReport } from './analyst/index.js';
import { esc } from './notify/telegram.js';

export const HELP = `<b>Fab Lab commands</b>
/queue — plan for the next 24h
/next — assign the next job to every idle printer
/start &lt;job&gt; &lt;printer&gt; — job is printing
/done &lt;job&gt; [minutes] [grams] — job finished (numbers from the printer screen)
/fail &lt;job&gt; [grams] — failed, requeue it
/add &lt;sku_code&gt; &lt;qty&gt; [tier] — add a job (tier 3 launch / 4 filler)
/profit — profit per print hour
/filament — reorder status
/audit — listing audit
/import — pull Etsy now
/report — analyst report + 3 moves
/stop — kill switch ON: nothing gets written to Etsy
/resume — kill switch off`;

export async function handleCommand(text) {
  const [cmd, ...a] = String(text || '').trim().split(/\s+/);
  switch ((cmd || '').toLowerCase().replace(/@.*$/, '')) {
    case '/start':
      if (!a.length) return HELP; // Telegram's own /start
      { const r = await startJob(Number(a[0]), a[1]); return `▶️ Job #${r.job} printing on ${esc(r.printer)} (~${r.minutes}m)`; }
    case '/queue': return planText(await buildPlan());
    case '/next': {
      const plan = await buildPlan(); const n = await commitNext(plan);
      return n.length ? n.map(x => `▶️ <b>${esc(x.printer)}</b>: job #${x.job.id} ${esc(x.job.label)} · ${esc(x.job.material)} ${esc(x.job.color)}`).join('\n') : 'No idle printers or nothing queued.';
    }
    case '/done': { const r = await completeJob(Number(a[0]), { actualMinutes: a[1] ? Number(a[1]) : undefined, actualGrams: a[2] ? Number(a[2]) : undefined }); return `✅ Job #${r.job} done (${r.minutes}m, ${Math.round(r.grams)}g)`; }
    case '/fail': { const r = await completeJob(Number(a[0]), { ok: false, actualGrams: a[1] ? Number(a[1]) : undefined }); return `❌ Job #${r.job} failed and was requeued`; }
    case '/add': {
      const sku = await one('SELECT id FROM skus WHERE sku_code=$1', [a[0]]);
      if (!sku) return `SKU ${esc(a[0])} not found`;
      const j = await addJob({ skuId: sku.id, qty: Number(a[1] || 1), tier: Number(a[2] || 3), reason: 'added via Telegram' });
      return `➕ Job #${j.id}: ${j.qty}× ${esc(a[0])} (tier ${j.tier})`;
    }
    case '/profit': return profitText();
    case '/report': return analystReport();
    case '/stop': case '/kill': { await setSetting('kill_switch', true); resetKillSwitchCache(); await logAction('eric', 'kill_switch', { on: true }); return '🛑 Kill switch ON. Nothing will be written to Etsy (drafts, publish, prices, retire) until /resume.'; }
    case '/resume': { await setSetting('kill_switch', false); resetKillSwitchCache(); await logAction('eric', 'kill_switch', { on: false }); return '▶️ Kill switch off. Approved actions can reach Etsy again.'; }
    case '/filament': return filamentText();
    case '/audit': return auditText(await listingAudit());
    case '/import': { const r = await importAll(); return `⬇️ Imported ${r.listings} listings, ${r.order_lines} order lines, ${r.ledger_entries} ledger entries`; }
    default: return HELP;
  }
}
