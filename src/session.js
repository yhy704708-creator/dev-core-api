// Sessions: a random opaque token in KV, never a user id in the URL.

import { put, get, del } from './kv.js';
import { run } from './db.js';

const TTL = 60 * 60 * 24 * 7; // 7 days

function token() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return 'dcs_' + [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function createSession(env, user) {
  const id = token();
  await put(env, 'session:' + id, { ...user, created_at: Date.now() }, TTL);
  return id;
}

export async function readSession(env, id) {
  if (!id) return null;
  return await get(env, 'session:' + id);
}

export async function destroySession(env, id) {
  if (id) await del(env, 'session:' + id);
}

// Remember the user in D1 so the app can greet them without Core being up.
export async function rememberUser(env, user) {
  try {
    const now = Date.now();
    await run(env,
      `INSERT INTO users (sub, username, name, picture, first_seen, last_seen)
       VALUES (?,?,?,?,?,?)
       ON CONFLICT(sub) DO UPDATE SET
         username = excluded.username,
         name = excluded.name,
         picture = excluded.picture,
         last_seen = excluded.last_seen`,
      [user.sub, user.username, user.name, user.picture, now, now]);
  } catch {
    // Never let bookkeeping break sign-in.
  }
}
