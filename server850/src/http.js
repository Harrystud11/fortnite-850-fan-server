import { HttpError } from './errors.js';

const MAX_BODY_BYTES = 64 * 1024;

/** Match "METHOD /path/:param" patterns against request paths. */
export function createRouter() {
  const routes = [];
  const add = (method, pattern, handler) => {
    const parts = pattern.split('/').filter(Boolean);
    routes.push({ method, pattern, parts, handler });
  };

  return {
    get: (pattern, handler) => add('GET', pattern, handler),
    post: (pattern, handler) => add('POST', pattern, handler),
    patch: (pattern, handler) => add('PATCH', pattern, handler),
    delete: (pattern, handler) => add('DELETE', pattern, handler),
    match(method, pathname) {
      const segments = pathname.split('/').filter(Boolean);
      for (const route of routes) {
        if (route.method !== method || route.parts.length !== segments.length) continue;
        const params = {};
        let ok = true;
        for (let i = 0; i < route.parts.length; i += 1) {
          const part = route.parts[i];
          if (part.startsWith(':')) {
            try {
              params[part.slice(1)] = decodeURIComponent(segments[i]);
            } catch {
              throw new HttpError(400, 'BAD_REQUEST', 'Invalid URL encoding in the request path.');
            }
          } else if (part !== segments[i]) {
            ok = false;
            break;
          }
        }
        if (ok) return { route, params };
      }
      return null;
    },
  };
}

/** Read a JSON object body. An empty body counts as {}. */
export async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      throw new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.');
    }
    chunks.push(chunk);
  }
  if (size === 0) return {};
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (text.length === 0) return {};
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new HttpError(400, 'INVALID_JSON', 'Request body must be valid JSON.');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(400, 'INVALID_BODY', 'Request body must be a JSON object.');
  }
  return parsed;
}

/** Read a non-negative whole number from a query parameter. */
export function parseIntParam(raw, name, { def = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (raw === null || raw === undefined || raw === '') return def;
  if (!/^\d+$/.test(raw)) {
    throw new HttpError(400, 'VALIDATION_ERROR', `${name} must be a whole number, 0 or more.`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value > max) {
    throw new HttpError(400, 'VALIDATION_ERROR', `${name} is out of range.`);
  }
  return value;
}

export function sendJson(res, status, body) {
  if (res.writableEnded || res.destroyed) return;
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(payload);
}

export function sendHtml(res, status, html) {
  if (res.writableEnded || res.destroyed) return;
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': Buffer.byteLength(html),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  res.end(html);
}
