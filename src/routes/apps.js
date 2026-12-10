// Developer apps: the client records Dev Core issues to third parties.

import { json, fail, readJson } from '../http.js';
import { all, one, run } from '../db.js';
import { hasDb } from '../db.js';

const MAX_APPS = 10;

function hex(bytes) {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

async function sha256(input) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function publicApp(row) {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    client_id: row.client_id,
    redirect_uris: JSON.parse(row.redirect_uris || '[]'),
    scopes: row.scopes,
    status: row.status,
    created_at: row.created_at
  };
}

function validRedirects(list) {
  if (!Array.isArray(list) || list.length < 1 || list.length > 5) return false;
  return list.every((u) => {
    try { const p = new URL(u); return p.protocol === 'https:' || p.hostname === 'localhost'; }
    catch { return false; }
  });
}

export async function listApps(env, ownerId) {
  if (!hasDb(env)) return [];
  const rows = await all(env, 'SELECT * FROM apps WHERE owner_id = ? ORDER BY created_at DESC', [ownerId]);
  return rows.map(publicApp);
}

export async function createApp(request, env, ownerId) {
  const body = await readJson(request);
  if (body === null) return fail('bad_json', 'Body must be JSON.');

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (name.length < 2 || name.length > 60) return fail('bad_name', 'Name must be 2-60 characters.');
  if (!validRedirects(body.redirect_uris)) return fail('bad_redirect', 'Provide 1-5 https redirect URIs.');

  const existing = await listApps(env, ownerId);
  if (existing.length >= MAX_APPS) return fail('limit', `Maximum ${MAX_APPS} apps.`, 409);

  const id = crypto.randomUUID();
  const secret = 'dcs_' + hex(24);
  const slug = (name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'app') + '-' + id.slice(0, 4);
  const now = Date.now();

  const row = {
    id, owner_id: ownerId, name, slug,
    client_id: 'dc_' + hex(12),
    client_secret_hash: await sha256(secret),
    redirect_uris: JSON.stringify(body.redirect_uris),
    scopes: 'openid profile',
    status: 'active',
    created_at: now,
    updated_at: now
  };

  await run(env,
    `INSERT INTO apps (id, owner_id, name, slug, client_id, client_secret_hash, redirect_uris, scopes, status, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    [row.id, row.owner_id, row.name, row.slug, row.client_id, row.client_secret_hash,
     row.redirect_uris, row.scopes, row.status, row.created_at, row.updated_at]);

  return json({ ok: true, app: publicApp(row), client_secret: secret }, 201);
}

export async function getApp(env, ownerId, id) {
  if (!hasDb(env)) return null;
  const row = await one(env, 'SELECT * FROM apps WHERE id = ? AND owner_id = ?', [id, ownerId]);
  return row ? publicApp(row) : null;
}

export async function deleteApp(env, ownerId, id) {
  if (!hasDb(env)) return false;
  const res = await run(env, 'DELETE FROM apps WHERE id = ? AND owner_id = ?', [id, ownerId]);
  return Boolean(res && res.meta && res.meta.changes);
}
