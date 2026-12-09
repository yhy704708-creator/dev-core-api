// Core Stream — the user's library.

import { ok, fail } from '../lib/http.js';
import { userFromRequest, appFromRequest, appScopes } from '../lib/auth.js';
import { now } from '../lib/store.js';
import { bump as bumpUsage } from '../lib/usage.js';
import * as g from '../lib/google.js';
import { publicUrl } from './media.js';

function shape(env, item, links) {
  const urls = {};
  for (const l of links || []) urls[l.mode] = publicUrl(env, l.mode, l.token, item);

  // Any token can open the viewer, so a file that only has a download link still
  // gets a working view url for the library and the api.
  const anyToken = (links || [])[0]?.token;
  if (anyToken) {
    if (!urls.view) urls.view = publicUrl(env, 'view', anyToken, item);
    if (!urls.download) urls.download = publicUrl(env, 'download', anyToken, item);
    if (!urls.player && item.kind === 'video') urls.player = publicUrl(env, 'player', anyToken, item);
  }
  return {
    id: item.id,
    // المشروع اللي اترفع بيه الملف. من غيره سطح المكتب مبيعرفش يحط الملف
    // في مجلد مشروعه، وكان بيرمي كل حاجة في «ملفاتي».
    appId: item.app_id || null,
    kind: item.kind,
    category: item.category || item.kind,
    urls,
    source: item.source,
    sourceId: item.source_id,
    title: item.title,
    mime: item.mime,
    size: item.size,
    visibility: item.visibility,
    status: item.status,
    createdAt: item.created_at,
    meta: item.meta ? JSON.parse(item.meta) : null,
    links: links || [],
  };
}

// GET /v1/items?limit=&cursor=
export async function list(env, request) {
  const keyed = await appFromRequest(env, request);
  const app = keyed?.app || null;
  if (app && !appScopes(app).includes('read')) return fail(env, request, 403, 'scope_missing', 'This key cannot read the library.');
  const user = (await userFromRequest(env, request)) || keyed?.user || null;
  if (!user) return fail(env, request, 401, 'unauthorized', 'Sign in first.');
  bumpUsage(env, user.id, app?.id || '', 'queries');

  const url = new URL(request.url);
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit') || 30), 1), 100);
  const cursor = Number(url.searchParams.get('cursor') || 0);
  const category = (url.searchParams.get('category') || '').trim();

  const sql = category
    ? 'SELECT * FROM items WHERE user_id = ? AND deleted_at IS NULL AND category = ? AND created_at < ? ORDER BY created_at DESC LIMIT ?'
    : 'SELECT * FROM items WHERE user_id = ? AND deleted_at IS NULL AND created_at < ? ORDER BY created_at DESC LIMIT ?';
  const binds = category
    ? [user.id, category, cursor || now() + 1, limit]
    : [user.id, cursor || now() + 1, limit];

  const { results } = await env.d1.prepare(sql).bind(...binds).all();

  const rows = results || [];
  const out = [];
  for (const item of rows) {
    const { results: links } = await env.d1
      .prepare('SELECT mode, token FROM links WHERE item_id = ?')
      .bind(item.id)
      .all();
    out.push(shape(env, item, links || []));
  }
  return ok(env, request, {
    items: out,
    nextCursor: rows.length === limit ? rows[rows.length - 1].created_at : null,
  });
}

// GET /v1/items/:id
export async function get(env, request, itemId) {
  const user = await userFromRequest(env, request);
  if (!user) return fail(env, request, 401, 'unauthorized', 'Sign in first.');
  const item = await env.d1
    .prepare('SELECT * FROM items WHERE id = ? AND user_id = ? AND deleted_at IS NULL')
    .bind(itemId, user.id)
    .first();
  if (!item) return fail(env, request, 404, 'not_found', 'No such item.');
  const { results: links } = await env.d1.prepare('SELECT mode, token FROM links WHERE item_id = ?').bind(item.id).all();
  return ok(env, request, { item: shape(env, item, links || []) });
}

// DELETE /v1/items/:id  -> removes our record and the file at the source
export async function remove(env, request, itemId) {
  const keyed = await appFromRequest(env, request);
  const app = keyed?.app || null;
  if (app && !appScopes(app).includes('delete')) return fail(env, request, 403, 'scope_missing', 'This key cannot delete.');
  const user = (await userFromRequest(env, request)) || keyed?.user || null;
  if (!user) return fail(env, request, 401, 'unauthorized', 'Sign in first.');
  bumpUsage(env, user.id, app?.id || '', 'queries');

  const item = await env.d1
    .prepare('SELECT * FROM items WHERE id = ? AND user_id = ? AND deleted_at IS NULL')
    .bind(itemId, user.id)
    .first();
  if (!item) return fail(env, request, 404, 'not_found', 'No such item.');

  let sourceDeleted = false;
  if (item.source_id) {
    const res =
      item.source === 'youtube'
        ? await g.youtubeDelete(env, user, item.source_id)
        : await g.driveDelete(env, user, item.source_id);
    sourceDeleted = Boolean(res?.deleted);
  }

  await env.d1
    .prepare('UPDATE items SET status = ?, deleted_at = ?, updated_at = ? WHERE id = ?')
    .bind('deleted', now(), now(), item.id)
    .run();
  await env.d1.prepare('DELETE FROM media_cache WHERE item_id = ?').bind(item.id).run();

  return ok(env, request, { deleted: true, sourceDeleted });
}

// GET /v1/storage -> what Drive holds, and what our library holds
export async function storage(env, request) {
  const user = await userFromRequest(env, request);
  if (!user) return fail(env, request, 401, 'unauthorized', 'Sign in first.');

  const totals = await env.d1
    .prepare(
      `SELECT category, COUNT(*) AS count, COALESCE(SUM(size), 0) AS bytes
       FROM items WHERE user_id = ? AND deleted_at IS NULL GROUP BY category`,
    )
    .bind(user.id)
    .all();

  let quota = null;
  if (user.google_refresh_enc) {
    try {
      const out = await g.call(env, user, 'https://www.googleapis.com/drive/v3/about?fields=storageQuota', {}, 'core');
      const res = out && out.res && out.res.ok ? await out.res.json() : null;
      if (res && res.storageQuota) {
        quota = {
          limit: Number(res.storageQuota.limit || 0),
          usage: Number(res.storageQuota.usage || 0),
          drive: Number(res.storageQuota.usageInDrive || 0),
        };
      }
    } catch {
      quota = null;
    }
  }

  return ok(env, request, {
    drive: quota,
    library: (totals.results || []).map((r) => ({ category: r.category, count: r.count, bytes: r.bytes })),
  });
}
