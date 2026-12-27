CREATE TABLE IF NOT EXISTS predictions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  match_id TEXT NOT NULL REFERENCES matches(id),
  innings INTEGER NOT NULL,
  "over" INTEGER NOT NULL CHECK ("over" > 0),
  bucket TEXT NOT NULL CHECK (bucket IN ('0-5','6-10','11+')),
  actual_bucket TEXT CHECK (actual_bucket IN ('0-5','6-10','11+')),
  points INTEGER NOT NULL DEFAULT 0 CHECK (points IN (0,3,10)),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','settled','void')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  settled_at TIMESTAMPTZ,
  UNIQUE(user_id, match_id, innings, "over")
);
CREATE INDEX IF NOT EXISTS predictions_match_over_idx ON predictions(match_id, innings, "over");
CREATE INDEX IF NOT EXISTS predictions_user_match_idx ON predictions(user_id, match_id);

CREATE TABLE IF NOT EXISTS chat_messages(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  match_id TEXT NOT NULL REFERENCES matches(id),
  text TEXT NOT NULL CHECK (char_length(text) BETWEEN 1 AND 500),
  moderation_source TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_match_time_idx ON chat_messages(match_id,created_at DESC,id);
CREATE TABLE IF NOT EXISTS chat_rate_limits (
  user_id TEXT NOT NULL REFERENCES users(id),
  attempted_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS chat_rate_user_time_idx ON chat_rate_limits(user_id,attempted_at);

CREATE TABLE IF NOT EXISTS ai_jobs(
  match_id TEXT NOT NULL REFERENCES matches(id),
  seq BIGINT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','running','done','fallback')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  lease_until TIMESTAMPTZ,
  claim_token TEXT,
  last_error TEXT,
  fallback_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY(match_id,seq),
  FOREIGN KEY(match_id,seq) REFERENCES balls(match_id,seq)
);
CREATE INDEX IF NOT EXISTS ai_jobs_pending_idx ON ai_jobs(status,next_attempt_at);


-- An existing V2/V3 database has the generated ai_jobs_status_check.
-- Upgrade it idempotently; no rows are rewritten or removed on migration.
ALTER TABLE ai_jobs ADD COLUMN IF NOT EXISTS claim_token TEXT;
ALTER TABLE ai_jobs ADD COLUMN IF NOT EXISTS fallback_reason TEXT;
DO $$
BEGIN
  IF EXISTS (
    SELECT FROM pg_constraint WHERE conrelid='ai_jobs'::regclass
      AND conname='ai_jobs_status_check'
      AND pg_get_constraintdef(oid) NOT LIKE '%fallback%'
  ) THEN
    ALTER TABLE ai_jobs DROP CONSTRAINT ai_jobs_status_check;
    ALTER TABLE ai_jobs ADD CONSTRAINT ai_jobs_status_check
      CHECK (status IN ('pending','running','done','fallback'));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS ai_jobs_active_fresh_idx
  ON ai_jobs(created_at DESC,seq DESC,match_id)
  WHERE status IN ('pending','running');
