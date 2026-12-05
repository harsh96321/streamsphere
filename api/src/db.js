import pg from 'pg';
import { config } from './config.js';
export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 10, idleTimeoutMillis: 30_000, statement_timeout: 10_000 });
pool.on('error', (e) => console.error(JSON.stringify({ level: 'error', msg: 'pg pool error', error: e.message })));

/** Run fn(client) in a transaction. Business errors (AppError) commit: the writes made before they were thrown are intended. */
import { AppError } from './lib/errors.js';
export async function withTx(fn) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const r = await fn(c);
    await c.query('COMMIT');
    return r;
  } catch (e) {
    if (e instanceof AppError) { await c.query('COMMIT').catch(() => {}); } else { await c.query('ROLLBACK').catch(() => {}); }
    throw e;
  } finally { c.release(); }
}
export const q = async (text, params) => (await pool.query(text, params)).rows;
