import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { createPlaybackService } from '../lib/playbackService.js';
import { pgRepo } from '../lib/pgRepo.js';
import { signedUrl } from '../lib/signedUrl.js';
import { asyncHandler, requireAuth, uuid, validate } from '../middleware/core.js';

export const playback = Router();
export const playbackService = createPlaybackService({ repo: pgRepo, secret: config.playbackSecret });

playback.post('/playback/sessions', requireAuth, validate(z.object({
  contentId: uuid, device: z.object({ fingerprint: z.string().min(8).max(128), label: z.string().max(60).optional() }),
})), asyncHandler(async (req, res) => {
  const out = await playbackService.startSession({ userId: req.user.id, ...req.body });
  res.status(201).json({ ...out, manifestUrl: `/api/v1/playback/manifest` });
}));

playback.post('/playback/sessions/:id/heartbeat', requireAuth, validate(z.object({ id: uuid }), 'params'), validate(z.object({
  positionSeconds: z.number().int().min(0).max(86_400 * 2).optional(), clientUpdatedAt: z.string().datetime().optional(),
})), asyncHandler(async (req, res) => res.json(await playbackService.heartbeat({ userId: req.user.id, sessionId: req.params.id, ...req.body }))));

playback.delete('/playback/sessions/:id', requireAuth, validate(z.object({ id: uuid }), 'params'),
  asyncHandler(async (req, res) => { await playbackService.endSession({ userId: req.user.id, sessionId: req.params.id }); res.status(204).end(); }));

// The playback token is the credential here (players cannot send our JWT to a CDN). It is re-validated server-side on every call.
playback.get('/playback/manifest', validate(z.object({ token: z.string().min(20).max(2048) }), 'query'), asyncHandler(async (req, res) => {
  const a = await playbackService.authorizePlayback(req.query.token);
  res.set('cache-control', 'no-store').json({
    sessionId: a.sessionId,
    renditions: a.renditions.map((r) => ({ label: r.label, url: signedUrl(config.publicApiUrl, `/cdn/${r.storage_key}`, 60, config.storageSecret) })),
  });
}));
