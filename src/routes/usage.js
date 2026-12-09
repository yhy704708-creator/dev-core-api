// GET /v1/usage -> this month's counters, limits, and what each key used.

import { ok, fail } from '../lib/http.js';
import { userFromRequest } from '../lib/auth.js';
import { summary } from '../lib/usage.js';

export async function current(env, request) {
  const user = await userFromRequest(env, request);
  if (!user) return fail(env, request, 401, 'unauthorized', 'Sign in first.');
  const data = await summary(env, user.id, user);

  const apps = await env.d1
    .prepare('SELECT id, name FROM apps WHERE user_id = ? AND revoked_at IS NULL')
    .bind(user.id)
    .all();
  const names = Object.fromEntries((apps.results || []).map((a) => [a.id, a.name]));

  return ok(env, request, {
    ...data,
    apps: data.apps.map((a) => ({ ...a, name: a.appId ? names[a.appId] || 'مفتاح محذوف' : 'بدون مفتاح' })),
  });
}
