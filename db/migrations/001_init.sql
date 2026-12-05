-- StreamSphere schema. PostgreSQL 16. System of record; the Express API is the only writer.
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS btree_gist;
CREATE EXTENSION IF NOT EXISTS citext;

CREATE TYPE user_role AS ENUM ('viewer','content_editor','media_ops','subscription_support','admin');
CREATE TYPE content_status AS ENUM ('draft','in_review','published','archived');
CREATE TYPE asset_kind AS ENUM ('source','rendition','thumbnail');
CREATE TYPE asset_status AS ENUM ('pending_upload','uploaded','validated','rejected');
CREATE TYPE job_kind AS ENUM ('probe','thumbnail','transcode');
CREATE TYPE job_status AS ENUM ('queued','running','succeeded','failed','dead');
CREATE TYPE subscription_status AS ENUM ('active','canceled','expired');
CREATE TYPE session_status AS ENUM ('active','ended','expired','revoked');

CREATE FUNCTION touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at := now(); RETURN NEW; END $$;

-- ---------- identity ----------
CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email citext NOT NULL UNIQUE,
  password_hash text NOT NULL,
  display_name text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 80),
  role user_role NOT NULL DEFAULT 'viewer',
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER users_touch BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Opaque refresh tokens, stored hashed, rotated on use; a reused (already revoked) token revokes its whole family.
CREATE TABLE refresh_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  family_id uuid NOT NULL,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX refresh_tokens_family ON refresh_tokens(family_id);

CREATE TABLE devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  fingerprint text NOT NULL CHECK (length(fingerprint) BETWEEN 8 AND 128),
  label text,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, fingerprint)
);

-- ---------- plans and subscriptions ----------
CREATE TABLE plans (
  code text PRIMARY KEY,
  name text NOT NULL,
  tier_rank int NOT NULL UNIQUE CHECK (tier_rank >= 0),
  max_streams int NOT NULL CHECK (max_streams >= 1),
  price_cents int NOT NULL CHECK (price_cents >= 0),
  currency char(3) NOT NULL DEFAULT 'USD'
);

-- 'canceled' = will not renew but stays valid until ends_at. Validity is always decided by the dates, never by status alone.
CREATE TABLE subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan_code text NOT NULL REFERENCES plans(code),
  status subscription_status NOT NULL DEFAULT 'active',
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  payment_event_id text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at),
  EXCLUDE USING gist (user_id WITH =, tstzrange(starts_at, ends_at, '[)') WITH &&) WHERE (status IN ('active','canceled'))
);
CREATE TRIGGER subscriptions_touch BEFORE UPDATE ON subscriptions FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE INDEX subscriptions_user ON subscriptions(user_id, ends_at DESC);

-- Webhook de-duplication: the provider event id is the primary key.
CREATE TABLE payment_events (
  event_id text PRIMARY KEY,
  payload jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);

-- ---------- catalog ----------
CREATE TABLE categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9-]+$'),
  name text NOT NULL
);

CREATE TABLE content (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9-]+$'),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  synopsis text NOT NULL DEFAULT '',
  release_year int CHECK (release_year BETWEEN 1888 AND 2100),
  maturity_rating text NOT NULL DEFAULT 'PG',
  required_plan text NOT NULL DEFAULT 'free' REFERENCES plans(code),
  status content_status NOT NULL DEFAULT 'draft',
  duration_seconds int CHECK (duration_seconds > 0),
  published_at timestamptz,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  tsv tsvector GENERATED ALWAYS AS (to_tsvector('simple', title || ' ' || synopsis)) STORED,
  CHECK (status <> 'published' OR (published_at IS NOT NULL AND duration_seconds IS NOT NULL))
);
CREATE TRIGGER content_touch BEFORE UPDATE ON content FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE INDEX content_tsv ON content USING gin(tsv);
CREATE INDEX content_published ON content(published_at DESC) WHERE status = 'published';

CREATE TABLE content_categories (
  content_id uuid NOT NULL REFERENCES content(id) ON DELETE CASCADE,
  category_id uuid NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  PRIMARY KEY (content_id, category_id)
);

-- ---------- media assets and processing ----------
CREATE TABLE media_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  content_id uuid NOT NULL REFERENCES content(id) ON DELETE CASCADE,
  kind asset_kind NOT NULL,
  label text,                                   -- rendition label such as 720p
  storage_key text NOT NULL UNIQUE,
  mime_type text NOT NULL,
  size_bytes bigint CHECK (size_bytes > 0),
  checksum_sha256 text CHECK (checksum_sha256 ~ '^[0-9a-f]{64}$'),
  status asset_status NOT NULL DEFAULT 'pending_upload',
  width int, height int, duration_seconds numeric, bitrate_kbps int, codec text,
  rejection_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (kind <> 'rendition' OR label IS NOT NULL)
);
CREATE TRIGGER assets_touch BEFORE UPDATE ON media_assets FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE UNIQUE INDEX media_assets_one_label ON media_assets(content_id, kind, coalesce(label, ''));

