import { withTx } from '../db.js';

const tx = (c) => {
  const rows = async (t, p) => (await c.query(t, p)).rows;
  const one = async (t, p) => (await rows(t, p))[0] ?? null;
  return {
    getContent: (id) => one('SELECT id, status, required_plan, duration_seconds FROM content WHERE id = $1', [id]),
    getPlan: (code) => one('SELECT * FROM plans WHERE code = $1', [code]),
    async getPlanRank(code) { return (await one('SELECT tier_rank FROM plans WHERE code = $1', [code])).tier_rank; },
    async getLatestSubscription(userId) {
      const sub = await one('SELECT * FROM subscriptions WHERE user_id = $1 ORDER BY ends_at DESC LIMIT 1', [userId]);
      return { subscription: sub, plan: sub ? await one('SELECT * FROM plans WHERE code = $1', [sub.plan_code]) : null };
    },
    upsertDevice: (userId, fp, label, now) => one(
      `INSERT INTO devices (user_id, fingerprint, label, last_seen_at) VALUES ($1,$2,$3,$4)
       ON CONFLICT (user_id, fingerprint) DO UPDATE SET last_seen_at = $4, label = coalesce($3, devices.label) RETURNING *`, [userId, fp, label, now]),
    expireStaleSessions: (userId, now) => c.query(
      `UPDATE playback_sessions SET status = 'expired', ended_at = $2 WHERE user_id = $1 AND status = 'active' AND expires_at <= $2`, [userId, now]),
    endActiveSessionOnDevice: (deviceId, now) => c.query(
      `UPDATE playback_sessions SET status = 'ended', ended_at = $2 WHERE device_id = $1 AND status = 'active'`, [deviceId, now]),
    async countActiveSessions(userId, now) {
      return (await one(`SELECT count(*)::int AS n FROM playback_sessions WHERE user_id = $1 AND status = 'active' AND expires_at > $2`, [userId, now])).n;
    },
    insertSession: ({ userId, deviceId, contentId, now, expiresAt }) => one(
      `INSERT INTO playback_sessions (user_id, device_id, content_id, started_at, last_heartbeat_at, expires_at) VALUES ($1,$2,$3,$4,$4,$5) RETURNING *`,
      [userId, deviceId, contentId, now, expiresAt]),
    getSession: (id) => one('SELECT * FROM playback_sessions WHERE id = $1', [id]),
    setSessionStatus: (id, status, now) => c.query('UPDATE playback_sessions SET status = $2, ended_at = $3 WHERE id = $1', [id, status, now ?? new Date()]),
    touchSession: (id, { now, expiresAt }) => one(
      `UPDATE playback_sessions SET token_version = token_version + 1, last_heartbeat_at = $2, expires_at = $3 WHERE id = $1 RETURNING *`, [id, now, expiresAt]),
    upsertProgress: ({ userId, contentId, position, duration, completed, clientUpdatedAt }) => c.query(
      `INSERT INTO watch_progress (user_id, content_id, position_seconds, duration_seconds, completed, client_updated_at)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (user_id, content_id) DO UPDATE SET position_seconds = EXCLUDED.position_seconds, duration_seconds = EXCLUDED.duration_seconds,
         completed = EXCLUDED.completed, client_updated_at = EXCLUDED.client_updated_at, updated_at = now()
       WHERE watch_progress.client_updated_at < EXCLUDED.client_updated_at`, [userId, contentId, position, duration, completed, clientUpdatedAt]),
    listRenditions: (contentId) => rows(
      `SELECT label, storage_key FROM media_assets WHERE content_id = $1 AND kind = 'rendition' AND status = 'validated' ORDER BY label`, [contentId]),
  };
};

export const pgRepo = {
  /** With a userId the user row is locked FOR UPDATE, serialising that user's playback changes (concurrent-stream limit). */
  run: (userId, fn) => withTx(async (c) => {
    if (userId) await c.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [userId]);
    return fn(tx(c));
  }),
};
