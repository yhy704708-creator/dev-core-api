// Core Stream — stable links, direct resolution, proxying, and the player page.
//
// Users never see a googlevideo url. Every playable thing we hand out points at
// our own domain, and this worker resolves the real media behind it, caching the
// resolved url for a few hours so repeat views are instant.

import { fail, html, redirect, json, ok, str } from '../lib/http.js';
import { userFromRequest } from '../lib/auth.js';
import { now, id, token } from '../lib/store.js';
import { bump as bumpUsage, bumpN as bumpUsageN, costForSize, videoChunkBytes } from '../lib/usage.js';
import { resolveMedia, pickFormat } from '../lib/resolver.js';
import { PLAYERS, PLAYER_LIBRARY_JS } from '../lib/players.js';
import {
  imagePage, pdfPage, textPage, zipPage, otherPage,
  readText, saveText, readZipEntries,
} from './viewer.js';
import { probeCobalt } from '../lib/cobalt.js';
import { probePiped } from '../lib/piped.js';
import * as g from '../lib/google.js';

const MODES = ['embed', 'player', 'library', 'direct', 'download', 'view'];

export function modesFor(kind, requested) {
  const asked = Array.isArray(requested) ? requested : [];
  const all = kind === 'video' ? ['embed', 'player', 'library'] : ['view', 'download'];
  if (asked.includes('all') || asked.length === 0) return all;
  const picked = asked.filter((m) => all.includes(m));
  return picked.length ? [...new Set(picked)] : all;
}

export async function createLinks(env, item, modes) {
  const made = [];
  for (const mode of modes) {
    if (!MODES.includes(mode)) continue;
    const tok = token(9);
    await env.d1
      .prepare('INSERT INTO links (id, item_id, user_id, mode, token, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(id('lnk'), item.id, item.user_id, mode, tok, now())
      .run();
    made.push({ mode, token: tok });
  }
  return made;
}

// Fresh direct url for a video item, cached until it is close to expiry.
export async function directFor(env, item, wantHeight) {
  if (item.kind !== 'video' || item.source !== 'youtube' || !item.source_id) {
    return { error: 'not_a_video' };
  }

  const cached = await env.d1.prepare('SELECT * FROM media_cache WHERE item_id = ?').bind(item.id).first();
  const stored = parseFormats(cached?.formats);
  const staleShape = Boolean(cached?.direct_url) && stored.version !== FORMATS_VERSION;
  const fresh_enough = cached?.direct_url && !staleShape && Number(cached.expires_at || 0) > now() + 30;
  if (fresh_enough) {
    const chosen = pickFormat(stored.list, wantHeight);
    return {
      url: chosen?.url || cached.direct_url,
      mime: chosen?.mime || cached.mime,
      quality: chosen?.quality || cached.quality,
      formats: stored.list,
      expiresAt: cached.expires_at,
      cached: true,
    };
  }
  if (!cached?.direct_url && cached?.error && Number(cached.updated_at || 0) > now() - 300) {
    return { error: 'not_playable', detail: cached.error };
  }

  const fresh = await resolveMedia(env, item.source_id);
  if (!fresh.ok) {
    await env.d1
      .prepare(
        `INSERT INTO media_cache (item_id, direct_url, mime, quality, expires_at, updated_at, error)
         VALUES (?, NULL, NULL, NULL, 0, ?, ?)
         ON CONFLICT(item_id) DO UPDATE SET error = excluded.error, updated_at = excluded.updated_at`,
      )
      .bind(item.id, now(), String(fresh.detail || fresh.error).slice(0, 200))
      .run();
    return { error: fresh.error, detail: fresh.detail || null };
  }

  const formats = (fresh.formats || []).map((f) => ({
    url: f.url,
    mime: f.mime,
    height: f.height || null,
    quality: f.quality || (f.height ? f.height + 'p' : null),
    audio: Boolean(f.audio),
    video: Boolean(f.video),
    size: f.size || null,
    expiresAt: f.expiresAt || fresh.expiresAt || 0,
  }));

  // Cache until an hour before the signed url dies, and never longer than the
  // configured window. That is the bit that keeps the link alive for users.
  const hours = Number(env.DIRECT_LINK_TTL_HOURS || 4);
  const window = now() + hours * 3600;
  const urlDeath = Number(fresh.expiresAt || 0) ? Number(fresh.expiresAt) - 60 : window;
  const expiresAt = Math.max(now() + 300, Math.min(window, urlDeath));

  const chosen = pickFormat(formats, wantHeight) || {};

  await env.d1
    .prepare(
      `INSERT INTO media_cache (item_id, direct_url, mime, quality, expires_at, updated_at, error, formats)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?)
       ON CONFLICT(item_id) DO UPDATE SET direct_url = excluded.direct_url, mime = excluded.mime,
         quality = excluded.quality, expires_at = excluded.expires_at, updated_at = excluded.updated_at,
         error = NULL, formats = excluded.formats`,
    )
    .bind(item.id, chosen.url || formats[0]?.url, chosen.mime || formats[0]?.mime, chosen.quality || null, expiresAt, now(), JSON.stringify({ v: FORMATS_VERSION, list: formats }))
    .run();

  return { url: chosen.url || formats[0]?.url, mime: chosen.mime, quality: chosen.quality, formats, expiresAt };
}

// Formats are stored with a version so a change in how we pick a stream does not
// keep serving an old, mute url until it expires.
const FORMATS_VERSION = 3;

function parseFormats(raw) {
  if (!raw) return { version: 0, list: [] };
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return { version: 0, list: parsed };
    return { version: Number(parsed?.v || 0), list: Array.isArray(parsed?.list) ? parsed.list : [] };
  } catch {
    return { version: 0, list: [] };
  }
}

async function linkByToken(env, tok) {
  return await env.d1.prepare('SELECT * FROM links WHERE token = ?').bind(tok).first();
}

async function itemById(env, itemId) {
  return await env.d1.prepare('SELECT * FROM items WHERE id = ? AND deleted_at IS NULL').bind(itemId).first();
}

async function touch(env, link) {
  await env.d1
    .prepare('UPDATE links SET hits = hits + 1, last_hit_at = ? WHERE id = ?')
    .bind(now(), link.id)
    .run();
}

function origin(env) {
  return String(env.PUBLIC_BASE || '').replace(/\/+$/, '');
}

