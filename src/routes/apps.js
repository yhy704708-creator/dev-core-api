// App registration: a developer creates an app, gets a client id/secret, and
// registers redirect URIs. Secrets are shown once and stored hashed.

import { json, fail, readJson, isHttpsUrl } from '../http.js';
import { clientId, clientSecret, sha256Hex, uuid, today } from '../ids.js';
import { all, first, run, hasDb, memoryStore } from '../store.js';

const MAX_APPS = 10;

function validName(name) {
  return typeof name === 'string' && name.trim().length >= 2 && name.trim().length <= 60;
}

function validRedirects(list) {
  if (!Array.isArray(list) || list.length === 0 || list.length > 5) return false;
  return list.every((u) => typeof u === 'string' && isHttpsUrl(u));
}

function publicApp(app) {
  return {
    id: app.id,
    name: app.name,
    slug: app.slug,
    client_id: app.client_id,
    redirect_uris: JSON.parse(app.redirect_uris || '[]'),
    scopes: app.scopes,
    status: app.status,
    created_at: app.created_at
  };
}

export async function listApps(env, ownerId) {
  if (!hasDb(env)) return memoryStore.apps.filter((a) => a.owner_id === ownerId).map(publicApp);
  const rows = await all(env, 'SELECT * FROM apps WHERE owner_id = ? ORDER BY created_at DESC', [ownerId]);
  return rows.map(publicApp);
}

export async function createApp(request, env, ownerId) {
  const body = await readJson(request);
  if (!body) return fail('bad_json', 'Body must be JSON.');

  if (!validName(body.name)) return fail('bad_name', 'Name must be 2-60 characters.');
  if (!validRedirects(body.redirect_uris)) {
    return fail('bad_redirect', 'Provide 1-5 absolute https redirect URIs.');
  }

  const existing = await listApps(env, ownerId);
  if (existing.length >= MAX_APPS) return fail('limit', `Maximum ${MAX_APPS} apps per account.`, 409);

  const id = uuid();
  const secret = clientSecret();
  const now = Date.now();
  const slugBase = body.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'app';
  const slug = `${slugBase}-${id.slice(0, 4)}`;

  const app = {
    id,
    owner_id: ownerId,
    name: body.name.trim(),
    slug,
    client_id: clientId(),
    client_secret_hash: await sha256Hex(secret),
    redirect_uris: JSON.stringify(body.redirect_uris),
    scopes: 'openid profile',
    status: 'active',
    created_at: now,
    updated_at: now
  };

  if (!hasDb(env)) {
    memoryStore.apps.push(app);
  } else {
    await run(
      env,
      `INSERT INTO apps (id, owner_id, name, slug, client_id, client_secret_hash, redirect_uris, scopes, status, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [app.id, app.owner_id, app.name, app.slug, app.client_id, app.client_secret_hash,
       app.redirect_uris, app.scopes, app.status, app.created_at, app.updated_at]
    );
  }

  // The secret is returned exactly once.
  return json({ ok: true, app: publicApp(app), client_secret: secret, day: today() }, 201);
}

export async function getApp(env, ownerId, id) {
  if (!hasDb(env)) {
    const app = memoryStore.apps.find((a) => a.id === id && a.owner_id === ownerId);
    return app ? publicApp(app) : null;
  }
  const row = await first(env, 'SELECT * FROM apps WHERE id = ? AND owner_id = ?', [id, ownerId]);
  return row ? publicApp(row) : null;
}

export async function deleteApp(env, ownerId, id) {
  if (!hasDb(env)) {
    const i = memoryStore.apps.findIndex((a) => a.id === id && a.owner_id === ownerId);
    if (i === -1) return false;
    memoryStore.apps.splice(i, 1);
    return true;
  }
  await run(env, 'DELETE FROM apps WHERE id = ? AND owner_id = ?', [id, ownerId]);
  return true;
}

export async function rotateSecret(env, ownerId, id) {
  const app = await getApp(env, ownerId, id);
  if (!app) return null;
  const secret = clientSecret();
  const hash = await sha256Hex(secret);
  if (!hasDb(env)) {
    const row = memoryStore.apps.find((a) => a.id === id);
    if (row) { row.client_secret_hash = hash; row.updated_at = Date.now(); }
  } else {
    await run(env, 'UPDATE apps SET client_secret_hash = ?, updated_at = ? WHERE id = ? AND owner_id = ?',
      [hash, Date.now(), id, ownerId]);
  }
  return { app, client_secret: secret };
}
