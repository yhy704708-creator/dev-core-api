// Core Stream — sessions and API keys.
//
// Sessions are opaque tokens in D1 (hashed at rest). API keys belong to an app
// and are shown exactly once, at creation; only their hash is kept.

import { now, id, token, sha256 } from './store.js';
import { seal } from './crypto.js';

const DEFAULT_TTL_DAYS = 30;

export async function createSession(env, userId) {
  const raw = token(32);
  const hash = await sha256(raw);
  const days = Number(env.SESSION_TTL_DAYS || DEFAULT_TTL_DAYS);
  const expires = now() + days * 86400;
  await env.d1
    .prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .bind(hash, userId, now(), expires)
    .run();
  return { token: raw, expiresAt: expires };
}

export async function destroySession(env, raw) {
  if (!raw) return;
  const hash = await sha256(raw);
  await env.d1.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(hash).run();
}

function bearer(request) {
  const h = request.headers.get('Authorization') || '';
  const m = h.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : '';
}

export async function userFromRequest(env, request) {
  const raw = bearer(request);
  if (!raw) return null;
  const hash = await sha256(raw);
  const row = await env.d1
    .prepare('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?')
    .bind(hash, now())
    .first();
  return row || null;
}

// API key auth: a key belongs to a project, and a project can hold many keys.
// The keys live in their own table so rotating or adding one never touches the
// project itself.
export async function appFromRequest(env, request) {
  const key = (request.headers.get('X-Api-Key') || '').trim();
  if (!key) return null;
  const hash = await sha256(key);

  const found = await env.d1
    .prepare(
      `SELECT k.id AS key_id, k.scopes AS key_scopes, k.name AS key_name, a.*
       FROM api_keys k JOIN apps a ON a.id = k.app_id
       WHERE k.key_hash = ? AND k.revoked_at IS NULL`,
    )
    .bind(hash)
    .first();

  let app = found || null;
  let keyRow = found ? { id: found.key_id, scopes: found.key_scopes, name: found.key_name } : null;

  if (!app) {
    // Keys made before the split still live on the project row.
    const legacy = await env.d1
      .prepare('SELECT * FROM apps WHERE key_hash = ? AND revoked_at IS NULL')
      .bind(hash)
      .first();
    if (!legacy) return null;
    app = legacy;
  }
  if (app.revoked_at) return null;

  // The key carries the scopes now, not the project.
  if (keyRow && keyRow.scopes) app = { ...app, scopes: keyRow.scopes };

  const fromBrowser = Boolean(request.headers.get('Origin') || request.headers.get('Referer'));
  if (fromBrowser && app.allow_browser === 0) return null;

  const user = await env.d1.prepare('SELECT * FROM users WHERE id = ?').bind(app.user_id).first();
  if (!user) return null;
  return { app, user, key: keyRow };
}

// A project can exist with no key at all. The placeholder hash can never match
// a real key, so a keyless project is simply not reachable with a token.
export async function createProject(env, userId, name, { scopes = ['read', 'upload', 'delete'], envName = 'production', allowBrowser = 1 } = {}) {
  const appId = id('app');
  await env.d1
    .prepare('INSERT INTO apps (id, user_id, name, key_hash, key_prefix, scopes, key_enc, created_at, env, allow_browser) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(appId, userId, name, 'nokey_' + appId, '', JSON.stringify(scopes), null, now(), envName, allowBrowser)
    .run();
  return { id: appId, name, createdAt: now(), env: envName, allowBrowser: allowBrowser === 1 };
}

// One more key for a project. The old keys keep working; nothing is replaced.
export async function addKey(env, app, scopes = ['read', 'upload', 'delete'], name = '') {
  const raw = 'cs_' + token(24);
  const hash = await sha256(raw);
  const prefix = raw.slice(0, 10);
  const keyId = id('key');
  const sealed = await seal(env, raw);
  await env.d1
    .prepare('INSERT INTO api_keys (id, app_id, user_id, name, key_hash, key_prefix, key_enc, scopes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(keyId, app.id, app.user_id, String(name || '').slice(0, 60), hash, prefix, sealed, JSON.stringify(scopes), now())
    .run();
  return { id: keyId, appId: app.id, name: name || '', key: raw, prefix, scopes, createdAt: now() };
}

export async function createApp(env, userId, name, scopes = ['read', 'upload', 'delete']) {
  const raw = 'cs_' + token(24);
  const hash = await sha256(raw);
  const prefix = raw.slice(0, 10);
  const appId = id('app');
  const sealed = await seal(env, raw);
  await env.d1
    .prepare('INSERT INTO apps (id, user_id, name, key_hash, key_prefix, scopes, key_enc, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(appId, userId, name, hash, prefix, JSON.stringify(scopes), sealed, now())
    .run();
  return { id: appId, name, key: raw, prefix, scopes };
}

export function appScopes(app) {
  if (!app) return ['read', 'upload', 'delete'];
  try {
    const list = JSON.parse(app.scopes || '[]');
    return Array.isArray(list) && list.length ? list : ['read', 'upload', 'delete'];
  } catch {
    return ['read', 'upload', 'delete'];
  }
}

export async function upsertUser(env, info) {
  const existing = await env.d1.prepare('SELECT * FROM users WHERE core_sub = ?').bind(info.providerSub).first();
  if (existing) {
    await env.d1
      .prepare('UPDATE users SET email = ?, username = ?, name = ?, avatar_url = ?, updated_at = ? WHERE id = ?')
      .bind(info.email, info.username, info.displayName, info.avatarUrl, now(), existing.id)
      .run();
    return { ...existing, ...info, id: existing.id };
  }
  const userId = id('usr');
  await env.d1
    .prepare(
      'INSERT INTO users (id, core_sub, email, username, name, avatar_url, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .bind(userId, info.providerSub, info.email, info.username, info.displayName, info.avatarUrl, now(), now())
    .run();
  return await env.d1.prepare('SELECT * FROM users WHERE id = ?').bind(userId).first();
}

export function publicUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    email: user.email,
    username: user.username,
    name: user.name,
    avatarUrl: user.avatar_url,
    role: user.role || null,
    scopeMode: user.scope_mode || null,
    onboarded: Boolean(user.role && user.scope_mode),
    googleConnected: Boolean(user.google_refresh_enc && user.google_yt_refresh_enc),
    googleDriveConnected: Boolean(user.google_refresh_enc),
    googleYoutubeConnected: Boolean(user.google_yt_refresh_enc),
    googleMissing: [
      ...(user.google_refresh_enc ? [] : ['drive']),
      ...(user.google_yt_refresh_enc ? [] : ['youtube']),
    ],
    googleEmail: user.google_email || null,
    googleScopes: user.google_scopes ? String(user.google_scopes).split(' ').filter(Boolean) : [],
    plan: user.plan || 'free',
    next: nextStep(user),
  };
}

// The one place that decides where a half finished sign up has to go next.
export function nextStep(user) {
  if (!user) return 'login';
  if (!user.role) return 'role';
  if (!user.scope_mode) return 'scope';
  const needsDrive = user.scope_mode === 'all';
  if (needsDrive && !user.google_refresh_enc) return 'auth-drive';
  if (!user.google_yt_refresh_enc) return 'auth-youtube';
  return 'ready';
}
