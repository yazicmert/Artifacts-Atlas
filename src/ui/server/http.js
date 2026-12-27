import crypto from 'node:crypto';

// ---------------------------------------------------------------------------------------
// What every route needs: who may ask, what was sent, and how an answer looks.
//
// A route (routes/*.js) returns what the window gets: a plain object is a 200 with `ok: true`,
// `refuse` a refusal with its code, `answer` anything else. One that wrote to the response
// itself (a picture, an event stream) returns nothing.
// ---------------------------------------------------------------------------------------

const MAX_BODY_CHARS = 128 * 1024 * 1024;

class Answer {
  constructor(status, body) {
    this.status = status;
    this.body = body;
  }
}

export const answer = (status, body) => new Answer(status, body);
export const refuse = (status, error, more = {}) => new Answer(status, { ok: false, error, ...more });

/** An error the app names by a code (`SCAN_CANCELLED`, `BUSY_MOVING: …`) is one it expects. */
export const isErrorCode = (message) => /^[A-Z][A-Z0-9_]+(?::|$)/.test(String(message || ''));

export function sendJson(res, status, payload) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN'
  });
  res.end(JSON.stringify(payload));
}

/** Sends what a route returned. */
export function sendAnswer(res, returned) {
  if (returned === undefined) return;
  if (returned instanceof Answer) sendJson(res, returned.status, returned.body);
  else sendJson(res, 200, { ok: true, ...returned });
}

/** An icon, copied out of an application or an extension. */
export function sendIcon(res, png) {
  res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': png.length, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' });
  res.end(png);
}

export const readJsonBody = (req) =>
  new Promise((resolve, reject) => {
    let data = '';
    // A letter of several bytes may lie across two chunks
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      data += chunk;
      // A selection of a million files is about 30 MB of ids; the window is the only sender
      if (data.length > MAX_BODY_CHARS) {
        reject(new Error('Request payload too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!data.trim()) {
        resolve({});
        return;
      }
      try {
        const body = JSON.parse(data);
        resolve(body && typeof body === 'object' ? body : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });

export function parseCookies(cookieHeader = '') {
  const out = {};
  for (const part of (cookieHeader || '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0) out[part.slice(0, at).trim()] = part.slice(at + 1).trim();
  }
  return out;
}

/** True only when the Host header names loopback exactly (optionally with a numeric port). */
export const isLoopbackHostHeader = (hostHeader) =>
  /^(127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/.test(String(hostHeader || '').trim().toLowerCase());

/** Whether a text is the session's token, compared in constant time. How long a token is is no secret. */
export function tokenCheck(token) {
  const expected = Buffer.from(token);
  return (candidate) => {
    const given = Buffer.from(typeof candidate === 'string' ? candidate : '');
    return given.length > 0 && given.length === expected.length && crypto.timingSafeEqual(given, expected);
  };
}

const LOOPBACK_ADDRESSES = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];
const LOCAL_ORIGINS = ['127.0.0.1', 'localhost', '[::1]'];

function originRefusal(origin) {
  if (!origin) return null;
  try {
    const { hostname, protocol } = new URL(origin);
    return LOCAL_ORIGINS.includes(hostname) || protocol === 'file:' ? null : refuse(403, 'FORBIDDEN_CROSS_ORIGIN_REQUEST');
  } catch {
    return refuse(403, 'INVALID_ORIGIN_HEADER');
  }
}

/**
 * Why a request is turned away, or null. It has to come from this computer and from no other
 * site's page, and every /api/ route but /api/health needs the session's token.
 */
export function requestRefusal(req, url, isValidToken) {
  const remote = req.socket?.remoteAddress || '';
  if (remote && !LOOPBACK_ADDRESSES.includes(remote)) return refuse(403, 'FORBIDDEN_NON_LOOPBACK_CLIENT');
  // DNS rebinding: the name must be exactly a loopback name. Matching its beginning is not
  // enough (`localhost.evil.example` resolves wherever an attacker likes)
  if (!isLoopbackHostHeader(req.headers.host)) return refuse(403, 'FORBIDDEN_HOST_HEADER');
  const refused = originRefusal(req.headers.origin);
  if (refused) return refused;
  if (req.headers['sec-fetch-site'] === 'cross-site') return refuse(403, 'FORBIDDEN_CROSS_SITE_FETCH');
  if (!url.pathname.startsWith('/api/') || url.pathname === '/api/health') return null;
  const token = req.headers['x-atlas-token'] || parseCookies(req.headers.cookie).atlas_token;
  return isValidToken(token) ? null : refuse(401, 'UNAUTHORIZED_LOCAL_API_TOKEN');
}
