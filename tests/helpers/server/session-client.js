// Session-cookie client for API tests against the real IAM component
// (sub-slice 2b). It signs in through POST /api/auth/login, keeps the
// `groundline.sid` cookie the server sets, and sends it with the
// X-Groundline-Expected-User header on every later request, the way the
// browser data layer does (identity-access design, Sessions, Client behavior).
//
// Built on the platform's api-client: the session header slot of
// createApiClient carries the Cookie header, so every request helper of that
// client (get, post, raw, create, action, bulk, query) sends the cookie.
// Each method resolves to { status, headers, body, text } with lower-case
// header names.
//
// Test data only: no account below is real.
// @spec IAM-LOGIN-017, IAM-PIPE-013

import { createApiClient, sendRequest } from './api-client.js';

/** The session cookie name over http on localhost (identity-access design, Sessions, Configuration). */
export const SESSION_COOKIE_NAME = 'groundline.sid';

/** The header that marks a request as background (non-interactive) for the idle timeout. */
export const BACKGROUND_HEADER = 'X-Groundline-Background';

/** The expected-user header name. */
export const EXPECTED_USER_HEADER = 'X-Groundline-Expected-User';

/**
 * The `name=value` pair of the session cookie in a response's Set-Cookie
 * headers, or null when the response set none.
 * @param {object} headers response headers with lower-case names
 * @param {string} [name]
 * @returns {string | null}
 */
export function sessionCookieFrom(headers, name = SESSION_COOKIE_NAME) {
  const raw = headers?.['set-cookie'];
  const lines = Array.isArray(raw) ? raw : raw ? [raw] : [];
  for (const line of lines) {
    const pair = String(line).split(';')[0].trim();
    if (pair.startsWith(`${name}=`)) return pair;
  }
  return null;
}

/**
 * The attributes of the session cookie's Set-Cookie line, lower-cased keys,
 * or null. `httponly` and `secure` are true when present.
 * @param {object} headers
 * @param {string} [name]
 */
export function sessionCookieAttributes(headers, name = SESSION_COOKIE_NAME) {
  const raw = headers?.['set-cookie'];
  const lines = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const line = lines.find((l) => String(l).trim().startsWith(`${name}=`));
  if (!line) return null;
  const attributes = {};
  for (const part of String(line).split(';').slice(1)) {
    const [key, ...rest] = part.trim().split('=');
    if (!key) continue;
    attributes[key.toLowerCase()] = rest.length === 0 ? true : rest.join('=');
  }
  return attributes;
}

/**
 * A client that sends the given cookie (or none) and expected user.
 * @param {string} baseUrl
 * @param {{ cookie?: string | null, expectedUserId?: string | null, origin: string }} options
 */
export function createSessionClient(baseUrl, { cookie = null, expectedUserId = null, origin }) {
  const client = createApiClient(baseUrl, {
    // The session header slot carries the Cookie header; no X-Test-User is sent.
    userId: cookie ?? undefined,
    sessionHeader: 'Cookie',
    // An empty string sends no header (undefined would default to the cookie).
    expectedUserId: expectedUserId ?? '',
    origin,
  });
  return {
    ...client,
    cookie,
    expectedUserId,
    /** A copy of this client with a different expected user (null sends no header). */
    expecting(otherExpectedUserId) {
      return createSessionClient(baseUrl, { cookie, expectedUserId: otherExpectedUserId, origin });
    },
    /** A copy of this client without the cookie. */
    withoutCookie() {
      return createSessionClient(baseUrl, { cookie: null, expectedUserId, origin });
    },
    /** GET marked as a background request (X-Groundline-Background: 1). */
    background(path, { headers = {}, query } = {}) {
      return client.get(path, { headers: { [BACKGROUND_HEADER]: '1', ...headers }, query });
    },
  };
}

/**
 * Sends POST /api/auth/login as the browser does (Origin, JSON body, no
 * cookie, no expected-user header) and returns the raw response.
 * @param {{ url: string }} server a started test server handle
 * @param {{ email: string, password: string, origin: string, headers?: object }} options
 */
export function postLogin(server, { email, password, origin, headers = {} }) {
  const payload = JSON.stringify({ email, password });
  return sendRequest(server.url, 'POST', '/api/auth/login', {
    headers: { Origin: origin, 'Content-Type': 'application/json', ...headers },
    payload,
  });
}

/**
 * Signs in and returns a client bound to the new session.
 * Throws when the sign-in does not answer 200 with a session cookie.
 * @param {{ url: string }} server
 * @param {{ email: string, password: string, origin: string }} options
 * @returns {Promise<{ res: object, cookie: string, user: object, session: object, client: ReturnType<typeof createSessionClient> }>}
 */
export async function signIn(server, { email, password, origin }) {
  const res = await postLogin(server, { email, password, origin });
  if (res.status !== 200) {
    throw new Error(`Sign-in as ${email} answered ${res.status}: ${res.text}`);
  }
  const cookie = sessionCookieFrom(res.headers);
  if (!cookie) throw new Error(`Sign-in as ${email} set no ${SESSION_COOKIE_NAME} cookie.`);
  const user = res.body?.data?.user ?? null;
  const session = res.body?.data?.session ?? null;
  const client = createSessionClient(server.url, { cookie, expectedUserId: user?.id ?? null, origin });
  return { res, cookie, user, session, client };
}
