#!/usr/bin/env node
// Interactive setup: writes .env, creates the schema, loads the farm, sets your cost inputs.
import readline from 'node:readline/promises';
import fs from 'node:fs';
import { stdin as input, stdout as output } from 'node:process';

const rl = readline.createInterface({ input, output });
const env = fs.existsSync('.env') ? Object.fromEntries(fs.readFileSync('.env', 'utf8').split('\n').filter(l => l.includes('=') && !l.startsWith('#')).map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)])) : {};
const ask = async (k, q, def = env[k] || '') => { const a = (await rl.question(`${q}${def ? ` [${def.length > 40 ? def.slice(0, 12) + '…' : def}]` : ''}: `)).trim(); env[k] = a || def; return env[k]; };

console.log('\n=== Trend-to-Print setup (Enter keeps the value in brackets) ===\n');
await ask('DATABASE_URL', 'Postgres URL (Railway → Postgres → Connect → public URL)');
await ask('PUBLIC_URL', 'Public URL of this app (Railway domain, or http://localhost:3000)', env.PUBLIC_URL || 'http://localhost:3000');
await ask('DASHBOARD_PASSWORD', 'Dashboard password (any user name works)');
console.log(`\nEtsy: create an app at https://www.etsy.com/developers/your-apps and add this callback URL:\n  ${env.PUBLIC_URL.replace(/\/$/, '')}/oauth/etsy/callback\n`);
await ask('ETSY_KEYSTRING', 'Etsy keystring');
await ask('ETSY_SHARED_SECRET', 'Etsy shared secret');
await ask('TELEGRAM_BOT_TOKEN', 'Telegram bot token (your BSFB bot, from @BotFather)');
if (env.TELEGRAM_BOT_TOKEN && !env.TELEGRAM_CHAT_ID) {
  await rl.question('Send any message to the bot from your phone, then press Enter… ');
  try {
    const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/getUpdates`).then(r => r.json());
    const chat = r.result?.reverse().find(u => u.message)?.message.chat.id;
    if (chat) { env.TELEGRAM_CHAT_ID = String(chat); console.log(`  found chat id ${chat}`); }
    else console.log('  no message found (if the BSFB bot is already running, it consumed the update; enter the chat id manually)');
  } catch (e) { console.log('  could not reach Telegram:', e.message); }
}
await ask('TELEGRAM_CHAT_ID', 'Telegram chat id');
fs.writeFileSync('.env', Object.entries(env).filter(([, v]) => v !== '').map(([k, v]) => `${k}=${v}`).join('\n') + '\n');
console.log('\nwrote .env');

for (const [k, v] of Object.entries(env)) process.env[k] = v;
const { migrate, closeDb } = await import('../src/db.js');
const { seedDefaults, setSetting, getSettings } = await import('../src/settings.js');
const { loadFarm } = await import('../src/farm.js');
await migrate(); await seedDefaults();
console.log('schema ready;', await loadFarm());
const s = await getSettings(true);
for (const [k, q] of [['electricity_rate_kwh', 'Electricity $/kWh'], ['packaging_cost_per_order', 'Packaging $ per order'], ['default_filament_cost_per_kg', 'Default filament $/kg']]) {
  const a = (await rl.question(`${q} [${s[k]}]: `)).trim();
  if (a) await setSetting(k, Number(a));
}
await closeDb(); rl.close();
console.log(`\nDone. Start with \`npm start\`, open ${env.PUBLIC_URL}, click "Connect Etsy".\nEdit printers/filament in the Farm tab (or config/farm.json).`);
