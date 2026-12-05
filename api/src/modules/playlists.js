import { Router } from 'express';
import { z } from 'zod';
import { q, withTx } from '../db.js';
import { AppError, notFound } from '../lib/errors.js';
import { asyncHandler, requireAuth, uuid, validate } from '../middleware/core.js';

export const playlists = Router();
playlists.use('/playlists', requireAuth);
// Resource-level authorization: every query is scoped by user_id, so another user's playlist is indistinguishable from a missing one (404).
const owned = async (id, userId) => { const [p] = await q('SELECT id, name FROM playlists WHERE id = $1 AND user_id = $2', [id, userId]); if (!p) throw notFound('playlist'); return p; };

playlists.get('/playlists', asyncHandler(async (req, res) => res.json({ data: await q(
  `SELECT p.id, p.name, count(i.content_id)::int AS "itemCount" FROM playlists p LEFT JOIN playlist_items i ON i.playlist_id = p.id WHERE p.user_id = $1 GROUP BY p.id ORDER BY p.created_at`, [req.user.id]) })));

playlists.post('/playlists', validate(z.object({ name: z.string().trim().min(1).max(80) })), asyncHandler(async (req, res) => {
  const [p] = await q(`INSERT INTO playlists (user_id, name) VALUES ($1,$2) RETURNING id, name`, [req.user.id, req.body.name]);
  res.status(201).json(p);
}));

playlists.get('/playlists/:id', validate(z.object({ id: uuid }), 'params'), asyncHandler(async (req, res) => {
  const p = await owned(req.params.id, req.user.id);
  res.json({ ...p, items: await q(`SELECT c.id, c.title, i.position FROM playlist_items i JOIN content c ON c.id = i.content_id WHERE i.playlist_id = $1 ORDER BY i.position`, [p.id]) });
}));

playlists.post('/playlists/:id/items', validate(z.object({ id: uuid }), 'params'), validate(z.object({ contentId: uuid })), asyncHandler(async (req, res) => {
  await owned(req.params.id, req.user.id);
  const row = await withTx(async (c) => {
    const { rows: [ok] } = await c.query(`SELECT 1 FROM content WHERE id = $1 AND status = 'published'`, [req.body.contentId]);
    if (!ok) throw notFound('title');
    await c.query('SELECT 1 FROM playlists WHERE id = $1 FOR UPDATE', [req.params.id]); // serialise position assignment
    const { rows } = await c.query(
      `INSERT INTO playlist_items (playlist_id, content_id, position)
       VALUES ($1,$2,(SELECT coalesce(max(position),0)+1 FROM playlist_items WHERE playlist_id = $1)) ON CONFLICT DO NOTHING RETURNING position`, [req.params.id, req.body.contentId]);
    if (!rows[0]) throw new AppError(409, 'ALREADY_IN_PLAYLIST', 'That title is already in this playlist');
    return rows[0];
  });
  res.status(201).json(row);
}));

playlists.delete('/playlists/:id/items/:contentId', validate(z.object({ id: uuid, contentId: uuid }), 'params'), asyncHandler(async (req, res) => {
  await owned(req.params.id, req.user.id);
  await q('DELETE FROM playlist_items WHERE playlist_id = $1 AND content_id = $2', [req.params.id, req.params.contentId]);
  res.status(204).end();
}));
playlists.delete('/playlists/:id', validate(z.object({ id: uuid }), 'params'), asyncHandler(async (req, res) => {
  await owned(req.params.id, req.user.id);
  await q('DELETE FROM playlists WHERE id = $1', [req.params.id]);
  res.status(204).end();
}));
