// Postgres-backed job worker. Claims jobs with FOR UPDATE SKIP LOCKED so several workers never take the same job,
// calls the Python processor with a timeout and an idempotency key, and records the outcome (retry with backoff, or dead).
import { config } from './config.js';
import { pool, withTx } from './db.js';
import { afterFailure } from './lib/stateMachine.js';

const log = (o) => console.log(JSON.stringify({ ts: new Date().toISOString(), ...o }));
let stopping = false;

async function recoverStuck() { // a worker that died mid-job leaves it 'running'; return old ones to the queue
  const { rowCount } = await pool.query(`UPDATE processing_jobs SET status = 'queued', run_after = now(), last_error = 'worker lease expired' WHERE status = 'running' AND locked_at < now() - interval '10 minutes'`);
  if (rowCount) log({ level: 'warn', msg: 'recovered stuck jobs', count: rowCount });
}

const claim = async () => (await pool.query(
  `UPDATE processing_jobs SET status = 'running', attempts = attempts + 1, locked_at = now()
   WHERE id = (SELECT id FROM processing_jobs WHERE status = 'queued' AND run_after <= now() ORDER BY run_after FOR UPDATE SKIP LOCKED LIMIT 1)
   RETURNING *`)).rows[0];

async function callProcessor(job, asset) {
  const r = await fetch(`${config.processorUrl}/v1/jobs/process`, {
    method: 'POST', signal: AbortSignal.timeout(30_000),
    headers: { 'content-type': 'application/json', 'idempotency-key': job.id },
    body: JSON.stringify({ jobId: job.id, kind: job.kind, storageKey: asset.storage_key, mimeType: asset.mime_type, sizeBytes: Number(asset.size_bytes) }),
  });
  if (r.status >= 500 || r.status === 429) throw new Error(`processor unavailable (${r.status})`); // transient: retry
  const body = await r.json();
  if (!r.ok) return { rejected: true, reason: body?.detail ?? `rejected (${r.status})` };   // permanent: do not retry
  return body;
}

async function apply(c, job, asset, out) {
  if (out.rejected) { await c.query(`UPDATE media_assets SET status = 'rejected', rejection_reason = $2 WHERE id = $1`, [asset.id, String(out.reason).slice(0, 300)]); return; }
  if (job.kind === 'probe') {
    await c.query(`UPDATE media_assets SET status = 'validated', width = $2, height = $3, duration_seconds = $4, bitrate_kbps = $5, codec = $6 WHERE id = $1`,
      [asset.id, out.width, out.height, out.durationSeconds, out.bitrateKbps, out.codec]);
  } else if (job.kind === 'thumbnail') {
    for (const t of out.thumbnails ?? []) {
      await c.query(`INSERT INTO media_assets (content_id, kind, label, storage_key, mime_type, status) VALUES ($1,'thumbnail',$2,$3,'image/jpeg','validated') ON CONFLICT DO NOTHING`,
        [asset.content_id, `t${t.timestampSeconds}`, t.storageKey]);
    }
  }
}

async function runOne() {
  const job = await claim();
  if (!job) return false;
  const { rows: [asset] } = await pool.query('SELECT * FROM media_assets WHERE id = $1', [job.asset_id]);
  try {
    const out = await callProcessor(job, asset);
    await withTx(async (c) => {
      await apply(c, job, asset, out);
      await c.query(`UPDATE processing_jobs SET status = 'succeeded', result = $2, last_error = NULL, locked_at = NULL WHERE id = $1`, [job.id, out]);
    });
    log({ level: 'info', msg: 'job succeeded', jobId: job.id, kind: job.kind });
  } catch (e) {
    const next = afterFailure(job, new Date(), e.message);
    await pool.query(`UPDATE processing_jobs SET status = 'failed', last_error = $2 WHERE id = $1`, [job.id, next.last_error]); // running -> failed
    await pool.query(`UPDATE processing_jobs SET status = $2, run_after = coalesce($3, run_after), locked_at = NULL WHERE id = $1`, [job.id, next.status, next.run_after]); // failed -> queued | dead
    log({ level: 'warn', msg: 'job failed', jobId: job.id, attempts: job.attempts, next: next.status, error: e.message });
  }
  return true;
}

process.on('SIGTERM', () => { stopping = true; });
process.on('SIGINT', () => { stopping = true; });
let tick = 0;
while (!stopping) {
  try {
    if (tick++ % 30 === 0) await recoverStuck();
    if (!(await runOne())) await new Promise((r) => setTimeout(r, 2000));
  } catch (e) { log({ level: 'error', msg: 'worker loop error', error: e.message }); await new Promise((r) => setTimeout(r, 5000)); }
}
await pool.end();
log({ level: 'info', msg: 'worker stopped' });
