// Core Stream — Google consent, status, disconnect.

import { ok, fail, redirect, str } from '../lib/http.js';
import * as g from '../lib/google.js';
import { userFromRequest, publicUser } from '../lib/auth.js';
import { seal, open } from '../lib/crypto.js';
import { now } from '../lib/store.js';

// Consent is a full page navigation, so the browser cannot send the Bearer
// header. The page asks for a short lived ticket first and puts that in the url.
export async function issueTicket(env, request) {
  const user = await userFromRequest(env, request);
  if (!user) return fail(env, request, 401, 'unauthorized', 'Sign in first.');
  const ticket = await seal(env, JSON.stringify({ u: user.id, e: now() + 300 }));
  return ok(env, request, { ticket, expiresIn: 300 });
}

async function userFromTicket(env, ticket) {
  if (!ticket) return null;
  let payload;
  try {
    payload = JSON.parse(await open(env, ticket));
  } catch {
    return null;
  }
  if (!payload?.u || Number(payload.e || 0) < now()) return null;
  return await env.d1.prepare('SELECT * FROM users WHERE id = ?').bind(payload.u).first();
}

// GET /v1/google/connect?t=<ticket>  -> 302 to Google consent
export async function connect(env, request) {
  const url = new URL(request.url);
  const user =
    (await userFromRequest(env, request)) || (await userFromTicket(env, str(url.searchParams.get('t'), 400)));
  if (!user) return fail(env, request, 401, 'unauthorized', 'Sign in first.');
  if (!g.configured(env)) {
    return fail(env, request, 500, 'google_not_configured', 'Google OAuth is not configured on this Worker.');
  }
  const asked = url.searchParams.get('step');
  const kind = asked === 'youtube' ? 'yt' : asked === 'drive' ? 'core' : user.scope_mode === 'videos' ? 'yt' : 'core';
  const state = await g.openState(env, user.id, kind);
  return redirect(g.consentUrl(env, state, user.google_email || user.email, kind));
}

// GET /v1/google/callback?code=&state=
export async function callback(env, request) {
  const url = new URL(request.url);
  const code = str(url.searchParams.get('code'), 600);
  const state = str(url.searchParams.get('state'), 200);
  const pending = await g.takeState(env, state);
  if (!pending?.userId) return fail(env, request, 400, 'bad_state', 'That consent link expired. Try again.');
  if (!code) return fail(env, request, 400, 'missing_code', 'Google did not return a code.');

  const tokens = await g.exchangeCode(env, code);
  if (tokens.error) {
    return fail(env, request, 401, tokens.error, tokens.detail || 'Google rejected the consent.');
  }

  const kind = pending.kind === 'yt' ? 'yt' : 'core';
  const who = await g.profile(tokens.access_token);
  const accessEnc = await seal(env, tokens.access_token);
  const refreshEnc = tokens.refresh_token ? await seal(env, tokens.refresh_token) : null;
  const expiresAt = now() + Number(tokens.expires_in || 3600) - 60;

  const existing = await env.d1
    .prepare('SELECT * FROM users WHERE id = ?')
    .bind(pending.userId)
    .first();
  const granted = String(tokens.scope || g.scopes(env, kind).join(' ')).split(/\s+/).filter(Boolean);
  const merged = [...new Set([...(existing?.google_scopes || '').split(/\s+/).filter(Boolean), ...granted])];

  const cols =
    kind === 'yt'
      ? 'google_yt_access_enc = ?, google_yt_refresh_enc = COALESCE(?, google_yt_refresh_enc), google_yt_expires_at = ?'
      : 'google_access_enc = ?, google_refresh_enc = COALESCE(?, google_refresh_enc), google_expires_at = ?';

  await env.d1
    .prepare(
      `UPDATE users SET google_email = COALESCE(?, google_email), google_scopes = ?,
        ${cols}, updated_at = ? WHERE id = ?`,
    )
    .bind(who?.email || null, merged.join(' '), accessEnc, refreshEnc, expiresAt, now(), pending.userId)
    .run();

  const front = str(env.FRONTEND_URL || '', 300) || env.PUBLIC_BASE;
  return redirect(`${front}/google/done?status=ok&step=${kind}`);
}

// GET /v1/google/status
export async function status(env, request) {
  const user = await userFromRequest(env, request);
  if (!user) return fail(env, request, 401, 'unauthorized', 'Sign in first.');
  const me = publicUser(user);
  const needsDrive = me.scopeMode !== 'videos';
  return ok(env, request, {
    configured: g.configured(env),
    connected: needsDrive ? me.googleConnected : me.googleYoutubeConnected,
    missing: needsDrive ? me.googleMissing : me.googleMissing.filter((m) => m === 'youtube'),
    scopeMode: me.scopeMode,
    email: me.googleEmail,
    scopes: me.googleScopes,
    required: g.scopes(env),
  });
}

// DELETE /v1/google  -> forget the tokens, keep the account
export async function disconnect(env, request) {
  const user = await userFromRequest(env, request);
  if (!user) return fail(env, request, 401, 'unauthorized', 'Sign in first.');

  const refreshToken = await open(env, user.google_refresh_enc);
  if (refreshToken) {
    try {
      await fetch('https://oauth2.googleapis.com/revoke?token=' + encodeURIComponent(refreshToken), {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      });
    } catch {
      /* revoking is best effort */
    }
  }

  await env.d1
    .prepare(
      'UPDATE users SET google_access_enc = NULL, google_refresh_enc = NULL, google_expires_at = NULL, google_email = NULL, google_scopes = NULL, updated_at = ? WHERE id = ?',
    )
    .bind(now(), user.id)
    .run();

  return ok(env, request, { connected: false });
}
