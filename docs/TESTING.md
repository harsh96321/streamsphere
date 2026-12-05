# Testing and evidence

Raw output is in `docs/evidence/`. "Executed" means it ran in the build environment; "not executed" means written but never run.

## Executed results
| Suite | Result | Notes |
|---|---|---|
| `api/test/*.test.js` (Node test runner) | **39 passed, 0 failed** | pure logic + playback service against an in-memory repository |
| `processor/tests/test_logic.py` | **18 passed** | includes real `ffmpeg`/`ffprobe` tests on a generated video |
| `processor/tests/test_api.py` | 7 **skipped** | FastAPI/httpx not installed in the build environment; runs in CI and the Docker image |
| `processor/bench.py` | 20,000 candidates / 1,000 history rows: median ~88 ms; 5,000/200: ~16 ms | single-threaded, deterministic output asserted |

## Mapping to the brief's required scenarios (Assessment 12)
| Scenario | Automated check | State |
|---|---|---|
| Expired subscription | `evaluateEntitlement` matrix (10 cases, incl. exclusive end boundary); capstone tests in `playback.test.js` | **executed** |
| Token replay | previous token after heartbeat → `TOKEN_SUPERSEDED`; after end → `SESSION_INACTIVE`; tamper/expiry/wrong secret | **executed** |
| Concurrent devices | limit refusal; two simultaneous starts yield exactly one session; same-device title switch; idle expiry frees slot | **executed** (service logic; the Postgres row lock itself is *not executed*) |
| Duplicate processing job | Python `IdempotentRunner` (once, failure-not-cached, 8 concurrent callers); SQL `ON CONFLICT` test in `db/tests` | Python **executed**; SQL **not executed** |
| Progress sync | newer client timestamp wins, stale write ignored, clamping, completion flag | **executed** |
| Failed upload | implemented (size checked while streaming, `.part` removed, asset stays `pending_upload`); **no automated test** | **not tested** |
| Content permissions | tier + published checks **executed**; playlist ownership (404 for others), role guards on admin routes | logic **executed**, HTTP layer **not tested** |
| Docs match code | `docs.test.js` compares every route in `src/` with the endpoint table, both directions | **executed** |

## Not executed, by layer (honest gaps)
- `db/migrations/*.sql`, `db/tests/test_constraints.sql`: never run against PostgreSQL. CI job `database` does this (also applies migrations twice to prove idempotence).
- Express routes, worker loop, auth/refresh rotation, webhook verification, upload endpoint: no Supertest suite exists and the app has not been started.
- Web: not type-checked or built; no React Testing Library or Playwright tests.
- Docker images, Compose, CI workflow: YAML parses; nothing built or run.
- No coverage report, load test, security scan or end-to-end journey has been produced.

## First-run checklist
1. `docker compose up -d --build`, then fix whatever fails first (most likely SQL or import typos).
2. `psql -f db/tests/test_constraints.sql` must print `all constraint tests passed`.
3. Add Supertest tests for: register/login/refresh-reuse, webhook (bad signature, stale timestamp, duplicate event), upload (short body, oversize), playlist cross-user access, admin role denial.
4. Add one concurrency test against real Postgres: N parallel `POST /playback/sessions` on a 1-stream plan → exactly one 201.
5. Add Playwright: sign in → browse → watch → expired subscriber is refused.
