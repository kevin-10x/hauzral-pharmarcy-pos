// Database & auth helper utilities (compatible with Node.js and Cloudflare Workers)

import { VERIFIED_SESSION } from '../security/identity.js';

export function getJwtSecret(env) {
  const secret=env?.JWT_SECRET;
  if(typeof secret!=='string'||secret.length<32) throw new Error('Legacy token signing is unavailable.');
  return secret;
}

export function isDemoMode(env) {
  const flag = env?.DEMO_MODE ?? (typeof process !== 'undefined' ? process.env?.DEMO_MODE : undefined);
  return String(flag).toLowerCase() === 'true';
}

export async function first(db, sql, params = []) {
  try {
    const bound = params.length > 0 ? db.prepare(sql).bind(...params) : db.prepare(sql);
    const row = await bound.first();
    return row || undefined;
  } catch (e) {
    throw new Error('Database read failed');
  }
}

export async function all(db, sql, params = []) {
  try {
    const bound = params.length > 0 ? db.prepare(sql).bind(...params) : db.prepare(sql);
    const { results } = await bound.all();
    return results || [];
  } catch (e) {
    throw new Error('Database read failed');
  }
}

export async function run(db, sql, params = []) {
  try {
    const bound = params.length > 0 ? db.prepare(sql).bind(...params) : db.prepare(sql);
    const result = await bound.run();
    return {
      changes: result.meta?.changes || 0,
      lastInsertRowid: Number(result.meta?.last_row_id || result.lastInsertRowid) || 0,
    };
  } catch (e) {
    throw new Error('Database write failed');
  }
}

export async function exec(db, sql) {
  try {
    await db.exec(sql);
  } catch (e) {
    throw new Error('Database operation failed');
  }
}

export function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

export function cors(request) {
  const headers = {
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
  };
  const origin = request?.headers?.get?.('origin');
  if (origin && request?.url) {
    try {
      const originUrl = new URL(origin);
      const reqUrl = new URL(request.url);
      if (originUrl.host === reqUrl.host) {
        headers['Access-Control-Allow-Origin'] = origin;
        headers['Vary'] = 'Origin';
      }
    } catch {
      // Ignore malformed Origin
    }
  }
  return new Response(null, { status: 204, headers });
}

export async function authenticate(request, env) {
  return env?.[VERIFIED_SESSION] ?? null;
}

function base64UrlDecode(str) {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(str.length / 4) * 4, '=');
  return atob(padded);
}

function base64UrlEncode(str) {
  return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function verifyJwt(token, secret) {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('Invalid token');

  const header = JSON.parse(base64UrlDecode(parts[0]));
  if (!header || header.alg !== 'HS256') throw new Error('Unsupported token algorithm');

  const payload = JSON.parse(base64UrlDecode(parts[1]));
  if (!Number.isInteger(payload.exp) || payload.exp <= Math.floor(Date.now() / 1000)) {
    throw new Error('Token expired');
  }

  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify']
  );

  const data = encoder.encode(parts[0] + '.' + parts[1]);
  const signature = Uint8Array.from(base64UrlDecode(parts[2]), (c) => c.charCodeAt(0));

  const valid = await crypto.subtle.verify('HMAC', key, signature, data);
  if (!valid) throw new Error('Invalid signature');

  return payload;
}

export async function signJwt(payload, secret, expiresIn = 604800) {
  const header = { alg: 'HS256', typ: 'JWT' };
  const now = Math.floor(Date.now() / 1000);
  const fullPayload = { ...payload, iat: now, exp: now + expiresIn };

  const encoder = new TextEncoder();
  const headerB64 = base64UrlEncode(JSON.stringify(header));
  const payloadB64 = base64UrlEncode(JSON.stringify(fullPayload));

  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(headerB64 + '.' + payloadB64));
  const sigB64 = base64UrlEncode(String.fromCharCode(...new Uint8Array(signature)));

  return headerB64 + '.' + payloadB64 + '.' + sigB64;
}

export function isMeaningfulAllergy(allergies) {
  if (!allergies || typeof allergies !== 'string') return false;
  const normalized = allergies.trim().toLowerCase().replace(/[.,;]+$/g, '');
  if (!normalized) return false;
  const placeholders = new Set([
    'none',
    'none known',
    'no known allergies',
    'no known drug allergies',
    'nkda',
    'n/a',
    'na',
    'nil',
    'no',
    '-',
    'unknown',
    'not known',
  ]);
  return !placeholders.has(normalized);
}
