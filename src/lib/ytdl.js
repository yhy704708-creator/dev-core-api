// Core Stream — YouTube direct link resolver.
//
// Asks YouTube's player API for one video and returns a fresh playable URL.
// Those URLs are signed and expire in about six hours, which is exactly why the
// scheduled refresh exists and why users get a stable Core Stream link instead
// of a raw googlevideo one.

const PLAYER_API = 'https://www.youtube.com/youtubei/v1/player';
const API_KEY = 'AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8';

// YouTube hands out plain urls to some app clients and asks others to prove they
// are not a bot. No single client is reliable all day, so we try a few in order
// and take the first one that comes back playable.
const CLIENTS = [
  {
    name: 'ANDROID_VR',
    id: '28',
    ua: 'com.google.android.youtube/1.60.19 (Linux; U; Android 12) gzip',
    client: {
      clientName: 'ANDROID_VR', clientVersion: '1.60.19',
      deviceMake: 'Oculus', deviceModel: 'Quest 3', androidSdkVersion: 32,
      osName: 'Android', osVersion: '12', hl: 'en', gl: 'US',
    },
  },
  {
    name: 'IOS',
    id: '5',
    ua: 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_1 like Mac OS X)',
    client: {
      clientName: 'IOS', clientVersion: '20.10.4',
      deviceMake: 'Apple', deviceModel: 'iPhone16,2',
      osName: 'iPhone', osVersion: '18.3.1.22D72', hl: 'en', gl: 'US',
    },
  },
  {
    name: 'ANDROID',
    id: '3',
    ua: 'com.google.android.youtube/20.10.38 (Linux; U; Android 11) gzip',
    client: {
      clientName: 'ANDROID', clientVersion: '20.10.38',
      androidSdkVersion: 30, osName: 'Android', osVersion: '11', hl: 'en', gl: 'US',
    },
  },
  {
    name: 'MWEB',
    id: '2',
    ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Mobile/15E148 Safari/604.1',
    client: { clientName: 'MWEB', clientVersion: '2.20250101.01.00', hl: 'en', gl: 'US' },
  },
];

const UA = 'com.google.android.youtube/1.60.19 (Linux; U; Android 12) gzip';

function isAvc(mime) {
  return /avc1|h264/i.test(String(mime || ''));
}

// Prefer h264 so the browser plays it everywhere, then cap at 1080p: higher
// resolutions arrive as separate video only streams nobody can play alone.
function pickVideo(formats) {
  const mp4 = formats.filter((f) => /video\/mp4/i.test(String(f.mimeType || '')) && f.url);
  if (!mp4.length) return null;
  const avc = mp4.filter((f) => isAvc(f.mimeType));
  const pool = avc.length ? avc : mp4;
  const capped = pool.filter((f) => Number(f.height || 0) <= 1080);
  const list = (capped.length ? capped : pool).slice().sort((a, b) => {
    const h = Number(b.height || 0) - Number(a.height || 0);
    return h !== 0 ? h : Number(b.bitrate || 0) - Number(a.bitrate || 0);
  });
  return list[0] || null;
}

