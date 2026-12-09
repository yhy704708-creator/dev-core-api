// Core Stream — sign in with Core Account.

import { ok, fail, redirect, body, str } from '../lib/http.js';
import * as ca from '../lib/core-account.js';
import { createSession, destroySession, userFromRequest, publicUser, upsertUser } from '../lib/auth.js';
import { now } from '../lib/store.js';

// GET /v1/auth/login?next=/  -> 302 to Core Account
export async function login(env, request) {
  if (!ca.configured(env)) {
    return fail(env, request, 500, 'core_account_not_configured', 'Core Account is not configured on this Worker.');
  }
  const url = new URL(request.url);
  const next = str(url.searchParams.get('next') || '/', 300);
  const state = await ca.openState(env, next);
  return redirect(ca.authorizeUrl(env, state));
}

// GET /v1/auth/callback?code=&state=
export async function callback(env, request) {
  const url = new URL(request.url);
  const code = str(url.searchParams.get('code'), 400);
  const state = str(url.searchParams.get('state'), 200);
  const next = (await ca.takeState(env, state))?.next || '/';

  if (!code) return fail(env, request, 400, 'missing_code', 'Core Account did not return a code.');

  const exchanged = await ca.exchangeCode(env, code);
  if (exchanged.error) {
    return fail(env, request, 401, exchanged.error, 'Core Account sign in failed.');
  }

  const info = await ca.userinfo(env, exchanged.token);
  if (info.error) return fail(env, request, 401, info.error, 'Core Account sign in failed.');

  const user = await upsertUser(env, info);
  const session = await createSession(env, user.id);

  // Hand the session to the page as a fragment: it never reaches a server log.
  const target = new URL(env.PUBLIC_BASE || url.origin);
  const front = str(env.FRONTEND_URL || '', 300);
  const base = front || target.origin + '/auth/done';
  const hash = new URLSearchParams({ token: session.token, next });
  return redirect(`${base}#${hash.toString()}`);
}

// POST /v1/auth/role  { role }  -> the one question asked on the first visit
const ROLES = ['developer', 'student', 'teacher'];

export async function setRole(env, request) {
  const user = await userFromRequest(env, request);
  if (!user) return fail(env, request, 401, 'unauthorized', 'Sign in first.');
  const data = await body(request);
  const role = str(data.role, 20).toLowerCase();
  if (!ROLES.includes(role)) {
    return fail(env, request, 400, 'bad_role', 'Choose one of: developer, student, teacher.');
  }
  await env.d1
    .prepare('UPDATE users SET role = ?, updated_at = ? WHERE id = ?')
    .bind(role, now(), user.id)
    .run();
  const fresh = await env.d1.prepare('SELECT * FROM users WHERE id = ?').bind(user.id).first();
  return ok(env, request, { user: publicUser(fresh) });
}

const SCOPES = ['videos', 'all'];

// POST /v1/auth/scope  { mode: 'videos' | 'all' }
// Videos only still needs YouTube; files need Drive as well.
export async function setScope(env, request) {
  const user = await userFromRequest(env, request);
  if (!user) return fail(env, request, 401, 'unauthorized', 'Sign in first.');
  const data = await body(request);
  const mode = str(data.mode, 20).toLowerCase();
  if (!SCOPES.includes(mode)) {
    return fail(env, request, 400, 'bad_scope', 'Choose one of: videos, all.');
  }
  await env.d1
    .prepare('UPDATE users SET scope_mode = ?, updated_at = ? WHERE id = ?')
    .bind(mode, now(), user.id)
    .run();
  const fresh = await env.d1.prepare('SELECT * FROM users WHERE id = ?').bind(user.id).first();
  return ok(env, request, { user: publicUser(fresh) });
}

// POST /v1/auth/logout
export async function logout(env, request) {
  const h = request.headers.get('Authorization') || '';
  const raw = (h.match(/^Bearer\s+(.+)$/i) || [])[1];
  await destroySession(env, raw ? raw.trim() : '');
  return ok(env, request, {});
}

// GET /v1/auth/me
export async function me(env, request) {
  const user = await userFromRequest(env, request);
  if (!user) return fail(env, request, 401, 'unauthorized', 'Sign in first.');
  return ok(env, request, { user: publicUser(user) });
}

// POST /v1/auth/session  { token }  -> trades a raw token for the user (handy for the page)
export async function session(env, request) {
  const data = await body(request);
  const raw = str(data.token, 200);
  if (!raw) return fail(env, request, 400, 'missing_token', 'No token given.');
  const fake = new Request(request.url, { headers: { Authorization: 'Bearer ' + raw } });
  const user = await userFromRequest(env, fake);
  if (!user) return fail(env, request, 401, 'unauthorized', 'That token is not valid.');
  return ok(env, request, { user: publicUser(user), issuedAt: now() });
}
