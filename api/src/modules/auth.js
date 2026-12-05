import { Router } from 'express';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { config } from '../config.js';
import { q, withTx } from '../db.js';
import { hashPassword, verifyPassword } from '../lib/password.js';
import { AppError, unauthorized } from '../lib/errors.js';
import { asyncHandler, rateLimit, validate } from '../middleware/core.js';

export const auth = Router();
const limiter = rateLimit({ max: 20, windowMs: 60_000 });
const sha = (s) => createHash('sha256').update(s).digest('hex');
const DUMMY_HASH = hashPassword('timing-equaliser'); // spend the same time whether or not the email exists

const accessToken = (u) => jwt.sign({ role: u.role }, config.jwtSecret, { subject: u.id, issuer: 'streamsphere', expiresIn: '15m', algorithm: 'HS256' });
async function newRefresh(c, userId, familyId = randomUUID()) {
  const raw = randomBytes(32).toString('base64url');
  await c.query('INSERT INTO refresh_tokens (user_id, family_id, token_hash, expires_at) VALUES ($1,$2,$3, now() + interval \'30 days\')', [userId, familyId, sha(raw)]);
  return raw;
}

auth.post('/auth/register', limiter, validate(z.object({
  email: z.string().email().max(254), password: z.string().min(12).max(128), displayName: z.string().trim().min(1).max(80),
})), asyncHandler(async (req, res) => {
  const { email, password, displayName } = req.body;
  const rows = await q(`INSERT INTO users (email, password_hash, display_name) VALUES ($1,$2,$3)
                        ON CONFLICT (email) DO NOTHING RETURNING id, email, display_name AS "displayName", role`, [email, hashPassword(password), displayName]);
  if (!rows[0]) throw new AppError(409, 'EMAIL_TAKEN', 'An account with this email already exists'); // register is not a secret oracle in this sandbox; revisit for production
  res.status(201).json(rows[0]);
}));

auth.post('/auth/login', limiter, validate(z.object({ email: z.string().email(), password: z.string().min(1).max(128) })),
  asyncHandler(async (req, res) => {
    const [u] = await q('SELECT id, role, password_hash, is_active FROM users WHERE email = $1', [req.body.email]);
    const ok = verifyPassword(req.body.password, u?.password_hash ?? DUMMY_HASH);
    if (!u || !ok || !u.is_active) throw unauthorized('incorrect email or password', 'BAD_CREDENTIALS');
    const refreshToken = await withTx((c) => newRefresh(c, u.id));
    res.json({ accessToken: accessToken(u), refreshToken, expiresIn: 900 });
  }));

auth.post('/auth/refresh', limiter, validate(z.object({ refreshToken: z.string().min(20).max(200) })), asyncHandler(async (req, res) => {
  const out = await withTx(async (c) => {
    const { rows: [t] } = await c.query(
      `SELECT t.*, u.role, u.is_active FROM refresh_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = $1 FOR UPDATE OF t`, [sha(req.body.refreshToken)]);
    if (!t) throw unauthorized('invalid refresh token', 'REFRESH_INVALID');
    if (t.revoked_at) { // reuse of a rotated token: assume theft, kill the whole family
      await c.query('UPDATE refresh_tokens SET revoked_at = coalesce(revoked_at, now()) WHERE family_id = $1', [t.family_id]);
      return { reuse: true };
    }
    if (new Date(t.expires_at) <= new Date() || !t.is_active) throw unauthorized('refresh token expired', 'REFRESH_EXPIRED');
    await c.query('UPDATE refresh_tokens SET revoked_at = now() WHERE id = $1', [t.id]);
    return { t, refreshToken: await newRefresh(c, t.user_id, t.family_id) };
  });
  if (out.reuse) throw unauthorized('refresh token reuse detected; please sign in again', 'REFRESH_REUSED');
  res.json({ accessToken: accessToken({ id: out.t.user_id, role: out.t.role }), refreshToken: out.refreshToken, expiresIn: 900 });
}));

auth.post('/auth/logout', validate(z.object({ refreshToken: z.string().min(20).max(200) })), asyncHandler(async (req, res) => {
  await q(`UPDATE refresh_tokens SET revoked_at = coalesce(revoked_at, now()) WHERE family_id = (SELECT family_id FROM refresh_tokens WHERE token_hash = $1)`, [sha(req.body.refreshToken)]);
  res.status(204).end();
}));
