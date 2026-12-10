// HTTP helpers: one response shape everywhere.

export function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...extra }
  });
}

export function fail(code, message, status = 400) {
  return json({ ok: false, error: code, message }, status);
}

export function redirect(url, status = 302) {
  return new Response(null, { status, headers: { location: url } });
}

export async function readJson(request) {
  const type = request.headers.get('content-type') || '';
  if (!type.includes('application/json')) return {};
  try {
    const body = await request.json();
    return body && typeof body === 'object' ? body : {};
  } catch {
    return null;
  }
}

export function bearer(request) {
  const auth = request.headers.get('authorization') || '';
  return auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
}

/* ---------- CORS ---------- */

function matchOrigin(origin, pattern) {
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
  const patterns = String(env.ALLOWED_ORIGINS || '')
    .split(',').map((s) => s.trim()).filter(Boolean);
  const hit = patterns.find((p) => matchOrigin(origin, p));
  const allow = !hit ? '' : hit === '*' ? '*' : origin;
  const headers = {
    'access-control-allow-methods': 'GET,POST,PATCH,DELETE,OPTIONS',
    'access-control-allow-headers': 'content-type,authorization',
    'access-control-max-age': '86400',
    vary: 'origin'
  };
  if (allow) headers['access-control-allow-origin'] = allow;
  return headers;
}

export function withCors(response, request, env) {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(corsHeaders(request, env))) headers.set(k, v);
  return new Response(response.body, { status: response.status, headers });
}
