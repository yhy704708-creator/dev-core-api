-- Core Auth: projects (OAuth clients) a signed-in developer creates.
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  sub TEXT NOT NULL,
  name TEXT NOT NULL,
  app_type TEXT NOT NULL DEFAULT 'web',
  js_origins TEXT NOT NULL DEFAULT '[]',
  redirect_uris TEXT NOT NULL DEFAULT '[]',
  homepage TEXT,
  support_email TEXT,
  logo_url TEXT,
  privacy_url TEXT,
  terms_url TEXT,
  authorized_domains TEXT NOT NULL DEFAULT '[]',
  scopes TEXT NOT NULL DEFAULT '["openid","profile"]',
  status TEXT NOT NULL DEFAULT 'testing',
  client_id TEXT NOT NULL UNIQUE,
  secret_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_projects_sub ON projects (sub, created_at DESC);
