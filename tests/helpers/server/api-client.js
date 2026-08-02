// HTTP client for API tests against the in-process server. Built on node:http
// so a test controls every header (Origin, Content-Type, the expected-user
// header, the stub session header) and can send raw, malformed bodies.
// Each method resolves to { status, headers, body } with lower-case header
// names; body is parsed JSON when the response is JSON, otherwise text.
// @spec DATA-API-005, DATA-API-006, DATA-API-007, DATA-NAME-013

import { randomUUID } from 'node:crypto';
import http from 'node:http';

const NON_MUTATING = new Set(['GET', 'HEAD', 'OPTIONS']);

/** URL collection name: kebab-case of the store collection (careNavigators -> care-navigators). */
export function collectionPath(collection) {
  return collection.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
}

function withQuery(path, query) {
  if (!query) return path;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    params.set(key, Array.isArray(value) ? value.join(',') : String(value));
  }
  const qs = params.toString();
  if (!qs) return path;
  return `${path}${path.includes('?') ? '&' : '?'}${qs}`;
}

function cleanHeaders(headers) {
  const out = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    // Later keys override earlier ones case-insensitively; null removes the header.
    for (const existing of Object.keys(out)) if (existing.toLowerCase() === name.toLowerCase()) delete out[existing];
    if (value !== null) out[name] = value;
  }
  return out;
}

function parseBody(text, contentType) {
  if (text === '') return null;
  if (/\bjson\b/i.test(contentType ?? '')) {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  return text;
}

/**
 * Sends one request on a connection of its own. The request asks the server
 * to keep the connection open, and the client closes it once the response
 * has ended or failed: on the development machine a connection the server
 * closes right after a response over 64 KB sometimes loses the rest of the
 * response and is reset after about 19 s (data-platform design, Test seams:
 * API test client). A caller's Connection header still wins.
 * @spec DATA-SEAM-015
 * @param {string} baseUrl
 * @param {string} method
 * @param {string} path
 * @param {{ headers?: object, payload?: string | Buffer }} [options]
 * @returns {Promise<{ status: number, headers: object, body: any, text: string }>}
 */
export function sendRequest(baseUrl, method, path, { headers = {}, payload } = {}) {
  const url = new URL(path, baseUrl);
  const finalHeaders = cleanHeaders({ Connection: 'keep-alive', ...headers });
  if (payload !== undefined) finalHeaders['Content-Length'] = Buffer.byteLength(payload);
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers: finalHeaders, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('error', (error) => {
        res.socket?.destroy();
        reject(error);
      });
      res.on('end', () => {
        res.socket?.destroy();
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode, headers: { ...res.headers }, body: parseBody(text, res.headers['content-type']), text });
      });
    });
    req.on('error', (error) => {
      req.destroy();
      reject(error);
    });
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

/**
 * @param {string} baseUrl e.g. http://127.0.0.1:54321
 * @param {{ userId?: string, origin?: string, expectedUserId?: string, sessionHeader?: string }} [options]
 */
export function createApiClient(baseUrl, { userId, origin = baseUrl, expectedUserId = userId, sessionHeader = 'X-Test-User' } = {}) {
  function defaultHeaders(method) {
    const headers = {};
    if (userId) headers[sessionHeader] = userId;
    if (expectedUserId) headers['X-Groundline-Expected-User'] = expectedUserId;
    if (!NON_MUTATING.has(method)) {
      headers.Origin = origin;
      headers['Content-Type'] = 'application/json';
    }
    return headers;
  }

  /**
   * Full control: header values of null remove a default header.
   * @param {string} method
   * @param {string} path
   * @param {{ body?: any, rawBody?: string | Buffer, headers?: object, omitOrigin?: boolean, contentType?: string | null, query?: object }} [options]
   */
  async function raw(method, path, { body, rawBody, headers = {}, omitOrigin = false, contentType, query } = {}) {
    const m = method.toUpperCase();
    const merged = { ...defaultHeaders(m) };
    if (omitOrigin) delete merged.Origin;
    if (contentType === null) delete merged['Content-Type'];
    else if (contentType !== undefined) merged['Content-Type'] = contentType;
    else if (NON_MUTATING.has(m) && (body !== undefined || rawBody !== undefined)) merged['Content-Type'] = 'application/json';
    let payload;
    if (rawBody !== undefined) payload = rawBody;
    else if (body !== undefined) payload = JSON.stringify(body);
    const res = await sendRequest(baseUrl, m, withQuery(path, query), { headers: { ...merged, ...headers }, payload });
    return { status: res.status, headers: res.headers, body: res.body, text: res.text };
  }

  async function get(path, { headers, query } = {}) {
    return raw('GET', path, { headers, query });
  }

  /**
   * A create or action. idempotencyKey: null sends no Idempotency-Key header.
   * The key used is returned so a test can replay it.
   */
  async function post(path, body, { idempotencyKey = randomUUID(), headers = {} } = {}) {
    const res = await raw('POST', path, {
      body,
      headers: { ...(idempotencyKey === null ? {} : { 'Idempotency-Key': idempotencyKey }), ...headers },
    });
    return { ...res, idempotencyKey };
  }

  function action(collection, id, name, body, opts) {
    return post(`/api/${collectionPath(collection)}/${encodeURIComponent(id)}/actions/${name}`, body, opts);
  }

  function bulk(collection, name, body, opts) {
    return post(`/api/${collectionPath(collection)}/actions/${name}`, body, opts);
  }

  function create(collection, body, opts) {
    return post(`/api/${collectionPath(collection)}`, body, opts);
  }

  /** A read-only query: POST .../queries/<name>, no Idempotency-Key. */
  function query(collection, name, body, { headers } = {}) {
    return raw('POST', `/api/${collectionPath(collection)}/queries/${name}`, { body, headers });
  }

  return { baseUrl, userId, origin, get, post, create, action, bulk, query, raw };
}
