// Core Auth: the projects a developer registers, with their OAuth client.
// Everything here is scoped to the signed-in Core account (session.sub).

import { json, fail, readJson, bearer } from '../http.js';
import { all, one, run, hasDb } from '../db.js';
import { readSession } from '../session.js';

export const APP_TYPES = ['web', 'android', 'chrome', 'ios', 'tv', 'desktop'];
export const SCOPES = ['openid', 'profile', 'email'];
const LOCKED = 'openid';
const MAX_PROJECTS = 20;

function hex(n) {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

async function sha256(input) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function parseList(v) {
  try { return JSON.parse(v || '[]'); } catch { return []; }
}

function isUrl(u, allowLocal) {
  try {
    const p = new URL(u);
    return p.protocol === 'https:' || (allowLocal && p.hostname === 'localhost');
  } catch { return false; }
}

function cleanList(list, allowLocal, max) {
  if (!Array.isArray(list)) return null;
  const out = list.map((v) => String(v).trim()).filter(Boolean);
  if (out.length > max) return null;
  if (!out.every((u) => isUrl(u, allowLocal))) return null;
  return out;
}

function publicProject(row, withSecret) {
  const p = {
    id: row.id,
    name: row.name,
    app_type: row.app_type,
    js_origins: parseList(row.js_origins),
    redirect_uris: parseList(row.redirect_uris),
    homepage: row.homepage || '',
    support_email: row.support_email || '',
    logo_url: row.logo_url || '',
    privacy_url: row.privacy_url || '',
    terms_url: row.terms_url || '',
    authorized_domains: parseList(row.authorized_domains),
    scopes: parseList(row.scopes),
    test_users: parseList(row.test_users),
    status: row.status,
    client_id: row.client_id,
    created_at: row.created_at,
    updated_at: row.updated_at
  };
  if (withSecret) p.client_secret = withSecret;
  return p;
}

async function owner(request, env) {
  const id = bearer(request);
  if (!id) return { error: fail('unauthorized', 'Sign in first.', 401) };
  const session = await readSession(env, id);
  if (!session) return { error: fail('unauthorized', 'Session expired.', 401) };
  return { session };
}

// GET /v1/projects
export async function list(request, env) {
  const { error, session } = await owner(request, env);
  if (error) return error;
  if (!hasDb(env)) return json({ ok: true, projects: [] });
  const rows = await all(env, 'SELECT * FROM projects WHERE sub = ? ORDER BY created_at DESC', [session.sub]);
  return json({ ok: true, projects: rows.map((r) => publicProject(r)) });
}

// POST /v1/projects
export async function create(request, env) {
  const { error, session } = await owner(request, env);
  if (error) return error;
  if (!hasDb(env)) return fail('no_db', 'Database is not connected.', 503);

  const body = await readJson(request);
  if (body === null) return fail('bad_json', 'Body must be JSON.');

  const name = String(body.name || '').trim();
  if (name.length < 2 || name.length > 60) return fail('bad_name', 'Project name must be 2-60 characters.');

  const appType = APP_TYPES.includes(body.app_type) ? body.app_type : 'web';
  const redirects = cleanList(body.redirect_uris || [], true, 10);
  if (!redirects || redirects.length < 1) return fail('bad_redirect', 'Add at least one https redirect URI.');

  const jsOrigins = cleanList(body.js_origins || [], true, 10);
  if (jsOrigins === null) return fail('bad_origin', 'JavaScript origins must be https URLs.');

  const domains = cleanList(body.authorized_domains || [], false, 20);
  if (domains === null) return fail('bad_domain', 'Authorized domains must be https URLs.');

  const scopes = Array.isArray(body.scopes)
    ? body.scopes.filter((s) => SCOPES.includes(s))
    : ['openid', 'profile'];
  if (!scopes.includes(LOCKED)) scopes.unshift(LOCKED);

  const count = await one(env, 'SELECT COUNT(*) AS n FROM projects WHERE sub = ?', [session.sub]);
  if (count && count.n >= MAX_PROJECTS) return fail('limit', `Maximum ${MAX_PROJECTS} projects.`, 409);

  const id = crypto.randomUUID();
  const clientId = 'dc_' + hex(10);
  const secret = 'dcs_' + hex(24);
  const now = Date.now();

  await run(env,
    `INSERT INTO projects (id, sub, name, app_type, js_origins, redirect_uris, homepage,
      support_email, logo_url, privacy_url, terms_url, authorized_domains, scopes, status,
      client_id, secret_hash, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [id, session.sub, name, appType, JSON.stringify(jsOrigins), JSON.stringify(redirects),
      String(body.homepage || '').trim(), String(body.support_email || '').trim(),
      String(body.logo_url || '').trim(), String(body.privacy_url || '').trim(),
      String(body.terms_url || '').trim(), JSON.stringify(domains), JSON.stringify(scopes),
      'testing', clientId, await sha256(secret), now, now]);

  const row = await one(env, 'SELECT * FROM projects WHERE id = ?', [id]);
  // The secret is shown exactly once, here.
  return json({ ok: true, project: publicProject(row, secret) }, 201);
}

// GET /v1/projects/:id
export async function get(request, env, id) {
  const { error, session } = await owner(request, env);
  if (error) return error;
  const row = await one(env, 'SELECT * FROM projects WHERE id = ? AND sub = ?', [id, session.sub]);
  if (!row) return fail('not_found', 'No such project.', 404);
  return json({ ok: true, project: publicProject(row) });
}

// PATCH /v1/projects/:id
export async function update(request, env, id) {
  const { error, session } = await owner(request, env);
  if (error) return error;
  const row = await one(env, 'SELECT * FROM projects WHERE id = ? AND sub = ?', [id, session.sub]);
  if (!row) return fail('not_found', 'No such project.', 404);

  const body = await readJson(request);
  if (body === null) return fail('bad_json', 'Body must be JSON.');

  const sets = [];
  const vals = [];
  const put = (col, val) => { sets.push(col + ' = ?'); vals.push(val); };

  if (typeof body.name === 'string') {
    const n = body.name.trim();
    if (n.length < 2 || n.length > 60) return fail('bad_name', 'Name must be 2-60 characters.');
    put('name', n);
  }
  if (Array.isArray(body.redirect_uris)) {
    const r = cleanList(body.redirect_uris, true, 10);
    if (!r || !r.length) return fail('bad_redirect', 'Add at least one https redirect URI.');
    put('redirect_uris', JSON.stringify(r));
  }
  if (Array.isArray(body.js_origins)) {
    const o = cleanList(body.js_origins, true, 10);
    if (o === null) return fail('bad_origin', 'Invalid JavaScript origin.');
    put('js_origins', JSON.stringify(o));
  }
  if (Array.isArray(body.authorized_domains)) {
    const d = cleanList(body.authorized_domains, false, 20);
    if (d === null) return fail('bad_domain', 'Invalid domain.');
    put('authorized_domains', JSON.stringify(d));
  }
  for (const key of ['homepage', 'support_email', 'logo_url', 'privacy_url', 'terms_url']) {
    if (typeof body[key] === 'string') put(key, body[key].trim());
  }
  if (Array.isArray(body.test_users)) {
    const list = body.test_users
      .filter((e) => typeof e === 'string' && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e.trim()))
      .map((e) => e.trim().toLowerCase());
    const unique = [...new Set(list)];
    if (unique.length > 200) return fail('too_many_testers', 'The testing list is capped at 200 users.');
    put('test_users', JSON.stringify(unique));
  }
  if (Array.isArray(body.scopes)) {
    const sc = body.scopes.filter((s) => SCOPES.includes(s));
    if (!sc.includes(LOCKED)) sc.unshift(LOCKED);
    put('scopes', JSON.stringify(sc));
  }
  if (body.status === 'testing' || body.status === 'production') put('status', body.status);

  if (!sets.length) return fail('nothing', 'Nothing to update.');
  put('updated_at', Date.now());
  vals.push(id, session.sub);

  await run(env, `UPDATE projects SET ${sets.join(', ')} WHERE id = ? AND sub = ?`, vals);
  const fresh = await one(env, 'SELECT * FROM projects WHERE id = ?', [id]);
  return json({ ok: true, project: publicProject(fresh) });
}

// DELETE /v1/projects/:id
export async function remove(request, env, id) {
  const { error, session } = await owner(request, env);
  if (error) return error;
  await run(env, 'DELETE FROM projects WHERE id = ? AND sub = ?', [id, session.sub]);
  return json({ ok: true });
}
