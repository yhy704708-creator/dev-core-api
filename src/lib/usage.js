// Core Stream — monthly usage.
//
// Soft limits: we count and we tell the owner, we never lock the account.
// Counts are kept per user, per month, and per app key so the UI can show
// which token is doing the work.

import { now } from './store.js';
import { limitsOf } from './plans.js';

export const LIMITS = { uploads: 1000, views: 5000, queries: 5000 };
const KINDS = ['uploads', 'views', 'queries'];

export function monthKey(ts = now()) {
  const d = new Date(ts * 1000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

// تكلفة الطلب الواحد بالاستعلامات:
//   أي ملف غير الفيديو (ومعه الصوت) = كل ١٠٠ ميجا استعلام، وبحد أدنى استعلام.
//   الفيديو بيتحسب بالشريحة اللي بتتقدّم للمستخدم، مش بحجمه الكلي.
export function costForSize(size, category) {
  const n = Number(size || 0);
  if (!n || category === 'video') return 1;
  // ١٠٠ ميجا بالميجا العشرية (١٠٠٠٠٠٠٠٠ بايت) عشان ١ جيجا تطلع ١٠ استعلامات بالظبط.
  return Math.max(1, Math.ceil(n / 100000000));
}

// شرائح الفيديو: ١ ميجا عشان يشتغل، ٣، ٨، ١٦، وبعد كده ٢٠ ميجا لكل طلب.
const MB = 1024 * 1024;
export function videoChunkBytes(offset) {
  const o = Number(offset || 0);
  if (o < 1 * MB) return 1 * MB;
  if (o < 4 * MB) return 3 * MB;
  if (o < 12 * MB) return 8 * MB;
  if (o < 28 * MB) return 16 * MB;
  return 20 * MB;
}

export async function bump(env, userId, appId, kind) {
  return bumpN(env, userId, appId, kind, 1);
}

export async function bumpN(env, userId, appId, kind, n = 1) {
  if (!userId || !KINDS.includes(kind)) return;
  const step = Math.max(1, Math.round(Number(n) || 1));
  const month = monthKey();
  const app = appId || '';
  try {
    await env.d1
      .prepare(
        `INSERT INTO usage (user_id, month, app_id, uploads, views, queries, updated_at)
         VALUES (?, ?, ?, 0, 0, 0, ?)
         ON CONFLICT(user_id, month, app_id) DO NOTHING`,
      )
      .bind(userId, month, app, now())
      .run();
    await env.d1
      .prepare(`UPDATE usage SET ${kind} = ${kind} + ?, updated_at = ? WHERE user_id = ? AND month = ? AND app_id = ?`)
      .bind(step, now(), userId, month, app)
      .run();
  } catch {
    /* counting must never break a request */
  }
}

export async function summary(env, userId, user = null) {
  const month = monthKey();
  const rows = await env.d1
    .prepare('SELECT app_id, uploads, views, queries FROM usage WHERE user_id = ? AND month = ?')
    .bind(userId, month)
    .all();

  const totals = { uploads: 0, views: 0, queries: 0 };
  const apps = (rows.results || []).map((r) => {
    totals.uploads += r.uploads;
    totals.views += r.views;
    totals.queries += r.queries;
    return { appId: r.app_id || null, uploads: r.uploads, views: r.views, queries: r.queries };
  });

  const limits = user ? limitsOf(user) : LIMITS;
  return {
    month,
    limits,
    plan: limits.plan,
    totals,
    apps,
    over: KINDS.filter((k) => totals[k] > (limits[k] || 0)),
  };
}
