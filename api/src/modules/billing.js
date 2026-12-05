import { Router } from 'express';
import express from 'express';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { config } from '../config.js';
import { q, withTx } from '../db.js';
import { AppError, notFound, unauthorized } from '../lib/errors.js';
import { asyncHandler, requireAuth, requireRole, uuid, validate } from '../middleware/core.js';

export const billing = Router();
billing.use((req, res, next) => (req.path === '/webhooks/payments' ? next() : express.json({ limit: '100kb' })(req, res, next)));

billing.get('/plans', asyncHandler(async (_req, res) => res.json({ data: await q(
  'SELECT code, name, tier_rank AS "tierRank", max_streams AS "maxStreams", price_cents AS "priceCents", currency FROM plans ORDER BY tier_rank') })));

const SUB = `SELECT s.id, s.plan_code AS "planCode", s.status, s.starts_at AS "startsAt", s.ends_at AS "endsAt",
  (s.status IN ('active','canceled') AND s.starts_at <= now() AND now() < s.ends_at) AS "isLive" FROM subscriptions s`;
billing.get('/subscriptions/me', requireAuth, asyncHandler(async (req, res) => res.json({ subscription: (await q(`${SUB} WHERE s.user_id = $1 ORDER BY s.ends_at DESC LIMIT 1`, [req.user.id]))[0] ?? null })));

// Sandbox checkout: returns a reference only. No card data is ever handled; the payment-sandbox script calls the signed webhook below.
billing.post('/subscriptions/checkout', requireAuth, validate(z.object({ planCode: z.enum(['standard', 'premium']) })),
  asyncHandler(async (req, res) => res.status(201).json({ checkoutId: randomUUID(), sandbox: true, userId: req.user.id, planCode: req.body.planCode })));

billing.post('/subscriptions/cancel', requireAuth, asyncHandler(async (req, res) => {
  const rows = await q(`UPDATE subscriptions SET status = 'canceled' WHERE user_id = $1 AND status = 'active' AND now() < ends_at RETURNING id, ends_at AS "endsAt"`, [req.user.id]);
  if (!rows.length) throw new AppError(409, 'NO_ACTIVE_SUBSCRIPTION', 'There is no active subscription to cancel');
  res.json({ canceled: true, accessUntil: rows[0].endsAt }); // access continues to the paid-through date
}));

// Signed webhook. Raw body is required for the HMAC; timestamp window blocks replays; event id blocks duplicates.
const EVENT = z.object({ id: z.string().min(8).max(100), type: z.literal('checkout.completed'),
  data: z.object({ userId: uuid, planCode: z.enum(['standard', 'premium']), periodDays: z.number().int().min(1).max(366) }) });
billing.post('/webhooks/payments', express.raw({ type: 'application/json', limit: '64kb' }), asyncHandler(async (req, res) => {
  const ts = req.get('x-timestamp'); const sig = req.get('x-signature') ?? '';
  if (!Buffer.isBuffer(req.body) || !ts || Math.abs(Date.now() / 1000 - Number(ts)) > 300) throw unauthorized('stale or missing timestamp', 'WEBHOOK_STALE');
  const expected = `sha256=${createHmac('sha256', config.webhookSecret).update(`${ts}.`).update(req.body).digest('hex')}`;
  if (sig.length !== expected.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) throw unauthorized('bad signature', 'WEBHOOK_BAD_SIGNATURE');
  let json; try { json = JSON.parse(req.body.toString('utf8')); } catch { throw new AppError(400, 'BAD_JSON', 'Malformed JSON'); }
  const parsed = EVENT.safeParse(json);
  if (!parsed.success) throw new AppError(422, 'VALIDATION_FAILED', 'Unsupported or malformed event');
  const ev = parsed.data;
  const result = await withTx(async (c) => {
    const { rows } = await c.query('INSERT INTO payment_events (event_id, payload) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING event_id', [ev.id, json]);
    if (!rows.length) return { duplicate: true };
    // Renewals chain back-to-back after the current paid-through date (half-open ranges, so no overlap).
    await c.query(
      `INSERT INTO subscriptions (user_id, plan_code, starts_at, ends_at, payment_event_id)
       SELECT $1, $2, s, s + make_interval(days => $3), $4 FROM
         (SELECT coalesce((SELECT max(ends_at) FROM subscriptions WHERE user_id = $1 AND status IN ('active','canceled') AND ends_at > now()), now()) AS s) x`,
      [ev.data.userId, ev.data.planCode, ev.data.periodDays, ev.id]);
    return { duplicate: false };
  });
  res.status(200).json(result);
}));

// Support staff read subscription state; every access is audited because it touches personal data.
billing.get('/support/users/:id/subscription', requireAuth, requireRole('subscription_support'), validate(z.object({ id: uuid }), 'params'), asyncHandler(async (req, res) => {
  const [u] = await q('SELECT id, email, display_name AS "displayName" FROM users WHERE id = $1', [req.params.id]);
  if (!u) throw notFound('user');
  await q(`INSERT INTO audit_log (actor_id, action, entity_type, entity_id, request_id) VALUES ($1,'support.view_subscription','user',$2,$3)`, [req.user.id, u.id, req.id]);
  res.json({ user: u, subscriptions: await q(`${SUB} WHERE s.user_id = $1 ORDER BY s.ends_at DESC LIMIT 10`, [u.id]) });
}));
