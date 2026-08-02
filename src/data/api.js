// The client's HTTP client (data-platform design, Client Data Layer, Boot and
// load lifecycle; Shared conventions, Error envelope; identity-access design,
// Expected-user header). Every server request the client makes goes through
// here, wrapped by src/data/boot.js.
//
//   createApiClient({ fetch, timeouts }) -> { get, post, setExpectedUser }
//   get(path, { background, signal }) and post(path, body, { idempotencyKey,
//   background, signal }): `background` marks a background refresh with
//   X-Groundline-Background: 1 (identity-access design, Inactivity Timeout);
//   every GET /api/auth/me carries it; a request with an Idempotency-Key (a
//   create or action, always the user's own) never does.
//   ApiError: code, status, message, fields, details, requestId
//
// Client-side codes (no server response to take one from):
//   REQUEST_TIMEOUT  no response, or a stalled body, within the timeout
//   REQUEST_ABORTED  the caller abandoned the request (its own signal)
//   NETWORK_ERROR    the request never reached the server
//   UNEXPECTED_RESPONSE  an answer that is not JSON or not DATA's envelope

const DEFAULT_TIMEOUTS = Object.freeze({ readMs: 15000, actionMs: 30000 });

const MESSAGES = Object.freeze({
  REQUEST_TIMEOUT: 'The server took too long to respond. Try again.',
  REQUEST_ABORTED: 'The request was cancelled.',
  NETWORK_ERROR: 'Groundline could not reach the server. Check your connection and try again.',
});

export class ApiError extends Error {
  constructor({ code, status = 0, message, fields = {}, details = {}, requestId }) {
    super(message ?? MESSAGES[code] ?? 'Something went wrong.');
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.fields = fields ?? {};
    this.details = details ?? {};
    this.requestId = requestId ?? this.details.requestId ?? null;
  }
}

function pathnameOf(path) {
  return String(path).split(/[?#]/)[0];
}

function parseJson(text) {
  try {
    return { ok: true, value: text ? JSON.parse(text) : null };
  } catch {
    return { ok: false, value: null };
  }
}

/**
 * @param {{ fetch?: typeof fetch, timeouts?: { readMs: number, actionMs: number } }} options
 *   `fetch` defaults to the page's `fetch`, read at call time (the public set-password requests).
 */
// @spec IAM-CLIENT-004, DATA-LOAD-025, DATA-LOAD-026, DATA-ERR-003, DATA-LOAD-032, IAM-IDLE-004
export function createApiClient({ fetch: fetchImpl = (...args) => globalThis.fetch(...args), timeouts = DEFAULT_TIMEOUTS } = {}) {
  let expectedUserId = null;

  async function request(method, path, body, { idempotencyKey, signal, background } = {}) {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, method === 'GET' ? timeouts.readMs : timeouts.actionMs);
    const onCallerAbort = () => controller.abort();
    if (signal?.aborted) controller.abort();
    else signal?.addEventListener('abort', onCallerAbort, { once: true });

    const headers = { Accept: 'application/json' };
    // The live stream is exempt: IAM checks its user on the session itself.
    const isEventStream = method === 'GET' && pathnameOf(path) === '/api/events';
    if (expectedUserId && !isEventStream) headers['X-Groundline-Expected-User'] = expectedUserId;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    // Background reads (a query POST included) and every session check; never a create or action.
    else if (background || (method === 'GET' && pathnameOf(path) === '/api/auth/me')) headers['X-Groundline-Background'] = '1';

    const lost = () => new ApiError({ code: timedOut ? 'REQUEST_TIMEOUT' : 'REQUEST_ABORTED' });
    try {
      let response;
      try {
        response = await fetchImpl(path, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: controller.signal,
          credentials: 'same-origin',
        });
      } catch {
        throw controller.signal.aborted ? lost() : new ApiError({ code: 'NETWORK_ERROR' });
      }
      let text;
      try {
        text = await response.text();
      } catch {
        throw controller.signal.aborted ? lost() : new ApiError({ code: 'NETWORK_ERROR', status: response.status });
      }
      // A body that stalls until the abort may still resolve (empty); the abort decides.
      if (controller.signal.aborted) throw lost();

      const parsed = parseJson(text);
      const headerRequestId = response.headers?.get?.('x-request-id') ?? null;
      if (response.ok && parsed.ok) return parsed.value;
      const envelope = parsed.value?.error;
      if (!response.ok && envelope && typeof envelope.code === 'string') {
        throw new ApiError({
          code: envelope.code,
          status: response.status,
          message: envelope.message,
          fields: envelope.fields,
          details: envelope.details,
          requestId: envelope.details?.requestId ?? headerRequestId,
        });
      }
      throw new ApiError({
        code: 'UNEXPECTED_RESPONSE',
        status: response.status,
        message: `The server sent an unexpected response (HTTP ${response.status}).`,
        requestId: headerRequestId,
      });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onCallerAbort);
    }
  }

  return {
    get: (path, options) => request('GET', path, undefined, options),
    post: (path, body, options) => request('POST', path, body, options),
    setExpectedUser(userId) {
      expectedUserId = userId ?? null;
    },
  };
}
