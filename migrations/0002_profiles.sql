-- What a new user tells us right after signing in.
CREATE TABLE IF NOT EXISTS profiles (
  sub           TEXT PRIMARY KEY,
  roles         TEXT NOT NULL DEFAULT '[]',
  source        TEXT,
  completed_at  INTEGER,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_profiles_completed ON profiles(completed_at);
