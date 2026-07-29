// @vitest-environment node
//
// API tests for the transport rules (data-platform design, API Conventions;
// Shared conventions: Error envelope, mutating requests): JSON only, media
// type, body size, Origin allowlist with no Referer fallback, request IDs,
// X-Powered-By, no internals in errors, and the configuration defaults for the
// bind address and the Origin allowlist.
//
// Expected values come from docs/intent/data-platform/data-platform-design.md
// and the DATA-API and DATA-ERR specs. The Groundline Vite and API origins are
// ports 5174 and 3101 (Building Alongside and Switching Over).
//
// Module contracts this file relies on (data-platform design, Module Map):
//   - the platform serves GET /api/<collection>/:id for every collection
//     registered with reads: true (the fixture registers no read routes of
//     its own);
//   - loadConfig(env) needs no keys to build the defaults, and returns
//     allowedOrigins as an array of origin strings;
//   - repo.get and repo.list may be sync or async (awaited); repo.list returns
//     an array (or { items } / { data }; see toArray).

import { randomUUID } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope, expectReadEnvelope } from '../../helpers/server/assertions.js';
import { createFixtureComponent, createStubIam, createStubNotify } from '../../helpers/server/fixture-component.js';
import { buildDocument, buildWidget, nextTestId, resetBuilderIds } from '../../helpers/server/record-builders.js';
import { closeAllTestServers, dataComponent, startTestServer, TEST_ORIGIN } from '../../helpers/server/test-server.js';
import { loadConfig } from '../../../server/config.js';
import { isMutating } from '../../../server/http/origin.js';

const ONE_MB = 1024 * 1024;
const REQUEST_ID = '01JA4M2Q7X9K3T5V8B0C6D1E2G';

function toArray(result) {
  if (Array.isArray(result)) return result;
  return result?.items ?? result?.data ?? [];
}

function oversizedBody() {
  return JSON.stringify({ code: 'BIG1', name: 'x'.repeat(1_100_000) });
}

function key() {
  return { 'Idempotency-Key': randomUUID() };
}

beforeEach(() => {
  resetBuilderIds();
});

afterEach(async () => {
  await closeAllTestServers();
});

describe('JSON only', () => {
  // @spec DATA-ERR-009
  it('answers a body that is not parseable JSON with 400 MALFORMED_REQUEST', async () => {
    const server = await startTestServer();
    for (const rawBody of ['{ "code": ', 'code=CW1', '{"code":"CW1",}']) {
      const res = await server.api.raw('POST', '/api/widgets', { rawBody, headers: key() });
      expectErrorEnvelope(res, { status: 400, code: 'MALFORMED_REQUEST', details: {}, exactDetails: true });
    }
  });

  // @spec DATA-ERR-009
  it('answers JSON that is not an object with 400 MALFORMED_REQUEST', async () => {
    const server = await startTestServer();
    for (const rawBody of ['[1, 2]', '"widget"', '42', 'null', 'true']) {
      const res = await server.api.raw('POST', '/api/widgets', { rawBody, headers: key() });
      expectErrorEnvelope(res, { status: 400, code: 'MALFORMED_REQUEST' });
    }
  });

  // @spec DATA-ERR-020, DATA-API-026
  it('answers a mutating request without Content-Type application/json with 415 UNSUPPORTED_MEDIA_TYPE', async () => {
    const server = await startTestServer();
    const body = JSON.stringify({ code: 'CW1', name: 'Widget one' });
    for (const contentType of [null, 'text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', 'application/xml']) {
      const res = await server.api.raw('POST', '/api/widgets', { rawBody: body, contentType, headers: key() });
      expectErrorEnvelope(res, { status: 415, code: 'UNSUPPORTED_MEDIA_TYPE', details: {}, exactDetails: true });
    }
  });

  // @spec DATA-API-026, DATA-ERR-020
  it('accepts a JSON body with Content-Type application/json, with or without a charset', async () => {
    const server = await startTestServer();
    const plain = await server.api.raw('POST', '/api/widgets', { body: { code: 'CW1', name: 'Widget one' }, headers: key() });
    expectActionEnvelope(plain, { status: 201 });
    const withCharset = await server.api.raw('POST', '/api/widgets', {
      body: { code: 'CW2', name: 'Widget two' },
      contentType: 'application/json; charset=utf-8',
      headers: key(),
    });
    expectActionEnvelope(withCharset, { status: 201 });
  });
});

