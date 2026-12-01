// Small HTTP helpers shared by all routes.

export function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...extra }
  });
}

export function fail(code, message, status = 400) {
  return json({ ok: false, error: code, message }, status);
}

export function allowedOrigins(env) {
  return String(env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

// An entry may be an exact origin, a suffix pattern like https://*.pages.dev,
// or * for any origin.
function originMatches(origin, pattern) {
  if (!origin) return false;
  if (pattern === '*') return true;
  if (pattern === origin) return true;
  if (pattern.includes('*')) {
    const [head, tail] = pattern.split('*');
    return origin.startsWith(head) && origin.endsWith(tail);
  }
  return false;
}

export function corsHeaders(request, env) {
  const origin = request.headers.get('origin') || '';
  const list = allowedOrigins(env);
  const matched = list.find((p) => originMatches(origin, p)) || '';
  const allow = !matched ? '' : matched === '*' ? '*' : origin;
  return {
    ...(allow ? { 'access-control-allow-origin': allow } : {}),
    'access-control-allow-methods': 'GET,POST,PATCH,DELETE,OPTIONS',
    'access-control-allow-headers': 'content-type,authorization',
    'access-control-max-age': '86400',
    vary: 'origin'
  };
}

export function withCors(response, request, env) {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(corsHeaders(request, env))) headers.set(k, v);
  return new Response(response.body, { status: response.status, headers });
}

export async function readJson(request) {
  try {
    const body = await request.json();
    return body && typeof body === 'object' ? body : {};
  } catch {
    return null;
  }
}

export function isEmailish(v) {
  return typeof v === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
}

export function isHttpsUrl(v) {
  try {
    const u = new URL(v);
    return u.protocol === 'https:' || u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  } catch {
    return false;
  }
}

export function bearer(request) {
  const auth = request.headers.get('authorization') || '';
  return auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
}
