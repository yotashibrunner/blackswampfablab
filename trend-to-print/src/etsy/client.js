// Etsy Open API v3 client: OAuth2 + PKCE, token refresh, throttling, retries.
// Docs: https://developer.etsy.com/documentation
// Since Feb 9 2026 every request needs `x-api-key: keystring:shared_secret`.
import crypto from 'node:crypto';
import { q, one } from '../db.js';

// Overridable only for the integration test's mock Etsy server.
const API = process.env.ETSY_API_BASE || 'https://api.etsy.com/v3';
const AUTH_URL = 'https://www.etsy.com/oauth/connect';
const TOKEN_URL = process.env.ETSY_TOKEN_URL || 'https://api.etsy.com/v3/public/oauth/token';

// Phase 1 is read-only on purpose (guardrail: least privilege). Phase 4 adds listings_w.
export const SCOPES = (process.env.ETSY_SCOPES || 'listings_r transactions_r shops_r profile_r').split(/[ ,]+/);

function env() {
  const key = process.env.ETSY_KEYSTRING, secret = process.env.ETSY_SHARED_SECRET;
  if (!key || !secret) throw new Error('ETSY_KEYSTRING and ETSY_SHARED_SECRET must be set (Etsy > Your Apps).');
  const redirect = process.env.ETSY_REDIRECT_URI || `${(process.env.PUBLIC_URL || 'http://localhost:3000').replace(/\/$/, '')}/oauth/etsy/callback`;
  return { key, secret, redirect };
}

