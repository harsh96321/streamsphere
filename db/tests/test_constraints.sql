-- Run after migrations: psql -v ON_ERROR_STOP=1 -f db/tests/test_constraints.sql
-- Every block must raise the expected error; a block that does NOT raise fails the run.
BEGIN;
INSERT INTO users (id,email,password_hash,display_name) VALUES ('00000000-0000-0000-0000-0000000000a1','t@example.test','x','T');

-- 1. overlapping live subscriptions are rejected; back-to-back ones are accepted
INSERT INTO subscriptions (user_id,plan_code,starts_at,ends_at) VALUES ('00000000-0000-0000-0000-0000000000a1','standard','2030-01-01','2030-02-01');
INSERT INTO subscriptions (user_id,plan_code,starts_at,ends_at) VALUES ('00000000-0000-0000-0000-0000000000a1','standard','2030-02-01','2030-03-01');
DO $$ BEGIN
  INSERT INTO subscriptions (user_id,plan_code,starts_at,ends_at) VALUES ('00000000-0000-0000-0000-0000000000a1','premium','2030-01-15','2030-02-15');
  RAISE EXCEPTION 'overlap was accepted';
EXCEPTION WHEN exclusion_violation THEN NULL; END $$;

-- 2. illegal content transition (draft -> published) is rejected
DO $$ DECLARE cid uuid; BEGIN
  SELECT id INTO cid FROM content WHERE slug = 'unreleased-pilot';
  UPDATE content SET status = 'published', published_at = now(), duration_seconds = 60 WHERE id = cid;
  RAISE EXCEPTION 'draft->published was accepted';
EXCEPTION WHEN check_violation THEN NULL; END $$;

-- 3. duplicate job submission collapses on the idempotency key
DO $$ DECLARE aid uuid; n int; BEGIN
  SELECT id INTO aid FROM media_assets LIMIT 1;
  INSERT INTO processing_jobs (asset_id,kind,idempotency_key) VALUES (aid,'probe','k1') ON CONFLICT DO NOTHING;
  INSERT INTO processing_jobs (asset_id,kind,idempotency_key) VALUES (aid,'probe','k1') ON CONFLICT DO NOTHING;
  SELECT count(*) INTO n FROM processing_jobs WHERE idempotency_key = 'k1';
  IF n <> 1 THEN RAISE EXCEPTION 'duplicate job rows: %', n; END IF;
END $$;

-- 4. audit log is append-only
DO $$ BEGIN
  INSERT INTO audit_log (action,entity_type) VALUES ('t','t');
  UPDATE audit_log SET action = 'x';
  RAISE EXCEPTION 'audit update was accepted';
EXCEPTION WHEN integrity_constraint_violation THEN NULL; END $$;

-- 5. one active session per device
DO $$ DECLARE d uuid; c uuid; BEGIN
  INSERT INTO devices (user_id,fingerprint) VALUES ('00000000-0000-0000-0000-0000000000a1','fingerprint-0001') RETURNING id INTO d;
  SELECT id INTO c FROM content WHERE slug = 'harbor-lights';
  INSERT INTO playback_sessions (user_id,device_id,content_id,expires_at) VALUES ('00000000-0000-0000-0000-0000000000a1',d,c,now()+interval '2 minutes');
  INSERT INTO playback_sessions (user_id,device_id,content_id,expires_at) VALUES ('00000000-0000-0000-0000-0000000000a1',d,c,now()+interval '2 minutes');
  RAISE EXCEPTION 'second active session on one device was accepted';
EXCEPTION WHEN unique_violation THEN NULL; END $$;
ROLLBACK;
SELECT 'all constraint tests passed' AS result;