describe('body size', () => {
  // @spec DATA-ERR-019, DATA-API-031
  it('answers a body over 1 MB with 413 PAYLOAD_TOO_LARGE and details.limitBytes on every route', async () => {
    const widget = buildWidget();
    const server = await startTestServer({ store: buildDocument({ widgets: [widget] }) });
    const paths = [
      '/api/widgets',
      `/api/widgets/${widget.id}/actions/update`,
      '/api/widgets/actions/bulkTagAll',
      '/api/widgets/queries/preview',
      '/api/auth/login',
      '/api/no-such-collection',
    ];
    for (const path of paths) {
      const res = await server.api.raw('POST', path, { rawBody: oversizedBody(), headers: key() });
      const error = expectErrorEnvelope(res, { status: 413, code: 'PAYLOAD_TOO_LARGE' });
      // "1 MB": the design does not say whether 10^6 or 2^20 bytes.
      expect([1_000_000, ONE_MB], path).toContain(error.details.limitBytes);
    }
    expect((await server.repo.get('widgets', widget.id)).version).toBe(1);
  });

  // @spec DATA-API-031
  it('accepts a body just under the limit and rejects one just over it', async () => {
    const server = await startTestServer();
    const under = await server.api.raw('POST', '/api/widgets', {
      rawBody: JSON.stringify({ code: 'CW1', name: 'Widget one', tags: ['a'.repeat(30)] }) + ' '.repeat(900_000),
      headers: key(),
    });
    expectActionEnvelope(under, { status: 201 });
    const over = await server.api.raw('POST', '/api/widgets', {
      rawBody: JSON.stringify({ code: 'CW2', name: 'Widget two' }) + ' '.repeat(ONE_MB + 1),
      headers: key(),
    });
    expectErrorEnvelope(over, { status: 413, code: 'PAYLOAD_TOO_LARGE' });
  });
});

