export const SITE_URL = 'https://yaopportunities.blogspot.com';
export const CONTACT_URL = `${SITE_URL}/p/contact-us.html`;
export const PRIVACY_VERSION = '2026-12-16';

export function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers } });
}

export function responseHeaders(request, env, { html = false } = {}) {
  const headers = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
    'Cross-Origin-Resource-Policy': 'cross-origin',
    'Cache-Control': html ? 'public, max-age=60' : 'no-store',
    'Content-Security-Policy': html
      ? `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors ${allowedParents(env).join(' ')}; base-uri 'none'; form-action 'self'`
      : "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
  };
  if (!html) headers['X-Frame-Options'] = 'DENY';
  return headers;
}

export function allowedParents(env) {
  return String(env.ALLOWED_EMBED_ORIGINS || SITE_URL).split(',').map(v => v.trim()).filter(v => {
    try { const u = new URL(v); return u.protocol === 'https:' && u.origin === v; } catch { return false; }
  });
}

export function requireSameOrigin(request) {
  const origin = request.headers.get('Origin');
  return Boolean(origin && origin === new URL(request.url).origin);
}

export async function readJson(request, maximum = 16000) {
  const type = request.headers.get('Content-Type') || '';
  if (!type.toLowerCase().includes('application/json')) return { error: 'Send a JSON request.', status: 415 };
  const length = Number(request.headers.get('Content-Length') || 0);
  if (Number.isFinite(length) && length > maximum) return { error: 'Request is too large.', status: 413 };
  if (!request.body) return { error: 'Invalid JSON request.', status: 400 };
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maximum) {
        await reader.cancel('request_too_large').catch(() => {});
        return { error: 'Request is too large.', status: 413 };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return { value: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) }; }
  catch { return { error: 'Invalid JSON request.', status: 400 }; }
}

export function text(value, max = 2000) {
  return String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max);
}

export function isValidHttpUrl(value) {
  try { const u = new URL(value); return (u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password; } catch { return false; }
}

export async function sha256Hex(value) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export async function verifyAdmin(request, env) {
  const cookie = request.headers.get('Cookie') || '';
  const match = cookie.match(/(?:^|;\s*)ya_admin=([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/);
  if (!match || !env.SESSION_SECRET) return null;
  const [encoded, signature] = match[1].split('.');
  try {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.SESSION_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
    const sig = fromBase64Url(signature);
    if (!await crypto.subtle.verify('HMAC', key, sig, new TextEncoder().encode(encoded))) return null;
    const payload = JSON.parse(new TextDecoder().decode(fromBase64Url(encoded)));
    if (!payload.exp || payload.exp < Math.floor(Date.now() / 1000) || !payload.csrf) return null;
    return payload;
  } catch { return null; }
}

export async function createAdminCookie(env) {
  const payload = { exp: Math.floor(Date.now() / 1000) + 8 * 60 * 60, csrf: toBase64Url(crypto.getRandomValues(new Uint8Array(24))) };
  const encoded = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.SESSION_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(encoded));
  return { value: `${encoded}.${toBase64Url(new Uint8Array(signature))}`, csrf: payload.csrf };
}

export function sessionCookie(value, maxAge = 28800) {
  return `ya_admin=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;
}

export async function secretMatches(candidate, expected) {
  const a = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(candidate))));
  const b = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(expected))));
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export async function encryptPayload(env, payload) {
  if (!env.REQUEST_ENCRYPTION_KEY) throw new Error('request_encryption_unavailable');
  const raw = fromBase64(env.REQUEST_ENCRYPTION_KEY);
  if (raw.length !== 32) throw new Error('request_encryption_key_invalid');
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(payload)));
  return { iv: toBase64Url(iv), data: toBase64Url(new Uint8Array(cipher)) };
}

export async function decryptPayload(env, ivString, dataString) {
  if (!env.REQUEST_ENCRYPTION_KEY) throw new Error('request_encryption_unavailable');
  const raw = fromBase64(env.REQUEST_ENCRYPTION_KEY);
  if (raw.length !== 32) throw new Error('request_encryption_key_invalid');
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
  const clear = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64Url(ivString) }, key, fromBase64Url(dataString));
  return JSON.parse(new TextDecoder().decode(clear));
}

export function toBase64Url(bytes) {
  let binary = ''; for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}
export function fromBase64Url(value) {
  const base = String(value).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(base + '='.repeat((4 - base.length % 4) % 4)), c => c.charCodeAt(0));
}
function fromBase64(value) {
  try { return Uint8Array.from(atob(value), c => c.charCodeAt(0)); } catch { throw new Error('request_encryption_key_invalid'); }
}

