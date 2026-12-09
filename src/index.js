// Core Stream — backend Worker.
//
// One router, no framework. Auth travels as a Bearer token because the frontend
// lives on another origin. The cron keeps every video's direct url fresh.

import { preflight, fail, ok, html, redirect } from './lib/http.js';
import * as auth from './routes/auth.js';
import * as google from './routes/google.js';
import * as apps from './routes/apps.js';
import * as console_ from './routes/console.js';
import * as items from './routes/items.js';
import * as usage from './routes/usage.js';
import * as upload from './routes/upload.js';
import { PLANS } from './lib/plans.js';
import * as media from './routes/media.js';
import { directFor } from './routes/media.js';
import { now } from './lib/store.js';

const ROUTES = [
  ['GET', /^\/v1\/plans$/, async (env, req) => ok(env, req, { plans: Object.values(PLANS) })],
  ['GET', /^\/health$/, async (env, req) => ok(env, req, { service: 'core-stream', build: 'v-audio-1', time: now() })],

  ['GET', /^\/v1\/auth\/login$/, auth.login],
  ['GET', /^\/v1\/auth\/callback$/, auth.callback],
  ['GET', /^\/auth\/callback$/, auth.callback],
  ['POST', /^\/v1\/auth\/role$/, auth.setRole],
  ['POST', /^\/v1\/auth\/scope$/, auth.setScope],
  ['POST', /^\/v1\/auth\/logout$/, auth.logout],
  ['POST', /^\/v1\/auth\/session$/, auth.session],
  ['GET', /^\/v1\/auth\/me$/, auth.me],

  ['POST', /^\/v1\/google\/ticket$/, google.issueTicket],
  ['GET', /^\/v1\/google\/connect$/, google.connect],
  ['GET', /^\/v1\/google\/callback$/, google.callback],
  ['GET', /^\/v1\/google\/status$/, google.status],
  ['DELETE', /^\/v1\/google$/, google.disconnect],

  // مصادقة كور: المشاريع والعملاء والصلاحيات والمستخدمين التجريبيين
  ['GET', /^\/v1\/console\/summary$/, console_.summary],
  ['GET', /^\/v1\/console\/library$/, console_.library],
  ['GET', /^\/v1\/console\/projects$/, console_.projects],
  ['POST', /^\/v1\/console\/projects$/, console_.create],
  ['GET', /^\/v1\/console\/projects\/([^/]+)$/, (env, req, m) => console_.project(env, req, m[1])],
  ['PATCH', /^\/v1\/console\/projects\/([^/]+)$/, (env, req, m) => console_.patch(env, req, m[1])],
  ['DELETE', /^\/v1\/console\/projects\/([^/]+)$/, (env, req, m) => console_.remove(env, req, m[1])],
  ['POST', /^\/v1\/console\/projects\/([^/]+)\/clients$/, (env, req, m) => console_.createClient(env, req, m[1])],
  ['POST', /^\/v1\/console\/projects\/([^/]+)\/clients\/([^/]+)\/rotate$/, (env, req, m) => console_.rotateClient(env, req, m[1], m[2])],
  ['DELETE', /^\/v1\/console\/projects\/([^/]+)\/clients\/([^/]+)$/, (env, req, m) => console_.deleteClient(env, req, m[1], m[2])],
  ['POST', /^\/v1\/console\/projects\/([^/]+)\/testers$/, (env, req, m) => console_.addTester(env, req, m[1])],
  ['DELETE', /^\/v1\/console\/projects\/([^/]+)\/testers\/(.+)$/, (env, req, m) => console_.removeTester(env, req, m[1], m[2])],

  ['GET', /^\/v1\/apps$/, apps.list],
  ['POST', /^\/v1\/apps$/, apps.create],
  ['GET', /^\/v1\/apps\/([^/]+)$/, (env, req, m) => apps.get(env, req, m[1])],
  ['PATCH', /^\/v1\/apps\/([^/]+)$/, (env, req, m) => apps.patch(env, req, m[1])],
  ['DELETE', /^\/v1\/apps\/([^/]+)$/, (env, req, m) => apps.remove(env, req, m[1])],

  // مفاتيح المشروع: كل مشروع بيمسك مفاتيحه، والمفتاح عمره ما بيبقى المشروع
  ['POST', /^\/v1\/apps\/([^/]+)\/keys$/, (env, req, m) => apps.createKey(env, req, m[1])],
  ['POST', /^\/v1\/apps\/([^/]+)\/keys\/([^/]+)\/rotate$/, (env, req, m) => apps.rotateKey(env, req, m[1], m[2])],
  ['DELETE', /^\/v1\/apps\/([^/]+)\/keys\/([^/]+)$/, (env, req, m) => apps.deleteKey(env, req, m[1], m[2])],
  ['POST', /^\/v1\/apps\/([^/]+)\/rotate$/, (env, req, m) => apps.rotate(env, req, m[1])],
  ['GET', /^\/v1\/apps\/([^/]+)\/key$/, (env, req, m) => apps.reveal(env, req, m[1])],

  ['GET', /^\/v1\/items$/, items.list],
  ['GET', /^\/v1\/storage$/, items.storage],
  ['GET', /^\/v1\/usage$/, usage.current],
  ['GET', /^\/v1\/items\/([^/]+)$/, (env, req, m) => items.get(env, req, m[1])],
  ['DELETE', /^\/v1\/items\/([^/]+)$/, (env, req, m) => items.remove(env, req, m[1])],

  ['POST', /^\/v1\/upload$/, upload.uploadSession],
  ['POST', /^\/v1\/api\/upload$/, upload.uploadApiKey],

  ['GET', /^\/v1\/players$/, async (env, req) => ok(env, req, { players: (await import('./lib/players.js')).playerList() })],
  ['GET', /^\/v1\/resolver\/test$/, media.resolverTest],

  ['GET', /^\/v1\/links\/([^/]+)$/, (env, req, m) => media.info(env, req, m[1])],
  ['GET', /^\/v1\/media\/([^/]+)$/, (env, req, m) => media.mediaInfo(env, req, m[1])],

  // Old sign in links pointed here. Keep them working: send the browser to the
  // page, hash and all, so an in flight session is never lost.
  ['GET', /^\/(?:auth|google)\/done$/, async (env) => redirect(frontRoot(env) + '/')],

  ['GET', /^\/l\/([^/]+)$/, (env, req, m) => media.go(env, req, m[1])],
  ['GET', /^\/x\/([^/.]+)(?:\.mp4)?$/, (env, req, m) => media.stream(env, req, m[1])],
  ['GET', /^\/a\/([^/.]+)(?:\.m4a)?$/, (env, req, m) => media.streamAudio(env, req, m[1])],
  ['HEAD', /^\/x\/([^/.]+)(?:\.mp4)?$/, (env, req, m) => media.stream(env, req, m[1])],
  ['GET', /^\/v\/([^/]+)$/, (env, req, m) => media.view(env, req, m[1])],
  ['GET', /^\/r\/([^/.]+)(?:\.[a-z0-9]{2,5})?$/, (env, req, m) => media.raw(env, req, m[1])],
  ['POST', /^\/r\/([^/]+)$/, (env, req, m) => media.saveRaw(env, req, m[1])],
  ['GET', /^\/h\/([^/]+)$/, (env, req, m) => media.htmlRender(env, req, m[1])],
  ['GET', /^\/d\/([^/]+)$/, (env, req, m) => media.download(env, req, m[1])],
  ['GET', /^\/p\/([^/]+)$/, (env, req, m) => media.player(env, req, m[1], false)],
  ['GET', /^\/e\/([^/]+)$/, (env, req, m) => media.player(env, req, m[1], true)],
];

