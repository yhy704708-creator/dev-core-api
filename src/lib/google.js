// Core Stream — Google integration: consent, tokens, Drive, YouTube, Sheets.
//
// Access tokens live encrypted in D1 and are refreshed here on demand, so no
// route ever has to think about expiry.

import { seal, open } from './crypto.js';
import { now, kvGet, kvPut, kvDelete, token } from './store.js';

const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const DRIVE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const YT = 'https://www.googleapis.com/youtube/v3';
const YT_UPLOAD = 'https://www.googleapis.com/upload/youtube/v3';
const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';

const STATE_TTL = 600;

// Google refuses to grant the YouTube scopes in the same request as drive.file
// ("scopes that cannot be requested together"), so each family gets its own
// consent round and its own token pair.
const DEFAULT_SCOPES = {
  core: 'openid email profile https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/spreadsheets',
  yt: 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly',
};

export function scopes(env, kind = 'core') {
  const raw = kind === 'yt' ? env.GOOGLE_SCOPES_YT || env.GOOGLE_SCOPES_YOUTUBE : env.GOOGLE_SCOPES_CORE;
  return String(raw || DEFAULT_SCOPES[kind] || '')
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

// Column set per lane, so the two grants never overwrite each other.
function lane(kind) {
  return kind === 'yt'
    ? { access: 'google_yt_access_enc', refresh: 'google_yt_refresh_enc', expires: 'google_yt_expires_at' }
    : { access: 'google_access_enc', refresh: 'google_refresh_enc', expires: 'google_expires_at' };
}

export function configured(env) {
  return Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.GOOGLE_REDIRECT_URI);
}

export function consentUrl(env, state, extra, kind = 'core') {
  const q = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: env.GOOGLE_REDIRECT_URI,
    response_type: 'code',
    access_type: 'offline',
    include_granted_scopes: kind === 'yt' ? 'false' : 'true',
    prompt: 'consent',
    scope: scopes(env, kind).join(' '),
    state,
  });
  if (extra) q.set('login_hint', extra);
  return AUTH + '?' + q.toString();
}

export async function openState(env, userId, kind = 'core') {
  const state = token(24);
  await kvPut(env, 'go:' + state, { userId, kind }, STATE_TTL);
  return state;
}

export async function takeState(env, state) {
  if (!state) return null;
  const raw = await kvGet(env, 'go:' + state);
  if (!raw) return null;
  await kvDelete(env, 'go:' + state);
  return raw;
}

export async function exchangeCode(env, code) {
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: env.GOOGLE_CLIENT_ID,
    client_secret: env.GOOGLE_CLIENT_SECRET,
    redirect_uri: env.GOOGLE_REDIRECT_URI,
    code,
  });
  let res;
  try {
    res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
  } catch {
    return { error: 'google_unreachable' };
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    return { error: data.error || 'google_rejected', detail: data.error_description || null };
  }
  return data;
}

export async function profile(accessToken) {
  try {
    const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: 'Bearer ' + accessToken },
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function refresh(env, user, kind = 'core') {
  const col = lane(kind);
  const refreshToken = await open(env, user[col.refresh]);
  if (!refreshToken) return null;
  const form = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: env.GOOGLE_CLIENT_ID,
    client_secret: env.GOOGLE_CLIENT_SECRET,
    refresh_token: refreshToken,
  });
  let res;
  try {
    res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
  } catch {
    return null;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) return null;

  const accessEnc = await seal(env, data.access_token);
  const expiresAt = now() + Number(data.expires_in || 3600) - 60;
  await env.d1
    .prepare(`UPDATE users SET ${col.access} = ?, ${col.expires} = ?, updated_at = ? WHERE id = ?`)
    .bind(accessEnc, expiresAt, now(), user.id)
    .run();
  user[col.access] = accessEnc;
  user[col.expires] = expiresAt;
  return data.access_token;
}

