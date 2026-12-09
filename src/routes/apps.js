// Core Stream — projects and their keys.
//
// A project is the container: a name, a status, a folder, its files. A key is
// only the way code gets in. One project can hold many keys, and a project can
// exist with no key at all. Deleting a project really deletes it.

import { ok, fail, body, str } from '../lib/http.js';
import { userFromRequest, createProject, addKey } from '../lib/auth.js';
import { now, id } from '../lib/store.js';
import { planOf } from '../lib/plans.js';

const ALL_SCOPES = ['read', 'upload', 'delete', 'html', 'js', 'browser'];

function cleanScopes(raw) {
  const list = Array.isArray(raw) ? raw : String(raw || '').split(/[,\s]+/);
  const picked = list.map((x) => String(x).trim().toLowerCase()).filter((x) => ALL_SCOPES.includes(x));
  return picked.length ? picked : ALL_SCOPES;
}

function scopesOf(text) {
  try { return text ? JSON.parse(text) : ALL_SCOPES; } catch { return ALL_SCOPES; }
}

async function openKey(env, sealed) {
  if (!sealed) return null;
  try {
    const { open } = await import('../lib/crypto.js');
    return await open(env, sealed);
  } catch {
    return null;
  }
}

function publicKey(row, key) {
  return {
    id: row.id,
    name: row.name || '',
    prefix: row.key_prefix,
    key,
    scopes: scopesOf(row.scopes),
    createdAt: row.created_at,
    revokedAt: row.revoked_at || null,
    active: !row.revoked_at,
  };
}

// GET /v1/apps — the projects, each with its keys
export async function list(env, request) {
  const user = await userFromRequest(env, request);
  if (!user) return fail(env, request, 401, 'unauthorized', 'Sign in first.');
  const { results } = await env.d1
    .prepare('SELECT * FROM apps WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at DESC')
    .bind(user.id)
    .all();
  const apps = results || [];
  const ids = apps.map((a) => a.id);
  let keys = [];
  if (ids.length) {
    const marks = ids.map(() => '?').join(',');
    const rows = await env.d1
      .prepare(`SELECT * FROM api_keys WHERE app_id IN (${marks}) ORDER BY created_at ASC`)
      .bind(...ids)
      .all();
    keys = rows.results || [];
  }
  return ok(env, request, {
    apps: await Promise.all(
      apps.map(async (a) => {
        const own = keys.filter((k) => k.app_id === a.id);
        const active = own.filter((k) => !k.revoked_at);
        return {
          id: a.id,
          name: a.name,
          env: a.env || 'production',
          allowBrowser: a.allow_browser === 1,
          createdAt: a.created_at,
          keysCount: active.length,
          keys: await Promise.all(own.map((k) => openKey(env, k.key_enc).then((raw) => publicKey(k, raw)))),
        };
      }),
    ),
  });
}

// GET /v1/apps/:id — one project with everything about it
export async function get(env, request, appId) {
  const user = await userFromRequest(env, request);
  if (!user) return fail(env, request, 401, 'unauthorized', 'Sign in first.');
  const row = await env.d1
    .prepare('SELECT * FROM apps WHERE id = ? AND user_id = ? AND revoked_at IS NULL')
    .bind(appId, user.id)
    .first();
  if (!row) return fail(env, request, 404, 'not_found', 'That project does not exist.');
  const { results } = await env.d1
    .prepare('SELECT * FROM api_keys WHERE app_id = ? ORDER BY created_at ASC')
    .bind(appId)
    .all();
  const keys = await Promise.all((results || []).map((k) => openKey(env, k.key_enc).then((raw) => publicKey(k, raw))));
  return ok(env, request, {
    app: {
      id: row.id,
      name: row.name,
      env: row.env || 'production',
      allowBrowser: row.allow_browser === 1,
      createdAt: row.created_at,
      keysCount: keys.filter((k) => k.active).length,
    },
    keys,
  });
}