describe('Origin allowlist on mutating requests', () => {
  // @spec DATA-ERR-013
  it('answers a mutating request with no Origin, an unlisted Origin or a null Origin with 403 ORIGIN_REJECTED', async () => {
    const server = await startTestServer();
    const body = { code: 'CW1', name: 'Widget one' };
    const attempts = [
      { omitOrigin: true },
      { headers: { Origin: 'http://evil.example.test' } },
      { headers: { Origin: 'null' } },
      { headers: { Origin: 'http://localhost:5174.evil.example.test' } },
      { headers: { Origin: 'https://localhost:5174' } },
    ];
    for (const attempt of attempts) {
      const res = await server.api.raw('POST', '/api/widgets', { body, ...attempt, headers: { ...key(), ...(attempt.headers ?? {}) } });
      expectErrorEnvelope(res, { status: 403, code: 'ORIGIN_REJECTED', details: {}, exactDetails: true });
    }
    expect(toArray(await server.repo.list('widgets', { includeDeleted: true }))).toEqual([]);
  });

  // @spec DATA-ERR-013
  it('never falls back to the Referer header', async () => {
    const server = await startTestServer();
    const res = await server.api.raw('POST', '/api/widgets', {
      body: { code: 'CW1', name: 'Widget one' },
      omitOrigin: true,
      headers: { ...key(), Referer: `${TEST_ORIGIN}/evaluations` },
    });
    expectErrorEnvelope(res, { status: 403, code: 'ORIGIN_REJECTED' });
  });

  // @spec DATA-ERR-031
  it('treats queries, exports and the sign-in routes as mutating requests', async () => {
    const server = await startTestServer();
    const posts = [
      ['/api/widgets/queries/preview', { code: 'CW1', name: 'Widget one' }],
      ['/api/exports/evaluations', { programCode: 'HAVEN' }],
      ['/api/auth/login', { email: 'qas@example.test', password: 'not-a-real-password' }],
      ['/api/auth/logout', {}],
    ];
    for (const [path, body] of posts) {
      const noOrigin = await server.api.raw('POST', path, { body, omitOrigin: true });
      expectErrorEnvelope(noOrigin, { status: 403, code: 'ORIGIN_REJECTED' });
      const wrongType = await server.api.raw('POST', path, { rawBody: JSON.stringify(body), contentType: 'text/plain' });
      expectErrorEnvelope(wrongType, { status: 415, code: 'UNSUPPORTED_MEDIA_TYPE' });
    }
  });

  // @spec DATA-ERR-031
  it('applies the Origin and media type checks to PUT, PATCH, DELETE and any other method that is not GET, HEAD or OPTIONS', async () => {
    const widget = buildWidget();
    const server = await startTestServer({ store: buildDocument({ widgets: [widget] }) });
    const before = await server.repo.storeRev();
    const body = { name: 'Not through a mutating route' };
    for (const method of ['PUT', 'PATCH', 'DELETE', 'PROPFIND']) {
      for (const path of [`/api/widgets/${widget.id}`, '/api/widgets', '/api/not-a-route']) {
        const noOrigin = await server.api.raw(method, path, { body, omitOrigin: true, headers: key() });
        expectErrorEnvelope(noOrigin, { status: 403, code: 'ORIGIN_REJECTED' });
        const foreignOrigin = await server.api.raw(method, path, { body, headers: { ...key(), Origin: 'http://evil.example.test' } });
        expectErrorEnvelope(foreignOrigin, { status: 403, code: 'ORIGIN_REJECTED' });
        const wrongType = await server.api.raw(method, path, { rawBody: JSON.stringify(body), contentType: 'text/plain', headers: key() });
        expectErrorEnvelope(wrongType, { status: 415, code: 'UNSUPPORTED_MEDIA_TYPE' });
      }
    }
    expect(await server.repo.storeRev()).toBe(before);
  });

  // @spec DATA-ERR-031
  it('classifies only GET, HEAD and OPTIONS, in any letter case, as not mutating', () => {
    for (const method of ['GET', 'get', 'Head', 'options', 'OPTIONS']) expect(isMutating(method), method).toBe(false);
    for (const method of ['POST', 'post', 'PUT', 'Patch', 'DELETE', 'delete', 'PROPFIND', 'MKCOL']) expect(isMutating(method), method).toBe(true);
  });

  // @spec DATA-ERR-031
  it('does not apply the Origin or media type checks to GET, HEAD and OPTIONS', async () => {
    const widget = buildWidget();
    const server = await startTestServer({ store: buildDocument({ widgets: [widget] }) });
    const get = await server.api.raw('GET', `/api/widgets/${widget.id}`, { headers: { Origin: 'http://evil.example.test', 'Content-Type': 'text/plain' } });
    expectReadEnvelope(get, { list: false });
    for (const method of ['HEAD', 'OPTIONS']) {
      const res = await server.api.raw(method, `/api/widgets/${widget.id}`, { headers: { Origin: 'http://evil.example.test', 'Content-Type': 'text/plain' } });
      expect(res.status, method).not.toBe(403);
      expect(res.status, method).not.toBe(415);
    }
  });

  // @spec DATA-API-027
  it('accepts mutating requests only from the configured allowlist', async () => {
    const server = await startTestServer({ config: { allowedOrigins: ['http://allowed.example.test'] } });
    const allowed = await server.api.create('widgets', { code: 'CW1', name: 'Widget one' });
    expectActionEnvelope(allowed, { status: 201 });
    const res = await server.api.raw('POST', '/api/widgets', {
      body: { code: 'CW2', name: 'Widget two' },
      headers: { ...key(), Origin: TEST_ORIGIN },
    });
    expectErrorEnvelope(res, { status: 403, code: 'ORIGIN_REJECTED' });
  });
});

describe('configuration defaults', () => {
  // @spec DATA-API-027
  it('defaults the Origin allowlist to the Groundline Vite and API origins on localhost and 127.0.0.1', () => {
    const config = loadConfig({});
    expect([...config.allowedOrigins].sort()).toEqual(
      ['http://127.0.0.1:3101', 'http://127.0.0.1:5174', 'http://localhost:3101', 'http://localhost:5174'].sort(),
    );
  });

  // @spec DATA-API-027
  it('builds the allowlist from GL_ALLOWED_ORIGINS when it is set', () => {
    const config = loadConfig({ GL_ALLOWED_ORIGINS: 'http://allowed.example.test' });
    expect([...config.allowedOrigins]).toEqual(['http://allowed.example.test']);
  });

  // @spec DATA-API-028
  it('binds to 127.0.0.1 by default and takes GL_HOST when it is set', async () => {
    expect(loadConfig({}).host).toBe('127.0.0.1');
    expect(loadConfig({ GL_HOST: '0.0.0.0' }).host).toBe('0.0.0.0');

    const server = await startTestServer();
    expect(new URL(server.url).hostname).toBe('127.0.0.1');
    expect(server.port).toBeGreaterThan(0);
    expect(server.url).toBe(`http://127.0.0.1:${server.port}`);
  });
});

