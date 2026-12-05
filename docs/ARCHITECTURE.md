# Architecture

## Services and data ownership
| Service | Tech | Owns / does | Never does |
|---|---|---|---|
| web | Next.js (App Router), TanStack Query | UI only | hold business rules; all checks are repeated server-side |
| api | Express | **Sole writer** of business data: auth, catalog, assets, playback sessions, subscriptions, playlists, audit | transcode media |
| worker | Node (same image as api) | Claims `processing_jobs`, calls processor, records outcome | decide entitlement |
| processor | FastAPI | Stateless: file validation, ffprobe metadata, thumbnails, recommendation ranking | read or write Postgres |
| postgres | PostgreSQL 16 | System of record; constraints, triggers, transition tables | |
| media volume | local volume (sandbox object store) | Uploaded sources and thumbnails | |

| Entity | Owner (writer) | Readers |
|---|---|---|
| users, refresh_tokens, devices | api | api |
| plans, subscriptions, payment_events | api (via signed webhook) | api; support role (audited) |
| content, categories, media_assets | api | api; processor reads files by key only |
| processing_jobs | api (enqueue/requeue), worker (state) | api |
| playback_sessions, watch_progress | api | api; `analytics_ro` via `v_content_popularity` (no personal data) |
| audit_log | api | append-only (trigger) |

The processor receives the data it needs in each request (history + candidates), so authoritative data is never duplicated across services.

```mermaid
flowchart LR
  B[Browser] --> W[Next.js web]
  W -->|REST /api/v1| A[Express API]
  A -->|one transaction per operation| P[(PostgreSQL)]
  WK[Worker] -->|SKIP LOCKED claim| P
  WK -->|HTTP + Idempotency-Key + timeout| PR[FastAPI processor]
  A -->|recommendations, 2s timeout, fallback| PR
  PR --> M[(media volume)]
  A -->|signed upload URL / PUT| M
  PAY[Payment sandbox] -->|signed webhook| A
  B -->|signed CDN URL, 60s| CDN[Sandbox CDN route]
```

## Playback flow (the capstone path)
```mermaid
sequenceDiagram
  participant U as Browser
  participant A as API
  participant D as Postgres
  U->>A: POST /playback/sessions (JWT, contentId, device)
  A->>D: BEGIN; lock user row
  A->>D: entitlement (subscription dates + plan tier), expire stale sessions, count active
  alt not entitled / limit reached
    A-->>U: 403 SUBSCRIPTION_EXPIRED | 409 DEVICE_LIMIT_REACHED
  else ok
    A->>D: insert session (token_version 1); COMMIT
    A-->>U: playbackToken (90 s)
  end
  U->>A: GET /playback/manifest?token=
  A->>D: session active? version == token.ver? subscription live now?
  A-->>U: signed rendition URLs (60 s)
  loop every 30 s
    U->>A: heartbeat (position)
    A->>D: re-check entitlement, bump token_version, upsert progress (newer client timestamp wins)
    A-->>U: new token (old token now rejected)
  end
```

## Data model (core)
```mermaid
erDiagram
  users ||--o{ subscriptions : has
  plans ||--o{ subscriptions : of
  plans ||--o{ content : required_by
  users ||--o{ devices : owns
  users ||--o{ playback_sessions : starts
  devices ||--o{ playback_sessions : plays_on
  content ||--o{ playback_sessions : streamed_as
  content ||--o{ media_assets : has
  media_assets ||--o{ processing_jobs : processed_by
  content ||--o{ content_categories : tagged
  categories ||--o{ content_categories : groups
  users ||--o{ watch_progress : tracks
  content ||--o{ watch_progress : tracked_in
  users ||--o{ playlists : owns
  playlists ||--o{ playlist_items : contains
  users ||--o{ refresh_tokens : holds
```

## Integrity rules in the database
| Risk | Control |
|---|---|
| Overlapping paid periods for a user | GiST exclusion on `(user_id, tstzrange(starts_at, ends_at,'[)'))` for active/canceled; half-open so renewals chain |
| Duplicate payment event | `payment_events.event_id` primary key; `subscriptions.payment_event_id` unique |
| Duplicate job | `UNIQUE (asset_id, kind, idempotency_key)` |
| Illegal status changes | `content_transitions`, `job_transitions`, `session_transitions` + triggers |
| Publishing without media | API rule: at least one validated rendition; `CHECK` requires `published_at` and duration |
| Two live sessions on one device | partial unique index on `device_id WHERE status='active'` |
| Stream limit race | user row `FOR UPDATE` around count-then-insert (not expressible as a plain constraint) |
| Progress moving backwards | upsert only when `client_updated_at` is newer |
| Tampering with history | `audit_log` append-only trigger |
| Subscription validity | decided by dates, never by `status` alone |

## Decisions and trade-offs
- **Postgres queue instead of BullMQ/Redis.** Jobs are enqueued in the same transaction as the business change, claimed with `SKIP LOCKED`, and visible to SQL. Cost: polling and lower throughput than Redis. Redis is therefore not deployed; a shared rate-limit store is the first place it would return.
- **Opaque signed playback token + server-side session check** rather than a self-contained JWT: a JWT would stay valid until `exp` regardless of subscription state. Cost: a DB read per manifest request.
- **Business errors commit** (`withTx` commits on `AppError`) so intended side effects such as revoking a session or expiring stale sessions are not rolled back by the error that reports them. Unexpected errors roll back.
- **Plain JS in the API, TypeScript in the web app.** The API's pure modules are testable on Node alone; a TS migration with JSDoc/`tsc --checkJs` is the next step.
- **Repository interface for the playback service**, with an in-memory double for tests. This proves the rules and the race behaviour of the *service*; it does not prove the Postgres lock, which needs the integration run in CI.
