import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { config } from '../config.js';
import { AppError, forbidden, unauthorized } from '../lib/errors.js';

export const counters = { requests: new Map(), startedAt: Date.now() };

export function requestContext(req, res, next) {
  const incoming = req.get('x-request-id');
  req.id = incoming && /^[\w-]{8,64}$/.test(incoming) ? incoming : randomUUID();
  res.set('x-request-id', req.id);
  const t0 = process.hrtime.bigint();
  res.on('finish', () => {
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    const key = `${req.method} ${req.route?.path ?? 'unmatched'} ${res.statusCode}`;
    counters.requests.set(key, (counters.requests.get(key) ?? 0) + 1);
    // Structured log: no bodies, no query strings (tokens live there), no auth headers.
    console.log(JSON.stringify({ level: 'info', msg: 'request', requestId: req.id, method: req.method, route: req.route?.path, status: res.statusCode, ms: Math.round(ms), userId: req.user?.id }));
  });
  next();
}

export function requireAuth(req, _res, next) {
  const h = req.get('authorization') ?? '';
  if (!h.startsWith('Bearer ')) return next(unauthorized());
  try {
    const p = jwt.verify(h.slice(7), config.jwtSecret, { algorithms: ['HS256'], issuer: 'streamsphere' });
    req.user = { id: p.sub, role: p.role };
    next();
  } catch { next(unauthorized('invalid or expired access token', 'TOKEN_INVALID')); }
}
export const requireRole = (...roles) => (req, _res, next) =>
  roles.includes(req.user?.role) || req.user?.role === 'admin' ? next() : next(forbidden('your role cannot do this', 'ROLE_FORBIDDEN'));

/** Validate and replace req[part] with the parsed value; unknown keys are stripped. */
export const validate = (schema, part = 'body') => (req, _res, next) => {
  const r = schema.safeParse(req[part]);
  if (!r.success) return next(new AppError(422, 'VALIDATION_FAILED', 'Request validation failed', r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }))));
  req[part] = r.data; next();
};
export const uuid = z.string().uuid();

// Single-process limiter for auth endpoints. Multi-instance deployments need a shared store (Redis); not wired yet.
export function rateLimit({ max, windowMs }) {
  const hits = new Map();
  return (req, _res, next) => {
    const now = Date.now(); const k = req.ip;
    const arr = (hits.get(k) ?? []).filter((t) => now - t < windowMs);
    if (arr.length >= max) return next(new AppError(429, 'RATE_LIMITED', 'Too many attempts. Try again shortly.'));
    arr.push(now); hits.set(k, arr);
    if (hits.size > 10_000) hits.clear();
    next();
  };
}

export const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export function notFoundHandler(_req, _res, next) { next(new AppError(404, 'NOT_FOUND', 'route not found')); }
export function errorHandler(err, req, res, _next) { // eslint-disable-line no-unused-vars
  let e = err;
  if (err?.code === '23505') e = new AppError(409, 'CONFLICT', 'Resource already exists');
  else if (err?.code === '23514') e = new AppError(409, 'RULE_VIOLATION', 'That change is not allowed in the current state');
  else if (err?.code === '23P01') e = new AppError(409, 'OVERLAP', 'That period overlaps an existing one');
  else if (err?.code === '23503') e = new AppError(422, 'INVALID_REFERENCE', 'A referenced record does not exist');
  else if (err?.type === 'entity.parse.failed') e = new AppError(400, 'BAD_JSON', 'Malformed JSON');
  else if (err?.type === 'entity.too.large') e = new AppError(413, 'TOO_LARGE', 'Request body too large');
  if (!(e instanceof AppError)) {
    console.error(JSON.stringify({ level: 'error', msg: 'unhandled', requestId: req.id, error: err?.message, stack: config.production ? undefined : err?.stack }));
    e = new AppError(500, 'INTERNAL', 'Something went wrong'); // never leak internals
  }
  res.status(e.status).json({ error: { code: e.code, message: e.message, details: e.details, requestId: req.id } });
}