// Fresh access token, refreshed if it is close to expiry.
export async function accessToken(env, user, kind = 'core') {
  const col = lane(kind);
  if (!user || !user[col.refresh]) return null;
  if (user[col.access] && Number(user[col.expires] || 0) > now() + 30) {
    const live = await open(env, user[col.access]);
    if (live) return live;
  }
  return refresh(env, user, kind);
}

// A call that retries once with a fresh token on 401.
export async function call(env, user, url, init = {}, kind = 'core') {
  let at = await accessToken(env, user, kind);
  if (!at) return { error: 'google_not_connected' };
  const send = (t) => {
    const headers = new Headers(init.headers || {});
    headers.set('Authorization', 'Bearer ' + t);
    return fetch(url, { ...init, headers });
  };
  let res = await send(at);
  if (res.status === 401) {
    at = await refresh(env, user, kind);
    if (!at) return { error: 'google_token_expired' };
    res = await send(at);
  }
  return { res };
}

async function readError(res) {
  const text = await res.text().catch(() => '');
  try {
    const data = JSON.parse(text);
    return data?.error?.message || data?.error_description || text.slice(0, 300);
  } catch {
    return text.slice(0, 300);
  }
}

// ---------- Drive ----------

// Resumable upload: start a session, then stream the bytes into it.
// Google sometimes answers the upload host with a redirect. A plain fetch would
// follow it as a GET and lose the body, so the method and the bytes are carried
// over by hand. Shared by the YouTube and Drive uploaders.
async function followUpload(url, init) {
  let res = await fetch(url, { ...init, redirect: 'manual' });
  let hops = 0;
  while ([301, 302, 303, 307, 308].includes(res.status) && hops < 3) {
    const to = res.headers.get('Location');
    if (!to) break;
    res = await fetch(new URL(to, url).toString(), { ...init, redirect: 'manual' });
    hops += 1;
  }
  return res;
}

export async function driveUpload(env, user, { name, mime, size, stream, parentId }) {
  const meta = { name, mimeType: mime };
  if (parentId) meta.parents = [parentId];

  const start = await call(
    env,
    user,
    `${DRIVE_UPLOAD}/files?uploadType=resumable&fields=id,name,mimeType,size,webViewLink,webContentLink`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'X-Upload-Content-Type': mime,
        ...(size ? { 'X-Upload-Content-Length': String(size) } : {}),
      },
      body: JSON.stringify(meta),
    },
  );
  if (start.error) return start;
  if (!start.res.ok) return { error: 'drive_upload_failed', detail: await readError(start.res) };

  const session = start.res.headers.get('Location');
  if (!session) return { error: 'drive_no_session' };

  const put = await followUpload(session, {
    method: 'PUT',
    headers: { 'Content-Type': mime, ...(size ? { 'Content-Length': String(size) } : {}) },
    body: stream,
    duplex: 'half',
  });
  if (!put.ok) return { error: 'drive_upload_failed', detail: await readError(put) };
  const file = await put.json().catch(() => ({}));
  return {
    id: file.id,
    name: file.name,
    mime: file.mimeType,
    size: file.size ? Number(file.size) : size || null,
    viewUrl: file.webViewLink || `https://drive.google.com/file/d/${file.id}/view`,
    downloadUrl: file.webContentLink || `https://drive.google.com/uc?export=download&id=${file.id}`,
  };
}

export async function driveGet(env, user, fileId) {
  const r = await call(env, user, `${DRIVE}/files/${encodeURIComponent(fileId)}?fields=id,name,mimeType,size,webViewLink,webContentLink`);
  if (r.error) return r;
  if (!r.res.ok) return { error: 'drive_failed', detail: await readError(r.res) };
  return await r.res.json();
}

// Images are handed out as Drive links, so the file itself has to be readable
// by whoever opens that link. Best effort: a failure never breaks the upload.
export async function driveMakePublic(env, user, fileId) {
  const r = await call(env, user, `${DRIVE}/files/${encodeURIComponent(fileId)}/permissions?fields=id`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ role: 'reader', type: 'anyone' }),
  });
  if (r.error) return { error: r.error };
  if (!r.res.ok) return { error: 'drive_permission_failed', detail: await readError(r.res) };
  return { shared: true };
}