describe('response headers and error content', () => {
  // @spec DATA-API-024
  it('echoes the request X-Request-Id and generates one when none is sent', async () => {
    const widget = buildWidget();
    const server = await startTestServer({ store: buildDocument({ widgets: [widget] }) });
    const echoed = await server.api.get(`/api/widgets/${widget.id}`, { headers: { 'X-Request-Id': REQUEST_ID } });
    expect(echoed.headers['x-request-id']).toBe(REQUEST_ID);

    const responses = [
      await server.api.get(`/api/widgets/${widget.id}`),
      await server.api.get(`/api/widgets/${widget.id}`),
      await server.api.action('widgets', widget.id, 'update', { baseVersion: 1, name: 'Renamed' }),
      await server.api.get(`/api/widgets/${nextTestId('WID')}`),
      await server.as(null).get('/api/health'),
    ];
    const generated = responses.map((r) => r.headers['x-request-id']);
    for (const id of generated) expect(typeof id === 'string' && id.length > 0).toBe(true);
    expect(new Set(generated).size).toBe(generated.length);
  });

  // @spec DATA-API-029
  it('never sends X-Powered-By', async () => {
    const widget = buildWidget();
    const server = await startTestServer({ store: buildDocument({ widgets: [widget] }) });
    const responses = [
      await server.api.get(`/api/widgets/${widget.id}`),
      await server.api.create('widgets', { code: 'CW1', name: 'Widget one' }),
      await server.api.get('/api/no-such-collection'),
      await server.api.raw('POST', '/api/widgets', { rawBody: '{ "code": ', headers: key() }),
      await server.as(null).get('/api/health'),
    ];
    for (const res of responses) expect(res.headers['x-powered-by']).toBeUndefined();
  });

  // @spec DATA-API-030
  it('never includes a stack trace or a file path in an error response', async () => {
    const widget = buildWidget();
    const server = await startTestServer({ store: buildDocument({ widgets: [widget] }) });
    const responses = [
      await server.api.raw('POST', '/api/widgets', { rawBody: '{ "code": ', headers: key() }),
      await server.api.action('widgets', widget.id, 'update', { baseVersion: 1, name: 'Renamed', defect: 'throw' }),
      await server.api.action('widgets', widget.id, 'update', { baseVersion: 1, name: 'Renamed', defect: 'schema' }),
      await server.api.get('/api/no-such-collection'),
    ];
    for (const res of responses) {
      expectErrorEnvelope(res);
      expect(res.headers['content-type']).toMatch(/application\/json/);
      expect(res.text).not.toMatch(/\n\s+at\s/);
      expect(res.text).not.toMatch(/[A-Za-z]:\\\\/);
      expect(res.text).not.toMatch(/node_modules|server\/[\w/-]+\.js|\.cjs\b/);
      expect(res.text.includes(server.dir)).toBe(false);
      expect(res.text.includes(JSON.stringify(server.dir).slice(1, -1))).toBe(false);
    }
  });
});

describe('request IDs from the client', () => {
  const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;

  // @spec DATA-API-037
  it('uses and echoes a client X-Request-Id that matches ^[A-Za-z0-9._:-]{1,128}$', async () => {
    const server = await startTestServer();
    for (const sent of ['req.abc_1:2-3', 'a', 'a'.repeat(128), REQUEST_ID]) {
      const res = await server.api.get('/api/widgets', { headers: { 'X-Request-Id': sent } });
      expect(res.status).toBe(200);
      expect(res.headers['x-request-id'], sent).toBe(sent);
    }

    const created = await server.api.create('widgets', { code: 'RID1', name: 'Request ID widget' }, { headers: { 'X-Request-Id': 'client.req:42' } });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.headers['x-request-id']).toBe('client.req:42');
    const events = toArray(await server.repo.list('auditEvents', {}));
    expect(events.find((e) => e.entityId === created.body.data.id)?.requestId).toBe('client.req:42');
  });

  // @spec DATA-API-037
  it('generates a ULID request ID when the client value does not match the pattern', async () => {
    const server = await startTestServer();
    for (const sent of ['a'.repeat(129), 'has space', 'slash/inside', 'semi;colon', 'percent%20']) {
      const res = await server.api.get('/api/widgets', { headers: { 'X-Request-Id': sent } });
      expect(res.status).toBe(200);
      const used = res.headers['x-request-id'];
      expect(used, sent).not.toBe(sent);
      expect(used, sent).toMatch(ULID_RE);
    }
    const none = await server.api.get('/api/widgets');
    expect(none.headers['x-request-id']).toMatch(ULID_RE);
  });
});

