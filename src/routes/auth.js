// Sign in with Core. The whole handshake happens here, server side:
//   /auth/start -> Core -> /auth/callback -> session -> back to the site.

import { json, fail, redirect, bearer } from '../http.js';
import { coreConfig, authorizeUrl, redirectUri, exchangeCode, userinfo } from '../core.js';
import { createSession, readSession, destroySession, rememberUser } from '../session.js';
import { getProfile } from './onboarding.js';
import { put, get, del } from '../kv.js';

const STATE_TTL = 600;

function randomState() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// GET /auth/start
/* Only an explicit click may send someone to Core. Every other caller (an old
   cached script firing on page load, a prefetch, a restored tab) is bounced
   straight back to the site, so no visitor is ever pushed into sign-in. */
export async function start(request, env) {
  const cfg = coreConfig(env);
  if (!cfg.ready) return fail('not_configured', 'Core client is not configured.', 503);

  const url = new URL(request.url);
  const intent = url.searchParams.get('intent') === '1';

  if (!intent) {
    const cookie = request.headers.get('cookie') || '';
    const seen = Number((cookie.match(/dc_nointent=(\d+)/) || [])[1] || 0);
    if (seen >= 3) {
      return new Response(
        '<!doctype html><html dir="rtl" lang="ar"><meta charset="utf-8">' +
        '<title>ديف كور</title><body style="font:16px/1.7 system-ui;padding:40px;text-align:center">' +
        '<p>تسجيل الدخول بيبدأ من زر «تسجيل الدخول» في الموقع.</p>' +
        '<p><a href="' + cfg.siteUrl + '/">ارجع للموقع</a></p></body></html>',
        { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } }
      );
    }
    return new Response(null, {
      status: 302,
      headers: {
        location: cfg.siteUrl + '/',
        'set-cookie': 'dc_nointent=' + (seen + 1) + '; Path=/auth/start; Max-Age=30; SameSite=Lax',
        'cache-control': 'no-store'
      }
    });
  }

  const next = url.searchParams.get('next') || '/';
  const silent = url.searchParams.get('prompt') === 'none';
  const state = randomState();
  await put(env, 'state:' + state, { next, silent, at: Date.now() }, STATE_TTL);

  if (silent) {
    // the Core session lives on the account UI, so ask it there to stay quiet
    const quiet = 'https://account.core.kz.ci/#/oauth/authorize?client_id=' +
      encodeURIComponent(cfg.clientId) +
      '&redirect_uri=' + encodeURIComponent(redirectUri(env)) +
      '&state=' + encodeURIComponent(state) + '&prompt=none';
    return redirect(quiet);
  }
  return redirect(authorizeUrl(env, state));
}

// GET /auth/callback?code=&state=
export async function callback(request, env) {
  const cfg = coreConfig(env);
  if (!cfg.ready) return fail('not_configured', 'Core client is not configured.', 503);

  const url = new URL(request.url);
  const code = url.searchParams.get('code') || '';
  const state = url.searchParams.get('state') || '';
  const denied = url.searchParams.get('error');

  const saved0 = state ? await get(env, 'state:' + state) : null;
  const back0 = (saved0 && typeof saved0.next === 'string' && saved0.next.startsWith('/') && !saved0.next.startsWith('//'))
    ? saved0.next : '/';
  if (denied) {
    if (saved0) await del(env, 'state:' + state);
    return redirect(cfg.siteUrl + back0 + '#auth=' + (denied === 'login_required' ? 'login_required' : 'denied'));
  }
  if (!code) return redirect(cfg.siteUrl + '/#auth=no_code');

  const saved = state ? await get(env, 'state:' + state) : null;
  if (state && !saved) return redirect(cfg.siteUrl + '/#auth=bad_state');
  if (saved) await del(env, 'state:' + state);

  const result = await exchangeCode(env, code);
  if (!result.ok) {
    return redirect(cfg.siteUrl + '/#auth=failed&reason=' + encodeURIComponent(result.error));
  }

  const user = await userinfo(result.tokens.access_token);
  if (!user) return redirect(cfg.siteUrl + '/#auth=failed&reason=userinfo');

  const session = await createSession(env, user);
  await rememberUser(env, user);

  const back = (saved && typeof saved.next === 'string' && saved.next.startsWith('/') && !saved.next.startsWith('//'))
    ? saved.next : '/';
  return redirect(cfg.siteUrl + back + '#session=' + encodeURIComponent(session));
}

// GET /v1/me
export async function me(request, env) {
  const id = bearer(request);
  if (!id) return fail('unauthorized', 'Missing session token.', 401);
  const session = await readSession(env, id);
  if (!session) return fail('unauthorized', 'Session expired.', 401);
  const onboarding = await getProfile(env, session.sub).catch(() => ({ completed: false, roles: [], source: null }));
  return json({ ok: true, user: session, onboarding });
}

// POST /v1/auth/logout
export async function logout(request, env) {
  const id = bearer(request);
  await destroySession(env, id);
  return json({ ok: true });
}

// GET /v1/auth/config — what the browser needs to start the flow.
export async function config(request, env) {
  const cfg = coreConfig(env);
  return json({
    ok: true,
    configured: cfg.ready,
    start_url: new URL(request.url).origin + '/auth/start',
    redirect_uri: redirectUri(env)
  });
}

// GET /v1/auth/switch — hand back the Core accounts page, wired to come
// straight back to this app with a fresh code once the user picks an account.
export async function switchAccount(request, env) {
  const cfg = coreConfig(env);
  if (!cfg.ready) return fail('not_configured', 'Core client is not configured.', 503);

  const state = randomState();
  await put(env, 'state:' + state, { next: '/', switch: true, at: Date.now() }, STATE_TTL);

  const authorize = '/oauth/authorize?client_id=' + encodeURIComponent(cfg.clientId) +
    '&redirect_uri=' + encodeURIComponent(redirectUri(env)) +
    '&state=' + encodeURIComponent(state);
  const url = 'https://account.core.kz.ci/#/accounts?next=' + encodeURIComponent(authorize);

  return json({ ok: true, url });
}