export async function driveDelete(env, user, fileId) {
  const r = await call(env, user, `${DRIVE}/files/${encodeURIComponent(fileId)}`, { method: 'DELETE' });
  if (r.error) return r;
  if (!r.res.ok && r.res.status !== 404) return { error: 'drive_delete_failed', detail: await readError(r.res) };
  return { deleted: true };
}

export async function driveEnsureFolder(env, user, name, parentId) {
  const parent = parentId ? ` and '${String(parentId).replace(/'/g, "\\'")}' in parents` : '';
  const q = encodeURIComponent(`name = '${name.replace(/'/g, "\\'")}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false${parent}`);
  const r = await call(env, user, `${DRIVE}/files?q=${q}&fields=files(id,name)&pageSize=1`);
  if (!r.error && r.res.ok) {
    const data = await r.res.json();
    if (data.files?.length) return data.files[0].id;
  }
  const made = await call(env, user, `${DRIVE}/files?fields=id`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name,
      mimeType: 'application/vnd.google-apps.folder',
      ...(parentId ? { parents: [parentId] } : {}),
    }),
  });
  if (made.error) return null;
  if (!made.res.ok) return null;
  const folder = await made.res.json().catch(() => ({}));
  return folder.id || null;
}

// ---------- YouTube ----------

// Resumable upload, then the caller keeps the returned video id.
export async function youtubeUpload(env, user, { title, description, mime, size, stream, privacy = 'unlisted', tags }) {
  const meta = {
    snippet: {
      title: String(title || 'Core Stream video').slice(0, 100),
      description: String(description || '').slice(0, 4900),
      ...(tags ? { tags } : {}),
    },
    status: { privacyStatus: privacy, selfDeclaredMadeForKids: false },
  };

  // The bytes go up on the same token that opened the session, so the session
  // and the upload can never disagree about who is asking.
  let at = await accessToken(env, user, 'yt');
  if (!at) return { error: 'google_not_connected' };
  const openSession = (t) =>
    followUpload(`${YT_UPLOAD}/videos?uploadType=resumable&part=snippet,status`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + t,
        'Content-Type': 'application/json; charset=utf-8',
        'X-Upload-Content-Type': mime,
        'User-Agent': 'CoreStream/1.0',
        ...(size ? { 'X-Upload-Content-Length': String(size) } : {}),
      },
      body: JSON.stringify(meta),
    });
  let start = { res: await openSession(at) };
  if (start.res.status === 401) {
    at = await refresh(env, user, 'yt');
    if (!at) return { error: 'google_token_expired' };
    start = { res: await openSession(at) };
  }
  if (!start.res.ok) {
    const raw = await start.res.text().catch(() => '');
    let reason = '';
    try {
      reason = JSON.parse(raw)?.error?.errors?.[0]?.reason || '';
    } catch {}
    if (reason === 'youtubeSignupRequired') {
      return {
        error: 'youtube_channel_missing',
        detail: 'This Google account has no YouTube channel yet. Open youtube.com, create a channel, then upload again.',
      };
    }
    if (reason === 'quotaExceeded' || start.res.status === 403 && raw.includes('quota')) {
      return {
        error: 'youtube_quota_exceeded',
        detail: 'The daily YouTube upload quota is used up. Uploads work again after midnight Pacific time.',
      };
    }
    const why = raw.slice(0, 300) || 'YouTube refused the upload.';
    return { error: 'youtube_upload_failed', detail: `start ${start.res.status} ${reason || why}`.slice(0, 400) };
  }

  const session = start.res.headers.get('Location');
  if (!session) return { error: 'youtube_no_session' };

  const put = await followUpload(session, {
    method: 'PUT',
    headers: {
      Authorization: 'Bearer ' + at,
      'Content-Type': mime,
      'User-Agent': 'CoreStream/1.0',
      ...(size ? { 'Content-Length': String(size) } : {}),
    },
    body: stream,
    duplex: 'half',
  });
  if (!put.ok) {
    const why = await readError(put);
    return { error: 'youtube_upload_failed', detail: `put ${put.status} ${why}`.slice(0, 400) };
  }
  const video = await put.json().catch(() => ({}));
  if (!video.id) return { error: 'youtube_no_video_id' };
  return {
    id: video.id,
    title: video.snippet?.title || meta.snippet.title,
    privacy: video.status?.privacyStatus || privacy,
    watchUrl: `https://www.youtube.com/watch?v=${video.id}`,
  };
}

