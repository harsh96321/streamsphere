import { signPlaybackToken, verifyPlaybackToken } from './playbackToken.js';
import { evaluateEntitlement, subscriptionIsLive } from './entitlement.js';
import { AppError, forbidden, notFound, unauthorized } from './errors.js';

/**
 * Playback session engine. Storage is injected (`repo`) so the rules can be tested without a database.
 * repo.run(userId | null, fn): runs fn(tx). With a userId the implementation serialises work per user
 * (Postgres: SELECT ... FOR UPDATE on the user row inside a transaction), so the concurrent-stream
 * check cannot be raced by two simultaneous requests.
 */
export function createPlaybackService({ repo, secret, clock = () => new Date(), tokenTtlSeconds = 90, idleSeconds = 120 }) {
  const issue = (session, userId) => {
    const exp = Math.floor(clock().getTime() / 1000) + tokenTtlSeconds;
    return {
      token: signPlaybackToken({ sid: session.id, uid: userId, cid: session.content_id, ver: session.token_version, exp }, secret),
      tokenExpiresAt: new Date(exp * 1000).toISOString(),
    };
  };

  async function entitlementFor(tx, userId, contentId, now) {
    const content = await tx.getContent(contentId);
    if (!content) throw notFound('title');
    const [{ subscription, plan }, freePlan, requiredRank] = await Promise.all([
      tx.getLatestSubscription(userId), tx.getPlan('free'), tx.getPlanRank(content.required_plan),
    ]);
    const decision = evaluateEntitlement({ content, requiredRank, subscription, plan, freePlan, now });
    return { content, decision, subscription };
  }

  return {
    async startSession({ userId, contentId, device }) {
      return repo.run(userId, async (tx) => {
        const now = clock();
        const { decision } = await entitlementFor(tx, userId, contentId, now);
        if (!decision.allowed) throw forbidden(decision.message, decision.code);

        const dev = await tx.upsertDevice(userId, device.fingerprint, device.label ?? null, now);
        await tx.expireStaleSessions(userId, now);
        await tx.endActiveSessionOnDevice(dev.id, now); // switching titles on one device replaces its session
        const active = await tx.countActiveSessions(userId, now);
        if (active >= decision.plan.max_streams) {
          throw new AppError(409, 'DEVICE_LIMIT_REACHED', `Your plan allows ${decision.plan.max_streams} simultaneous stream(s).`);
        }
        const session = await tx.insertSession({
          userId, deviceId: dev.id, contentId, now, expiresAt: new Date(now.getTime() + idleSeconds * 1000),
        });
        const { token, tokenExpiresAt } = issue(session, userId);
        return { sessionId: session.id, playbackToken: token, tokenExpiresAt, sessionExpiresAt: session.expires_at };
      });
    },

    async heartbeat({ userId, sessionId, positionSeconds, clientUpdatedAt }) {
      return repo.run(userId, async (tx) => {
        const now = clock();
        const session = await tx.getSession(sessionId);
        if (!session || session.user_id !== userId) throw notFound('session');
        if (session.status !== 'active') throw new AppError(409, 'SESSION_INACTIVE', 'This playback session has ended.');
        if (new Date(session.expires_at) <= now) {
          await tx.setSessionStatus(sessionId, 'expired', now);
          throw new AppError(409, 'SESSION_EXPIRED', 'This playback session expired. Start playback again.');
        }
        const { content, decision } = await entitlementFor(tx, userId, session.content_id, now);
        if (!decision.allowed) { // subscription lapsed mid-stream: revoke, do not just stop extending
          await tx.setSessionStatus(sessionId, 'revoked', now);
          throw forbidden(decision.message, decision.code);
        }
        const updated = await tx.touchSession(sessionId, { now, expiresAt: new Date(now.getTime() + idleSeconds * 1000) });
        if (Number.isInteger(positionSeconds) && positionSeconds >= 0 && content.duration_seconds) {
          await tx.upsertProgress({
            userId, contentId: session.content_id, position: Math.min(positionSeconds, content.duration_seconds),
            duration: content.duration_seconds, completed: positionSeconds >= content.duration_seconds * 0.95,
            clientUpdatedAt: clientUpdatedAt ? new Date(clientUpdatedAt) : now,
          });
        }
        const { token, tokenExpiresAt } = issue(updated, userId);
        return { playbackToken: token, tokenExpiresAt, sessionExpiresAt: updated.expires_at };
      });
    },

    async endSession({ userId, sessionId }) {
      return repo.run(userId, async (tx) => {
        const session = await tx.getSession(sessionId);
        if (!session || session.user_id !== userId) throw notFound('session');
        if (session.status === 'active') await tx.setSessionStatus(sessionId, 'ended', clock());
        return { ended: true };
      });
    },

    /** Checked on every manifest/segment request: signature, expiry, newest token, live session, live entitlement. */
    async authorizePlayback(token) {
      const now = clock();
      const v = verifyPlaybackToken(token, secret, now);
      if (!v.ok) throw unauthorized(v.reason === 'EXPIRED' ? 'playback link expired' : 'invalid playback link', `TOKEN_${v.reason}`);
      const { sid, uid, ver } = v.payload;
      return repo.run(null, async (tx) => {
        const session = await tx.getSession(sid);
        if (!session || session.user_id !== uid) throw unauthorized('invalid playback link', 'TOKEN_UNKNOWN_SESSION');
        if (session.status !== 'active') throw unauthorized('playback session is not active', 'SESSION_INACTIVE');
        if (new Date(session.expires_at) <= now) throw unauthorized('playback session expired', 'SESSION_EXPIRED');
        if (session.token_version !== ver) throw unauthorized('this playback link was replaced by a newer one', 'TOKEN_SUPERSEDED');
        const { decision } = await entitlementFor(tx, uid, session.content_id, now);
        if (!decision.allowed) throw forbidden(decision.message, decision.code);
        return { sessionId: sid, userId: uid, contentId: session.content_id, renditions: await tx.listRenditions(session.content_id) };
      });
    },
  };
}
export { subscriptionIsLive };
