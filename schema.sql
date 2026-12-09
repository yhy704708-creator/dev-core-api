-- Core Stream — D1 schema.
-- One user per Core Account subject. Google tokens are stored encrypted.

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  core_sub TEXT NOT NULL UNIQUE,
  email TEXT,
  username TEXT,
  name TEXT,
  avatar_url TEXT,
  google_email TEXT,
  google_scopes TEXT,
  google_access_enc TEXT,
  google_refresh_enc TEXT,
  google_expires_at INTEGER,
  google_yt_access_enc TEXT,
  google_yt_refresh_enc TEXT,
  google_yt_expires_at INTEGER,
  role TEXT,
  scope_mode TEXT,               -- videos | all
  playlist_id TEXT,
  drive_root TEXT,
  drive_folders TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS apps (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  key_prefix TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_apps_user ON apps(user_id);

CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  name TEXT,
  key_hash TEXT NOT NULL UNIQUE,
  key_prefix TEXT NOT NULL,
  key_enc TEXT,
  scopes TEXT,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_keys_app ON api_keys(app_id);
CREATE INDEX IF NOT EXISTS idx_keys_hash ON api_keys(key_hash);

CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  app_id TEXT,
  kind TEXT NOT NULL,             -- video | file
  category TEXT,                  -- video | image | pdf | text | html | archive | other
  source TEXT NOT NULL,           -- youtube | drive
  source_id TEXT,
  title TEXT,
  mime TEXT,
  size INTEGER,
  visibility TEXT,                -- unlisted | private | drive
  status TEXT NOT NULL,           -- ready | pending | failed | deleted
  meta TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_items_user ON items(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_items_cat ON items(user_id, category);

CREATE TABLE IF NOT EXISTS links (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  mode TEXT NOT NULL,             -- embed | player | direct | download | view
  token TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  hits INTEGER NOT NULL DEFAULT 0,
  last_hit_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_links_item ON links(item_id);

-- Fresh direct media urls, refreshed by the 5 hour cron.
CREATE TABLE IF NOT EXISTS media_cache (
  item_id TEXT PRIMARY KEY,
  direct_url TEXT,
  mime TEXT,
  quality TEXT,
  expires_at INTEGER,
  updated_at INTEGER,
  error TEXT
);

-- Monthly counters. Soft limits: we count, we never block.
CREATE TABLE IF NOT EXISTS usage (
  user_id TEXT NOT NULL,
  month TEXT NOT NULL,
  app_id TEXT NOT NULL DEFAULT '',
  uploads INTEGER NOT NULL DEFAULT 0,
  views INTEGER NOT NULL DEFAULT 0,
  queries INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, month, app_id)
);

CREATE TABLE IF NOT EXISTS upload_log (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  user_id TEXT,
  app_id TEXT,
  kind TEXT,
  ok INTEGER,
  code TEXT,
  detail TEXT,
  size INTEGER,
  mime TEXT,
  ua TEXT
);
CREATE INDEX IF NOT EXISTS idx_upload_log_time ON upload_log (created_at);

-- ===== مصادقة كور: مشاريع OAuth وعملاؤها =====
CREATE TABLE IF NOT EXISTS oauth_projects (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  app_name TEXT,
  app_type TEXT,
  js_origins TEXT,
  redirect_uris TEXT,
  site_url TEXT,
  support_email TEXT,
  logo_url TEXT,
  homepage_url TEXT,
  privacy_url TEXT,
  terms_url TEXT,
  authorized_domains TEXT,
  dev_name TEXT,
  dev_email TEXT,
  audience TEXT DEFAULT 'testing',
  verification TEXT DEFAULT 'none',
  created_at INTEGER,
  updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS oauth_projects_user ON oauth_projects(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS oauth_clients (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  client_id TEXT NOT NULL UNIQUE,
  client_secret TEXT,
  label TEXT,
  created_at INTEGER,
  last_used_at INTEGER
);
CREATE INDEX IF NOT EXISTS oauth_clients_project ON oauth_clients(project_id);

CREATE TABLE IF NOT EXISTS oauth_scopes (
  project_id TEXT NOT NULL,
  scope TEXT NOT NULL,
  granted INTEGER DEFAULT 1,
  PRIMARY KEY (project_id, scope)
);

CREATE TABLE IF NOT EXISTS oauth_testers (
  project_id TEXT NOT NULL,
  email TEXT NOT NULL,
  added_at INTEGER,
  PRIMARY KEY (project_id, email)
);

CREATE TABLE IF NOT EXISTS oauth_events (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  at INTEGER
);
CREATE INDEX IF NOT EXISTS oauth_events_project ON oauth_events(project_id, at DESC);
