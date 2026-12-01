// Short-lived authorization codes.
// KV is the right store for these: they expire in minutes and are read once.
// D1 stays as a fallback so the worker still works with only a database bound.

import { hasDb, first, run, memoryStore } from './store.js';

const TTL_SECONDS = 600;

export function hasKv(env) {
  return Boolean(env && env.KV && typeof env.KV.put === 'function');
}

const key = (code) => `code:${code}`;

export async function putCode(env, row) {
  const value = JSON.stringify(row);
  if (hasKv(env)) {
    await env.KV.put(key(row.code), value, { expirationTtl: TTL_SECONDS });
    return row.code;
  }
  if (hasDb(env)) {
    await run(
      env,
      `INSERT INTO auth_codes (code, app_id, user_id, redirect_uri, scopes, code_challenge, expires_at)
       VALUES (?,?,?,?,?,?,?)`,
      [row.code, row.app_id, row.user_id, row.redirect_uri, row.scopes, row.code_challenge, row.expires_at]
    );
    return row.code;
  }
  memoryStore.codes.push(row);
  return row.code;
}

export async function getCode(env, code) {
  if (hasKv(env)) {
    const raw = await env.KV.get(key(code));
    return raw ? JSON.parse(raw) : null;
  }
  if (hasDb(env)) {
    return await first(env, 'SELECT * FROM auth_codes WHERE code = ?', [code]);
  }
  return memoryStore.codes.find((c) => c.code === code) || null;
}

export async function markCodeUsed(env, code) {
  if (hasKv(env)) {
    const raw = await env.KV.get(key(code));
    if (!raw) return;
    const row = JSON.parse(raw);
    row.used_at = Date.now();
    // Keep it until the original TTL runs out; a used code is still a used code.
    await env.KV.put(key(code), JSON.stringify(row), { expirationTtl: TTL_SECONDS });
    return;
  }
  if (hasDb(env)) {
    await run(env, 'UPDATE auth_codes SET used_at = ? WHERE code = ?', [Date.now(), code]);
    return;
  }
  const row = memoryStore.codes.find((c) => c.code === code);
  if (row) row.used_at = Date.now();
}