// POST /v1/apps  { name, scopes, env, withKey }
export async function create(env, request) {
  const user = await userFromRequest(env, request);
  if (!user) return fail(env, request, 401, 'unauthorized', 'Sign in first.');
  const data = await body(request);
  const name = str(data.name, 60) || 'مشروع';

  const plan = planOf(user);
  const used = await env.d1
    .prepare('SELECT COUNT(*) AS n FROM apps WHERE user_id = ? AND revoked_at IS NULL')
    .bind(user.id)
    .first();
  if (Number(used?.n || 0) >= plan.projects) {
    return fail(
      env,
      request,
      402,
      'project_limit',
      `خطتك ${plan.name} بتسمح بـ ${plan.projects} مشاريع. ارقّي خطتك من صفحة التسعير.`,
    );
  }

  const envName = ['production', 'trial', 'executive'].includes(String(data.env || '')) ? String(data.env) : 'production';
  const allowBrowser = data.allowBrowser === false || data.allow_browser === false ? 0 : 1;
  const scopes = cleanScopes(data.scopes);

  // المشروع ممكن يتعمل من غير مفتاح خالص
  const withKey = data.withKey !== false && data.with_key !== false;

  const project = await createProject(env, user.id, name, { scopes, envName, allowBrowser });
  let key = null;
  if (withKey) {
    const row = await env.d1.prepare('SELECT * FROM apps WHERE id = ?').bind(project.id).first();
    key = await addKey(env, row, scopes, str(data.keyName, 60));
  }
  return ok(env, request, { app: { ...project, keysCount: key ? 1 : 0 }, key }, 201);
}

// PATCH /v1/apps/:id  { name, env, allowBrowser }
export async function patch(env, request, appId) {
  const user = await userFromRequest(env, request);
  if (!user) return fail(env, request, 401, 'unauthorized', 'Sign in first.');
  const row = await env.d1
    .prepare('SELECT * FROM apps WHERE id = ? AND user_id = ? AND revoked_at IS NULL')
    .bind(appId, user.id)
    .first();
  if (!row) return fail(env, request, 404, 'not_found', 'That project does not exist.');
  const data = await body(request);
  const name = str(data.name, 60) || row.name;
  const envName = ['production', 'trial', 'executive'].includes(String(data.env || '')) ? String(data.env) : row.env || 'production';
  const allowBrowser =
    data.allowBrowser === undefined && data.allow_browser === undefined
      ? row.allow_browser === 1
        ? 1
        : 0
      : data.allowBrowser === false || data.allow_browser === false
        ? 0
        : 1;
  await env.d1
    .prepare('UPDATE apps SET name = ?, env = ?, allow_browser = ? WHERE id = ?')
    .bind(name, envName, allowBrowser, appId)
    .run();
  return ok(env, request, { app: { id: appId, name, env: envName, allowBrowser: allowBrowser === 1 } });
}

// DELETE /v1/apps/:id — the project goes, and its keys go with it
export async function remove(env, request, appId) {
  const user = await userFromRequest(env, request);
  if (!user) return fail(env, request, 401, 'unauthorized', 'Sign in first.');
  const row = await env.d1
    .prepare('SELECT * FROM apps WHERE id = ? AND user_id = ?')
    .bind(appId, user.id)
    .first();
  if (!row) return fail(env, request, 404, 'not_found', 'That project does not exist.');
  // A hard delete: the row leaves the table, so it can never come back in a list.
  await env.d1.prepare('DELETE FROM api_keys WHERE app_id = ?').bind(appId).run();
  await env.d1.prepare('DELETE FROM links WHERE item_id IN (SELECT id FROM items WHERE app_id = ?)').bind(appId).run();
  await env.d1.prepare('DELETE FROM items WHERE app_id = ?').bind(appId).run();
  await env.d1.prepare('DELETE FROM apps WHERE id = ?').bind(appId).run();
  const still = await env.d1.prepare('SELECT id FROM apps WHERE id = ?').bind(appId).first();
  return ok(env, request, { deleted: !still, id: appId });
}

// ---------- keys ----------

