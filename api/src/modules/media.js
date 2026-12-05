import { Router } from 'express';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, join, normalize, basename } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { z } from 'zod';
import { config } from '../config.js';
import { q, withTx } from '../db.js';
import { AppError, forbidden, notFound } from '../lib/errors.js';
import { signedUrl, verifyPath } from '../lib/signedUrl.js';
import { asyncHandler, requireAuth, requireRole, uuid, validate } from '../middleware/core.js';

export const media = Router();
export const storage = Router(); // sandbox object storage + CDN: mounted at the root, as a separate host would be
const ALLOWED = { 'video/mp4': ['.mp4'], 'video/webm': ['.webm'], 'video/x-matroska': ['.mkv'] };
const ops = [requireAuth, requireRole('content_editor', 'media_ops')];

// 1) Register an upload: server decides the storage key; the client never chooses a path.
media.post('/admin/content/:id/assets', ...ops, validate(z.object({ id: uuid }), 'params'), validate(z.object({
  filename: z.string().min(1).max(200), mimeType: z.string(), sizeBytes: z.number().int().positive(),
})), asyncHandler(async (req, res) => {
  const { filename, mimeType, sizeBytes } = req.body;
  const ext = (filename.match(/\.[A-Za-z0-9]+$/)?.[0] ?? '').toLowerCase();
  if (!ALLOWED[mimeType]?.includes(ext)) throw new AppError(422, 'UNSUPPORTED_MEDIA', 'Only mp4, webm and mkv uploads are accepted');
  if (sizeBytes > config.maxUploadBytes) throw new AppError(413, 'TOO_LARGE', 'File exceeds the upload limit');
  const [content] = await q('SELECT id FROM content WHERE id = $1', [req.params.id]);
  if (!content) throw notFound('title');
  const [asset] = await q(
    `INSERT INTO media_assets (content_id, kind, storage_key, mime_type, size_bytes)
     VALUES ($1,'source', 'uploads/' || $1 || '/' || gen_random_uuid() || $2, $3, $4) RETURNING id, storage_key`, [req.params.id, ext, mimeType, sizeBytes]);
  const path = `/sandbox-storage/upload/${asset.id}`;
  res.status(201).json({ assetId: asset.id, uploadUrl: signedUrl(config.publicApiUrl, path, 900, config.storageSecret), method: 'PUT', expiresInSeconds: 900 });
}));

// 2) Sandbox object storage: PUT the bytes. Size is enforced while streaming; a short or oversized upload leaves the asset un-uploaded.
storage.put('/sandbox-storage/upload/:assetId', asyncHandler(async (req, res) => {
  if (!verifyPath(`/sandbox-storage/upload/${req.params.assetId}`, req.query.exp, req.query.sig, config.storageSecret)) throw forbidden('upload link invalid or expired', 'LINK_INVALID');
  if (!uuid.safeParse(req.params.assetId).success) throw notFound('pending upload');
  const [asset] = await q(`SELECT id, storage_key, size_bytes FROM media_assets WHERE id = $1 AND status = 'pending_upload'`, [req.params.assetId]);
  if (!asset) throw notFound('pending upload');
  const dest = join(config.storageDir, normalize(asset.storage_key).replace(/^(\.\.[/\\])+/, ''));
  const tmp = `${dest}.part`;
  await mkdir(dirname(dest), { recursive: true });
  const hash = createHash('sha256'); let received = 0;
  const meter = new Transform({ transform(chunk, _e, cb) {
    received += chunk.length;
    if (received > Number(asset.size_bytes)) return cb(new AppError(413, 'TOO_LARGE', 'Upload exceeds the declared size'));
    hash.update(chunk); cb(null, chunk);
  } });
  try { await pipeline(req, meter, createWriteStream(tmp)); } catch (e) { await rm(tmp, { force: true }); throw e; }
  if (received !== Number(asset.size_bytes)) { await rm(tmp, { force: true }); throw new AppError(422, 'INCOMPLETE_UPLOAD', 'Upload was shorter than declared; retry the upload'); }
  await rename(tmp, dest);
  await q(`UPDATE media_assets SET status = 'uploaded', checksum_sha256 = $2 WHERE id = $1 AND status = 'pending_upload'`, [asset.id, hash.digest('hex')]);
  res.status(204).end();
}));

// Sandbox CDN: serves a tiny placeholder for any valid, unexpired signed URL.
storage.get(/^\/cdn\/(.+)$/, asyncHandler(async (req, res) => {
  const path = `/cdn/${req.params[0]}`;
  if (!verifyPath(path, req.query.exp, req.query.sig, config.storageSecret)) throw forbidden('link invalid or expired', 'LINK_INVALID');
  res.set({ 'cache-control': 'private, no-store', 'content-type': 'text/plain' }).send(`sandbox rendition: ${basename(path)}\n`);
}));

// 3) Queue processing. Same Idempotency-Key (or same checksum) never creates a second job.
media.post('/admin/assets/:id/process', ...ops, validate(z.object({ id: uuid }), 'params'), asyncHandler(async (req, res) => {
  const [asset] = await q(`SELECT id, status, checksum_sha256 FROM media_assets WHERE id = $1 AND kind = 'source'`, [req.params.id]);
  if (!asset) throw notFound('asset');
  if (asset.status !== 'uploaded') throw new AppError(409, 'NOT_UPLOADED', 'The file has not been uploaded yet');
  const key = req.get('idempotency-key') ?? asset.checksum_sha256;
  const created = await withTx(async (c) => {
    const ids = [];
    for (const kind of ['probe', 'thumbnail']) {
      const { rows } = await c.query(`INSERT INTO processing_jobs (asset_id, kind, idempotency_key) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id`, [asset.id, kind, key]);
      if (rows[0]) ids.push(rows[0].id);
    }
    return ids;
  });
  res.status(created.length ? 202 : 200).json({ queued: created, duplicate: created.length === 0 });
}));

media.get('/admin/jobs', requireAuth, requireRole('media_ops'), validate(z.object({ status: z.enum(['queued', 'running', 'succeeded', 'failed', 'dead']).optional() }), 'query'),
  asyncHandler(async (req, res) => res.json({ data: await q(
    `SELECT id, asset_id AS "assetId", kind, status, attempts, max_attempts AS "maxAttempts", last_error AS "lastError", run_after AS "runAfter"
     FROM processing_jobs WHERE ($1::job_status IS NULL OR status = $1) ORDER BY created_at DESC LIMIT 100`, [req.query.status ?? null]) })));

// Controlled recovery for dead jobs: explicit operator action, audited, attempts reset.
media.post('/admin/jobs/:id/requeue', requireAuth, requireRole('media_ops'), validate(z.object({ id: uuid }), 'params'), asyncHandler(async (req, res) => {
  const r = await withTx(async (c) => {
    const { rows: [j] } = await c.query(`UPDATE processing_jobs SET status = 'queued', attempts = 0, run_after = now(), last_error = NULL WHERE id = $1 AND status IN ('dead','failed') RETURNING id, status`, [req.params.id]);
    if (!j) throw new AppError(409, 'NOT_REQUEUEABLE', 'Only failed or dead jobs can be requeued');
    await c.query(`INSERT INTO audit_log (actor_id, action, entity_type, entity_id, request_id) VALUES ($1,'job.requeue','processing_job',$2,$3)`, [req.user.id, j.id, req.id]);
    return j;
  });
  res.json(r);
}));
