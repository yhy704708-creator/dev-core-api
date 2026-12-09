// Core Stream — responses and CORS.
//
// No cookies: the frontend is served from a different origin, so auth travels as
// a Bearer token. That sidesteps third-party cookie blocking entirely.

const BASE = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
};

export function allowedOrigins(env) {
  return String(env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

export function cors(env, request) {
  const origin = (request.headers.get('Origin') || '').replace(/\/+$/, '');
  const asked = String(request.headers.get('Access-Control-Request-Headers') || '').toLowerCase();
  // A key call (X-Api-Key) is allowed from any page: the key is the credential,
  // so the browser can talk to the API directly with no proxy and no allow list.
  const keyCall = Boolean(request.headers.get('X-Api-Key')) || asked.includes('x-api-key');
  const headers = {
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Api-Key',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
  if (keyCall) {
    headers['Access-Control-Allow-Origin'] = origin || '*';
  } else if (origin && allowedOrigins(env).includes(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return headers;
}

export function json(env, request, data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...BASE, ...cors(env, request) },
  });
}

export function ok(env, request, data = {}, status = 200) {
  return json(env, request, { ok: true, ...data }, status);
}

export function fail(env, request, status, code, message) {
  return json(env, request, { ok: false, error: { code, message } }, status);
}

export function preflight(env, request) {
  return new Response(null, { status: 204, headers: cors(env, request) });
}

export function redirect(location, status = 302) {
  return new Response(null, { status, headers: { Location: location, 'Cache-Control': 'no-store' } });
}

export function html(body, status = 200) {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

export async function body(request) {
  try {
    const data = await request.json();
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

export function str(value, max = 200) {
  if (value === null || value === undefined) return '';
  return String(value).trim().slice(0, max);
}