// POST /v1/apps/:id/keys  { scopes, name } — one more key, same project
export async function createKey(env, request, appId) {
  const user = await userFromRequest(env, request);
  if (!user) return fail(env, request, 401, 'unauthorized', 'Sign in first.');
  const row = await env.d1
    .prepare('SELECT * FROM apps WHERE id = ? AND user_id = ? AND revoked_at IS NULL')
    .bind(appId, user.id)
    .first();
  if (!row) return fail(env, request, 404, 'not_found', 'That project does not exist.');
  const data = await body(request);
  const scopes = data.scopes ? cleanScopes(data.scopes) : scopesOf(row.scopes);
  const key = await addKey(env, row, scopes, str(data.name, 60));
  return ok(env, request, { key }, 201);
}

// POST /v1/apps/:id/keys/:keyId/rotate — this key dies, a new one takes its place
export async function rotateKey(env, request, appId, keyId) {
  const user = await userFromRequest(env, request);
  if (!user) return fail(env, request, 401, 'unauthorized', 'Sign in first.');
  const row = await env.d1
    .prepare('SELECT * FROM apps WHERE id = ? AND user_id = ? AND revoked_at IS NULL')
    .bind(appId, user.id)
    .first();
  if (!row) return fail(env, request, 404, 'not_found', 'That project does not exist.');
  const keyRow = await env.d1
    .prepare('SELECT * FROM api_keys WHERE id = ? AND app_id = ?')
    .bind(keyId, appId)
    .first();
  if (!keyRow) return fail(env, request, 404, 'key_not_found', 'That key does not exist.');
  await env.d1.prepare('UPDATE api_keys SET revoked_at = ? WHERE id = ?').bind(now(), keyId).run();
  const fresh = await addKey(env, row, scopesOf(keyRow.scopes), keyRow.name || '');
  return ok(env, request, { key: fresh });
}

// DELETE /v1/apps/:id/keys/:keyId
export async function deleteKey(env, request, appId, keyId) {
  const user = await userFromRequest(env, request);
  if (!user) return fail(env, request, 401, 'unauthorized', 'Sign in first.');
  const row = await env.d1
    .prepare('SELECT * FROM apps WHERE id = ? AND user_id = ?')
    .bind(appId, user.id)
    .first();
  if (!row) return fail(env, request, 404, 'not_found', 'That project does not exist.');
  await env.d1.prepare('DELETE FROM api_keys WHERE id = ? AND app_id = ?').bind(keyId, appId).run();
  return ok(env, request, { deleted: true });
}

// GET /v1/apps/:id/key — the newest working key (old clients)
export async function reveal(env, request, appId) {
  const user = await userFromRequest(env, request);
  if (!user) return fail(env, request, 401, 'unauthorized', 'Sign in first.');
  const row = await env.d1
    .prepare('SELECT * FROM apps WHERE id = ? AND user_id = ? AND revoked_at IS NULL')
    .bind(appId, user.id)
    .first();
  if (!row) return fail(env, request, 404, 'not_found', 'No such app.');
  const keyRow = await env.d1
    .prepare('SELECT * FROM api_keys WHERE app_id = ? AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1')
    .bind(appId)
    .first();
  if (keyRow) {
    const key = await openKey(env, keyRow.key_enc);
    return ok(env, request, { key, keyId: keyRow.id, scopes: scopesOf(keyRow.scopes) });
  }
  if (!row.key_enc) return fail(env, request, 409, 'not_recoverable', 'This project has no key yet.');
  const key = await openKey(env, row.key_enc);
  return ok(env, request, { key, scopes: scopesOf(row.scopes) });
}

// POST /v1/apps/:id/rotate — rotate the newest key (old clients)
export async function rotate(env, request, appId) {
  const user = await userFromRequest(env, request);
  if (!user) return fail(env, request, 401, 'unauthorized', 'Sign in first.');
  const row = await env.d1
    .prepare('SELECT * FROM apps WHERE id = ? AND user_id = ? AND revoked_at IS NULL')
    .bind(appId, user.id)
    .first();
  if (!row) return fail(env, request, 404, 'not_found', 'No such app.');
  const keyRow = await env.d1
    .prepare('SELECT * FROM api_keys WHERE app_id = ? AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1')
    .bind(appId)
    .first();
  if (keyRow) return rotateKey(env, request, appId, keyRow.id);
  const key = await addKey(env, row, scopesOf(row.scopes), '');
  return ok(env, request, { key });
}
