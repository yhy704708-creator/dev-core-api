// Identifier helpers. Everything is generated server-side; nothing is guessable.

const HEX = '0123456789abcdef';

export function randomHex(bytes = 16) {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  let out = '';
  for (const b of buf) out += HEX[b >> 4] + HEX[b & 15];
  return out;
}

export function uuid() {
  return crypto.randomUUID();
}

export function clientId() {
  return 'dc_' + randomHex(12);
}

export function clientSecret() {
  return 'dcs_' + randomHex(24);
}

export function authCode() {
  return 'dcac_' + randomHex(20);
}

// SHA-256 hex, used for secrets and PKCE S256 challenges.
export async function sha256Hex(input) {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// SHA-256 base64url, which is what PKCE S256 actually specifies (RFC 7636).
export async function sha256Base64Url(input) {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', data);
  const bytes = new Uint8Array(digest);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function today() {
  return new Date().toISOString().slice(0, 10);
}
