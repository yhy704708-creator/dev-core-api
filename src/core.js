// Core Account integration. This worker is an OAuth client of Core Account:
// the client secret lives here and never reaches the browser.

const AUTHORIZE = 'https://core-account.yhy704708.workers.dev/oauth/authorize';
const TOKEN = 'https://core-account.yhy704708.workers.dev/oauth/token';
const USERINFO = 'https://core-account.yhy704708.workers.dev/oauth/userinfo';

export function coreConfig(env) {
  const clientId = env.CORE_CLIENT_ID || '';
  const clientSecret = env.CORE_CLIENT_SECRET || '';
  const siteUrl = (env.SITE_URL || 'https://dev.core.kz.ci').replace(/\/+$/, '');
  return { clientId, clientSecret, siteUrl, ready: Boolean(clientId && clientSecret) };
}

// The URI registered in Core Account. Kept as a variable so the site can own
// the callback URL while this worker still does the exchange.
export function redirectUri(env) {
  const explicit = env.CORE_REDIRECT_URI || '';
  if (explicit) return explicit;
  const site = (env.SITE_URL || 'https://dev.core.kz.ci').replace(/\/+$/, '');
  return site + '/auth/callback';
}

export function authorizeUrl(env, state) {
  const { clientId } = coreConfig(env);
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri(env),
    response_type: 'code',
    scope: 'openid profile',
    state
  });
  return AUTHORIZE + '?' + params.toString();
}

// Returns { ok: true, tokens } or { ok: false, error, status, detail }.
export async function exchangeCode(env, code) {
  const { clientId, clientSecret } = coreConfig(env);
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: redirectUri(env),
    code
  });

  let res;
  try {
    res = await fetch(TOKEN, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body
    });
  } catch {
    return { ok: false, error: 'core_unreachable', status: 502 };
  }

  const raw = await res.text();
  let data = null;
  try { data = JSON.parse(raw); } catch { data = null; }

  if (!res.ok || !data || !data.access_token) {
    return { ok: false, error: 'token_rejected', status: res.status, detail: data || raw.slice(0, 200) };
  }
  return { ok: true, tokens: data };
}

export async function userinfo(accessToken) {
  try {
    const res = await fetch(USERINFO, {
      headers: { authorization: 'Bearer ' + accessToken, accept: 'application/json' }
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || !data.sub) return null;
    return {
      sub: data.sub,
      username: data.username || null,
      name: data.name || data.username || null,
      picture: data.picture || null
    };
  } catch {
    return null;
  }
}