-- Postgres-backed job queue. Duplicate submissions collapse on (asset, kind, idempotency_key).
CREATE TABLE processing_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id uuid NOT NULL REFERENCES media_assets(id) ON DELETE CASCADE,
  kind job_kind NOT NULL,
  status job_status NOT NULL DEFAULT 'queued',
  attempts int NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts int NOT NULL DEFAULT 3 CHECK (max_attempts >= 1),
  idempotency_key text NOT NULL,
  run_after timestamptz NOT NULL DEFAULT now(),
  locked_at timestamptz,
  last_error text,
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (asset_id, kind, idempotency_key)
);
CREATE TRIGGER jobs_touch BEFORE UPDATE ON processing_jobs FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE INDEX jobs_due ON processing_jobs(run_after) WHERE status = 'queued';

-- ---------- playback ----------
-- token_version increases on each heartbeat; only the newest token validates, so replayed links die.
CREATE TABLE playback_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  content_id uuid NOT NULL REFERENCES content(id),
  status session_status NOT NULL DEFAULT 'active',
  token_version int NOT NULL DEFAULT 1,
  started_at timestamptz NOT NULL DEFAULT now(),
  last_heartbeat_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  ended_at timestamptz
);
CREATE INDEX sessions_active_user ON playback_sessions(user_id) WHERE status = 'active';
CREATE UNIQUE INDEX sessions_one_active_per_device ON playback_sessions(device_id) WHERE status = 'active';

-- Last write wins by the client's own timestamp, so late or duplicate syncs cannot move progress backwards.
CREATE TABLE watch_progress (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content_id uuid NOT NULL REFERENCES content(id) ON DELETE CASCADE,
  position_seconds int NOT NULL CHECK (position_seconds >= 0),
  duration_seconds int NOT NULL CHECK (duration_seconds > 0),
  completed boolean NOT NULL DEFAULT false,
  client_updated_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, content_id)
);

CREATE TABLE playlists (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, name)
);
CREATE TABLE playlist_items (
  playlist_id uuid NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
  content_id uuid NOT NULL REFERENCES content(id) ON DELETE CASCADE,
  position int NOT NULL CHECK (position >= 1),
  added_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (playlist_id, content_id),
  UNIQUE (playlist_id, position) DEFERRABLE INITIALLY DEFERRED
);

-- ---------- audit (append-only) ----------
CREATE TABLE audit_log (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  actor_id uuid,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id text,
  request_id text,
  detail jsonb NOT NULL DEFAULT '{}'
);
CREATE FUNCTION forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'integrity_constraint_violation'; END $$;
CREATE TRIGGER audit_append_only BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- ---------- explicit state transitions ----------
CREATE TABLE content_transitions (from_status content_status NOT NULL, to_status content_status NOT NULL, PRIMARY KEY (from_status, to_status));
CREATE TABLE job_transitions (from_status job_status NOT NULL, to_status job_status NOT NULL, PRIMARY KEY (from_status, to_status));
CREATE TABLE session_transitions (from_status session_status NOT NULL, to_status session_status NOT NULL, PRIMARY KEY (from_status, to_status));

CREATE FUNCTION enforce_content_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT EXISTS
     (SELECT 1 FROM content_transitions WHERE from_status = OLD.status AND to_status = NEW.status) THEN
    RAISE EXCEPTION 'illegal content transition % -> %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER content_transition BEFORE UPDATE OF status ON content FOR EACH ROW EXECUTE FUNCTION enforce_content_transition();

CREATE FUNCTION enforce_job_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT EXISTS
     (SELECT 1 FROM job_transitions WHERE from_status = OLD.status AND to_status = NEW.status) THEN
    RAISE EXCEPTION 'illegal job transition % -> %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER job_transition BEFORE UPDATE OF status ON processing_jobs FOR EACH ROW EXECUTE FUNCTION enforce_job_transition();

CREATE FUNCTION enforce_session_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT EXISTS
     (SELECT 1 FROM session_transitions WHERE from_status = OLD.status AND to_status = NEW.status) THEN
    RAISE EXCEPTION 'illegal session transition % -> %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER session_transition BEFORE UPDATE OF status ON playback_sessions FOR EACH ROW EXECUTE FUNCTION enforce_session_transition();

-- ---------- least-privilege read roles (no personal data) ----------
CREATE VIEW v_content_popularity AS
SELECT c.id AS content_id, c.title,
       count(s.id) FILTER (WHERE s.started_at > now() - interval '7 days') AS plays_7d,
       count(DISTINCT s.user_id) AS unique_viewers
FROM content c LEFT JOIN playback_sessions s ON s.content_id = c.id
WHERE c.status = 'published' GROUP BY c.id, c.title;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'analytics_ro') THEN CREATE ROLE analytics_ro NOLOGIN; END IF;
END $$;
GRANT SELECT ON v_content_popularity TO analytics_ro;
