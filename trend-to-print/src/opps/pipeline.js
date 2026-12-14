// Nightly signal engine run (cloud side) and the morning hand-off from the PC radar.
import crypto from 'node:crypto';
import { logAction, one } from '../db.js';
import { watchCompetitors } from '../signals/etsy.js';
import { pullSiteRequests, clusterRequests } from '../signals/requests.js';
import { addSignal, harvestInternalCandidates, enrich, scorePending, sendDigest } from './index.js';

export async function runScouts({ enrichLimit = 40 } = {}) {
  const out = {};
  const step = async (name, fn) => { try { out[name] = await fn(); } catch (e) { out[name] = { error: e.message }; console.error(`[scout ${name}]`, e.message); } };
  await step('competitors', async () => { const s = await watchCompetitors(); for (const x of s) await addSignal(x); return s.length; });
  await step('requests', async () => { const n = await pullSiteRequests(); const c = await clusterRequests(); return { pulled: n, clusters: c.length, repeated: c.filter(x => x.size > 1).length }; });
  await step('candidates', harvestInternalCandidates);
  await step('enrich', () => enrich({ limit: enrichLimit }));
  await step('score', () => scorePending({ limit: 60 }));
  await logAction('scout', 'nightly_run', out);
  return out;
}

/** Key the PC radar uses to talk to this service: derived from the Telegram bot token both already have. */
export function ingestKey() {
  if (process.env.TTP_INGEST_KEY) return process.env.TTP_INGEST_KEY.trim();
  const base = (process.env.TELEGRAM_BOT_TOKEN || '').trim().replace(/^bot/i, '');
  return base ? crypto.createHmac('sha256', base).update('ttp-ingest-v1').digest('hex') : null;
}

export async function finishMorning(send, { fallback = false } = {}) {
  if (fallback) {
    const day = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
    if (await one('SELECT 1 FROM alerts_sent WHERE dedupe_key=$1', [`opps:${day}`])) return { skipped: true };
  }
  const scored = await scorePending({ limit: 60 }); // anything the PC didn't score
  const d = await sendDigest(send);
  return { ...scored, ...d };
}
