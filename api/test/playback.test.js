import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlaybackService } from '../src/lib/playbackService.js';
import { createMemoryRepo } from './helpers/memoryRepo.js';

const SECRET = 'unit-test-secret-0123456789';
let t = new Date('2030-06-01T12:00:00Z');
const clock = () => t;
const advance = (s) => { t = new Date(t.getTime() + s * 1000); };

function setup() {
  t = new Date('2030-06-01T12:00:00Z');
  const repo = createMemoryRepo();
  repo.db.content.set('free1', { id: 'free1', status: 'published', required_plan: 'free', duration_seconds: 1000 });
  repo.db.content.set('free2', { id: 'free2', status: 'published', required_plan: 'free', duration_seconds: 1000 });
  repo.db.content.set('std1', { id: 'std1', status: 'published', required_plan: 'standard', duration_seconds: 1000 });
  repo.db.content.set('prem1', { id: 'prem1', status: 'published', required_plan: 'premium', duration_seconds: 1000 });
  repo.db.subs.push({ user_id: 'sub', plan_code: 'standard', status: 'active', starts_at: '2030-05-01T00:00:00Z', ends_at: '2030-06-01T13:00:00Z' });
  return { repo, svc: createPlaybackService({ repo, secret: SECRET, clock }) };
}
const dev = (n) => ({ fingerprint: `device-fingerprint-${n}`, label: `d${n}` });
const code = (p) => p.then(() => null, (e) => e.code);

test('subscriber starts a session and the token authorizes playback', async () => {
  const { svc } = setup();
  const s = await svc.startSession({ userId: 'sub', contentId: 'std1', device: dev(1) });
  const a = await svc.authorizePlayback(s.playbackToken);
  assert.equal(a.contentId, 'std1'); assert.equal(a.renditions.length, 1);
});

test('no subscription: paid title denied, free title allowed', async () => {
  const { svc } = setup();
  assert.equal(await code(svc.startSession({ userId: 'nobody', contentId: 'std1', device: dev(1) })), 'SUBSCRIPTION_REQUIRED');
  assert.ok((await svc.startSession({ userId: 'nobody', contentId: 'free1', device: dev(1) })).playbackToken);
});

test('plan tier is enforced', async () => {
  const { svc } = setup();
  assert.equal(await code(svc.startSession({ userId: 'sub', contentId: 'prem1', device: dev(1) })), 'TIER_INSUFFICIENT');
});

test('unknown title is 404-style, not a leak', async () => {
  const { svc } = setup();
  assert.equal(await code(svc.startSession({ userId: 'sub', contentId: 'nope', device: dev(1) })), 'NOT_FOUND');
});

test('CAPSTONE: old playback link stops working once the subscription expires', async () => {
  const { svc, repo } = setup();
  repo.db.subs[0].ends_at = '2030-06-01T12:01:00Z';       // subscription ends 60s after playback starts
  const s = await svc.startSession({ userId: 'sub', contentId: 'std1', device: dev(1) });
  await svc.authorizePlayback(s.playbackToken);          // fine while subscribed
  t = new Date('2030-06-01T12:01:00Z');                   // ends_at reached (exclusive)
  // token (90s) and session (120s) are both still unexpired here, so only the server-side check can refuse it
  assert.equal(await code(svc.authorizePlayback(s.playbackToken)), 'SUBSCRIPTION_EXPIRED');
});

test('CAPSTONE: expiry mid-stream revokes the session on next heartbeat', async () => {
  const { svc, repo } = setup();
  repo.db.subs[0].ends_at = '2030-06-01T12:01:00Z';
  const s = await svc.startSession({ userId: 'sub', contentId: 'std1', device: dev(1) });
  t = new Date('2030-06-01T12:01:30Z');                   // session (120s idle) still unexpired; entitlement is not
  assert.equal(await code(svc.heartbeat({ userId: 'sub', sessionId: s.sessionId, positionSeconds: 10 })), 'SUBSCRIPTION_EXPIRED');
  assert.equal(repo.db.sessions.get(s.sessionId).status, 'revoked');
});

test('replaying the previous token after a heartbeat is rejected', async () => {
  const { svc } = setup();
  const s = await svc.startSession({ userId: 'sub', contentId: 'std1', device: dev(1) });
  advance(30);
  const h = await svc.heartbeat({ userId: 'sub', sessionId: s.sessionId, positionSeconds: 30 });
  assert.equal(await code(svc.authorizePlayback(s.playbackToken)), 'TOKEN_SUPERSEDED');
  assert.ok(await svc.authorizePlayback(h.playbackToken));
});

