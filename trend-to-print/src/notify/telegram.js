// Telegram: reuses the existing BSFB bot. Sending only needs TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID.
// Command polling is OFF by default because a bot token can only have ONE getUpdates consumer:
// if the BSFB bot already polls, set TELEGRAM_POLL=false (default) and use the dashboard, or
// point a webhook from the existing bot at POST /telegram/command.
import { q, one } from '../db.js';

const TG = () => process.env.TELEGRAM_API_BASE || 'https://api.telegram.org'; // overridable for tests
const api = (method, body) => fetch(`${TG()}/bot${process.env.TELEGRAM_BOT_TOKEN}/${method}`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
}).then(r => r.json());

import { brokerMode, brokerInfo } from '../etsy/client.js';

let siteChat = null;
async function chatId_() {
  if (process.env.TELEGRAM_CHAT_ID) return process.env.TELEGRAM_CHAT_ID;
  if (!siteChat && brokerMode()) { try { siteChat = (await brokerInfo()).telegram_chat_id || null; } catch { /* site down */ } }
  return siteChat;
}
// Chat id comes from env, or from the site (which auto-detected it) in site broker mode.
export const telegramEnabled = () => Boolean(process.env.TELEGRAM_BOT_TOKEN && (process.env.TELEGRAM_CHAT_ID || brokerMode()));

export const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export async function send(html, { chatId: chat, buttons } = {}) {
  const chatId = chat || await chatId_();
  if (!telegramEnabled() || !chatId) { console.log('[telegram disabled]\n' + html.replace(/<[^>]+>/g, '')); return null; }
  const chunks = [];
  for (let s = html; s.length; ) { let cut = s.length > 3900 ? s.lastIndexOf('\n', 3900) : s.length; if (cut <= 0) cut = 3900; chunks.push(s.slice(0, cut)); s = s.slice(cut); }
  let last;
  for (const [i, c] of chunks.entries()) {
    last = await api('sendMessage', { chat_id: chatId, text: c, parse_mode: 'HTML', disable_web_page_preview: true,
      ...(buttons && i === chunks.length - 1 ? { reply_markup: { inline_keyboard: buttons } } : {}) });
    if (!last.ok) console.error('telegram error', last);
  }
  return last;
}

/** Send once per dedupe key (e.g. 'filament:pla|black:2026-12-13'). */
export async function sendOnce(key, html, opts) {
  const r = await one('INSERT INTO alerts_sent(dedupe_key) VALUES ($1) ON CONFLICT DO NOTHING RETURNING dedupe_key', [key]);
  if (!r) return null;
  return send(html, opts);
}

export async function startPolling(handler) {
  if (!telegramEnabled() || process.env.TELEGRAM_POLL !== 'true') return;
  let offset = 0;
  const loop = async () => {
    try {
      const r = await fetch(`${TG()}/bot${process.env.TELEGRAM_BOT_TOKEN}/getUpdates?timeout=50&offset=${offset}`).then(r => r.json());
      for (const u of r.result || []) {
        offset = u.update_id + 1;
        const msg = u.message || u.callback_query?.message;
        const text = u.message?.text || u.callback_query?.data;
        if (!msg || String(msg.chat.id) !== String(await chatId_())) continue; // only Eric
        if (u.callback_query) await api('answerCallbackQuery', { callback_query_id: u.callback_query.id });
        try { const out = await handler(text); if (out) await send(out); } catch (e) { await send(`⚠️ ${esc(e.message)}`); }
      }
    } catch (e) { await new Promise(r => setTimeout(r, 5000)); }
    setImmediate(loop);
  };
  loop();
}

/** Photo with caption (and optional inline buttons). Falls back to text if the photo upload fails. */
export async function sendPhoto(buffer, caption, { buttons, mime = 'image/png' } = {}) {
  const chatId = await chatId_();
  if (!telegramEnabled() || !chatId) { console.log('[telegram disabled] ' + String(caption).replace(/<[^>]+>/g, '')); return null; }
  try {
    const fd = new FormData();
    fd.append('chat_id', String(chatId));
    fd.append('caption', String(caption).slice(0, 1020));
    fd.append('parse_mode', 'HTML');
    if (buttons) fd.append('reply_markup', JSON.stringify({ inline_keyboard: buttons }));
    fd.append('photo', new Blob([buffer], { type: mime }), mime === 'image/png' ? 'photo.png' : 'photo.jpg');
    const r = await fetch(`${TG()}/bot${process.env.TELEGRAM_BOT_TOKEN}/sendPhoto`, { method: 'POST', body: fd }).then(x => x.json());
    if (r.ok) return r;
  } catch { /* fall through */ }
  return send(caption, { buttons });
}