// The public address of a link. Videos get a .mp4 address on our own domain so
// the link behaves like a plain media file; nothing about YouTube leaks out.
// The five links an image upload hands back. The first three point straight at
// Drive and never touch us, so they cost no query. The last two are served by
// this Worker and count one query each.
const EXT_OF = {
  'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/gif': 'gif',
  'image/bmp': 'bmp', 'image/tiff': 'tiff', 'image/webp': 'webp', 'image/avif': 'avif',
  'image/svg+xml': 'svg', 'image/x-icon': 'ico', 'image/heic': 'heic',
};

// الفيديو ليه مجموعتين مختلفين تمامًا حسب مكان الرفع:
//   يوتيوب: كود التضمين + معلومات الفيديو + رابط المشغل + رابط مباشر + رابط تحميل
//   درايف:  تحميل من درايف + كود تضمين درايف + فتح في درايف + تحميل من سيرفرنا + عرض مباشر
// روابط درايف كلها بتاعة درايف نفسه (مش صفحات عندنا)، واللي بيتحسب استعلام هو
// روابطنا إحنا بس: /watch و/d و/x.
export function videoLinks(env, item, viewTok, dlTok) {
  const api = origin(env);
  const front = String(env.FRONTEND_URL || '').replace(/\/+$/, '');
  const meta = typeof item?.meta === 'string' ? safeJson(item.meta) : item?.meta || {};
  const id = item.source_id || meta.driveId || '';
  if (item.source === 'youtube') {
    const watchUrl = `https://www.youtube.com/watch?v=${id}`;
    return {
      embedCode:
        `<iframe width="560" height="315" src="https://www.youtube.com/embed/${id}" ` +
        `title="${String(item.title || 'video').replace(/"/g, '')}" frameborder="0" ` +
        `allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" ` +
        `allowfullscreen></iframe>`,
      videoInfo: {
        id,
        watchUrl,
        thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
        privacy: item.visibility || 'unlisted',
      },
      // يوتيوب مالوش رابط مباشر ولا رابط تحميل عندنا خالص: التضمين هو اللعب،
      // والمشغل بيلف حول نفس التضمين. الفيديو المباشر بقى حكرًا على درايف.
      playerLink: `${front}/watch?t=${viewTok}`,
      libraryLink: `${front}/watch?t=${viewTok}&p=ocean`,
      directLink: null,
      downloadLink: null,
    };
  }
  return {
    downloadDrive: `https://drive.google.com/uc?id=${id}&export=download`,
    driveEmbed: `https://drive.google.com/file/d/${id}/preview`,
    driveFile: `https://drive.google.com/file/d/${id}/view`,
    downloadSite: `${api}/d/${dlTok}`,
    viewPage: `${front}/watch?t=${viewTok}`,
  };
}

export function imageExt(item) {
  const fromMime = EXT_OF[String(item?.mime || '').toLowerCase()];
  if (fromMime) return fromMime;
  const name = String(item?.title || '');
  const found = name.match(/\.([a-z0-9]{2,5})$/i);
  return found ? found[1].toLowerCase() : 'jpg';
}

export function imageLinks(env, item, viewTok, dlTok) {
  const base = origin(env);
  const meta = typeof item?.meta === 'string' ? safeJson(item.meta) : item?.meta || {};
  const id = item?.source_id || meta.driveId;
  const ext = imageExt(item);
  return {
    // 1) Drive direct image: opens the picture alone, full size, no page around it.
    imageDirect: `https://lh3.googleusercontent.com/d/${id}`,
    // 2) Drive download: the file itself, straight from Drive.
    downloadDrive: meta.driveDownload || `https://drive.usercontent.google.com/download?id=${id}&export=download`,
    // 3) Drive page: the picture open inside Drive.
    driveFile: meta.watchUrl || `https://drive.google.com/file/d/${id}/view`,
    // 4) Our download link: same file, through this Worker, counts one query.
    downloadSite: dlTok ? `${base}/d/${dlTok}` : null,
    // 5) Our direct image link: the picture alone in the browser, counts one query.
    imageSite: viewTok ? `${base}/r/${viewTok}.${ext}` : null,
  };
}

// أي ملف مالوش عارض (other): رابطين درايف + تحميلنا، عشان كل نوع يرجّع
// نفس الشكل بدل ما يبقى ملف من غير أي رابط جاهز.
export function fileLinks(env, item, dlTok) {
  const api = origin(env);
  const meta = typeof item?.meta === 'string' ? safeJson(item.meta) : item?.meta || {};
  const id = item?.source_id || meta.driveId || '';
  return {
    downloadDrive: meta.driveDownload || `https://drive.google.com/uc?id=${id}&export=download`,
    driveFile: meta.watchUrl || `https://drive.google.com/file/d/${id}/view`,
    downloadSite: dlTok ? `${api}/d/${dlTok}` : null,
  };
}

// الحزمة المضغوطة بترجع أربع روابط بالترتيب ده:
//   1) تحميل مباشر من Drive   2) فتح الحزمة جوّه Drive
//   3) صفحة عرض الحزمة على موقعنا (بتفك في المتصفح)   4) تحميل من سيرفرنا
export function archiveLinks(env, item, viewTok, dlTok) {
  const base = origin(env);
  const front = String(env.FRONTEND_URL || '').replace(/\/+$/, '');
  const meta = typeof item?.meta === 'string' ? safeJson(item.meta) : item?.meta || {};
  const id = item?.source_id || meta.driveId;
  return {
    downloadDrive: meta.driveDownload || `https://drive.usercontent.google.com/download?id=${id}&export=download`,
    driveFile: meta.watchUrl || `https://drive.google.com/file/d/${id}/view`,
    openPage: viewTok ? `${front}/open/?t=${viewTok}` : null,
    downloadSite: dlTok ? `${base}/d/${dlTok}` : null,
  };
}




// ملف PDF بيرجع سبع روابط:
//   1) تحميل مباشر من درايف   2) فتح الملف جوّه درايف   3) تضمين درايف (preview)
//   4) تحميل من سيرفرنا   5) عرض مباشر (/pdf)   6) تعديل (/pdf/edit)   7) الاستوديو (/pdf/studio)
export function pdfLinks(env, item, viewTok, dlTok) {
  const base = origin(env);
  const front = String(env.FRONTEND_URL || '').replace(/\/+$/, '');
  const meta = typeof item?.meta === 'string' ? safeJson(item.meta) : item?.meta || {};
  const id = item?.source_id || meta.driveId;
  return {
    downloadDrive: meta.driveDownload || `https://drive.usercontent.google.com/download?id=${id}&export=download`,
    driveFile: meta.watchUrl || `https://drive.google.com/file/d/${id}/view`,
    driveEmbed: `https://drive.google.com/file/d/${id}/preview`,
    downloadSite: dlTok ? `${base}/d/${dlTok}` : null,
    viewPage: viewTok ? `${front}/pdf/?t=${viewTok}` : null,
    editPage: viewTok ? `${front}/pdf/edit/?t=${viewTok}` : null,
    studioPage: viewTok ? `${front}/pdf/studio/?t=${viewTok}` : null,
  };
}