export async function youtubeGet(env, user, videoId) {
  const r = await call(env, user, `${YT}/videos?part=snippet,status,contentDetails&id=${encodeURIComponent(videoId)}`, {}, 'yt');
  if (r.error) return r;
  if (!r.res.ok) return { error: 'youtube_failed', detail: await readError(r.res) };
  const data = await r.res.json();
  const v = data.items?.[0];
  if (!v) return { error: 'youtube_not_found' };
  return {
    id: v.id,
    title: v.snippet?.title,
    privacy: v.status?.privacyStatus,
    duration: v.contentDetails?.duration,
    thumbnail: v.snippet?.thumbnails?.high?.url || null,
  };
}

export async function youtubeDelete(env, user, videoId) {
  const r = await call(env, user, `${YT}/videos?id=${encodeURIComponent(videoId)}`, { method: 'DELETE' }, 'yt');
  if (r.error) return r;
  if (!r.res.ok && r.res.status !== 404) return { error: 'youtube_delete_failed', detail: await readError(r.res) };
  return { deleted: true };
}

// ---------- Library layout ----------

// One root folder, one sub folder, then a folder per file family. Everything a
// user uploads lands somewhere predictable instead of a flat mess.
export const FILE_FOLDERS = ['images', 'pdf', 'text', 'html', 'other'];

export async function driveEnsureTree(env, user) {
  const root = await driveEnsureFolder(env, user, 'Core Stream');
  if (!root) return { error: 'drive_root_failed' };
  const inner = (await driveEnsureFolder(env, user, 'Library', root)) || root;

  const folders = {};
  for (const name of FILE_FOLDERS) {
    folders[name] = (await driveEnsureFolder(env, user, name, inner)) || inner;
  }
  return { root, inner, folders };
}

// A playlist keeps the channel tidy: videos stay unlisted and never show up in
// search, but they all sit in one list the user can find again.
export async function youtubeEnsurePlaylist(env, user, title = 'Core Stream') {
  const r = await call(
    env,
    user,
    `${YT}/playlists?part=snippet,status`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        snippet: { title, description: 'Uploaded from Core Stream' },
        status: { privacyStatus: 'unlisted' },
      }),
    },
    'yt',
  );
  if (r.error) return r;
  if (!r.res.ok) return { error: 'youtube_playlist_failed', detail: await readError(r.res) };
  const data = await r.res.json().catch(() => ({}));
  return { id: data.id || null };
}

export async function youtubePlaylistAdd(env, user, playlistId, videoId) {
  if (!playlistId || !videoId) return { error: 'missing_ids' };
  const r = await call(
    env,
    user,
    `${YT}/playlistItems?part=snippet`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        snippet: { playlistId, resourceId: { kind: 'youtube#video', videoId } },
      }),
    },
    'yt',
  );
  if (r.error) return r;
  if (!r.res.ok) return { error: 'youtube_playlist_add_failed', detail: await readError(r.res) };
  return { added: true };
}

// ---------- Sheets ----------

export async function sheetsAppend(env, user, spreadsheetId, range, values) {
  const url = `${SHEETS}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`;
  const r = await call(env, user, url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ values }),
  });
  if (r.error) return r;
  if (!r.res.ok) return { error: 'sheets_failed', detail: await readError(r.res) };
  return await r.res.json();
}

export async function sheetsCreate(env, user, title) {
  const r = await call(env, user, SHEETS, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ properties: { title } }),
  });
  if (r.error) return r;
  if (!r.res.ok) return { error: 'sheets_failed', detail: await readError(r.res) };
  return await r.res.json();
}
