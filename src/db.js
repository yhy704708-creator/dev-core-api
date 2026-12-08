// D1 access. Every query goes through here so the rest of the code never
// touches the binding directly.

export function hasDb(env) {
  return Boolean(env && env.DB && typeof env.DB.prepare === 'function');
}

export async function all(env, sql, params = []) {
  if (!hasDb(env)) throw new Error('D1 binding missing');
  const res = await env.DB.prepare(sql).bind(...params).all();
  return (res && res.results) || [];
}

export async function one(env, sql, params = []) {
  const rows = await all(env, sql, params);
  return rows[0] || null;
}

export async function run(env, sql, params = []) {
  if (!hasDb(env)) throw new Error('D1 binding missing');
  return env.DB.prepare(sql).bind(...params).run();
}
