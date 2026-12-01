// "Sign in with Core" — this worker acts as the OAuth *client* of Core Account.
// The client secret never leaves the server; the browser only ever sees a code.

import { json, fail, readJson, bearer } from '../http.js';
import { hasDb, run, first } from '../store.js';

const CORE = {
  token: 'https://core-account.yhy704708.workers.dev/oauth/token',
  userinfo: 'https://core-account.yhy704708.workers.dev/oauth/userinfo'
};

function config(env) {
  const clientId = env.CORE_CLIENT_ID || '';
  const clientSecret = env.CORE_CLIENT_SECRET || '';
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret };
}

// POST /v1/auth/exchange  { code, redirect_uri }
export async function exchange(request, env) {
  const cfg = config(env);
  if (!cfg) return fail('not_configured', 'CORE_CLIENT_ID or CORE_CLIENT_SECRET is missing.', 503);

  const body = await readJson(request);
  if (!body) return fail('bad_json', 'Body must be JSON.');
  const code = typeof body.code === 'string' ? body.code.trim() : '';
  const redirectUri = typeof body.redirect_uri === 'string' ? body.redirect_uri.trim() : '';
  if (!code) return fail('bad_code', 'code is required.');
  if (!redirectUri) return fail('bad_redirect', 'redirect_uri is required.');

  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    redirect_uri: redirectUri,
    code
  });

  let tokenRes;
  try {
    tokenRes = await fetch(CORE.token, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: form
    });
  } catch {
    return fail('core_unreachable', 'Could not reach Core Account.', 502);
  }

  const raw = await tokenRes.text();
  let tokens = null;
  try { tokens = JSON.parse(raw); } catch { tokens = null; }

  if (!tokenRes.ok || !tokens || !tokens.access_token) {
    return json({
      ok: false,
      error: 'token_rejected',
      message: 'Core Account rejected the code.',
      status: tokenRes.status,
      detail: tokens || raw.slice(0, 300)
    }, 400);
  }

  const user = await fetchUser(env, tokens.access_token);
  if (user) await saveUser(env, user);
  return json({
    ok: true,
    access_token: tokens.access_token,
    token_type: tokens.token_type || 'Bearer',
    expires_in: tokens.expires_in ?? null,
    user
  });
}

// GET /v1/auth/me — proxies Core Account's userinfo with the caller's token.
export async function me(request, env) {
  const token = bearer(request);
  if (!token) return fail('unauthorized', 'Missing bearer token.', 401);
  const user = await fetchUser(env, token);
  if (!user) return fail('userinfo_failed', 'Core Account did not return a user.', 502);
  return json({ ok: true, user });
}

async function fetchUser(env, accessToken) {
  try {
    const res = await fetch(CORE.userinfo, {
      headers: { authorization: 'Bearer ' + accessToken, accept: 'application/json' }
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data && data.user ? data.user : data;
  } catch {
    return null;
  }
}

// Stores the signed-in user so a returning session does not depend on Core
// Account being reachable for basic display data.
async function saveUser(env, user) {
  const sub = user.sub || user.id;
  if (!sub || !hasDb(env)) return;
  const now = Date.now();
  try {
    await run(env,
      `INSERT INTO users (sub, username, name, picture, first_seen, last_seen)
       VALUES (?,?,?,?,?,?)
       ON CONFLICT(sub) DO UPDATE SET
         username = excluded.username,
         name = excluded.name,
         picture = excluded.picture,
         last_seen = excluded.last_seen`,
      [sub, user.username || null, user.name || null, user.picture || null, now, now]);
  } catch {
    // A missing table must never break sign-in.
  }
}

// GET /v1/users/:sub — display data for a user this app has already seen.
export async function getUser(env, sub) {
  if (!hasDb(env)) return null;
  const row = await first(env, 'SELECT sub, username, name, picture FROM users WHERE sub = ?', [sub]);
  return row || null;
}
