// Cloudflare D1 helper utilities

export async function first(db, sql, params = []) {
  try {
    const bound = params.length > 0 ? db.prepare(sql).bind(...params) : db.prepare(sql);
    const row = await bound.first();
    return row || undefined;
  } catch (e) {
    console.error('D1.first Error:', e.message, 'SQL:', sql);
    return undefined;
  }
}

export async function all(db, sql, params = []) {
  try {
    const bound = params.length > 0 ? db.prepare(sql).bind(...params) : db.prepare(sql);
    const { results } = await bound.all();
    return results || [];
  } catch (e) {
    console.error('D1.all Error:', e.message, 'SQL:', sql);
    return [];
  }
}

export async function run(db, sql, params = []) {
  try {
    const bound = params.length > 0 ? db.prepare(sql).bind(...params) : db.prepare(sql);
    const result = await bound.run();
    return {
      changes: result.meta?.changes || 0,
      lastInsertRowid: Number(result.meta?.last_row_id || result.lastInsertRowid) || 0
    };
  } catch (e) {
    console.error('D1.run Error:', e.message, 'SQL:', sql);
    throw e;
  }
}

export async function exec(db, sql) {
  try {
    await db.exec(sql);
  } catch (e) {
    console.error('D1.exec Error:', e.message);
    throw e;
  }
}

function buildCorsHeaders(request = null, env = null) {
  const headers = {
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Vary': 'Origin',
  };

  if (request) {
    const origin = request.headers.get('origin');
    if (origin) {
      try {
        const reqOrigin = new URL(request.url).origin;
        const allowedRaw = env?.ALLOWED_ORIGINS || '';
        const allowedList = allowedRaw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        if (origin === reqOrigin || allowedList.includes(origin)) {
          headers['Access-Control-Allow-Origin'] = origin;
          headers['Access-Control-Allow-Credentials'] = 'true';
        }
      } catch {
        // Ignore malformed origin
      }
    }
  }

  return headers;
}

export function json(data, status = 200, request = null, env = null) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...buildCorsHeaders(request, env),
    },
  });
}

export function cors(request = null, env = null) {
  return new Response(null, {
    status: 204,
    headers: {
      ...buildCorsHeaders(request, env),
      'Access-Control-Max-Age': '86400',
    },
  });
}

export async function authenticate(request, env) {
  const authHeader = request.headers.get('authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }
  const token = authHeader.slice(7).trim();
  if (!token || token === 'null' || token === 'undefined') {
    return null;
  }
  const secret = env?.JWT_SECRET;
  if (!secret) {
    console.error('JWT_SECRET is not configured');
    return null;
  }
  try {
    const payload = await verifyJwt(token, secret);
    if (!payload || !payload.id || !payload.role) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

function base64UrlDecode(str) {
  let b64 = str.replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4 !== 0) {
    b64 += '=';
  }
  return atob(b64);
}

// Strict HS256 JWT verification using Web Crypto API
async function verifyJwt(token, secret) {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('Invalid token format');

  const header = JSON.parse(base64UrlDecode(parts[0]));
  if (header?.alg !== 'HS256') throw new Error('Unsupported signing algorithm');

  const payload = JSON.parse(base64UrlDecode(parts[1]));

  // Check expiry
  if (!payload.exp || payload.exp < Math.floor(Date.now() / 1000)) {
    throw new Error('Token expired');
  }

  // Verify signature using Web Crypto API
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify']
  );

  const data = encoder.encode(parts[0] + '.' + parts[1]);
  const sigBinary = base64UrlDecode(parts[2]);
  const signature = Uint8Array.from(sigBinary, (c) => c.charCodeAt(0));

  const valid = await crypto.subtle.verify('HMAC', key, signature, data);
  if (!valid) throw new Error('Invalid signature');

  return payload;
}

// HS256 JWT sign
export async function signJwt(payload, secret, expiresIn = 604800) {
  if (!secret) {
    throw new Error('JWT_SECRET is required to sign tokens');
  }
  const header = { alg: 'HS256', typ: 'JWT' };
  const now = Math.floor(Date.now() / 1000);
  const fullPayload = { ...payload, iat: now, exp: now + expiresIn };

  const encoder = new TextEncoder();
  const headerB64 = btoa(JSON.stringify(header)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const payloadB64 = btoa(JSON.stringify(fullPayload)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(headerB64 + '.' + payloadB64));
  const sigB64 = btoa(String.fromCharCode(...new Uint8Array(signature))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

  return headerB64 + '.' + payloadB64 + '.' + sigB64;
}