function frontRoot(env) {
  return String(env.FRONTEND_URL || env.PUBLIC_BASE || '').replace(/\/+$/, '');
}

const LANDING = `<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Core Stream</title>
<style>
  :root { color-scheme: dark; }
  body { margin:0; min-height:100dvh; display:grid; place-items:center; background:#0b0b0f; color:#e8e8ef;
         font-family: system-ui, -apple-system, "Segoe UI", Tahoma, sans-serif; text-align:center; }
  .card { padding:32px; max-width:520px; }
  h1 { font-size:26px; margin:0 0 10px; }
  p { color:#9a9aab; line-height:1.8; margin:0 0 8px; font-size:14px; }
  code { background:#16161d; border:1px solid #23232e; border-radius:8px; padding:2px 7px; font-size:13px; }
</style></head>
<body><div class="card">
<h1>Core Stream</h1>
<p>خدمة الخلفية شغالة. الواجهة على Cloudflare Pages وبتتكلم مع <code>/v1</code>.</p>
<p>الفحص: <code>/health</code></p>
</div></body></html>`;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (request.method === 'OPTIONS') return preflight(env, request);

    if (path === '/' && request.method === 'GET') return html(LANDING);

    for (const [method, pattern, handler] of ROUTES) {
      if (method !== request.method) continue;
      const match = path.match(pattern);
      if (!match) continue;
      try {
        return await handler(env, request, match);
      } catch (error) {
        console.error('route_error', path, error?.message || error);
        return fail(env, request, 500, 'internal_error', 'Something went wrong on our side.');
      }
    }

    return fail(env, request, 404, 'not_found', 'No such route.');
  },

  // Every 5 hours: pull a fresh direct url for each video, so the stable link
  // never hands out an expired one.
  async scheduled(event, env, ctx) {
    // يوتيوب بقى تضمين بس، فمفيش روابط مباشرة تتجدد. الكرون ساكت.
    ctx.waitUntil(Promise.resolve({ retired: true }));
  },
};

async function refreshVideos(env) {
  // Only the videos that actually need work: no cached url, or one that is
  // about to expire. Keeps the sweep gentle on YouTube.
  const { results } = await env.d1
    .prepare(
      `SELECT i.* FROM items i
       LEFT JOIN media_cache m ON m.item_id = i.id
       WHERE i.kind = 'video' AND i.source = 'youtube'
         AND i.deleted_at IS NULL AND i.status = 'ready'
         AND (m.direct_url IS NULL OR m.expires_at < ?)
       ORDER BY i.updated_at ASC LIMIT 10`,
    )
    .bind(now() + 900)
    .all();

  const rows = results || [];
  let refreshed = 0;
  let failed = 0;

  for (const item of rows) {
    try {
      const fresh = await directFor(env, item);
      if (fresh.error) failed++;
      else refreshed++;
    } catch (error) {
      failed++;
      console.error('refresh_failed', item.id, error?.message || error);
    }
    // Stay gentle with YouTube: a small gap between videos.
    await new Promise((r) => setTimeout(r, 400));
  }

  console.log('refresh_done', { total: rows.length, refreshed, failed });
  return { total: rows.length, refreshed, failed };
}