// المستندات والكتب بترجع خمس روابط بالترتيب اللي اتفقنا عليه:
//   1) تحميل مباشر من درايف   2) فتح الملف جوّه درايف (الاتنين مش بيتحسبوا)
//   3) عرض مباشر (صفحة بيضا: شريط 0→100 وبعدها النص)   4) تحميل من سيرفرنا
//   5) رابط التعديل (نفس العرض + أزرار تحميل وتعديل)
export function docLinks(env, item, viewTok, dlTok) {
  const base = origin(env);
  const front = String(env.FRONTEND_URL || '').replace(/\/+$/, '');
  const meta = typeof item?.meta === 'string' ? safeJson(item.meta) : item?.meta || {};
  const id = item?.source_id || meta.driveId;
  return {
    downloadDrive: meta.driveDownload || `https://drive.usercontent.google.com/download?id=${id}&export=download`,
    driveFile: meta.watchUrl || `https://drive.google.com/file/d/${id}/view`,
    viewPage: viewTok ? `${front}/doc/?t=${viewTok}` : null,
    downloadSite: dlTok ? `${base}/d/${dlTok}` : null,
    editPage: viewTok ? `${front}/docedit/?t=${viewTok}` : null,
  };
}

// التصميمات الهندسية والخطوط والعروض والجداول بيرجعوا نفس الأربع روابط:
//   1) تحميل مباشر من Drive   2) فتح الملف جوّه Drive
//   3) صفحة العرض البيضا (عارض + زر تحميل فوق)   4) تحميل من سيرفرنا
export function officeLinks(env, item, viewTok, dlTok) {
  const base = origin(env);
  const front = String(env.FRONTEND_URL || '').replace(/\/+$/, '');
  const meta = typeof item?.meta === 'string' ? safeJson(item.meta) : item?.meta || {};
  const id = item?.source_id || meta.driveId;
  return {
    downloadDrive: meta.driveDownload || `https://drive.usercontent.google.com/download?id=${id}&export=download`,
    driveFile: meta.watchUrl || `https://drive.google.com/file/d/${id}/view`,
    openPage: viewTok ? `${front}/open/?t=${viewTok}` : null,
    downloadSite: dlTok ? `${base}/d/${dlTok}` : null,
  };
}

// الملف الصوتي بيرجع أربع روابط بالترتيب ده:
//   1) تحميل مباشر من Drive   2) فتح الملف جوّه Drive
//   3) صفحة عرض الصوت على موقعنا (مشغل CoreAudio)   4) تحميل من سيرفرنا
export function audioLinks(env, item, viewTok, dlTok) {
  const base = origin(env);
  const front = String(env.FRONTEND_URL || '').replace(/\/+$/, '');
  const meta = typeof item?.meta === 'string' ? safeJson(item.meta) : item?.meta || {};
  const id = item?.source_id || meta.driveId;
  return {
    downloadDrive: meta.driveDownload || `https://drive.usercontent.google.com/download?id=${id}&export=download`,
    driveFile: meta.watchUrl || `https://drive.google.com/file/d/${id}/view`,
    openPage: viewTok ? `${front}/open/?t=${viewTok}` : null,
    downloadSite: dlTok ? `${base}/d/${dlTok}` : null,
  };
}

// ملف برمجي بيرجع ست روابط بالترتيب ده:
//   1) تحميل مباشر من Drive   2) فتح الملف جوّه Drive
//   3) العرض النصي على موقعنا   4) صفحة التعديل (كود / معاينة / أدوات)
//   5) المعاينة المباشرة برابط قصير   6) تحميل من سيرفرنا
export function codeLinks(env, item, viewTok, dlTok) {
  const base = origin(env);
  const front = String(env.FRONTEND_URL || '').replace(/\/+$/, '');
  const meta = typeof item?.meta === 'string' ? safeJson(item.meta) : item?.meta || {};
  const id = item?.source_id || meta.driveId;
  return {
    downloadDrive: meta.driveDownload || `https://drive.usercontent.google.com/download?id=${id}&export=download`,
    driveFile: meta.watchUrl || `https://drive.google.com/file/d/${id}/view`,
    textView: viewTok ? `${front}/code/?t=${viewTok}` : null,
    editPage: viewTok ? `${front}/edit/?t=${viewTok}` : null,
    previewPage: viewTok ? `${front}/p/${viewTok}` : null,
    downloadSite: dlTok ? `${base}/d/${dlTok}` : null,
  };
}

function safeJson(text) {
  try { return JSON.parse(text) || {}; } catch { return {}; }
}

export function publicUrl(env, mode, tok, item) {
  const base = origin(env);
  if (mode === 'embed') return `${base}/e/${tok}`;
  if (mode === 'player') return `${base}/p/${tok}`;
  if (mode === 'library') return `${base}/p/${tok}?p=ocean`;
  if (mode === 'direct') return item?.kind === 'video' ? `${base}/x/${tok}.mp4` : `${base}/v/${tok}`;
  if (mode === 'download') return item?.kind === 'video' ? `${base}/x/${tok}.mp4?dl=1` : `${base}/d/${tok}`;
  if (mode === 'view') return `${base}/v/${tok}`;
  return `${base}/l/${tok}`;
}

// GET /v1/links/:token -> everything the dashboard needs to show about a link
export async function info(env, request, tok) {
  const link = await linkByToken(env, tok);
  if (!link) return fail(env, request, 404, 'not_found', 'That link does not exist.');
  const item = await itemById(env, link.item_id);
  if (!item) return fail(env, request, 410, 'gone', 'That item was deleted.');

  const payload = {
    mode: link.mode,
    kind: item.kind,
    category: item.category || item.kind,
    title: item.title,
    mime: item.mime,
    size: item.size,
    createdAt: item.created_at,
    url: publicUrl(env, link.mode, tok, item),
  };

  if (link.mode === 'embed') {
    payload.embedCode = `<iframe src="${origin(env)}/e/${tok}" width="640" height="360" frameborder="0" allow="autoplay; fullscreen; encrypted-media" allowfullscreen></iframe>`;
    payload.embedUrl = `${origin(env)}/e/${tok}`;
  }
  if (link.mode === 'player') payload.playerUrl = payload.url;
  if (link.mode === 'direct') payload.directUrl = payload.url;
  if (link.mode === 'download') payload.downloadUrl = payload.url;
  if (link.mode === 'view') payload.viewUrl = payload.url;

  return json(env, request, { ok: true, link: payload });
}

