#!/usr/bin/env node
// CLI: node src/cli.js <command> [args]
import fs from 'node:fs';
import { migrate, closeDb, rows, q } from './db.js';
import { seedDefaults, setSetting, getSettings } from './settings.js';
import { loadFarm } from './farm.js';
import { importAll } from './etsy/import.js';
import { buildPlan, commitNext, pickEvergreen, restockTargets } from './queue/index.js';
import { listingAudit, auditToCsv } from './audit/listings.js';
import { planText, profitText, filamentText, auditText, dailyDigest } from './reports/digest.js';
import { ingestSlicedFile, watchFolder } from './ingest/slicer.js';
import { importSkuCsv } from './ingest/skucsv.js';
import { handleCommand } from './commands.js';
import { send } from './notify/telegram.js';

const plain = s => s.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const [, , cmd, ...args] = process.argv;
const flag = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };

const cmds = {
  async migrate() { const a = await migrate(); await seedDefaults(); console.log('migrations applied:', a.join(', ') || 'none'); },
  async 'farm:load'() { console.log(await loadFarm(args[0])); },
  async import() { console.log(await importAll({ days: Number(flag('days', 90)) })); },
  async profit() { console.log(plain(await profitText(Number(flag('n', 10))))); },
  async 'profit:csv'() {
    const r = await rows('SELECT * FROM profit_per_print_hour ORDER BY pph DESC NULLS LAST');
    const cols = Object.keys(r[0] || {}); console.log([cols.join(','), ...r.map(x => cols.map(c => JSON.stringify(x[c] ?? '')).join(','))].join('\n'));
  },
  async queue() { const p = await buildPlan(); console.log(plain(planText(p, p.settings.tz))); if (args.includes('--commit')) console.log(await commitNext(p)); },
  async restock() { console.table((await restockTargets()).map(t => ({ sku: t.sku_code, vel: t.velocity, shelf: t.shelf_qty, avail: t.available, reorder: t.reorder, target: t.target, need: t.need }))); },
  async audit() { const a = await listingAudit(); if (args.includes('--csv')) console.log(auditToCsv(a)); else console.log(plain(await auditText(a, 50))); },
  async filament() { console.log(plain(await filamentText())); },
  async 'evergreen:pick'() { console.table(await pickEvergreen(Number(args[0] || 10))); },
  async digest() { const p = await buildPlan(); const t = await dailyDigest(p, await listingAudit()); if (args.includes('--send')) await send(t); else console.log(plain(t)); },
  async slicer() { for (const f of args.filter(a => !a.startsWith('--'))) console.log(await ingestSlicedFile(f, { skuCode: flag('sku') })); },
  async 'slicer:watch'() { console.log('watching', args[0]); watchFolder(args[0]); await new Promise(() => {}); },
  async 'sku:csv'() { console.log(await importSkuCsv(fs.readFileSync(args[0], 'utf8'))); },
  async set() { await setSetting(args[0], JSON.parse(args[1])); console.log('ok', args[0], '=', (await getSettings(true))[args[0]]); },
  async settings() { console.log(await getSettings(true)); },
  async cmd() { console.log(plain(await handleCommand(args.join(' ')))); },
  async demo() { const { seedDemo } = await import('./demo/seed.js'); console.log(await seedDemo()); },
  async 'demo:clear'() { const { clearAll } = await import('./demo/seed.js'); await clearAll(); console.log('cleared business data (settings/printers/filament kept)'); }
};

if (!cmds[cmd]) { console.log(`commands: ${Object.keys(cmds).join(', ')}`); process.exit(cmd ? 1 : 0); }
try { await cmds[cmd](); } catch (e) { console.error('error:', e.message); process.exitCode = 1; } finally { if (cmd !== 'slicer:watch') await closeDb(); }