const b64url = buf => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// ---- Site broker mode: blackswampfablab.com already holds the Etsy connection.
// Set SITE_URL and this service borrows the site's access token instead of running its own OAuth.
// Requests are signed with the Etsy shared secret both services already have (or OPS_TOKEN if set, which
// must then match the site's ETSY_TOKEN_SHARE_KEY).
export const brokerMode = () => Boolean(process.env.SITE_URL);
const brokerKey = () => (process.env.OPS_TOKEN || process.env.ETSY_SHARED_SECRET || '').trim();
let brokerCache = null;
export async function brokerInfo(force = false) {
  if (!force && brokerCache && brokerCache.expires_at - Date.now() > 90_000) return brokerCache;
  const sig = crypto.createHmac('sha256', brokerKey()).update('etsy-token-v1').digest('hex');
  const res = await fetch(`${process.env.SITE_URL.replace(/\/$/, '')}/ops/etsy-token`, { headers: { 'x-ops-token': sig }, signal: AbortSignal.timeout(15000) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Site token broker ${res.status}: ${body.error || 'check SITE_URL and that ETSY_SHARED_SECRET matches the site'}`);
  brokerCache = { ...body, expires_at: Math.max(Number(body.expires_at) || 0, Date.now() + 5 * 60_000) };
  return brokerCache;
}

export async function buildAuthUrl() {
  if (brokerMode()) return `${process.env.SITE_URL.replace(/\/$/, '')}/admin/etsy/connect`;
  const { key, redirect } = env();
  const verifier = b64url(crypto.randomBytes(48));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  const state = b64url(crypto.randomBytes(16));
  await q('DELETE FROM oauth_state WHERE created_at < now() - interval \'1 hour\'');
  await q('INSERT INTO oauth_state(state, code_verifier) VALUES ($1,$2)', [state, verifier]);
  const u = new URL(AUTH_URL);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('redirect_uri', redirect);
  u.searchParams.set('scope', SCOPES.join(' '));
  u.searchParams.set('client_id', key);
  u.searchParams.set('state', state);
  u.searchParams.set('code_challenge', challenge);
  u.searchParams.set('code_challenge_method', 'S256');
  return u.toString();
}

async function tokenRequest(params) {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params)
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Etsy token error ${res.status}: ${JSON.stringify(body)}`);
  return body;
}

async function saveToken(t, meta = {}) {
  const prev = await one(`SELECT meta FROM oauth_tokens WHERE provider='etsy'`);
  const m = { ...(prev?.meta || {}), ...meta };
  await q(`INSERT INTO oauth_tokens(provider, access_token, refresh_token, expires_at, meta, updated_at)
           VALUES ('etsy',$1,$2, now() + make_interval(secs => $3), $4, now())
           ON CONFLICT (provider) DO UPDATE SET access_token=EXCLUDED.access_token, refresh_token=EXCLUDED.refresh_token,
             expires_at=EXCLUDED.expires_at, meta=EXCLUDED.meta, updated_at=now()`,
    [t.access_token, t.refresh_token, t.expires_in ?? 3600, m]);
}

export async function handleCallback({ code, state }) {
  const { key, redirect } = env();
  const st = await one('DELETE FROM oauth_state WHERE state=$1 RETURNING code_verifier', [state]);
  if (!st) throw new Error('Unknown or expired OAuth state. Start the connect flow again.');
  const t = await tokenRequest({ grant_type: 'authorization_code', client_id: key, redirect_uri: redirect, code, code_verifier: st.code_verifier });
  await saveToken(t, { scopes: SCOPES });
  const me = await etsy('GET', '/application/users/me');
  await saveToken(t, { user_id: me.user_id, shop_id: me.shop_id, scopes: SCOPES });
  return me;
}

async function accessToken() {
  if (brokerMode()) return (await brokerInfo()).access_token;
  const row = await one(`SELECT * FROM oauth_tokens WHERE provider='etsy'`);
  if (!row) throw new Error('Etsy is not connected yet. Open the dashboard and click "Connect Etsy".');
  if (new Date(row.expires_at).getTime() - Date.now() > 120_000) return row.access_token;
  const { key } = env();
  const t = await tokenRequest({ grant_type: 'refresh_token', client_id: key, refresh_token: row.refresh_token });
  await saveToken(t);
  return t.access_token;
}

export async function shopId() {
  if (process.env.ETSY_SHOP_ID) return process.env.ETSY_SHOP_ID;
  if (brokerMode()) return String((await brokerInfo()).shop_id);
  const row = await one(`SELECT meta FROM oauth_tokens WHERE provider='etsy'`);
  if (row?.meta?.shop_id) return String(row.meta.shop_id);
  const me = await etsy('GET', '/application/users/me');
  return String(me.shop_id);
}

export async function isConnected() {
  if (brokerMode()) {
    try { const b = await brokerInfo(); return { connected: true, via: 'site', shop_id: b.shop_id, shop_name: b.shop_name, scopes: String(b.scopes || '').split(' ') }; }
    catch (e) { return { connected: false, via: 'site', error: e.message }; }
  }
  const row = await one(`SELECT meta, updated_at FROM oauth_tokens WHERE provider='etsy'`);
  return row ? { connected: true, ...row.meta, updated_at: row.updated_at } : { connected: false };
}

// ---- throttled request with retry (Etsy: ~10 QPS, 10k/day)
let last = 0;
const sleep = ms => new Promise(r => setTimeout(r, ms));

export class KillSwitchError extends Error {}
let ksCache = { at: 0, on: false };
/** Guardrail: with the kill switch on, nothing is written to Etsy (reads still work). Cached 15s. */
export async function killSwitchOn() {
  if (Date.now() - ksCache.at > 15_000) {
    const r = await one(`SELECT value FROM settings WHERE key='kill_switch'`).catch(() => null);
    ksCache = { at: Date.now(), on: r?.value === true || r?.value === 'true' };
  }
  return ksCache.on;
}
export const resetKillSwitchCache = () => { ksCache.at = 0; };

export async function etsy(method, pathname, { query, body, form, multipart, auth = true } = {}, attempt = 0) {
  if (method !== 'GET' && attempt === 0 && await killSwitchOn()) {
    await q(`INSERT INTO action_log(actor, action, detail) VALUES ('guardrail','blocked_by_kill_switch',$1)`, [{ method, path: pathname }]).catch(() => {});
    throw new KillSwitchError(`Kill switch is on: ${method} ${pathname} was not sent to Etsy.`);
  }
  const { key, secret } = env();
  const wait = 120 - (Date.now() - last);
  if (wait > 0) await sleep(wait);
  last = Date.now();
  const u = new URL(API + pathname);
  for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
  const res = await fetch(u, {
    method,
    headers: {
      'x-api-key': `${key}:${secret}`,
      ...(auth ? { authorization: `Bearer ${await accessToken()}` } : {}), // public endpoints need only the API key
      accept: 'application/json',
      ...(body ? { 'content-type': 'application/json' } : form ? { 'content-type': 'application/x-www-form-urlencoded' } : {})
    },
    // body = JSON, form = x-www-form-urlencoded (createDraftListing, updateListing), multipart = FormData (image upload)
    body: body ? JSON.stringify(body) : form ? new URLSearchParams(form).toString() : multipart ? multipart() : undefined
  });
  if (res.status === 401 && brokerMode() && attempt === 0) {
    brokerCache = null;
    return etsy(method, pathname, { query, body, form, multipart, auth }, attempt + 1);
  }
  if ((res.status === 429 || res.status >= 500) && attempt < 5) {
    const ra = Number(res.headers.get('retry-after')) || 2 ** attempt;
    await sleep(ra * 1000);
    return etsy(method, pathname, { query, body, form, multipart, auth }, attempt + 1);
  }
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  if (!res.ok) throw new Error(`Etsy ${method} ${pathname} -> ${res.status}: ${typeof data === 'string' ? data.slice(0, 300) : JSON.stringify(data)}`);
  return data;
}

// Paginate an endpoint that returns {count, results}
export async function* paginate(pathname, query = {}, limit = 100) {
  let offset = 0;
  for (;;) {
    const page = await etsy('GET', pathname, { query: { ...query, limit, offset } });
    const results = page.results || [];
    for (const r of results) yield r;
    offset += results.length;
    if (!results.length || offset >= (page.count ?? 0)) break;
  }
}

export const money = m => (m && typeof m === 'object' ? (m.amount ?? 0) / (m.divisor || 100) : Number(m || 0));
