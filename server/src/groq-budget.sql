-- A single bounded ledger shared by all application instances using this DB.
-- Only recent admissions are stored (no prompts, tokens, credentials or user IDs).
CREATE TABLE IF NOT EXISTS groq_budget_state (
  id TEXT PRIMARY KEY CHECK (id = 'global'),
  requests JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (
    jsonb_typeof(requests) = 'array' AND jsonb_array_length(requests) <= 1000
  ),
  blocked_until_ms BIGINT NOT NULL DEFAULT 0 CHECK (blocked_until_ms >= 0)
);
INSERT INTO groq_budget_state(id) VALUES('global') ON CONFLICT DO NOTHING;
ALTER TABLE groq_budget_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE groq_budget_state FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN
    REVOKE ALL PRIVILEGES ON TABLE groq_budget_state FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN
    REVOKE ALL PRIVILEGES ON TABLE groq_budget_state FROM authenticated;
  END IF;
END $$;
