// The three questions a new user answers once. Stored per user in D1.

import { json, fail, readJson } from '../http.js';
import { one, run } from '../db.js';
import { readSession } from '../session.js';
import { bearer } from '../http.js';

export const ROLES = ['developer', 'student', 'explorer'];
export const SOURCES = ['ai', 'google', 'media', 'facebook'];

export async function getProfile(env, sub) {
  const row = await one(env, 'SELECT * FROM profiles WHERE sub = ?', [sub]);
  if (!row) return { completed: false, roles: [], source: null };
  return {
    completed: Boolean(row.completed_at),
    roles: JSON.parse(row.roles || '[]'),
    source: row.source || null,
    completed_at: row.completed_at || null
  };
}

// POST /v1/onboarding  { roles: [...], source }
export async function save(request, env) {
  const id = bearer(request);
  const session = await readSession(env, id);
  if (!session) return fail('unauthorized', 'Sign in first.', 401);

  const body = await readJson(request);
  if (body === null) return fail('bad_json', 'Body must be JSON.');

  const roles = Array.isArray(body.roles) ? body.roles.filter((r) => ROLES.includes(r)) : [];
  if (!roles.length) return fail('bad_roles', 'Pick at least one role.');
  if (roles.length !== new Set(roles).size) return fail('bad_roles', 'Duplicate roles.');

  const source = SOURCES.includes(body.source) ? body.source : null;
  if (!source) return fail('bad_source', 'Pick where you heard about us.');

  const now = Date.now();
  await run(env,
    `INSERT INTO profiles (sub, roles, source, completed_at, created_at, updated_at)
     VALUES (?,?,?,?,?,?)
     ON CONFLICT(sub) DO UPDATE SET
       roles = excluded.roles,
       source = excluded.source,
       completed_at = excluded.completed_at,
       updated_at = excluded.updated_at`,
    [session.sub, JSON.stringify(roles), source, now, now, now]);

  return json({ ok: true, onboarding: await getProfile(env, session.sub) });
}