// GET /l/:token -> 302 to wherever the link really lives
export async function go(env, request, tok) {
  const link = await linkByToken(env, tok);
  if (!link) return fail(env, request, 404, 'not_found', 'That link does not exist.');
  const item = await itemById(env, link.item_id);
  if (!item) return fail(env, request, 410, 'gone', 'That item was deleted.');
  await touch(env, link);
  await bumpUsage(env, link.user_id, link.app_id || '', 'views');
  return redirect(publicUrl(env, link.mode, tok, item));
}

// Streams a Drive file through our domain so the browser never needs a Google
// session. Range requests pass straight through, which is what makes video
// seeking and pdf viewers work.
async function pipeDrive(env, request, item, { download }) {
  const fileId = item.source_id;
  const owner = await userOf(env, item);
  const at = await g.accessToken(env, owner, 'core');
  if (!at) return fail(env, request, 409, 'drive_not_connected', 'Drive is not connected.');

  const range = request.headers.get('Range');
  const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`;
  const upstream = await fetch(url, {
    headers: { Authorization: 'Bearer ' + at, ...(range ? { Range: range } : {}) },
    redirect: 'follow',
  });

  if (!upstream.ok && upstream.status !== 206) {
    return fail(env, request, 502, 'drive_failed', 'Drive refused the download.');
  }

  const headers = new Headers();
  headers.set('Content-Type', item.mime || upstream.headers.get('Content-Type') || 'application/octet-stream');
  for (const h of ['content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']) {
    const v = upstream.headers.get(h);
    if (v) headers.set(h, v);
  }
  headers.set('Cache-Control', 'private, max-age=14400');
  headers.set('Content-Disposition', `${download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(item.title || 'file')}`);
  // The site's own viewer pages read these bytes from another origin, and
  // so does any site that embeds the player.
  headers.set('Access-Control-Allow-Origin', '*');
  headers.set('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges, Content-Disposition');

  return new Response(upstream.body, { status: upstream.status, headers });
}

async function userOf(env, item) {
  return await env.d1.prepare('SELECT * FROM users WHERE id = ?').bind(item.user_id).first();
}

// GET /x/:token.mp4 -> the real media, proxied. Range in, Range out.

// روابط يوتيوب (عميل IOS) بترفض أي رينج بعد أول ٢٤ ميجا إلا لو الرابط فيه
// &range=0-<الحجم>. فبنسأل مرة واحدة عن الحجم الكلي (بايتين) ونخزنه في الكاش،
// وبعدها بنضيف البارامتر لكل الطلبات.
async function upstreamUrl(env, item, url) {
  // سر يوتيوب: من غير &alr=yes السيرفر بيرفض أي رينج بعد أول ٢٤ ميجا،
  // ومعاه بيقدّم أي مكان في الملف. و&range=0-<clen> بيقول المساحة الكاملة.
  if (/[?&]alr=/.test(url)) return url;
  return `${url}&alr=yes`;
}

export async function stream(env, request, tok) {
  // فيديو يوتيوب مالوش بث مباشر من عندنا: بيتلعب بالتضمين في المشغل.
  const early = await linkByToken(env, tok);
  const earlyItem = early ? await itemById(env, early.item_id) : null;
  if (earlyItem && earlyItem.source === 'youtube') {
    return fail(env, request, 409, 'direct_not_available',
      'فيديو يوتيوب بيتلعب بالتضمين جوه المشغل، مفيش رابط مباشر ليه.');
  }
  const link = await linkByToken(env, tok);
  if (!link) return fail(env, request, 404, 'not_found', 'That link does not exist.');
  const item = await itemById(env, link.item_id);
  if (!item) return fail(env, request, 410, 'gone', 'That item was deleted.');
  await touch(env, link);
  await bumpUsage(env, link.user_id, link.app_id || '', 'views');

  // فيديو درايف بيتقدّم من درايف على طول (بالرينج)، ويوتيوب بس هو اللي بيمر
  // على المستخرج. أي نوع تاني بيتقدّم من درايف برضه.
  if (item.kind !== 'video' || item.source === 'drive') {
    return pipeDrive(env, request, item, { download: new URL(request.url).searchParams.has('dl') });
  }

  const direct = await directFor(env, item);
  if (!direct.url) {
    return fail(env, request, 503, direct.error || 'not_playable', 'That video is not playable right now.');
  }

  // المتصفح بيبعت Range: bytes=0- (نهاية فاضية) وسيرفرات يوتيوب بترفضها
  // بـ403، فبنحوّلها لأول بايتين وبعدها المتصفح بيكمل عادي.
  // يوتيوب بيرفض طلب من غير Range، وبيرفض كمان النهاية الفاضية (bytes=0-).
  // فبنبعت دايمًا رينج مقفول بحجم ١ ميجا من نقطة البداية اللي المتصفح طلبها،
  // والمتصفح بيكمل يطلب اللي بعده لوحده. النتيجة: الفيديو بيشتغل من أول
  // ضغطة تشغيل من غير ما نمرر الملف كله من عندنا.
  // شرائح الفيديو: ١ ميجا، ٣، ٨، ١٦، وبعد كده ٢٠ ميجا لكل طلب — وكل شريحة
  // بتتحسب استعلام واحد. الشريحة بتتقاس من مكان البداية اللي المتصفح طلبه.
  // ملاحظة: سيرفرات يوتيوب بترفض أي رينج أكبر من ~١٢ ميجا من نقطة بعيدة،
  // فالشريحة الكبيرة بتتقسّم داخليًا لطلبات أصغر وتتجمّع للمستخدم كشريحة واحدة.
  const MAXUP = 12 * 1024 * 1024;
  const rawRange = request.headers.get('Range') || '';
  const startAt = Number((/^bytes=(\d+)-/.exec(rawRange) || [])[1] || 0);
  const askedEnd = Number((/^bytes=\d+-(\d+)$/.exec(rawRange) || [])[1] || 0);
  const CHUNK = videoChunkBytes(startAt);
  const from = startAt;
  const to = askedEnd && askedEnd > from && askedEnd - from + 1 < CHUNK ? askedEnd : from + CHUNK - 1;

  let upUrl = await upstreamUrl(env, item, direct.url);
  const firstEnd = Math.min(to, from + MAXUP - 1);
  // جوجل ساعات بيرد ٣٠٢ على عقدة تانية. لو سبنا fetch يتبع التحويل بيرجع
  // أحيانًا نص الرابط بدل البايتات، فبنمشي ورا التحويل بإيدينا.
  const grab = async (u, a, b) => {
    let url = u;
    for (let hop = 0; hop < 4; hop++) {
      const res = await fetch(url, { headers: { Range: `bytes=${a}-${b}` }, redirect: 'manual' });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        try { if (res.body) await res.body.cancel(); } catch {}
        if (!loc) return res;
        url = new URL(loc, url).toString();
        continue;
      }
      return res;
    }
    return new Response(null, { status: 502 });
  };
  let upstream = await grab(upUrl, from, firstEnd);

  // روابط عميل IOS بترفض أي رينج بعيد، فلو الطلب فشل بنجيب رابط من عميل
  // تاني (MWEB) ونجرب تاني مرة واحدة.
  if (!upstream.ok && upstream.status !== 206) {
    const again = await resolveMedia(env, item.source_id, { only: 'MWEB' });
    const fresh = (again.formats || []).find((f) => f.url);
    if (fresh) {
      upUrl = await upstreamUrl(env, item, fresh.url);
      upstream = await grab(upUrl, from, firstEnd);
    }
  }
  if (!upstream.ok && upstream.status !== 206) {
    return fail(env, request, 502, 'upstream_failed', 'The media host refused the request.');
  }

  // الصفحة بتاعتنا (المشغل) اتحسبت استعلام واحد وقت الفتح، فشرائحها مابيتحسبوش
  // تاني. أي حد بياخد الشرائح من برّه (تضمين، مشغل خارجي، تحميل) بيتحسب لكل شريحة.
  const ref = String(request.headers.get('Referer') || '');
  const fromOurPlayer = /\/(watch|p)\b/.test(ref) && /stream\.core\.kz\.ci|localhost/.test(ref);
  if (!fromOurPlayer) {
    await bumpUsageN(env, link.user_id, link.app_id || '', 'queries', 1);
  }

  const cr = upstream.headers.get('content-range') || '';
  const total = Number((cr.split('/')[1] || 0)) || null;
  const lastEnd = total ? Math.min(to, total - 1) : to;

  const headers = new Headers();
  headers.set('Content-Type', 'video/mp4');
  headers.set('Accept-Ranges', 'bytes');
  if (total) {
    headers.set('Content-Range', `bytes ${from}-${lastEnd}/${total}`);
    headers.set('Content-Length', String(lastEnd - from + 1));
  }
  const download = new URL(request.url).searchParams.has('dl');
  headers.set(
    'Content-Disposition',
    `${download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(item.title || 'video')}.mp4`,
  );
  // Four hours at the edge and in the browser: the second open of a video
  // never touches YouTube again, it comes straight out of the local cache.
  headers.set('Cache-Control', 'public, max-age=14400');
  headers.set('Vary', 'Range');

  // شريحة واحدة صغيرة: بنمررها زي ما هي.
  if (firstEnd >= lastEnd) {
    return new Response(upstream.body, { status: 206, headers });
  }

  // شريحة كبيرة: بنكمّل باقي الأجزاء ورا بعض في نفس الرد.
  const parts = [];
  for (let p = firstEnd + 1; p <= lastEnd; p += MAXUP) parts.push([p, Math.min(lastEnd, p + MAXUP - 1)]);
  const body = new ReadableStream({
    async start(controller) {
      let res = upstream;
      let i = 0;
      for (;;) {
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          controller.enqueue(value);
        }
        if (i >= parts.length) break;
        const [a, b] = parts[i++];
        res = await grab(upUrl, a, b);
        if (!res.ok && res.status !== 206) break;
      }
      controller.close();
    },
  });
  return new Response(body, { status: 206, headers });
}

export async function streamAudio(env, request, tok) {
  return fail(env, request, 410, 'audio_retired',
    'مسار الصوت المنفصل اتشال، الفيديو بقى بيتلعب بالتضمين جوه المشغل.');
  const link = await linkByToken(env, tok);
  if (!link) return fail(env, request, 404, 'not_found', 'That link does not exist.');
  const item = await itemById(env, link.item_id);
  if (!item) return fail(env, request, 410, 'gone', 'That item was deleted.');

  const direct = await directFor(env, item);
  const track = (direct.formats || []).find((f) => f.audio && !f.video && f.url);
  if (!track) return fail(env, request, 404, 'no_audio', 'This video has no separate audio track.');

  const range = request.headers.get('Range');
  const upstream = await fetch(track.url, { headers: range ? { Range: range } : {}, redirect: 'follow' });
  if (!upstream.ok && upstream.status !== 206) {
    return fail(env, request, 502, 'upstream_failed', 'The media host refused the request.');
  }
  const headers = new Headers();
  headers.set('Content-Type', track.mime || 'audio/mp4');
  for (const h of ['content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']) {
    const v = upstream.headers.get(h);
    if (v) headers.set(h, v);
  }
  if (!headers.has('accept-ranges')) headers.set('Accept-Ranges', 'bytes');
  headers.set('Cache-Control', 'public, max-age=14400');
  headers.set('Vary', 'Range');
  headers.set('Access-Control-Allow-Origin', '*');
  return new Response(upstream.body, { status: upstream.status, headers });
}

// GET /v/:token -> inline file (image, pdf, text)
// GET /v/:token  -> a page for the file, not a raw download
export async function view(env, request, tok) {
  const link = await linkByToken(env, tok);
  if (!link) return html('<p>الرابط ده مش موجود.</p>', 404);
  const item = await itemById(env, link.item_id);
  if (!item) return html('<p>العنصر ده اتحذف.</p>', 410);
  await touch(env, link);
  // An image is not watched, so opening its page never counts a view.
  if (item.category !== 'image') await bumpUsage(env, link.user_id, link.app_id || '', 'views');

  if (item.kind === 'video') return redirect(publicUrl(env, 'player', tok, item));

  // الصوت بيتفتح على صفحة التشغيل بتاعتنا (شريط تنزيل + مشغل)،
  // مش على صفحة «الملف ده للتحميل بس».
  if ((item.category || '') === 'code' || (item.category || '') === 'html') {
    const front = String(env.FRONTEND_URL || '').replace(/\/+$/, '');
    return redirect(`${front}/code/?t=${tok}`);
  }

  // الصوت والحزم والتصميمات والخطوط والعروض والجداول كلهم ليهم صفحة عرض واحدة بيضا.
  if (['audio', 'archive', 'design', 'font', 'presentation', 'sheet'].includes(item.category || '')) {
    const front = String(env.FRONTEND_URL || '').replace(/\/+$/, '');
    return redirect(`${front}/open/?t=${tok}`);
  }

  if ((item.category || '') === 'pdf') {
    const front = String(env.FRONTEND_URL || '').replace(/\/+$/, '');
    return redirect(`${front}/pdf/?t=${tok}`);
  }

  if ((item.category || '') === 'doc') {
    const front = String(env.FRONTEND_URL || '').replace(/\/+$/, '');
    return redirect(`${front}/doc/?t=${tok}`);
  }

  const base = origin(env);
  const rawUrl = `${base}/r/${tok}`;
  const downloadUrl = `${base}/d/${tok}`;
  const cat = item.category || 'other';

  if (cat === 'image') return html(imagePage({ item, rawUrl, downloadUrl }));
  if (cat === 'pdf') return html(pdfPage({ item, rawUrl, downloadUrl }));

  if (cat === 'text' || cat === 'html') {
    const read = await readText(env, item);
    if (read.text !== undefined) {
      return html(
        textPage({
          item,
          rawUrl,
          downloadUrl,
          content: read.text,
          saveUrl: rawUrl,
          kind: cat,
        }),
      );
    }
    return html(otherPage({ item, rawUrl, downloadUrl, mime: item.mime }));
  }

  if (cat === 'archive') {
    const zip = await readZipEntries(env, item);
    return html(zipPage({ item, downloadUrl, entries: zip.entries, truncated: zip.truncated }));
  }

  return html(otherPage({ item, rawUrl, downloadUrl, mime: item.mime }));
}

// GET /r/:token  -> the bytes themselves, used by the pages above
export async function raw(env, request, tok) {
  const link = await linkByToken(env, tok);
  if (!link) return fail(env, request, 404, 'not_found', 'That link does not exist.');
  const item = await itemById(env, link.item_id);
  if (!item) return fail(env, request, 410, 'gone', 'That item was deleted.');
  await touch(env, link);
  // المتصفح اللي معاه نسخة من نفس الملف بيسأل "لسه زي ما هو؟" فالرد يبقى
  // 304 من غير بايتات ومن غير ما يتحسب استعلام. كده حتى تحديث الصفحة
  // بالزرار مابيكلفش صاحب الملف حاجة.
  const tag = '"' + item.id + '-' + (item.size || 0) + '-' + (item.updated_at || item.created_at || 0) + '"';
  if (request.headers.get('If-None-Match') === tag) {
    return new Response(null, {
      status: 304,
      headers: {
        ETag: tag,
        'Cache-Control': 'private, max-age=14400',
        'Access-Control-Allow-Origin': '*',
      },
    });
  }
  // Images and files are served, not watched: that is a query, never a view.
  // الصفحات اللي بتقرا الملف بعد ما اتحسب استعلام مرة (العرض النصي، التعديل،
  // المعاينة) بتطلب once=1 فمابيتحسبش عليها استعلام تاني.
  const onceRaw = new URL(request.url).searchParams.get('once') === '1';
  if (!onceRaw) {
    const kind = item.kind === 'video' ? 'views' : 'queries';
    await bumpUsageN(env, link.user_id, link.app_id || '', kind, costForSize(item.size, item.category));
  }
  if (item.kind === 'video') return redirect(publicUrl(env, 'player', tok, item));
  const res = await pipeDrive(env, request, item, { download: false });
  try {
    const out = new Response(res.body, res);
    out.headers.set('ETag', tag);
    return out;
  } catch (e) {
    return res;
  }
}

// GET /h/:token -> the file served as a real html document.
// المعاينة المباشرة بتفتح الملف كأنه موقع مرفوع: نفس الأصل، الكوكيز والتخزين
// شغالين، والمتصفح بيعرضه بدل ما ينزّله.
export async function htmlRender(env, request, tok) {
  const link = await linkByToken(env, tok);
  if (!link) return fail(env, request, 404, 'not_found', 'That link does not exist.');
  const item = await itemById(env, link.item_id);
  if (!item) return fail(env, request, 410, 'gone', 'That item was removed.');
  await touch(env, link);
  const once = new URL(request.url).searchParams.get('once') === '1';
  if (!once) await bumpUsageN(env, link.user_id, link.app_id || '', 'queries', costForSize(item.size, item.category));
  const res = await pipeDrive(env, request, item, { download: false });
  if (res.status !== 200 && res.status !== 206) return res;
  const out = new Response(res.body, res);
  out.headers.set('Content-Type', 'text/html; charset=utf-8');
  out.headers.set('X-Content-Type-Options', 'nosniff');
  return out;
}

// POST /r/:token  -> save an edited text or html file back to Drive
export async function saveRaw(env, request, tok) {
  const link = await linkByToken(env, tok);
  if (!link) return fail(env, request, 404, 'not_found', 'That link does not exist.');
  const item = await itemById(env, link.item_id);
  if (!item) return fail(env, request, 410, 'gone', 'That item was deleted.');
  const cat = item.category || 'other';
  const EDITABLE = ['text', 'html', 'code'];
  if (!EDITABLE.includes(cat)) {
    return fail(env, request, 400, 'not_editable', 'Only text, html and code files can be edited.');
  }
  const text = await request.text();
  if (text.length > 2 * 1024 * 1024) return fail(env, request, 413, 'too_big', 'That file is too large to save here.');
  const res = await saveText(env, item, text);
  if (res.error) return fail(env, request, 502, res.error, 'Drive refused the save.');
  return ok(env, request, { ok: true, size: new TextEncoder().encode(text).length });
}

// GET /d/:token -> attachment
export async function download(env, request, tok) {
  const link = await linkByToken(env, tok);
  if (!link) return fail(env, request, 404, 'not_found', 'That link does not exist.');
  const item = await itemById(env, link.item_id);
  if (!item) return fail(env, request, 410, 'gone', 'That item was deleted.');
  await touch(env, link);
  // صفحة عرض الحزمة بتحسب استعلامها مرة واحدة وقت فتح الصفحة، فالتنزيل اللي
  // جواها مابيتحسبش تاني (once=1).
  const once = new URL(request.url).searchParams.get('once') === '1';
  if (!once) {
    const kind = item.kind === 'video' ? 'views' : 'queries';
    await bumpUsageN(env, link.user_id, link.app_id || '', kind, costForSize(item.size, item.category));
  }
  // التحميل بيمر من عندنا: الضغط على الرابط بينزّل الملف على جهاز المستخدم
  // على طول (attachment)، مش بيحوّله لدرايف ومش بيفتح صفحة.
  if (item.kind === 'video' && item.source === 'youtube') {
    return fail(env, request, 409, 'download_not_available',
      'فيديو يوتيوب مالوش تحميل من عندنا. حمّل الفيديو من يوتيوب نفسه.');
  }
  return pipeDrive(env, request, item, { download: true });
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// GET /p/:token and /e/:token  -> our own player
export async function player(env, request, tok, embedded) {
  const link = await linkByToken(env, tok);
  if (!link) return html(page({ title: 'الرابط غير موجود', body: '<p class="note">الرابط ده مش موجود.</p>' }), 404);
  const item = await itemById(env, link.item_id);
  if (!item) return html(page({ title: 'العنصر محذوف', body: '<p class="note">العنصر ده اتحذف.</p>' }), 410);

  await touch(env, link);
  await bumpUsage(env, link.user_id, link.app_id || '', 'views');

  if (item.kind !== 'video') return redirect(publicUrl(env, 'view', tok, item));

  const resolved = await directFor(env, item);

  const url = new URL(request.url);
  const wanted = String(url.searchParams.get('p') || '').toLowerCase().slice(0, 24);
  const playerCode = PLAYERS.some((x) => x.code === wanted) ? wanted : 'native';
  const modeParam = String(url.searchParams.get('m') || url.searchParams.get('mode') || '').toLowerCase();
  const playMode = modeParam === 'embed' || modeParam === 'player' ? 'embed' : 'direct';
  const accent = /^[0-9a-f]{3,8}$/i.test(url.searchParams.get('c') || '') ? '#' + url.searchParams.get('c') : '#4f7cff';
  const label = escapeHtml((url.searchParams.get('name') || '').slice(0, 40));
  const meta = item.meta ? JSON.parse(item.meta) : {};
  const poster = escapeHtml(meta.thumbnail || '');
  const title = escapeHtml(item.title || 'Core Stream');
  // Internal media path. It is what the player streams, never something we
  // advertise: users get the player link or the embed code.
  const src = `${origin(env)}/x/${tok}.mp4`;
  const hasOwnSound = (resolved.formats || []).some((f) => f.audio && f.video);
  const audioSrc = hasOwnSound ? '' : `${origin(env)}/a/${tok}.m4a`;

  const body = `
  <div class="frame" id="frame">
    <div id="host" class="host" data-player="${playerCode}"></div>
    <div class="loader" id="loader">
      <div class="ring"></div>
      <p>جاري تجهيز الفيديو…</p>
    </div>
    ${label ? `<span class="tag">${label}</span>` : ''}

  </div>`;

  // First click plays. Nothing sits on top of the video eating taps, and the
  // spinner only shows while the browser is actually waiting for bytes.
  const boot = `
<script>
(function () {
  var frame = document.getElementById('frame');
  var host = document.getElementById('host');
  var load = document.getElementById('loader');
  var tries = 0;

  function video() { return host ? host.querySelector('video') : null; }

  function wire(v) {
    if (!v || v.dataset.wired) return;
    v.dataset.wired = '1';
    v.preload = 'auto';
    v.setAttribute('playsinline', '');

    function play() { var r = v.play(); if (r && r.catch) r.catch(function () {}); }


    v.addEventListener('playing', function () {
      if (load) load.classList.add('gone');
    });
    v.addEventListener('canplay', function () { if (load) load.classList.add('gone'); });
    v.addEventListener('waiting', function () { if (load) load.classList.remove('gone'); });
    v.addEventListener('error', function () {
      if (load) load.classList.add('gone');
    });
  }

  var timer = setInterval(function () {
    var v = video();
    if (v) { wire(v); clearInterval(timer); }
    else if (++tries > 80) clearInterval(timer);
  }, 120);

})();
</script>`;
  const inline = `
<script>
window.CORE_STREAM_MEDIA = ${JSON.stringify({ src, audio: audioSrc, poster, player: playerCode, accent, mode: playMode, youtube: playMode === 'embed' ? (item.source_id || '') : '' })};
${PLAYER_LIBRARY_JS}
</script>`;

  return html(page({ title, body: body + inline + boot, accent, embedded }));
}

function page({ title, body, accent = '#4f7cff', embedded = false }) {
  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: dark; --accent: ${accent}; }
  * { box-sizing: border-box; }
  html, body { margin: 0; background: #08080c; color: #ececf3;
    font-family: system-ui, -apple-system, "Segoe UI", Tahoma, sans-serif; }
  .frame { position: relative; background: #000; display: grid; place-items: center; }
  .frame { height: 100dvh; }
  .host { position: absolute; inset: 0; }
  .host .video { width: 100%; height: 100%; }
  .cs-bar { position: absolute; inset-inline: 0; bottom: 0; display: flex; align-items: center; gap: 10px;
    padding: 10px 12px; background: linear-gradient(transparent, rgba(0,0,0,.72)); }
  .cs-btn { background: transparent; border: 0; color: #fff; font-size: 15px; cursor: pointer; padding: 4px 6px; }
  .cs-seek { flex: 1; accent-color: var(--accent); }
  .cs-vol { width: 70px; accent-color: var(--accent); }
  .cs-time { font-size: 11.5px; color: #cfd4e6; font-variant-numeric: tabular-nums; }
  .video { width: 100%; height: 100%; max-height: 100dvh; display: block; background: #000; outline: none; object-fit: contain; }
  .topbar { position: absolute; inset-inline: 0; top: 0; display: flex; align-items: center; justify-content: space-between;
    gap: 12px; padding: 10px 14px; background: linear-gradient(rgba(0,0,0,.66), transparent); pointer-events: none; }
  .topbar h1 { font-size: 13.5px; font-weight: 600; margin: 0; color: #eef1fb; text-shadow: 0 1px 8px rgba(0,0,0,.6); }
  .topbar .dl { pointer-events: auto; }
  .loader { pointer-events: none; position: absolute; inset: 0; display: grid; place-items: center; gap: 10px;
    background: radial-gradient(circle at 50% 40%, #101018, #07070b); transition: opacity .35s; }
  .loader.gone { opacity: 0; pointer-events: none; }
  .loader p { margin: 0; font-size: 13px; color: #9a9aab; }
  .ring { width: 34px; height: 34px; border-radius: 50%; border: 3px solid #23233a;
    border-top-color: var(--accent); animation: spin .9s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
  .bar { width: 160px; height: 3px; border-radius: 3px; background: #1b1b26; overflow: hidden; }
  .bar i { display: block; height: 100%; width: 0; background: var(--accent); transition: width .3s; }
  .tag { position: absolute; top: 12px; inset-inline-start: 12px; font-size: 11px; color: #cfd4e6;
    background: rgba(8,8,12,.6); border: 1px solid #22222e; border-radius: 999px; padding: 3px 9px; }
  .meta { max-width: 1100px; margin: 0 auto; padding: 16px 18px 28px; display: flex;
    align-items: center; justify-content: space-between; gap: 14px; flex-wrap: wrap; }
  .meta h1 { font-size: 15px; font-weight: 600; margin: 0; }
  .dl { color: #cfd4e6; text-decoration: none; font-size: 12.5px; border: 1px solid #22222e;
    border-radius: 9px; padding: 7px 12px; }
  .dl:hover { border-color: var(--accent); color: #fff; }
  .note { padding: 40px 20px; color: #9a9aab; font-size: 14px; }
  .bigplay { position: absolute; inset-inline-start: 50%; top: 50%; transform: translate(50%, -50%);
    width: 72px; height: 72px; border-radius: 50%; border: 0; cursor: pointer; color: #fff;
    background: rgba(10,10,14,.62); backdrop-filter: blur(6px); display: grid; place-items: center;
    transition: opacity .25s, transform .25s; box-shadow: 0 8px 30px rgba(0,0,0,.45); }
  .bigplay:hover { background: rgba(16,16,22,.82); }
  .bigplay.hide { opacity: 0; pointer-events: none; }
  .pfoot { height: 36px; display: flex; gap: 14px; align-items: center; justify-content: center;
    font-size: 11.5px; color: #8d8da0; background: #0a0a10; border-top: 1px solid #17171f; }
  .pfoot span { color: #b9b9c9; font-weight: 600; }
  .pfoot a { color: #9a9aab; text-decoration: none; }
  .pfoot a:hover { color: #fff; }
  @media (max-width: 520px) { .pfoot { font-size: 10.5px; gap: 10px; } .bigplay { width: 60px; height: 60px; } }
</style>
</head>
<body>${body}</body>
</html>`;
}

