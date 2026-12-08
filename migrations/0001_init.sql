-- Dev Core — initial schema.

CREATE TABLE IF NOT EXISTS users (
  sub         TEXT PRIMARY KEY,
  username    TEXT,
  name        TEXT,
  picture     TEXT,
  first_seen  INTEGER NOT NULL,
  last_seen   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_users_last_seen ON users(last_seen);

CREATE TABLE IF NOT EXISTS apps (
  id                 TEXT PRIMARY KEY,
  owner_id           TEXT NOT NULL,
  name               TEXT NOT NULL,
  slug               TEXT NOT NULL UNIQUE,
  client_id          TEXT NOT NULL UNIQUE,
  client_secret_hash TEXT NOT NULL,
  redirect_uris      TEXT NOT NULL DEFAULT '[]',
  scopes             TEXT NOT NULL DEFAULT 'openid profile',
  status             TEXT NOT NULL DEFAULT 'active',
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_apps_owner ON apps(owner_id);

CREATE TABLE IF NOT EXISTS audit (
  id      TEXT PRIMARY KEY,
  sub     TEXT,
  kind    TEXT NOT NULL,
  detail  TEXT,
  at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_at ON audit(at);
