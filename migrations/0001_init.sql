-- Dev Core API — initial schema
CREATE TABLE IF NOT EXISTS apps (
  id            TEXT PRIMARY KEY,
  owner_id      TEXT NOT NULL,
  name          TEXT NOT NULL,
  slug          TEXT NOT NULL UNIQUE,
  client_id     TEXT NOT NULL UNIQUE,
  client_secret_hash TEXT NOT NULL,
  redirect_uris TEXT NOT NULL DEFAULT '[]',
  scopes        TEXT NOT NULL DEFAULT 'openid profile',
  status        TEXT NOT NULL DEFAULT 'active',
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS consents (
  id          TEXT PRIMARY KEY,
  app_id      TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL,
  scopes      TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  UNIQUE(app_id, user_id)
);

CREATE TABLE IF NOT EXISTS auth_codes (
  code          TEXT PRIMARY KEY,
  app_id        TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  user_id       TEXT NOT NULL,
  redirect_uri  TEXT NOT NULL,
  scopes        TEXT NOT NULL,
  code_challenge TEXT,
  expires_at    INTEGER NOT NULL,
  used_at       INTEGER
);

CREATE TABLE IF NOT EXISTS usage (
  id         TEXT PRIMARY KEY,
  app_id     TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  user_id    TEXT,
  kind       TEXT NOT NULL,
  day        TEXT NOT NULL,
  count      INTEGER NOT NULL DEFAULT 0,
  UNIQUE(app_id, user_id, kind, day)
);

CREATE INDEX IF NOT EXISTS idx_apps_owner ON apps(owner_id);
CREATE INDEX IF NOT EXISTS idx_codes_app ON auth_codes(app_id);
CREATE INDEX IF NOT EXISTS idx_usage_day ON usage(day);
