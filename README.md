# StreamSphere

OTT-style streaming platform: catalog, subscriptions, entitlement-checked playback, watch progress, playlists and a media-processing pipeline.
Next.js (web) · Express (API + job worker) · FastAPI (processing + recommendations) · PostgreSQL (system of record).
**Synthetic data, sandbox storage/CDN/payments, no real media, no real money.** Educational build, not legal or compliance advice.

> **Read this first: verification status.** The playback rules, token handling, entitlement logic, job state machine, recommender,
> media probing and API-doc consistency are **tested and passing** (see `docs/evidence/`). The SQL migrations, Express routes, worker,
> Next.js app, Docker/Compose and CI files are **written but have not been executed** (no Postgres, Docker, network or npm registry were
> available when this was built). Expect to fix small defects on first run; the CI workflow is designed to find them. See `docs/TESTING.md`.

## Capstone challenge
*Expired subscribers must not access protected content by replaying old playback links; authorization is server-side; media jobs are retry-safe.*

| Requirement | How it is enforced | Where |
|---|---|---|
| Expired subscriber cannot replay an old link | Token only proves issuance. Every manifest request re-checks session, token version **and** live subscription in the database | `api/src/lib/playbackService.js` `authorizePlayback` |
| Replayed (older) token | Token carries `ver`; each heartbeat increments `token_version`; only the newest validates | same + `playback_sessions.token_version` |
| Lapse mid-stream | Next heartbeat re-evaluates entitlement and **revokes** the session | `heartbeat` |
| Concurrent device limit | Per-user row lock (`SELECT ... FOR UPDATE`) serialises the count-then-insert | `pgRepo.run`, race test |
| Retry-safe jobs | `UNIQUE (asset_id, kind, idempotency_key)`; `FOR UPDATE SKIP LOCKED` claim; idempotency key to the processor; transient errors retry with backoff, permanent ones reject, exhausted ones go `dead` for audited operator requeue | `001_init.sql`, `worker.js`, `processor/app/jobs.py` |

## Run it
Prerequisites: Docker with Compose v2. For local tests only: Node 22, Python 3.12 (ffmpeg optional).
```bash
cp .env.example .env            # replace every placeholder; generate with: openssl rand -base64 48
docker compose up -d --build    # postgres, migrate (+ demo titles), api, worker, processor, web
curl localhost:4000/readyz      # {"status":"ready"}
open http://localhost:3000
```
Create demo accounts (synthetic, `@example.test`) and a subscriber:
```bash
cd api && npm install
DEMO_PASSWORD='choose-a-12+char-password' DATABASE_URL=postgres://USER:PASS@localhost:5432/streamsphere npm run seed
```
Simulate the sandbox payment provider (signed webhook) for a user id:
```bash
PAYMENT_WEBHOOK_SECRET=<from .env> node api/scripts/simulate-payment.js <userId> standard 30
```

## Tests
```bash
cd api && npm install && npm test                      # 39 tests: playback, entitlement, tokens, jobs, docs-vs-routes
cd processor && pip install -r requirements.txt && python -m pytest tests -v && python bench.py
psql -f db/tests/test_constraints.sql                  # after migrating (needs a Postgres)
```
Regenerate API docs: `cd api && npm run docs` (writes `docs/openapi.json`, `docs/postman_collection.json`).

## Layout
```
api/          Express API (modules/), worker.js, lib/ (pure rules, tested), tests, doc generator
processor/    FastAPI: validation, ffprobe metadata, thumbnails, idempotent jobs, recommender
web/          Next.js App Router + TanStack Query
db/           migrations, demo seed, migrate.sh (idempotent), constraint tests
docs/         ARCHITECTURE, TESTING, RUNBOOK, DEPLOYMENT, openapi.json, postman collection, evidence/
ops/          backup + restore verification, Caddyfile (HTTPS)
.github/      CI workflow
```

## Known limitations (also in docs/TESTING.md)
- Not yet run: SQL, Express app, worker, web, Docker, CI. Redis is **intentionally not used** (Postgres job queue, in-memory rate limiter; both documented trade-offs).
- Upload/CDN/payment/email are sandbox or absent: no email notifications, no real transcoding ladder (probe + thumbnails only), no BullMQ.
- Web covers browse, detail, sign-in and player flow only. No playlists UI, account page or content-admin screens, and no React Testing Library or Playwright tests.
- Refresh token in `sessionStorage` (use an httpOnly cookie via a same-site proxy for production). Access tokens live 15 minutes, and neither they nor the playback check consult `users.is_active`, so a deactivated account can keep using existing tokens and sessions until they expire (login and refresh do refuse it). Closing this gap means checking `is_active` in `authorizePlayback` and on admin routes.
- Only the newest playback token validates, so an in-flight segment request using the previous token can fail right after a heartbeat. Real players need a short overlap window.
- Rate limiter is per-process. No load tests. No real HTTPS/DNS/backup evidence: those must come from your own environment.

## Publish to GitHub (new repository, new folder)
```bash
cd streamsphere && git init -b main && git add . && git commit -m "Initial StreamSphere foundation"
git remote -v                      # must print nothing before you add one
git remote add origin https://github.com/<you>/StreamSphere.git
git push -u origin main
```
Then run `npm install` in `api/` and `web/` and commit the generated `package-lock.json` files (CI uses `npm install`; switch to `npm ci` once locks exist).
