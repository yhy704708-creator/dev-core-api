// Core Stream — Cobalt fallback.
//
// Cobalt is a public "give me the media file" API. Several community instances
// run it, and they come and go, so we keep a list and walk it in order. Every
// entry answers the same shape:
//   { status: "tunnel" | "redirect" | "picker", url }   -> good
//   { status: "error", error: { code } }                -> skip, next one
// Anything that answers with html or nothing is a frontend, not an api, and is
// skipped just as fast.

const TIMEOUT_MS = 6000;

// Ordered by how likely they are to answer without a browser check.
export const INSTANCES = [
  'https://cobalt-api.meowing.de',
  'https://nuko-c.meowing.de',
  'https://api.canine.tools',
  'https://cobalt-api.kwiatekmiki.com',
  'https://api.cobalt.best',
  'https://co.eepy.today',
  'https://cobalt.zigao.wang',
  'https://cobalt.api.timelessnesses.me',
  'https://dl.khyerdev.ru',
];

const QUALITY = { 2160: '2160', 1440: '1440', 1080: '1080', 720: '720', 480: '480', 360: '360' };

async function ask(env, base, videoId, quality) {
  const body = {
    url: `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
    videoQuality: QUALITY[Number(quality)] || '720',
    filenameStyle: 'basic',
    downloadMode: 'auto',
  };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(base.replace(/\/+$/, '') + '/', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0 (compatible; CoreStream/1.0)',
      },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });

    const type = res.headers.get('content-type') || '';
    if (!type.includes('json')) {
      return { ok: false, code: `not_an_api:${res.status}` };
    }
    const data = await res.json();
    if (data?.status === 'error') {
      return { ok: false, code: data?.error?.code || 'error' };
    }
    if (data?.url) {
      return { ok: true, url: data.url, kind: data.status || 'tunnel', filename: data.filename || null };
    }
    if (data?.status === 'picker' && Array.isArray(data.picker) && data.picker[0]?.url) {
      return { ok: true, url: data.picker[0].url, kind: 'picker', filename: null };
    }
    return { ok: false, code: 'no_url' };
  } catch (err) {
    return { ok: false, code: err?.name === 'AbortError' ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}

// Walk the list until one hands back a real url.
export async function resolveViaCobalt(env, videoId, { quality, budgetMs = 12000 } = {}) {
  const started = Date.now();
  const tried = [];
  for (const base of INSTANCES) {
    if (Date.now() - started > budgetMs) break;
    const out = await ask(env, base, videoId, quality);
    if (out.ok) return { url: out.url, source: base, kind: out.kind, filename: out.filename, tried };
    tried.push({ instance: base, error: out.code });
  }
  return { error: 'cobalt_failed', tried };
}

// Full report for the diagnostic endpoint.
export async function probeCobalt(env, videoId, quality) {
  const rows = [];
  for (const base of INSTANCES) {
    const t = Date.now();
    const out = await ask(env, base, videoId, quality);
    rows.push({
      instance: base,
      ok: Boolean(out.ok),
      status: out.ok ? out.kind : out.code,
      url: out.ok ? String(out.url).slice(0, 120) : null,
      ms: Date.now() - t,
    });
  }
  return rows;
}
