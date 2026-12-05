# Incident runbook

Every incident: note time and `requestId` from the error envelope, check `docker compose logs api worker processor` (structured JSON, filter by `requestId` / `jobId`), then follow the matching section. Logs never contain tokens or bodies by design.

## 1. Failed transcoding / probe jobs
Symptoms: titles stuck without renditions, `GET /admin/jobs?status=dead` non-empty.
1. `last_error` tells the class. `processor unavailable (5xx)`, `source file not available` = transient/infrastructure; `rejected` assets with `rejection_reason` = bad input (permanent, do not retry).
2. Transient: confirm `processor` health (`/readyz`) and that the `media` volume is mounted in both `api` and `processor`; fix, then `POST /admin/jobs/:id/requeue` (resets attempts, writes audit row).
3. Permanent: ask the editor to re-upload. Duplicate submissions are harmless (idempotency key).
4. Worker crashed mid-job: rows left `running` return to `queued` after 10 minutes (`recoverStuck`).

## 2. Playback interruption
1. User sees `TOKEN_SUPERSEDED`/`TOKEN_EXPIRED`: the player stopped sending heartbeats (tab throttled, network). Expected; start a new session.
2. `SESSION_EXPIRED` after 120 s idle: same cause. `DEVICE_LIMIT_REACHED`: another device holds a stream; sessions free themselves after idle expiry or when ended.
3. Many users at once: check API p95 in `/metrics` and Postgres connections; the user-row lock makes per-user bursts safe but per-request DB reads scale with viewers.

## 3. Entitlement mismatch ("I paid but cannot watch" / "expired but still watching")
1. Support: `GET /support/users/:id/subscription` (audited). Validity is by **dates**: `isLive` must be true.
2. Paid but no subscription: look for the provider event in `payment_events`. Missing = webhook never arrived or failed signature (`WEBHOOK_BAD_SIGNATURE`, `WEBHOOK_STALE` in logs, check clock skew > 5 min). Present but no subscription row = bug; the insert is in the same transaction as the event row, so both exist or neither.
3. Still watching after expiry: a session is revoked on the next heartbeat (≤30 s) and manifest calls are refused immediately. If not, reproduce with the regression tests below.
4. Never fix by editing `status`; change dates through a new event.

### Capstone regression procedure (reproduce → inspect → fix → test → prevent)
1. Reproduce: `api/test/playback.test.js` → "CAPSTONE: old playback link stops working once the subscription expires".
2. Inspect: `playback_sessions` (`status`, `token_version`, `expires_at`), `subscriptions` (`ends_at`), logs by `requestId`.
3. Root causes this design already guards against: trusting token expiry alone; checking `status` instead of dates; revoking only at start. Fix lives in `authorizePlayback`/`heartbeat`.
4. Add a failing test first, then fix. Prevention: the two CAPSTONE tests run in CI on every push.

## 4. High CDN/API latency
1. `/metrics` request counters + log `ms` field; find the slow route.
2. Catalog search slow: confirm the GIN index `content_tsv` is used (`EXPLAIN ANALYZE`). Recommendations slow: the 2 s timeout falls back to popularity (`degraded: true`), so latency is bounded; check processor CPU limit (1.5 cores).
3. Postgres saturation: `SELECT state, count(*) FROM pg_stat_activity GROUP BY 1;` pool max is 10 per process.
4. Sandbox CDN is the API process itself; a real CDN removes that load.

## 5. Media storage outage
1. Symptoms: `source file not available` (503) in processor, upload PUT failures.
2. Uploads fail safe: partial files are deleted and assets remain `pending_upload`; clients retry the same signed URL while valid (15 min), else re-register.
3. Jobs back off (30 s doubling, cap 15 min) and go `dead` after 3 attempts; requeue after recovery (section 1).
4. Playback of already-validated renditions is unaffected in the sandbox (placeholders), but with a real object store a rendition fetch failure should be alerted on separately.

## Backups
`./ops/backup.sh` takes a custom-format dump and restores it into a scratch database, comparing row counts. Run it on a schedule and keep the output as evidence. Restore for real: `pg_restore -d streamsphere --clean --no-owner <file>`.
