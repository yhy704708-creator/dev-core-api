// OAuth 2.0 authorization code flow with PKCE (S256), the "Sign in with Core"
// surface that other sites will use. Core Account is the identity provider;
// this worker only brokers the handshake.

import { json, fail, readJson, isHttpsUrl } from '../http.js';
import { authCode, sha256Hex } from '../ids.js';
import { first, run, hasDb, memoryStore } from '../store.js';

const CODE_TTL_MS = 5 * 60 * 1000;

function findApp(env, clientId) {
  if (!hasDb(env)) return Promise.resolve(memoryStore.apps.find((a) => a.client_id === clientId) || null);
  return first(env, 'SELECT * FROM apps WHERE client_id = ?', [clientId]);
}

function redirectsOf(app) {
  try { return JSON.parse(app.redirect_uris || '[]'); } catch { return []; }
}

// GET /v1/oauth/authorize — validates the request and hands off to Core Account,
// which owns the actual sign-in UI and the consent screen.
export async function authorize(request, env) {
  const url = new URL(request.url);
  const clientId = url.searchParams.get('client_id') || '';
  const redirectUri = url.searchParams.get('redirect_uri') || '';
  const state = url.searchParams.get('state') || '';
  const challenge = url.searchParams.get('code_challenge') || '';
  const method = url.searchParams.get('code_challenge_method') || 'S256';
  const scope = url.searchParams.get('scope') || 'openid profile';

  const app = await findApp(env, clientId);
  if (!app) return fail('unknown_client', 'Unknown client_id.', 400);
  if (!redirectsOf(app).includes(redirectUri)) {
    return fail('bad_redirect_uri', 'redirect_uri is not registered for this app.', 400);
  }
  if (!isHttpsUrl(redirectUri)) return fail('bad_redirect_uri', 'redirect_uri must be https.', 400);
  if (method !== 'S256') return fail('bad_pkce', 'Only S256 is supported.', 400);
  if (!challenge || challenge.length < 43) return fail('bad_pkce', 'Missing code_challenge.', 400);

  const target = new URL(env.CORE_ACCOUNT_AUTHORIZE || 'https://account.core.kz.ci/#/authorize');
  target.searchParams.set('client_id', clientId);
  target.searchParams.set('app', app.name);
  target.searchParams.set('redirect_uri', redirectUri);
  target.searchParams.set('scope', scope);
  target.searchParams.set('state', state);
  target.searchParams.set('code_challenge', challenge);
  target.searchParams.set('code_challenge_method', 'S256');

  return Response.redirect(target.toString(), 302);
}

// POST /v1/oauth/token — exchanges an authorization code for an access token.
export async function token(request, env) {
  const body = await readJson(request);
  if (!body) return fail('bad_json', 'Body must be JSON.');

  const { grant_type, code, client_id, client_secret, code_verifier, redirect_uri } = body;
  if (grant_type !== 'authorization_code') return fail('unsupported_grant', 'Only authorization_code.', 400);
  if (!code || !client_id || !client_secret || !code_verifier) {
    return fail('invalid_request', 'code, client_id, client_secret and code_verifier are required.', 400);
  }

  const app = await findApp(env, client_id);
  if (!app) return fail('invalid_client', 'Unknown client.', 401);

  const secretHash = await sha256Hex(String(client_secret));
  if (secretHash !== app.client_secret_hash) return fail('invalid_client', 'Bad client secret.', 401);

  const record = hasDb(env)
    ? await first(env, 'SELECT * FROM auth_codes WHERE code = ?', [code])
    : memoryStore.codes.find((c) => c.code === code) || null;

  if (!record) return fail('invalid_grant', 'Unknown code.', 400);
  if (record.used_at) return fail('invalid_grant', 'Code already used.', 400);
  if (Date.now() > record.expires_at) return fail('invalid_grant', 'Code expired.', 400);
  if (record.app_id !== app.id) return fail('invalid_grant', 'Code was issued to another app.', 400);
  if (redirect_uri && record.redirect_uri !== redirect_uri) return fail('invalid_grant', 'redirect_uri mismatch.', 400);

  const verifierHash = await sha256Hex(String(code_verifier));
  if (record.code_challenge && verifierHash !== record.code_challenge) {
    return fail('invalid_grant', 'PKCE verification failed.', 400);
  }

  if (hasDb(env)) {
    await run(env, 'UPDATE auth_codes SET used_at = ? WHERE code = ?', [Date.now(), code]);
  } else {
    record.used_at = Date.now();
  }

  // Access token stays opaque here; Core Account issues and validates it.
  return json({
    ok: true,
    access_token: authCode(),
    token_type: 'Bearer',
    expires_in: 3600,
    scope: record.scopes
  });
}

// GET /v1/oauth/userinfo — returns the signed-in Core user for a bearer token.
export async function userinfo(request, env) {
  const auth = request.headers.get('authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token) return fail('unauthorized', 'Missing bearer token.', 401);

  const endpoint = env.CORE_ACCOUNT_USERINFO || 'https://account.core.kz.ci/api/v1/me';
  const res = await fetch(endpoint, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) return fail('unauthorized', 'Token rejected by Core Account.', 401);

  const user = await res.json();
  return json({ ok: true, user });
}

// Helper used by Core Account once the user approves the consent screen.
export async function issueCode(env, { appId, userId, redirectUri, scopes, challenge }) {
  const code = authCode();
  const row = {
    code,
    app_id: appId,
    user_id: userId,
    redirect_uri: redirectUri,
    scopes,
    code_challenge: challenge,
    expires_at: Date.now() + CODE_TTL_MS,
    used_at: null
  };
  if (!hasDb(env)) {
    memoryStore.codes.push(row);
  } else {
    await run(
      env,
      `INSERT INTO auth_codes (code, app_id, user_id, redirect_uri, scopes, code_challenge, expires_at)
       VALUES (?,?,?,?,?,?,?)`,
      [row.code, row.app_id, row.user_id, row.redirect_uri, row.scopes, row.code_challenge, row.expires_at]
    );
  }
  return code;
}
