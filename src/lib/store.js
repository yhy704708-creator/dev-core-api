// Core Stream — ids, tokens, hashing, time.

const enc = new TextEncoder();

export function now() {
  return Math.floor(Date.now() / 1000);
}

export function id(prefix = '') {
  const raw = crypto.randomUUID().replace(/-/g, '');
  return prefix ? prefix + '_' + raw : raw;
}

export function token(bytes = 24) {
  const buf = crypto.getRandomValues(new Uint8Array(bytes));
  return b64url(buf);
}

export function b64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64url(text) {
  const bin = atob(String(text).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function sha256(text) {
  const bits = await crypto.subtle.digest('SHA-256', enc.encode(String(text)));
  return [...new Uint8Array(bits)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// KV helpers, kept thin so the routes read like the data they move.
export async function kvGet(env, key) {
  try {
    return await env.kv.get(key, 'json');
  } catch {
    return null;
  }
}

export async function kvPut(env, key, value, ttl) {
  const opts = ttl ? { expirationTtl: ttl } : undefined;
  await env.kv.put(key, JSON.stringify(value), opts);
}

export async function kvDelete(env, key) {
  try {
    await env.kv.delete(key);
  } catch {
    /* ignore */
  }
}

export function jsonParse(text, fallback = null) {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}
