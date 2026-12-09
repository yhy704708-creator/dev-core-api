// Core Stream — ask the resolver box for playable urls.
//
// YouTube refuses the Worker's own address ("sign in to confirm you're not a
// bot"), so when RENDER_RESOLVER_URL is set the Worker asks that service
// instead. Without it we fall back to the in Worker extractor.

import { resolve as resolveLocal } from './ytdl.js';
import { resolveViaCobalt } from './cobalt.js';
import { resolveViaPiped, enabled as pipedEnabled } from './piped.js';

const CACHE_HIT_TIMEOUT = 25000;

export function configured(env) {
  return Boolean(env.RENDER_RESOLVER_URL);
}

function clean(value) {
  return String(value || '').replace(/\/+$/, '');
}

// One shape for both paths: { formats: [...], expiresAt, title }
function nowSec() {
  return Math.floor(Date.now() / 1000);
}

export async function resolveMedia(env, videoId, opts = {}) {
  if (configured(env)) {
    const url = clean(env.RENDER_RESOLVER_URL) + '/resolve';
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), CACHE_HIT_TIMEOUT);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Resolver-Token': String(env.RENDER_RESOLVER_TOKEN || ''),
        },
        body: JSON.stringify({ videoId }),
        signal: ctrl.signal,
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && Array.isArray(data.formats) && data.formats.length) {
        return {
          ok: true,
          source: 'resolver',
          title: data.title,
          expiresAt: Number(data.expiresAt) || 0,
          formats: data.formats,
        };
      }
      return { ok: false, error: 'resolver_failed', detail: data.detail || res.status };
    } catch (err) {
      return { ok: false, error: 'resolver_unreachable', detail: String(err).slice(0, 120) };
    } finally {
      clearTimeout(timer);
    }
  }

  const local = await resolveLocal(env, videoId, opts);
  if (local.error) {
    // Layer two: Piped. Its instances live on their own addresses, so when
    // YouTube snubs this worker one of them can still hand back a playable url.
    if (pipedEnabled(env)) {
      const viaPiped = await resolveViaPiped(env, videoId);
      if (viaPiped.ok) {
        return {
          ok: true,
          source: 'piped:' + viaPiped.source,
          title: viaPiped.title,
          expiresAt: Number(viaPiped.expiresAt) || nowSec() + Number(env.DIRECT_LINK_TTL_HOURS || 4) * 3600,
          formats: [
            {
              itag: 'piped',
              mimeType: viaPiped.mime || 'video/mp4',
              qualityLabel: viaPiped.height ? viaPiped.height + 'p' : 'auto',
              height: viaPiped.height || 0,
              url: viaPiped.url,
              size: 0,
            },
          ],
        };
      }
    }

    // Last resort: a community cobalt instance. It answers with a ready made
    // file url, which is all we need, and costs nothing when it is down.
    if (String(env.COBALT_ENABLED ?? '1') !== '0') {
      const viaCobalt = await resolveViaCobalt(env, videoId, {});
      if (viaCobalt.url) {
        return {
          ok: true,
          source: 'cobalt',
          title: null,
          expiresAt: Number(env.DIRECT_LINK_TTL_HOURS || 4) * 3600 + nowSec(),
          formats: [
            {
              itag: 'cobalt',
              mimeType: 'video/mp4',
              qualityLabel: 'auto',
              height: 0,
              url: viaCobalt.url,
              size: 0,
            },
          ],
        };
      }
    }
    return { ok: false, error: local.error, detail: local.detail };
  }
  return {
    ok: true,
    source: 'worker',
    title: local.title,
    expiresAt: Number(local.expiresAt) || 0,
    formats: [
      {
        url: local.directUrl,
        mime: local.mime,
        height: Number(String(local.quality || '').replace(/\D/g, '')) || null,
        audio: Boolean(local.progressive),
        video: true,
        progressive: Boolean(local.progressive),
        expiresAt: Number(local.expiresAt) || 0,
      },
      // YouTube hands app clients a picture without sound. The sound arrives as
      // its own track, and the player joins the two.
      ...(local.audioUrl
        ? [{
            url: local.audioUrl,
            mime: local.audioMime || 'audio/mp4',
            height: null,
            audio: true,
            video: false,
            expiresAt: Number(local.expiresAt) || 0,
          }]
        : []),
    ],
  };
}

// Pick the best playable stream: progressive mp4 first (one file, sound
// included), then the tallest video only track.
export function pickFormat(formats, wantHeight) {
  const usable = (formats || []).filter((f) => f && f.url && /^https?:/i.test(f.url));
  if (!usable.length) return null;
  const mp4 = usable.filter((f) => /mp4/i.test(String(f.mime || f.ext || '')));
  const pool = mp4.length ? mp4 : usable;
  const progressive = pool.filter((f) => f.audio && f.video);
  const heightOf = (f) => Number(f.height) || 0;

  if (wantHeight) {
    const exact = pool
      .filter((f) => heightOf(f) && heightOf(f) <= Number(wantHeight))
      .sort((a, b) => heightOf(b) - heightOf(a));
    if (exact.length) return exact[0];
  }
  if (progressive.length) {
    return progressive.sort((a, b) => heightOf(b) - heightOf(a))[0];
  }
  return pool.sort((a, b) => heightOf(b) - heightOf(a))[0];
}