function pickAudio(formats) {
  const audio = formats.filter((f) => /^audio\//i.test(String(f.mimeType || '')) && f.url);
  if (!audio.length) return null;
  // mp4/aac plays in every browser including iPhone; opus in webm does not.
  const aac = audio.filter((f) => /audio\/mp4|m4a/i.test(String(f.mimeType || '')));
  const pool = aac.length ? aac : audio;
  pool.sort((a, b) => Number(b.bitrate || 0) - Number(a.bitrate || 0));
  return pool[0];
}

// Formats that already carry both video and audio: one url, one <video> tag.
function pickProgressive(formats) {
  const both = formats.filter(
    (f) => /video\/mp4/i.test(String(f.mimeType || '')) && f.url && f.audioQuality,
  );
  if (!both.length) return null;
  const avc = both.filter((f) => isAvc(f.mimeType));
  const pool = avc.length ? avc : both;
  pool.sort((a, b) => Number(b.height || 0) - Number(a.height || 0));
  return pool[0];
}

// YouTube wants a stable visitor id on repeat calls, otherwise it starts asking
// for a bot check. One id per deployment is enough.
async function visitorData(env) {
  if (!env?.kv) return null;
  try {
    return await env.kv.get('yt:visitor');
  } catch {
    return null;
  }
}

async function rememberVisitor(env, data) {
  const v = data?.responseContext?.visitorData;
  if (!v || !env?.kv) return;
  try {
    await env.kv.put('yt:visitor', v, { expirationTtl: 604800 });
  } catch {
    /* ignore */
  }
}

async function askPlayer(env, videoId, cfg, visitor) {
  let res;
  try {
    res = await fetch(`${PLAYER_API}?prettyPrint=false`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': cfg.ua,
        'Origin': 'https://www.youtube.com',
        'X-Youtube-Client-Name': cfg.id,
        'X-Youtube-Client-Version': cfg.client.clientVersion,
      },
      body: JSON.stringify({
        context: { client: visitor ? { ...cfg.client, visitorData: visitor } : cfg.client },
        videoId,
        contentCheckOk: true,
        racyCheckOk: true,
      }),
    });
  } catch {
    return { error: 'youtube_unreachable' };
  }
  if (!res.ok) return { error: 'youtube_player_failed', status: res.status };
  try {
    return { data: await res.json() };
  } catch {
    return { error: 'youtube_bad_payload' };
  }
}

function fromPayload(data, videoId) {
  const streaming = data?.streamingData;
  if (!streaming) return null;

  const formats = streaming.formats || [];
  const adaptive = streaming.adaptiveFormats || [];

  const progressive = pickProgressive(formats);
  const video = pickVideo(adaptive) || pickVideo(formats);
  const audio = pickAudio(adaptive);

  const directUrl = progressive?.url || video?.url || null;
  if (!directUrl) return null;

  return {
    // One file that already carries picture and sound. Without it the browser
    // plays a silent video, which is exactly the bug we shipped once.
    progressive: Boolean(progressive?.url),
    directUrl,
    audioUrl: progressive ? null : audio?.url || null,
    mime: progressive?.mimeType || video?.mimeType || 'video/mp4',
    audioMime: audio?.mimeType || null,
    quality: progressive?.qualityLabel || video?.qualityLabel || null,
    expiresIn: Number(streaming.expiresInSeconds || 21600),
    title: data.videoDetails?.title || null,
    duration: data.videoDetails?.lengthSeconds ? Number(data.videoDetails.lengthSeconds) : null,
    author: data.videoDetails?.author || null,
    thumbnail:
      data.videoDetails?.thumbnail?.thumbnails?.slice(-1)?.[0]?.url ||
      (videoId ? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` : null),
  };
}

export async function resolve(env, videoId, opts = {}) {
  const only = String(opts.only || '').toUpperCase();
  const clients = only ? CLIENTS.filter((c) => c.name === only) : CLIENTS;
  const visitor = await visitorData(env);
  let lastError = { error: 'not_playable' };
  let silent = null; // a playable url with no sound, used only if nothing better turns up

  for (const cfg of clients) {
    const out = await askPlayer(env, videoId, cfg, visitor);
    if (out.error) {
      lastError = out;
      continue;
    }

    const data = out.data;
    await rememberVisitor(env, data);

    const status = data?.playabilityStatus?.status;
    if (status && status !== 'OK') {
      lastError = { error: 'not_playable', detail: data?.playabilityStatus?.reason || status };
      continue;
    }

    const picked = fromPayload(data, videoId);
    if (!picked) {
      lastError = { error: 'no_playable_url' };
      continue;
    }
    if (picked.progressive) return picked;
    // Video only. Keep asking the other clients for a file with audio before
    // settling for a mute picture.
    if (!silent) silent = picked;
  }

  if (silent) return silent;
  return lastError;
}
