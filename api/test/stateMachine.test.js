import test from 'node:test';
import assert from 'node:assert/strict';
import { canTransition, afterFailure, backoffSeconds } from '../src/lib/stateMachine.js';
import { hashPassword, verifyPassword } from '../src/lib/password.js';

test('legal and illegal job transitions', () => {
  assert.equal(canTransition('queued', 'running'), true);
  assert.equal(canTransition('succeeded', 'queued'), false);
  assert.equal(canTransition('queued', 'succeeded'), false);
  assert.equal(canTransition('dead', 'queued'), true); // operator requeue
});
test('failure with attempts left schedules a retry with backoff', () => {
  const now = new Date('2030-01-01T00:00:00Z');
  const r = afterFailure({ attempts: 1, max_attempts: 3 }, now, new Error('boom'));
  assert.equal(r.status, 'queued'); assert.equal(r.run_after.getTime() - now.getTime(), 30_000);
});
test('failure with attempts exhausted goes to dead, not forever-retry', () =>
  assert.equal(afterFailure({ attempts: 3, max_attempts: 3 }, new Date(), 'x').status, 'dead'));
test('backoff grows and is capped', () => {
  assert.ok(backoffSeconds(2) > backoffSeconds(1)); assert.equal(backoffSeconds(50), 900);
});
test('password hashing', () => {
  const h = hashPassword('correct horse battery');
  assert.equal(verifyPassword('correct horse battery', h), true);
  assert.equal(verifyPassword('wrong', h), false);
  assert.equal(verifyPassword('x', 'garbage'), false);
  assert.notEqual(hashPassword('same'), hashPassword('same')); // unique salts
});
