import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { q, withTx } from '../db.js';
import { AppError, notFound } from '../lib/errors.js';
import { asyncHandler, requireAuth, requireRole, uuid, validate } from '../middleware/core.js';

export const catalog = Router();
const page = { page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(50).default(20) };
const PUBLIC_COLS = `c.id, c.slug, c.title, c.synopsis, c.release_year AS "releaseYear", c.maturity_rating AS "maturityRating",
  c.required_plan AS "requiredPlan", c.duration_seconds AS "durationSeconds"`;

catalog.get('/categories', asyncHandler(async (_req, res) => res.json({ data: await q('SELECT slug, name FROM categories ORDER BY name') })));

catalog.get('/catalog', validate(z.object({ q: z.string().trim().max(100).optional(), category: z.string().max(60).optional(), ...page }), 'query'),
  asyncHandler(async (req, res) => {
    const { q: text, category, page: p, pageSize } = req.query;
    const rows = await q(
      `SELECT ${PUBLIC_COLS}, count(*) OVER()::int AS total FROM content c
       WHERE c.status = 'published'
         AND ($1::text IS NULL OR c.tsv @@ plainto_tsquery('simple', $1))
         AND ($2::text IS NULL OR EXISTS (SELECT 1 FROM content_categories cc JOIN categories g ON g.id = cc.category_id WHERE cc.content_id = c.id AND g.slug = $2))
       ORDER BY c.published_at DESC, c.id LIMIT $3 OFFSET $4`, [text ?? null, category ?? null, pageSize, (p - 1) * pageSize]);
    res.json({ data: rows.map(({ total, ...r }) => r), page: p, pageSize, total: rows[0]?.total ?? 0 });
  }));

catalog.get('/catalog/:id', validate(z.object({ id: uuid }), 'params'), asyncHandler(async (req, res) => {
  const [row] = await q(`SELECT ${PUBLIC_COLS}, coalesce(array_agg(g.slug) FILTER (WHERE g.slug IS NOT NULL), '{}') AS categories
    FROM content c LEFT JOIN content_categories cc ON cc.content_id = c.id LEFT JOIN categories g ON g.id = cc.category_id
    WHERE c.id = $1 AND c.status = 'published' GROUP BY c.id`, [req.params.id]);
  if (!row) throw notFound('title');
  res.json(row);
}));

// ---- editorial (content_editor, admin) ----
const editor = [requireAuth, requireRole('content_editor')];
catalog.post('/admin/content', ...editor, validate(z.object({
  slug: z.string().regex(/^[a-z0-9-]+$/).max(80), title: z.string().trim().min(1).max(200), synopsis: z.string().max(2000).default(''),
  releaseYear: z.number().int().min(1888).max(2100).optional(), requiredPlan: z.enum(['free', 'standard', 'premium']).default('free'),
  durationSeconds: z.number().int().positive().optional(), categories: z.array(z.string()).max(10).default([]),
})), asyncHandler(async (req, res) => {
  const b = req.body;
  const row = await withTx(async (c) => {
    const { rows: [r] } = await c.query(
      `INSERT INTO content (slug, title, synopsis, release_year, required_plan, duration_seconds, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, slug, status`,
      [b.slug, b.title, b.synopsis, b.releaseYear ?? null, b.requiredPlan, b.durationSeconds ?? null, req.user.id]);
    if (b.categories.length) await c.query(`INSERT INTO content_categories SELECT $1, id FROM categories WHERE slug = ANY($2)`, [r.id, b.categories]);
    await c.query(`INSERT INTO audit_log (actor_id, action, entity_type, entity_id, request_id) VALUES ($1,'content.create','content',$2,$3)`, [req.user.id, r.id, req.id]);
    return r;
  });
  res.status(201).json(row);
}));

catalog.patch('/admin/content/:id/status', ...editor, validate(z.object({ id: uuid }), 'params'),
  validate(z.object({ status: z.enum(['draft', 'in_review', 'published', 'archived']) })), asyncHandler(async (req, res) => {
    const row = await withTx(async (c) => {
      if (req.body.status === 'published') { // business rule: nothing is published without a playable, validated rendition
        const { rows: [{ n }] } = await c.query(`SELECT count(*)::int AS n FROM media_assets WHERE content_id = $1 AND kind = 'rendition' AND status = 'validated'`, [req.params.id]);
        if (n === 0) throw new AppError(409, 'NO_PLAYABLE_ASSET', 'Add and validate at least one rendition before publishing');
      }
      const { rows: [r] } = await c.query(
        `UPDATE content SET status = $2, published_at = CASE WHEN $2 = 'published' THEN coalesce(published_at, now()) ELSE published_at END
         WHERE id = $1 RETURNING id, status, published_at AS "publishedAt"`, [req.params.id, req.body.status]);
      if (!r) throw notFound('title');
      await c.query(`INSERT INTO audit_log (actor_id, action, entity_type, entity_id, request_id, detail) VALUES ($1,'content.status','content',$2,$3,$4)`,
        [req.user.id, r.id, req.id, { to: req.body.status }]);
      return r;
    });
    res.json(row);
  }));

// ---- viewing history & recommendations ----
catalog.get('/progress', requireAuth, asyncHandler(async (req, res) => res.json({ data: await q(
  `SELECT c.id AS "contentId", c.title, p.position_seconds AS "positionSeconds", p.duration_seconds AS "durationSeconds", p.completed
   FROM watch_progress p JOIN content c ON c.id = p.content_id WHERE p.user_id = $1 AND c.status = 'published' ORDER BY p.updated_at DESC LIMIT 50`, [req.user.id]) })));

catalog.get('/recommendations', requireAuth, asyncHandler(async (req, res) => {
  const [history, candidates] = await Promise.all([
    q(`SELECT content_id AS "contentId", position_seconds AS "positionSeconds", duration_seconds AS "durationSeconds", completed, updated_at AS "watchedAt" FROM watch_progress WHERE user_id = $1`, [req.user.id]),
    q(`SELECT c.id AS "contentId", c.published_at AS "publishedAt", coalesce(array_agg(g.slug) FILTER (WHERE g.slug IS NOT NULL), '{}') AS categories,
         coalesce(pop.plays_7d, 0)::int AS "plays7d"
       FROM content c LEFT JOIN content_categories cc ON cc.content_id = c.id LEFT JOIN categories g ON g.id = cc.category_id
       LEFT JOIN v_content_popularity pop ON pop.content_id = c.id WHERE c.status = 'published' GROUP BY c.id, pop.plays_7d`),
  ]);
  try { // bounded call to the FastAPI service; any failure degrades to a popularity ranking instead of an error page
    const r = await fetch(`${config.processorUrl}/v1/recommendations`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-request-id': req.id }, signal: AbortSignal.timeout(2000),
      body: JSON.stringify({ history, candidates, limit: 10 }) });
    if (!r.ok) throw new Error(`processor ${r.status}`);
    return res.json({ ...(await r.json()), degraded: false });
  } catch (e) {
    console.warn(JSON.stringify({ level: 'warn', msg: 'recommendations fallback', requestId: req.id, error: e.message }));
    const items = candidates.sort((a, b) => b.plays7d - a.plays7d).slice(0, 10).map((c) => ({ contentId: c.contentId, score: c.plays7d, reason: 'popular' }));
    res.json({ strategy: 'fallback-popularity', items, degraded: true });
  }
}));
