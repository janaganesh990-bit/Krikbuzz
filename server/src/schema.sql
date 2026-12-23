CREATE TABLE IF NOT EXISTS users (
  id text PRIMARY KEY,
  email text UNIQUE NOT NULL,
  name text NOT NULL,
  password_hash text NOT NULL,
  role text NOT NULL DEFAULT 'fan' CHECK (role IN ('fan','admin')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS matches (
  id text PRIMARY KEY,
  seq bigint NOT NULL DEFAULT 0 CHECK (seq >= 0),
  state jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS balls (
  match_id text NOT NULL REFERENCES matches(id),
  seq bigint NOT NULL CHECK (seq > 0),
  innings int NOT NULL CHECK (innings >= 1),
  "over" int NOT NULL CHECK ("over" BETWEEN 1 AND 20),
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(match_id,seq)
);
CREATE INDEX IF NOT EXISTS balls_innings_over_idx ON balls(match_id,innings,"over",seq);
CREATE TABLE IF NOT EXISTS overs (
  match_id text NOT NULL REFERENCES matches(id),
  innings int NOT NULL CHECK (innings >= 1),
  "over" int NOT NULL CHECK ("over" BETWEEN 1 AND 20),
  status text NOT NULL CHECK (status IN ('open','locked','completed','void')),
  runs int NOT NULL DEFAULT 0 CHECK (runs >= 0),
  PRIMARY KEY(match_id,innings,"over")
);
