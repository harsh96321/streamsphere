import { createHmac, timingSafeEqual } from 'node:crypto';
// Sandbox stand-in for CDN / object-storage signed URLs: path + expiry, HMAC-SHA256.
export const signPath = (path, expUnix, secret) => createHmac('sha256', secret).update(`${path}\n${expUnix}`).digest('base64url');
export function verifyPath(path, expUnix, sig, secret, now = new Date()) {
  if (!/^\d+$/.test(String(expUnix)) || Number(expUnix) * 1000 <= now.getTime()) return false;
  const a = Buffer.from(signPath(path, expUnix, secret)); const b = Buffer.from(String(sig ?? ''));
  return a.length === b.length && timingSafeEqual(a, b);
}
export const signedUrl = (base, path, ttlSeconds, secret, now = new Date()) => {
  const exp = Math.floor(now.getTime() / 1000) + ttlSeconds;
  return `${base}${path}?exp=${exp}&sig=${signPath(path, exp, secret)}`;
};
