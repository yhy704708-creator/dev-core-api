// Core Stream — take a file in, put it on Google, hand back the links.

import { ok, fail, str } from '../lib/http.js';
import { userFromRequest, appFromRequest, appScopes } from '../lib/auth.js';
import { now, id } from '../lib/store.js';
import { bump as bumpUsage } from '../lib/usage.js';
import * as g from '../lib/google.js';
import { createLinks, modesFor, publicUrl, imageLinks, archiveLinks, audioLinks, codeLinks, officeLinks, docLinks, pdfLinks, videoLinks, fileLinks } from './media.js';

const VIDEO_DRIVE_MAX = 3 * 1024 * 1024;
const VIDEO_EXT = /\.(mp4|mov|m4v|webm|mkv|avi|flv|wmv|mpeg|mpg|3gp)$/i;
const ARCHIVE_EXT = /\.(zip|rar|7z|tar|gz|bz2|xz)$/i;
const AUDIO_EXT = /\.(mp3|wav|ogg|oga|opus|m4a|aac|flac|wma|amr|aiff|aif|mid|midi|mp2|m4b)$/i;
// ملفات البرمجة ليها نوعها لوحدها ومجلدها لوحدها، وكل لغة بتتعرض بأداتها.
const DESIGN_EXT = /\.(dxf|dwg|ai|eps|psd|indd|sketch|fig|cdr)$/i;
const FONT_EXT = /\.(ttf|otf|woff2?|eot|ttc)$/i;
const PRESENT_EXT = /\.(ppt|pptx|key|odp)$/i;
const DOC_EXT = /\.(docx?|rtf|odt|ott|txt|md|markdown|xps|pages)$/i;
const SHEET_EXT = /\.(xlsx?|csv|tsv|numbers|ods)$/i;
const CODE_EXT = /\.(html?|css|js|mjs|cjs|jsx|ts|tsx|json|xml|php|phtml|py|pyw|c|h|cpp|cc|cxx|hpp|cs|java|kt|rb|go|rs|swift|sql|sh|bash|yml|yaml|toml|lua|vue|svelte|dart|pl|r)$/i;

// Everything that is not a video lands in Drive, sorted into one folder per
// family so the user's library reads like a shelf, not a dumping ground.
export function categoryOf(file, video) {
  if (video) return 'video';
  const type = String(file.type || '').toLowerCase();
  const name = String(file.name || '');
  // التصميمات والخطوط والعروض والجداول لكل واحد نوعه ومجلده.
  if (DESIGN_EXT.test(name) || /photoshop|postscript|autocad|illustrator/.test(type)) return 'design';
  if (FONT_EXT.test(name) || type.startsWith('font/') || /font-(ttf|otf|woff)/.test(type)) return 'font';
  if (PRESENT_EXT.test(name) || /presentationml|ms-powerpoint/.test(type)) return 'presentation';
  if (SHEET_EXT.test(name) || /spreadsheetml|ms-excel|text\/csv/.test(type)) return 'sheet';
  // المستندات والكتب: وورد ودوكس ونصوص وRTF — نوع واحد وصفحة قراءة وتعديل.
  if (DOC_EXT.test(name) || /msword|wordprocessingml|opendocument\.text|application\/rtf|^text\/(plain|markdown)$/.test(type)) return 'doc';
  if (type.startsWith('image/')) return 'image';
  if (type === 'application/pdf' || /\.pdf$/i.test(name)) return 'pdf';
  // البرمجة قبل النصوص: HTML وCSS وJS وJSON وXML وPHP وPython وC وC# كلهم نوع واحد.
  if (CODE_EXT.test(name) || /^(text\/(x-)?(html|css|javascript|xml)|application\/(json|javascript|x-httpd-php|xml))/.test(type)) return 'code';
  if (type.startsWith('text/') || /\.(txt|md|csv|srt|vtt|log)$/i.test(name)) return 'text';
  if (ARCHIVE_EXT.test(name) || /zip|rar|7z|tar|gzip/i.test(type)) return 'archive';
  if (type.startsWith('audio/') || AUDIO_EXT.test(name)) return 'audio';
  return 'other';
}

// Which folder inside the Drive library a category belongs to.
const FOLDER_OF = { video: 'videos', image: 'images', pdf: 'pdf', text: 'text', html: 'html', audio: 'audio', code: 'code',
  design: 'designs', font: 'fonts', presentation: 'presentations', sheet: 'sheets', doc: 'documents', archive: 'archives', other: 'other' };

