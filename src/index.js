// Dev Core API — Cloudflare Worker entrypoint.
// Routes are intentionally thin; each one lives in src/routes.

import { json, fail, withCors, readJson, bearer } from './http.js';
import { listApps, createApp, getApp, deleteApp, rotateSecret } from './routes/apps.js';
import { authorize, token, userinfo } from './routes/oauth.js';
import { exchange, me as coreMe, getUser } from './routes/auth.js';
import { hasDb } from './store.js';

const VERSION = '0.1.0';

// Until Core Account issues real sessions, a shared admin token gates the
// developer endpoints. Replace this with Core Account session validation.
function requireAdmin(request, env) {
  const expected = env.DEV_API_TOKEN || '';
  if (!expected) return { ok: false, res: fail('not_configured', 'DEV_API_TOKEN is not set.', 503) };
  if (bearer(request) !== expected) return { ok: false, res: fail('unauthorized', 'Bad token.', 401) };
  return { ok: true, ownerId: 'admin' };
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return withCors(new Response(null, { status: 204 }), request, env);
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const res = await route(request, env, path, url);
    return withCors(res, request, env);
  }
};

async function route(request, env, path, url) {
  const method = request.method;

  if (path === '/' || path === '/health') {
    return json({
      ok: true,
      service: 'dev-core-api',
      version: VERSION,
      db: hasDb(env) ? 'd1' : 'memory',
      issuer: new URL(request.url).origin
    });
  }

  // --- sign in with Core (this worker is Core Account's OAuth client) --------
  if (path === '/v1/auth/exchange' && method === 'POST') {
    return exchange(request, env);
  }

  if (path === '/v1/auth/me' && method === 'GET') {
    return coreMe(request, env);
  }

  const userMatch = path.match(/^\/v1\/users\/([A-Za-z0-9_-]{4,64})$/);
  if (userMatch && method === 'GET') {
    const row = await getUser(env, userMatch[1]);
    return row ? json({ ok: true, user: row }) : fail('not_found', 'Unknown user.', 404);
  }

  // --- developer apps -------------------------------------------------------
  if (path === '/v1/apps' && method === 'GET') {
    const gate = requireAdmin(request, env);
    if (!gate.ok) return gate.res;
    return json({ ok: true, apps: await listApps(env, gate.ownerId) });
  }

  if (path === '/v1/apps' && method === 'POST') {
    const gate = requireAdmin(request, env);
    if (!gate.ok) return gate.res;
    return createApp(request, env, gate.ownerId);
  }

  const appMatch = path.match(/^\/v1\/apps\/([a-zA-Z0-9-]{8,64})$/);
  if (appMatch) {
    const gate = requireAdmin(request, env);
    if (!gate.ok) return gate.res;
    const id = appMatch[1];

    if (method === 'GET') {
      const app = await getApp(env, gate.ownerId, id);
      return app ? json({ ok: true, app }) : fail('not_found', 'No such app.', 404);
    }
    if (method === 'DELETE') {
      const done = await deleteApp(env, gate.ownerId, id);
      return done ? json({ ok: true }) : fail('not_found', 'No such app.', 404);
    }
    return fail('method_not_allowed', 'Use GET or DELETE.', 405);
  }

  const rotateMatch = path.match(/^\/v1\/apps\/([a-zA-Z0-9-]{8,64})\/rotate$/);
  if (rotateMatch && method === 'POST') {
    const gate = requireAdmin(request, env);
    if (!gate.ok) return gate.res;
    const out = await rotateSecret(env, gate.ownerId, rotateMatch[1]);
    return out
      ? json({ ok: true, app: out.app, client_secret: out.client_secret })
      : fail('not_found', 'No such app.', 404);
  }

  // --- oauth ---------------------------------------------------------------
  if (path === '/v1/oauth/authorize' && method === 'GET') return authorize(request, env);
  if (path === '/v1/oauth/token' && method === 'POST') return token(request, env);
  if (path === '/v1/oauth/userinfo' && method === 'GET') return userinfo(request, env);

  if (path === '/.well-known/openid-configuration') {
    const base = new URL(request.url).origin;
    return json({
      issuer: base,
      authorization_endpoint: `${base}/v1/oauth/authorize`,
      token_endpoint: `${base}/v1/oauth/token`,
      userinfo_endpoint: `${base}/v1/oauth/userinfo`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code'],
      code_challenge_methods_supported: ['S256'],
      scopes_supported: ['openid', 'profile']
    });
  }

  // --- embed SDK -----------------------------------------------------------
  if (path === '/sdk/core.js' && method === 'GET') {
    return new Response(SDK, {
      headers: { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'public, max-age=300' }
    });
  }

  return fail('not_found', `No route for ${method} ${path}`, 404);
}

// Minimal browser SDK: opens the authorize popup and returns the code.
const SDK = `(function(){
  var Core = {
    init: function(o){ this.opts = o || {}; return this; },
    login: function(extra){
      var o = this.opts || {};
      if(!o.clientId || !o.redirectUri) throw new Error('clientId and redirectUri are required');
      var p = new URLSearchParams({
        client_id: o.clientId, redirect_uri: o.redirectUri,
        response_type: 'code', scope: o.scope || 'openid profile',
        state: (extra && extra.state) || Math.random().toString(36).slice(2),
        code_challenge: (o.codeChallenge || ''), code_challenge_method: 'S256'
      });
      var base = o.apiBase || '';
      window.location.href = base + '/v1/oauth/authorize?' + p.toString();
    }
  };
  window.CoreAuth = Core;
})();`;
