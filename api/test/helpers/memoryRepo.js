import { randomUUID } from 'node:crypto';

/** Test double for the Postgres repo. Per-user mutex stands in for SELECT ... FOR UPDATE on the user row. */
export function createMemoryRepo(seed = {}) {
  const plans = { free: { code: 'free', tier_rank: 0, max_streams: 1 }, standard: { code: 'standard', tier_rank: 1, max_streams: 2 }, premium: { code: 'premium', tier_rank: 2, max_streams: 4 } };
  const db = { content: new Map(), subs: [], devices: [], sessions: new Map(), progress: new Map(), ...seed };
  const locks = new Map();

  const tx = {
    async getContent(id) { return db.content.get(id) ?? null; },
    async getPlan(code) { return plans[code]; },
    async getPlanRank(code) { return plans[code].tier_rank; },
    async getLatestSubscription(userId) {
      const sub = db.subs.filter((s) => s.user_id === userId).sort((a, b) => new Date(b.ends_at) - new Date(a.ends_at))[0] ?? null;
      return { subscription: sub, plan: sub ? plans[sub.plan_code] : null };
    },
    async upsertDevice(userId, fingerprint, label) {
      let d = db.devices.find((x) => x.user_id === userId && x.fingerprint === fingerprint);
      if (!d) { d = { id: randomUUID(), user_id: userId, fingerprint, label }; db.devices.push(d); }
      return d;
    },
    async expireStaleSessions(userId, now) {
      for (const s of db.sessions.values()) if (s.user_id === userId && s.status === 'active' && new Date(s.expires_at) <= now) s.status = 'expired';
    },
    async endActiveSessionOnDevice(deviceId) {
      for (const s of db.sessions.values()) if (s.device_id === deviceId && s.status === 'active') s.status = 'ended';
    },
    async countActiveSessions(userId, now) {
      return [...db.sessions.values()].filter((s) => s.user_id === userId && s.status === 'active' && new Date(s.expires_at) > now).length;
    },
    async insertSession({ userId, deviceId, contentId, now, expiresAt }) {
      const s = { id: randomUUID(), user_id: userId, device_id: deviceId, content_id: contentId, status: 'active', token_version: 1, started_at: now, expires_at: expiresAt };
      db.sessions.set(s.id, s); return { ...s };
    },
    async getSession(id) { const s = db.sessions.get(id); return s ? { ...s } : null; },
    async setSessionStatus(id, status) { db.sessions.get(id).status = status; },
    async touchSession(id, { expiresAt }) { const s = db.sessions.get(id); s.token_version += 1; s.expires_at = expiresAt; return { ...s }; },
    async upsertProgress({ userId, contentId, position, duration, completed, clientUpdatedAt }) {
      const k = `${userId}:${contentId}`; const cur = db.progress.get(k);
      if (cur && cur.client_updated_at >= clientUpdatedAt) return; // last write wins by client timestamp
      db.progress.set(k, { position_seconds: position, duration_seconds: duration, completed, client_updated_at: clientUpdatedAt });
    },
    async listRenditions(contentId) { return [{ label: '720p', storage_key: `media/${contentId}/720p/index.m3u8` }]; },
  };

  return {
    db,
    async run(userId, fn) {
      if (userId === null) return fn(tx);
      const prev = locks.get(userId) ?? Promise.resolve();
      let release; const next = new Promise((r) => { release = r; });
      locks.set(userId, prev.then(() => next));
      await prev;
      try { await new Promise((r) => setImmediate(r)); return await fn(tx); } finally { release(); }
    },
  };
}
