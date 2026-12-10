// KV access. Used for short-lived state and sessions: things that expire.

export function hasKv(env) {
  return Boolean(env && env.KV && typeof env.KV.put === 'function');
}

export async function put(env, key, value, ttlSeconds) {
  if (!hasKv(env)) throw new Error('KV binding missing');
  const opts = ttlSeconds ? { expirationTtl: ttlSeconds } : undefined;
  await env.KV.put(key, JSON.stringify(value), opts);
}

export async function get(env, key) {
  if (!hasKv(env)) return null;
  const raw = await env.KV.get(key);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

export async function del(env, key) {
  if (!hasKv(env)) return;
  await env.KV.delete(key);
}
