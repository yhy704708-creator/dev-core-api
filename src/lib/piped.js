// Core Stream — Piped fallback.
//
// Piped instances expose /streams/<id> with plain googlevideo urls. The live
// list moves around, so it is discovered from the official directory and cached
// in KV. Everything here is best effort: one instance at a time, short timeout,
// move on.

import { now, kvGet, kvPut } from './store.js';

const DIRECTORY = 'https://piped-instances.kavin.rocks/';
const LIST_TTL = 6 * 3600;
const TRY_TIMEOUT = 3000;

// Used when the directory itself is unreachable.
const FALLBACK = [
  'https://pipedapi.kavin.rocks',
  'https://pipedapi.adminforge.de',
  'https://api.piped.private.coffee',
  'https://pipedapi.ducks.party',
  'https://pipedapi.drgns.space',
  'https://pipedapi.owo.si',
  'https://pipedapi.reallyaweso.me',
  'https://pipedapi.leptons.xyz',
  'https://pipedapi.nosebs.ru',
  'https://pipedapi.orangenet.cc',
  'https://api.piped.yt',
  'https://piped-api.privacy.com.de',
];

export function enabled(env) {
  return String(env.PIPED_ENABLED ?? '1') !== '0';
}

export async function instances(env) {
  const cached = await kvGet(env, 'piped:list');
  if (cached && Array.isArray(cached.list) && Number(cached.at || 0) > now() - LIST_TTL) {
    return cached.list;
  }

  let list = [];
  try {
    const res = await fetch(DIRECTORY, { headers: { Accept: 'application/json' } });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data)) {
        list = data
          .filter((i) => i && i.api_url && !i.cfn && Number(i.uptime_24h ?? 100) > 50)
          .sort((a, b) => Number(b.uptime_24h || 0) - Number(a.uptime_24h || 0))
          .map((i) => String(i.api_url).replace(/\/+$/, ''));
      }
    }
  } catch {
    // directory down, fall through to the static list
  }
  if (!list.length) list = FALLBACK;
  await kvPut(env, 'piped:list', { list, at: now() });
  return list;
}

function expiryOf(url) {
  try {
    const u = new URL(url);
    const exp = Number(u.searchParams.get('expire'));
    if (exp > 0) return exp;
    const ei = u.searchParams.get('ei');
    if (ei) return 0;
  } catch {
    // ignore
  }
  return 0;
}

function pick(videoStreams) {
  const usable = (videoStreams || []).filter((s) => s && s.url && /mp4|mpeg_4/i.test(String(s.format || s.mimeType || '')));
  const progressive = usable.filter((s) => !s.videoOnly);
  const pool = progressive.length ? progressive : usable;
  if (!pool.length) return null;
  return pool.sort((a, b) => Number(b.height || 0) - Number(a.height || 0))[0];
}

async function ask(api, videoId) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TRY_TIMEOUT);
  try {
    const res = await fetch(`${api}/streams/${encodeURIComponent(videoId)}`, {
      headers: { Accept: 'application/json', 'User-Agent': 'CoreStream/1.0' },
      signal: ctrl.signal,
    });
    if (!res.ok) return { ok: false, status: 'http_' + res.status };
    const data = await res.json().catch(() => null);
    if (!data) return { ok: false, status: 'bad_json' };
    if (data.error) return { ok: false, status: String(data.error).slice(0, 60) };
    const stream = pick(data.videoStreams);
    if (!stream) return { ok: false, status: 'no_stream' };
    return {
      ok: true,
      status: 'ok',
      url: stream.url,
      mime: stream.mimeType || 'video/mp4',
      height: Number(stream.height || 0),
      title: data.title || null,
      expiresAt: expiryOf(stream.url),
    };
  } catch (err) {
    return { ok: false, status: err?.name === 'AbortError' ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}

// Tries every known instance in order and stops at the first playable url.
export async function resolveViaPiped(env, videoId) {
  const list = await instances(env);
  for (const api of list) {
    const got = await ask(api, videoId);
    if (got.ok) return { ...got, source: api };
  }
  return { ok: false, error: 'piped_failed' };
}

// Same loop, but reports what each instance said. Used by the diagnostic route.
export async function probePiped(env, videoId) {
  const list = await instances(env);
  const rows = [];
  for (const api of list) {
    const started = Date.now();
    const got = await ask(api, videoId);
    rows.push({
      instance: api,
      ok: Boolean(got.ok),
      status: got.status,
      url: got.ok ? String(got.url).slice(0, 120) : null,
      ms: Date.now() - started,
    });
    if (got.ok) break;
  }
  return rows;
}
