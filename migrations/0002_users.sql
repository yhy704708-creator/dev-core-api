-- Users seen through Sign in with Core. Kept so the app can greet a returning
-- user without a round trip to Core Account on every page load.
CREATE TABLE IF NOT EXISTS users (
  sub         TEXT PRIMARY KEY,
  username    TEXT,
  name        TEXT,
  picture     TEXT,
  first_seen  INTEGER NOT NULL,
  last_seen   INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_users_last_seen ON users(last_seen);
