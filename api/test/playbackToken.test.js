import test from 'node:test';
import assert from 'node:assert/strict';
import { signPlaybackToken, verifyPlaybackToken } from '../src/lib/playbackToken.js';

const secret = 'test-secret-0123456789';
const now = new Date('2030-01-01T00:00:00Z');
const base = { sid: 's1', uid: 'u1', cid: 'c1', ver: 1, exp: Math.floor(now.getTime() / 1000) + 60 };

test('round trip', () => {
  const r = verifyPlaybackToken(signPlaybackToken(base, secret), secret, now);
  assert.equal(r.ok, true); assert.equal(r.payload.sid, 's1');
});
test('expired token is rejected', () => {
  const r = verifyPlaybackToken(signPlaybackToken(base, secret), secret, new Date(now.getTime() + 61_000));
  assert.deepEqual([r.ok, r.reason], [false, 'EXPIRED']);
});
test('tampered payload is rejected', () => {
  const [body, sig] = signPlaybackToken(base, secret).split('.');
  const forged = Buffer.from(JSON.stringify({ ...base, uid: 'attacker' })).toString('base64url');
  assert.equal(verifyPlaybackToken(`${forged}.${sig}`, secret, now).reason, 'BAD_SIGNATURE');
  assert.equal(verifyPlaybackToken(`${body}.AAAA`, secret, now).reason, 'BAD_SIGNATURE');
});
test('wrong secret and malformed input are rejected', () => {
  const t = signPlaybackToken(base, secret);
  assert.equal(verifyPlaybackToken(t, 'another-secret-0123456', now).reason, 'BAD_SIGNATURE');
  for (const bad of ['', 'abc', 'a.b.c', null, undefined, 'x'.repeat(5000)]) assert.equal(verifyPlaybackToken(bad, secret, now).ok, false);
});
test('refuses to sign with a weak secret', () => assert.throws(() => signPlaybackToken(base, 'short')));
