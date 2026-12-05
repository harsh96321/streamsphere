import { createHmac, timingSafeEqual } from 'node:crypto';

// Compact signed token: base64url(payload).base64url(hmac-sha256). Payload: { sid, uid, cid, ver, exp }.
// The token proves "the server issued this", never "this is still allowed": callers must also
// re-check the session and subscription on the server for every request.
const b64 = (buf) => Buffer.from(buf).toString('base64url');

export function signPlaybackToken(payload, secret) {
  if (!secret || secret.length < 16) throw new Error('playback secret too short');
  const body = b64(JSON.stringify(payload));
  const sig = b64(createHmac('sha256', secret).update(body).digest());
  return `${body}.${sig}`;
}

export function verifyPlaybackToken(token, secret, now = new Date()) {
  if (typeof token !== 'string' || token.length > 2048) return { ok: false, reason: 'MALFORMED' };
  const parts = token.split('.');
  if (parts.length !== 2) return { ok: false, reason: 'MALFORMED' };
  const [body, sig] = parts;
  const expected = createHmac('sha256', secret).update(body).digest();
  let given;
  try { given = Buffer.from(sig, 'base64url'); } catch { return { ok: false, reason: 'MALFORMED' }; }
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { ok: false, reason: 'BAD_SIGNATURE' };
  let payload;
  try { payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { return { ok: false, reason: 'MALFORMED' }; }
  if (!payload || typeof payload.exp !== 'number' || !payload.sid || !payload.uid) return { ok: false, reason: 'MALFORMED' };
  if (payload.exp * 1000 <= now.getTime()) return { ok: false, reason: 'EXPIRED', payload };
  return { ok: true, payload };
}
