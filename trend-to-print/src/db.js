import pg from 'pg';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
pg.types.setTypeParser(1700, v => (v === null ? null : Number(v))); // numeric -> Number
pg.types.setTypeParser(20, v => (v === null ? null : Number(v)));   // bigint -> Number

let pool;
export function getPool() {
  if (!pool) {
    const cs = process.env.DATABASE_URL;
    if (!cs) throw new Error('DATABASE_URL is not set. Copy .env.example to .env or run `npm run setup`.');
    const needsSsl = /railway|rlwy|amazonaws|render|neon|supabase/.test(cs) && !/sslmode=disable/.test(cs)
      && !/\.railway\.internal/.test(cs);
    pool = new pg.Pool({ connectionString: cs, max: 8, ssl: needsSsl ? { rejectUnauthorized: false } : undefined });
  }
  return pool;
}

export const q = (text, params) => getPool().query(text, params);
export const rows = async (text, params) => (await q(text, params)).rows;
export const one = async (text, params) => (await q(text, params)).rows[0];

export async function tx(fn) {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const r = await fn(client);
    await client.query('COMMIT');
    return r;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

export async function migrate() {
  await q(`CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
  const dir = path.join(__dirname, '..', 'db', 'migrations');
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort();
  const done = new Set((await rows('SELECT name FROM schema_migrations')).map(r => r.name));
  const applied = [];
  for (const f of files) {
    // views file is idempotent (CREATE OR REPLACE) so always re-apply it to pick up changes
    if (done.has(f) && !f.includes('views')) continue;
    const sql = fs.readFileSync(path.join(dir, f), 'utf8');
    await tx(async c => {
      await c.query(sql);
      await c.query('INSERT INTO schema_migrations(name) VALUES ($1) ON CONFLICT DO NOTHING', [f]);
    });
    applied.push(f);
  }
  return applied;
}

export async function logAction(actor, action, detail = {}) {
  await q('INSERT INTO action_log(actor, action, detail) VALUES ($1,$2,$3)', [actor, action, detail]);
}

export async function closeDb() { if (pool) { await pool.end(); pool = undefined; } }