// A video can be embedded and streamed. Images and PDFs open in the browser.
// Anything else is only worth a download link.
function modesForCategory(category, requested) {
  if (category === 'video') return modesFor('video', requested);
  const asked = Array.isArray(requested) ? requested : [];
  const all = ['image', 'pdf', 'audio', 'code', 'design', 'font', 'presentation', 'sheet', 'doc', 'archive', 'text'].includes(category)
    ? ['view', 'download']
    : ['download'];
  if (asked.includes('all') || asked.length === 0) return all;
  const picked = asked.filter((m) => all.includes(m));
  return picked.length ? [...new Set(picked)] : all;
}

function isVideo(file) {
  const type = String(file.type || '');
  if (type.startsWith('video/')) return true;
  return VIDEO_EXT.test(String(file.name || ''));
}

function parseModes(raw) {
  const text = str(raw, 80);
  if (!text) return [];
  return text
    .split(/[,\s]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function publicBase(env) {
  return String(env.PUBLIC_BASE || '').replace(/\/+$/, '');
}

function linkPayload(env, links, item) {
  const base = publicBase(env);
  const out = {};
  for (const link of links) {
    const url = publicUrl(env, link.mode, link.token, item);
    if (link.mode === 'embed') {
      out.embed = `<iframe src="${base}/e/${link.token}" width="640" height="360" frameborder="0" allow="autoplay; fullscreen; encrypted-media" allowfullscreen></iframe>`;
      out.embedUrl = url;
    } else if (link.mode === 'player') {
      out.playerUrl = url;
    } else if (link.mode === 'library') {
      out.libraryUrl = url;
    } else if (link.mode === 'direct') {
      // Legacy rows only. New uploads no longer offer a direct file link.
      out.directUrl = url;
    } else if (link.mode === 'download') {
      out.downloadUrl = url;
    } else if (link.mode === 'view') {
      out.viewUrl = url;
    }
  }
  return out;
}

// Every upload attempt leaves one row. When a video fails we keep YouTube's own
// words, so a failure on a phone is not a guess any more.
async function logUpload(env, request, user, app, kind, ok, code, detail, size, mime) {
  try {
    await env.d1
      .prepare(
        `INSERT INTO upload_log (id, created_at, user_id, app_id, kind, ok, code, detail, size, mime, ua)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id('upl'),
        now(),
        user?.id || null,
        app?.id || null,
        kind || '',
        ok ? 1 : 0,
        code || '',
        String(detail || '').slice(0, 900),
        size || 0,
        mime || '',
        String(request.headers.get('User-Agent') || '').slice(0, 200),
      )
      .run();
  } catch (e) {
    // logging must never be the reason an upload fails
  }
}

async function handle(env, request, user, app) {
  const type = request.headers.get('Content-Type') || '';
  if (!type.includes('multipart/form-data')) {
    return fail(env, request, 415, 'bad_content_type', 'Send the file as multipart/form-data.');
  }

  let form;
  try {
    form = await request.formData();
  } catch {
    return fail(env, request, 400, 'bad_form', 'The upload could not be read.');
  }

  const file = form.get('file');
  if (!file || typeof file === 'string') {
    return fail(env, request, 400, 'missing_file', 'No file in the request.');
  }

  let owner = app;
  if (!owner) {
    const wanted = str(form.get('app') || form.get('appId'), 60);
    if (wanted) {
      const row = await env.d1
        .prepare('SELECT * FROM apps WHERE id = ? AND user_id = ? AND revoked_at IS NULL')
        .bind(wanted, user.id)
        .first();
      if (row) owner = row;
    }
  }

  // .ts ممكن تكون TypeScript أو فيديو؛ لو الامتداد برمجي تبقى كود مش فيديو.
  const video = isVideo(file) && !CODE_EXT.test(String(file.name || ''));
  const title = str(form.get('title'), 120) || String(file.name || 'Core Stream upload').slice(0, 120);
  const requested = parseModes(form.get('modes') || form.get('mode'));
  const category = categoryOf(file, video);
  const modes = modesForCategory(category, requested);

  const size = Number(file.size || 0) || null;
  const mime = file.type || (video ? 'video/mp4' : 'application/octet-stream');

  // الفيديو: الافتراضي يوتيوب دايمًا. درايف خيار متاح لحد ٣ ميجا بالظبط،
  // وفوق كده مفيش خيار تاني خالص. الطلب بيحدد بفورم فيلد videoTarget.
  const wantTarget = str(form.get('videoTarget') || form.get('target'), 20).toLowerCase();
  const videoTarget = video && wantTarget === 'drive' ? 'drive' : 'youtube';
  if (video && videoTarget === 'drive' && Number(size || 0) > VIDEO_DRIVE_MAX) {
    return fail(
      env,
      request,
      400,
      'video_too_large_for_drive',
      `الفيديو أكبر من ${Math.round(VIDEO_DRIVE_MAX / 1048576)} ميجا، فمفيش خيار درايف. ارفعه على يوتيوب.`,
      { size, limit: VIDEO_DRIVE_MAX, choices: ['youtube'] },
    );
  }
  const videoChoices = video ? (Number(size || 0) <= VIDEO_DRIVE_MAX ? ['youtube', 'drive'] : ['youtube']) : null;

  if (video && videoTarget === 'youtube' && !user.google_yt_refresh_enc) {
    return fail(env, request, 409, 'youtube_not_connected', 'Connect YouTube first.');
  }
  if (video && videoTarget === 'drive' && !user.google_refresh_enc) {
    return fail(env, request, 409, 'drive_not_connected', 'Connect Google Drive first.');
  }
  if (!video && !user.google_refresh_enc) {
    return fail(env, request, 409, 'drive_not_connected', 'Connect Google Drive first.');
  }


  let uploaded;
  if (video && videoTarget === 'youtube') {
    uploaded = await g.youtubeUpload(env, user, {
      title,
      description: str(form.get('description'), 4000),
      mime,
      size,
      stream: file.stream(),
      privacy: str(form.get('privacy'), 20) || 'unlisted',
    });
    if (uploaded.error) {
      await logUpload(env, request, user, app, 'video', false, uploaded.error, uploaded.detail, size, mime);
      return fail(env, request, 502, uploaded.error, uploaded.detail || 'YouTube refused the upload.');
    }
    // Keep every video in one playlist so the channel stays organised while the
    // videos themselves remain unlisted and out of search.
    let playlistId = user.playlist_id || null;
    if (!playlistId) {
      const made = await g.youtubeEnsurePlaylist(env, user, 'Core Stream');
      if (made?.id) {
        playlistId = made.id;
        await env.d1
          .prepare('UPDATE users SET playlist_id = ?, updated_at = ? WHERE id = ?')
          .bind(playlistId, now(), user.id)
          .run();
      }
    }
    if (playlistId) await g.youtubePlaylistAdd(env, user, playlistId, uploaded.id);
  } else {
    // درايف: الفيديوهات بتروح مجلد videos وباقي الأنواع مجلداتها.
    const tree = await g.driveEnsureTree(env, user);
    if (tree.error) {
      return fail(env, request, 502, tree.error, 'Drive folders could not be prepared.');
    }
    const folderName = FOLDER_OF[category] || 'other';
    const folderId = tree.folders?.[folderName] || tree.root;
    uploaded = await g.driveUpload(env, user, {
      name: title,
      mime,
      size,
      stream: file.stream(),
      parentId: folderId || undefined,
    });
    if (uploaded.error) {
      return fail(env, request, 502, uploaded.error, uploaded.detail || 'Drive refused the upload.');
    }
    // An image is handed out as a Drive link, so the file has to open for anyone
    // holding that link. Best effort: the upload still succeeds if sharing fails.
    if (category === 'image') await g.driveMakePublic(env, user, uploaded.id);
  }

  const itemId = id('itm');
  const onYouTube = Boolean(video) && videoTarget === 'youtube';
  const meta = {
    thumbnail: onYouTube ? `https://i.ytimg.com/vi/${uploaded.id}/hqdefault.jpg` : null,
    watchUrl: onYouTube ? uploaded.watchUrl : uploaded.viewUrl,
    driveId: onYouTube ? null : uploaded.id,
    driveDownload: onYouTube ? null : uploaded.downloadUrl,
    privacy: onYouTube ? uploaded.privacy : 'drive',
    category,
    videoTarget: video ? videoTarget : null,
    videoChoices,
  };

  await env.d1
    .prepare(
      `INSERT INTO items (id, user_id, app_id, kind, category, source, source_id, title, mime, size, visibility, status, meta, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      itemId,
      user.id,
      owner?.id || null,
      video ? 'video' : 'file',
      category,
      onYouTube ? 'youtube' : 'drive',
      uploaded.id,
      title,
      mime,
      size,
      onYouTube ? uploaded.privacy : 'drive',
      'ready',
      JSON.stringify(meta),
      now(),
      now(),
    )
    .run();

  const item = await env.d1.prepare('SELECT * FROM items WHERE id = ?').bind(itemId).first();
  const links = await createLinks(env, item, modes);
  // الفيديو مالوش مود view، فبناخد توكن المشغل عشان روابط المشغل والمكتبة
  // تطلع بتوكن المشغل نفسه مش توكن التضمين.
  const viewLink = links.find((l) => l.mode === 'view')
    || links.find((l) => l.mode === 'player')
    || links[0];
  const dlLink = links.find((l) => l.mode === 'download') || links[0];
  const imageUrls =
    category === 'image' ? imageLinks(env, { ...item, meta }, viewLink?.token, dlLink?.token) : null;
  const archiveUrls =
    category === 'archive' ? archiveLinks(env, { ...item, meta }, viewLink?.token, dlLink?.token) : null;
  const audioUrls =
    category === 'audio' ? audioLinks(env, { ...item, meta }, viewLink?.token, dlLink?.token) : null;
  const codeUrls =
    category === 'code' ? codeLinks(env, { ...item, meta }, viewLink?.token, dlLink?.token) : null;
  const pdfUrls =
    category === 'pdf' ? pdfLinks(env, { ...item, meta }, viewLink?.token, dlLink?.token) : null;
  const docUrls =
    category === 'doc' ? docLinks(env, { ...item, meta }, viewLink?.token, dlLink?.token) : null;
  const otherUrls = category === 'other' ? fileLinks(env, { ...item, meta }, dlLink?.token) : null;
  const videoUrls =
    category === 'video' ? videoLinks(env, { ...item, meta }, viewLink?.token, dlLink?.token) : null;
  const officeUrls =
    ['design', 'font', 'presentation', 'sheet'].includes(category)
      ? officeLinks(env, { ...item, meta }, viewLink?.token, dlLink?.token)
      : null;
  await bumpUsage(env, user.id, owner?.id || '', 'uploads');
  await logUpload(env, request, user, app, video ? 'video' : 'file', true, '', '', size, mime);

  return ok(
    env,
    request,
    {
      item: {
        id: itemId,
        kind: item.kind,
        category: item.category,
        source: item.source,
        sourceId: item.source_id,
        title: item.title,
        mime: item.mime,
        size: item.size,
        createdAt: item.created_at,
        thumbnail: meta.thumbnail,
      },
      links: links.map((l) => ({ mode: l.mode, token: l.token })),
      ...(imageUrls ? { urls: imageUrls } : {}),
      ...(archiveUrls ? { urls: archiveUrls } : {}),
      ...(audioUrls ? { urls: audioUrls } : {}),
      ...(codeUrls ? { urls: codeUrls } : {}),
      ...(otherUrls ? { urls: otherUrls } : {}),
      ...(videoUrls ? { urls: videoUrls } : {}),
      ...(officeUrls ? { urls: officeUrls } : {}),
      ...(docUrls ? { urls: docUrls } : {}),
      ...(pdfUrls ? { urls: pdfUrls } : {}),
      ...linkPayload(env, links, item),
    },
    201,
  );
}

// POST /v1/upload — signed in user, from the dashboard.
export async function uploadSession(env, request) {
  const keyed = await appFromRequest(env, request);
  const app = keyed?.app || null;
  const user = (await userFromRequest(env, request)) || keyed?.user || null;
  if (app && !appScopes(app).includes('upload')) {
    return fail(env, request, 403, 'scope_missing', 'This key cannot upload.');
  }
  if (!user) return fail(env, request, 401, 'unauthorized', 'Sign in first.');
  return handle(env, request, user, null);
}

// POST /v1/api/upload — a user's own server, with that app's API key.
export async function uploadApiKey(env, request) {
  const found = await appFromRequest(env, request);
  if (!found) return fail(env, request, 401, 'bad_api_key', 'That API key is not valid.');
  return handle(env, request, found.user, found.app);
}
