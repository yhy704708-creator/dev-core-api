// Core Stream — at-rest encryption for Google tokens.
//
// Tokens never leave the Worker in clear text and never sit in D1 in clear text.
// AES-GCM with a 32 byte key from the TOKEN_KEY secret.

import { b64url, fromB64url } from './store.js';

const enc = new TextEncoder();
const dec = new TextDecoder();

async function key(env) {
  const raw = String(env.TOKEN_KEY || '');
  if (!raw) throw new Error('TOKEN_KEY_MISSING');
  let bytes;
  try {
    bytes = fromB64url(raw);
  } catch {
    bytes = enc.encode(raw);
  }
  if (bytes.length !== 32) {
    // Accept any passphrase by hashing it to 32 bytes, so a plain secret still works.
    const bits = await crypto.subtle.digest('SHA-256', bytes);
    bytes = new Uint8Array(bits);
  }
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function seal(env, text) {
  if (!text) return null;
  const k = await key(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const bits = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, enc.encode(String(text)));
  return 'v1.' + b64url(iv) + '.' + b64url(new Uint8Array(bits));
}

export async function open(env, payload) {
  if (!payload) return null;
  const parts = String(payload).split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return null;
  try {
    const k = await key(env);
    const bits = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromB64url(parts[1]) },
      k,
      fromB64url(parts[2]),
    );
    return dec.decode(bits);
  } catch {
    return null;
  }
}
