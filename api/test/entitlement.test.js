import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateEntitlement } from '../src/lib/entitlement.js';

const now = new Date('2030-06-01T00:00:00Z');
const free = { code: 'free', tier_rank: 0, max_streams: 1 };
const std = { code: 'standard', tier_rank: 1, max_streams: 2 };
const sub = (over = {}) => ({ status: 'active', starts_at: '2030-05-01T00:00:00Z', ends_at: '2030-07-01T00:00:00Z', ...over });
const run = (o) => evaluateEntitlement({ content: { status: 'published' }, requiredRank: 1, subscription: null, plan: null, freePlan: free, now, ...o });

test('free title needs no subscription', () => assert.equal(run({ requiredRank: 0 }).allowed, true));
test('paid title without subscription', () => assert.equal(run({}).code, 'SUBSCRIPTION_REQUIRED'));
test('live subscription on matching tier', () => assert.equal(run({ subscription: sub(), plan: std }).allowed, true));
test('lower tier cannot watch higher tier', () => assert.equal(run({ requiredRank: 2, subscription: sub(), plan: std }).code, 'TIER_INSUFFICIENT'));
test('period ended: expired, even though status still says active', () =>
  assert.equal(run({ subscription: sub({ ends_at: '2030-05-31T00:00:00Z' }), plan: std }).code, 'SUBSCRIPTION_EXPIRED'));
test('boundary: ends_at is exclusive', () =>
  assert.equal(run({ subscription: sub({ ends_at: '2030-06-01T00:00:00Z' }), plan: std }).code, 'SUBSCRIPTION_EXPIRED'));
test('canceled subscription stays valid until its end date', () =>
  assert.equal(run({ subscription: sub({ status: 'canceled' }), plan: std }).allowed, true));
test('expired status never grants access', () =>
  assert.equal(run({ subscription: sub({ status: 'expired' }), plan: std }).code, 'SUBSCRIPTION_EXPIRED'));
test('subscription not started yet does not grant access', () =>
  assert.equal(run({ subscription: sub({ starts_at: '2030-06-02T00:00:00Z' }), plan: std }).allowed, false));
test('unpublished content is never playable', () =>
  assert.equal(run({ content: { status: 'draft' }, requiredRank: 0 }).code, 'CONTENT_UNAVAILABLE'));