// GET /v1/resolver/test?videoId=...  -> what each cobalt instance actually says.
// Kept behind auth: it is a diagnostic, not a public proxy.
export async function resolverTest(env, request) {
  const user = await userFromRequest(env, request);
  if (!user) return fail(env, request, 401, 'unauthorized', 'Sign in first.');
  const url = new URL(request.url);
  const videoId = str(url.searchParams.get('videoId'), 40) || 'uq9dIZh7LWc';
  const quality = str(url.searchParams.get('q'), 6) || '720';
  let rows = [];
  try {
    rows = await probeCobalt(env, videoId, quality);
  } catch (err) {
    return fail(env, request, 500, 'probe_failed', String(err && err.message || err).slice(0, 200));
  }
  const working = rows.filter((r) => r.ok);
  let piped = null;
  if (url.searchParams.get('piped') === '1') {
    try {
      piped = await probePiped(env, videoId);
    } catch (err) {
      piped = [{ instance: 'piped', ok: false, status: String(err).slice(0, 80), ms: 0 }];
    }
  }
  return ok(env, request, {
    videoId,
    quality,
    working: working.length,
    best: working[0] || null,
    rows,
    piped,
  });
}

// GET /v1/media/<token>  -> what the site player needs, nothing else.
// Public on purpose: the token is the secret, and the player page on our own
// domain has to read it without a session.
export async function mediaInfo(env, request, tok) {
  const link = await linkByToken(env, tok);
  if (!link) return fail(env, request, 404, 'not_found', 'That link does not exist.');
  const item = await itemById(env, link.item_id);
  if (!item) return fail(env, request, 410, 'gone', 'That item was removed.');
  await touch(env, link);
  await bumpUsageN(env, link.user_id, link.app_id || '', item.kind === 'video' ? 'views' : 'queries', costForSize(item.size, item.category));

  const base = origin(env);
  const out = {
    token: tok,
    kind: item.kind,
    category: item.category || item.kind,
    title: item.title,
    mime: item.mime,
    size: item.size,
    download: `${base}/d/${tok}`,
  };
  if (item.kind === 'video') {
    const meta = item.meta ? JSON.parse(item.meta) : {};
    const isYoutube = item.source === 'youtube';
    out.source = item.source || 'drive';
    out.poster = meta.thumbnail || null;
    out.youtubeId = item.source === 'youtube' ? item.source_id || null : null;
    if (isYoutube) {
      // يوتيوب: تضمين بس. مفيش سيرفرات يوتيوب ولا روابط مباشرة.
      out.media = null;
      out.audio = null;
      out.playable = false;
      out.expiresAt = 0;
      out.embed = `https://www.youtube.com/embed/${item.source_id}?rel=0&modestbranding=1&playsinline=1`;
      out.directAvailable = false;
    } else {
      out.media = `${base}/x/${tok}.mp4`;
      out.audio = null;
      out.playable = true;
      out.directAvailable = true;
    }
    // Two ways to play, both inside our own player:
    //   player — YouTube's embed under our controls (no extraction needed)
    //   direct — the real stream, like the browser plays it, with sound
    // رابط المشغل: مشغل واحد بتصميم المتصفح. رابط المكتبة: المكتبة بسكناتها.
    out.player = `${base}/p/${tok}`;
    out.library = `${base}/p/${tok}?p=ocean`;
    out.sitePlayer = `https://dev.core.kz.ci/watch?t=${tok}`;
    out.siteLibrary = `https://dev.core.kz.ci/watch?t=${tok}&m=library`;
  } else {
    const meta = item.meta ? JSON.parse(item.meta) : {};
    out.view = `${base}/v/${tok}`;
    out.raw = `${base}/r/${tok}`;
    // Straight from Google, so a download does not spend our bandwidth.
    out.directDownload = meta.driveDownload || null;
  }
  out.siteView = `https://dev.core.kz.ci/view?t=${tok}`;
  // الحزمة المضغوطة ليها صفحة عرض بتفكّها في المتصفح
  if ((item.category || '') === 'archive') {
    out.siteOpen = `https://dev.core.kz.ci/open/?t=${tok}`;
  }
  out.sitePlayer = `https://dev.core.kz.ci/watch?t=${tok}`;
  out.siteEmbed = `https://dev.core.kz.ci/watch?t=${tok}&embed=1`;
  return ok(env, request, out);
}