describe('unmatched routes', () => {
  // @spec DATA-API-036
  it('answers 404 NOT_FOUND in the error envelope once the transport and session checks have passed', async () => {
    const server = await startTestServer();
    const path = '/api/no-such-thing';

    expectErrorEnvelope(await server.api.raw('POST', path, { rawBody: '{ "a": ', headers: key() }), { status: 400, code: 'MALFORMED_REQUEST' });
    expectErrorEnvelope(await server.api.raw('POST', path, { body: {}, contentType: null, headers: key() }), {
      status: 415,
      code: 'UNSUPPORTED_MEDIA_TYPE',
    });
    expectErrorEnvelope(await server.api.raw('POST', path, { body: {}, omitOrigin: true, headers: key() }), { status: 403, code: 'ORIGIN_REJECTED' });

    expectErrorEnvelope(await server.as(null).get(path), { status: 401, code: 'UNAUTHENTICATED' });
    expectErrorEnvelope(await server.as(null).post(path, {}), { status: 401, code: 'UNAUTHENTICATED' });

    expectErrorEnvelope(await server.api.get(path), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await server.api.post(path, {}), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await server.api.get('/api/widgets/actions/nothing'), { status: 404, code: 'NOT_FOUND' });
  });
});

describe('public routes', () => {
  /** A test component with one public router and one router behind the session. */
  function routesComponent(log) {
    return {
      key: 'pubfix',
      register(platform) {
        platform.routes(
          (router) => {
            router.get('/api/public/fixture-ping', (req, res) => {
              log.push('GET /api/public/fixture-ping');
              res.json({ data: { pong: true } });
            });
            router.post('/api/public/fixture-echo', (req, res) => {
              log.push('POST /api/public/fixture-echo');
              res.json({ data: { echoed: req.body ?? null } });
            });
          },
          { public: true },
        );
        platform.routes(
          (router) => {
            router.get('/api/fixture-private', (req, res) => {
              log.push('GET /api/fixture-private');
              res.json({ data: { private: true } });
            });
          },
          { public: false },
        );
      },
    };
  }

  async function startWithRoutes(log) {
    const iam = createStubIam();
    const notify = createStubNotify();
    const fixture = createFixtureComponent();
    return startTestServer({
      iam,
      notify,
      fixture,
      components: [dataComponent, iam.component, notify.component, fixture, routesComponent(log)],
    });
  }

  // @spec DATA-API-038
  it('serves a route registered with public: true without a session and never calls the session middleware for it', async () => {
    const log = [];
    const server = await startWithRoutes(log);

    const res = await server.as(null).get('/api/public/fixture-ping');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ data: { pong: true } });
    expect(res.headers['x-request-id']).toBeTruthy();
    expect(server.iam.callsOf('session').filter((c) => c.path.startsWith('/api/public/'))).toEqual([]);

    const echo = await server.as(null).post('/api/public/fixture-echo', { hello: 'world' });
    expect(echo.status, JSON.stringify(echo.body)).toBe(200);
    expect(echo.body).toEqual({ data: { echoed: { hello: 'world' } } });

    const privateRes = await server.as(null).get('/api/fixture-private');
    expectErrorEnvelope(privateRes, { status: 401, code: 'UNAUTHENTICATED' });
    expect(log).toEqual(['GET /api/public/fixture-ping', 'POST /api/public/fixture-echo']);

    const signedIn = await server.api.get('/api/fixture-private');
    expect(signedIn.status).toBe(200);
  });

  // @spec DATA-API-038
  it('applies the transport checks to a public route before its handler', async () => {
    const log = [];
    const server = await startWithRoutes(log);
    const path = '/api/public/fixture-echo';

    expectErrorEnvelope(await server.as(null).raw('POST', path, { body: {}, omitOrigin: true }), { status: 403, code: 'ORIGIN_REJECTED' });
    expectErrorEnvelope(await server.as(null).raw('POST', path, { body: {}, contentType: null }), { status: 415, code: 'UNSUPPORTED_MEDIA_TYPE' });
    expectErrorEnvelope(await server.as(null).raw('POST', path, { rawBody: '{ "a": ' }), { status: 400, code: 'MALFORMED_REQUEST' });
    expect(log).toEqual([]);
  });
});
