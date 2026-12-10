// Dev Core API — worker entrypoint. Thin router; the work lives in routes/.

import { json, fail, withCors, bearer } from './http.js';
import { hasDb } from './db.js';
import { hasKv } from './kv.js';
import { coreConfig } from './core.js';
import { start, callback, me, logout, config as authConfig, switchAccount } from './routes/auth.js';
import * as projects from './routes/projects.js';
import { listApps, createApp, getApp, deleteApp } from './routes/apps.js';
import { save as saveOnboarding, ROLES, SOURCES } from './routes/onboarding.js';

const VERSION = '1.0.0';

function requireAdmin(request, env) {
  const expected = env.DEV_API_TOKEN || '';
  if (!expected) return fail('not_configured', 'DEV_API_TOKEN is not set.', 503);
  if (bearer(request) !== expected) return fail('unauthorized', 'Bad token.', 401);
  return null;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (request.method === 'OPTIONS') {
      return withCors(new Response(null, { status: 204 }), request, env);
    }

    let res;
    try {
      res = await route(request, env, path, url);
    } catch (err) {
      res = fail('server_error', 'Unexpected error.', 500);
    }
    return withCors(res, request, env);
  }
};

async function route(request, env, path, url) {
  const method = request.method;

  if (path === '/' || path === '/health') {
    const core = coreConfig(env);
    return json({
      ok: true,
      service: 'dev-core-api',
      version: VERSION,
      storage: { d1: hasDb(env), kv: hasKv(env) },
      core: { configured: core.ready }
    });
  }

  // --- sign in with Core ----------------------------------------------------
  if (path === '/auth/start' && method === 'GET') return start(request, env);
  if (path === '/auth/callback' && method === 'GET') return callback(request, env);
  if (path === '/v1/auth/config' && method === 'GET') return authConfig(request, env);
  if (path === '/v1/auth/switch' && method === 'GET') return switchAccount(request, env);
  if (path === '/v1/auth/logout' && method === 'POST') return logout(request, env);
  if (path === '/v1/me' && method === 'GET') return me(request, env);

  if (path === '/v1/onboarding' && method === 'POST') return saveOnboarding(request, env);
  // --- core auth projects ---------------------------------------------------
  if (path === '/v1/projects' && method === 'GET') return projects.list(request, env);
  if (path === '/v1/projects' && method === 'POST') return projects.create(request, env);
  const projectMatch = path.match(/^\/v1\/projects\/([A-Za-z0-9-]{8,64})$/);
  if (projectMatch) {
    const id = projectMatch[1];
    if (method === 'GET') return projects.get(request, env, id);
    if (method === 'PATCH') return projects.update(request, env, id);
    if (method === 'DELETE') return projects.remove(request, env, id);
  }

  if (path === '/v1/onboarding/options' && method === 'GET') {
    return json({ ok: true, roles: ROLES, sources: SOURCES });
  }

  // --- developer apps -------------------------------------------------------
  if (path === '/v1/apps' && method === 'GET') {
    const denied = requireAdmin(request, env);
    if (denied) return denied;
    return json({ ok: true, apps: await listApps(env, 'admin') });
  }

  if (path === '/v1/apps' && method === 'POST') {
    const denied = requireAdmin(request, env);
    if (denied) return denied;
    return createApp(request, env, 'admin');
  }

  const appMatch = path.match(/^\/v1\/apps\/([A-Za-z0-9-]{8,64})$/);
  if (appMatch) {
    const denied = requireAdmin(request, env);
    if (denied) return denied;
    const id = appMatch[1];
    if (method === 'GET') {
      const app = await getApp(env, 'admin', id);
      return app ? json({ ok: true, app }) : fail('not_found', 'No such app.', 404);
    }
    if (method === 'DELETE') {
      const done = await deleteApp(env, 'admin', id);
      return done ? json({ ok: true }) : fail('not_found', 'No such app.', 404);
    }
    return fail('method_not_allowed', 'Use GET or DELETE.', 405);
  }

  return fail('not_found', 'No such route.', 404);
}