test('token is dead after the session ends, and after it expires', async () => {
  const { svc } = setup();
  const s = await svc.startSession({ userId: 'sub', contentId: 'std1', device: dev(1) });
  await svc.endSession({ userId: 'sub', sessionId: s.sessionId });
  assert.equal(await code(svc.authorizePlayback(s.playbackToken)), 'SESSION_INACTIVE');
  const s2 = await svc.startSession({ userId: 'sub', contentId: 'std1', device: dev(1) });
  advance(95); // token ttl 90s
  assert.equal(await code(svc.authorizePlayback(s2.playbackToken)), 'TOKEN_EXPIRED');
});

test('another user cannot heartbeat or end my session', async () => {
  const { svc } = setup();
  const s = await svc.startSession({ userId: 'sub', contentId: 'std1', device: dev(1) });
  assert.equal(await code(svc.heartbeat({ userId: 'other', sessionId: s.sessionId, positionSeconds: 1 })), 'NOT_FOUND');
  assert.equal(await code(svc.endSession({ userId: 'other', sessionId: s.sessionId })), 'NOT_FOUND');
});

test('concurrent stream limit: standard allows 2, third device is refused', async () => {
  const { svc } = setup();
  await svc.startSession({ userId: 'sub', contentId: 'std1', device: dev(1) });
  await svc.startSession({ userId: 'sub', contentId: 'std1', device: dev(2) });
  assert.equal(await code(svc.startSession({ userId: 'sub', contentId: 'std1', device: dev(3) })), 'DEVICE_LIMIT_REACHED');
});

test('race: two simultaneous starts with a limit of 1 yield exactly one session', async () => {
  const { svc } = setup();
  const results = await Promise.allSettled([
    svc.startSession({ userId: 'nobody', contentId: 'free1', device: dev(1) }),
    svc.startSession({ userId: 'nobody', contentId: 'free2', device: dev(2) }),
  ]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(results.find((r) => r.status === 'rejected').reason.code, 'DEVICE_LIMIT_REACHED');
});

test('switching titles on the same device replaces its session instead of counting twice', async () => {
  const { svc, repo } = setup();
  const a = await svc.startSession({ userId: 'nobody', contentId: 'free1', device: dev(1) });
  const b = await svc.startSession({ userId: 'nobody', contentId: 'free2', device: dev(1) });
  assert.equal(repo.db.sessions.get(a.sessionId).status, 'ended');
  assert.ok(b.playbackToken);
});

test('idle sessions expire and free their slot', async () => {
  const { svc } = setup();
  await svc.startSession({ userId: 'nobody', contentId: 'free1', device: dev(1) });
  advance(121);
  assert.ok((await svc.startSession({ userId: 'nobody', contentId: 'free2', device: dev(2) })).playbackToken);
});

test('progress sync: newer wins, stale or duplicate writes do not move it backwards, completion flagged', async () => {
  const { svc, repo } = setup();
  const s = await svc.startSession({ userId: 'sub', contentId: 'std1', device: dev(1) });
  await svc.heartbeat({ userId: 'sub', sessionId: s.sessionId, positionSeconds: 500, clientUpdatedAt: '2030-06-01T12:05:00Z' });
  await svc.heartbeat({ userId: 'sub', sessionId: s.sessionId, positionSeconds: 100, clientUpdatedAt: '2030-06-01T12:01:00Z' }); // late arrival
  assert.equal(repo.db.progress.get('sub:std1').position_seconds, 500);
  await svc.heartbeat({ userId: 'sub', sessionId: s.sessionId, positionSeconds: 960, clientUpdatedAt: '2030-06-01T12:09:00Z' });
  assert.equal(repo.db.progress.get('sub:std1').completed, true);
});

test('position beyond runtime is clamped', async () => {
  const { svc, repo } = setup();
  const s = await svc.startSession({ userId: 'sub', contentId: 'std1', device: dev(1) });
  await svc.heartbeat({ userId: 'sub', sessionId: s.sessionId, positionSeconds: 99999 });
  assert.equal(repo.db.progress.get('sub:std1').position_seconds, 1000);
});

test('tampered or garbage tokens never reach the data layer', async () => {
  const { svc } = setup();
  assert.equal(await code(svc.authorizePlayback('garbage')), 'TOKEN_MALFORMED');
  const s = await svc.startSession({ userId: 'sub', contentId: 'std1', device: dev(1) });
  const [b] = s.playbackToken.split('.');
  assert.equal(await code(svc.authorizePlayback(`${b}.AAAA`)), 'TOKEN_BAD_SIGNATURE');
});
