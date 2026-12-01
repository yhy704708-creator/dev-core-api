// Data access. Uses D1 when the binding exists, falls back to memory for local
// development so the worker still runs without a database attached.

const memory = new Map();

function mem() {
  return memory;
}

export function hasDb(env) {
  return Boolean(env && env.DB && typeof env.DB.prepare === 'function');
}

export async function first(env, sql, params = []) {
  if (!hasDb(env)) {
    const rows = mem().get(sql) || [];
    return rows[0] || null;
  }
  const stmt = env.DB.prepare(sql).bind(...params);
  return await stmt.first();
}

export async function all(env, sql, params = []) {
  if (!hasDb(env)) return mem().get(sql) || [];
  const stmt = env.DB.prepare(sql).bind(...params);
  const res = await stmt.all();
  return (res && res.results) || [];
}

export async function run(env, sql, params = []) {
  if (!hasDb(env)) return { ok: true };
  const stmt = env.DB.prepare(sql).bind(...params);
  return await stmt.run();
}

// Tiny in-memory table used only when D1 is absent.
export const memoryStore = {
  apps: [],
  consents: [],
  codes: []
};

export function resetMemory() {
  memoryStore.apps.length = 0;
  memoryStore.consents.length = 0;
  memoryStore.codes.length = 0;
  mem().clear();
}
