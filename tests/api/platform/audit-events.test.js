// @vitest-environment node
//
// API tests for GET /api/audit-events (build slice 10, sub-slice 10b, area
// B12; decision G239 in docs/research/slice10/decisions-10.md): the filters
// entityType, entityId, actorUserId, programCode, action, fromIso, toIso and
// cursor (DATA-AUDIT-019), the caller's IAM scope applied before pagination
// (DATA-AUDIT-020), the `{ data, meta.nextCursor }` list envelope, newest
// first by (atIso, id), and `limit` 1 to 200 with a default of 50.
//
// The route is new: server/routes/audit.js, registered by the data component
// (server/components/data.js), with a queryAuditPage function in
// server/audit/audit-store.js. It is open to every signed-in user; the
// `#/audit` screen stays Administrator-only (G239).
//
// Staged under tests/_pending/slice10/api/platform/; the 10b pre-flight moves
// it to tests/api/platform/, so the imports below are relative to that final
// place.
//
// Expected behavior comes from:
//   - docs/intent/data-platform/data-platform-specs.md DATA-AUDIT-019, 020;
//   - the data-platform design (Audit Event Store; Shared conventions: list
//     bodies `{ data, meta: { storeEpoch, storeRev, nextCursor } }`, an
//     opaque cursor, null on the last page; `422 VALIDATION_FAILED` for a bad
//     query parameter as the RECUR routes and standard reads answer it);
//   - IAM-VIS-030 (a non-Administrator sees an audit event only when it can
//     see the event's entity and the action is not a `user.*` code), applied
//     through the real IAM component (tests/helpers/server/iam-authz-server.js);
//   - decision G239 (module, order, envelope, limit, action filter, open to
//     every signed-in user, `canSee` before pagination).
//
// Fixture: the authz server's users (admin; qas, qaLead in HAVEN; outsider in
// OTHER) and two stored `snippets` records of the iamfix component, one per
// program, so each audit event's entity is a real record IAM can judge. Every
// stored event is dated before the server clock's START_ISO. Each sign-in
// commits a `user.signed_in` event at the server clock (IAM-LOGIN-013, 014),
// newer than every stored event; withoutSignIns() drops those from a page
// before it is compared with the stored events, and the limit test filters
// on its stored action so its pages hold stored events only.
//
// Test data only: every name and ID is fictional.

import { afterEach, describe, expect, it } from 'vitest';

import { expectErrorEnvelope, expectReadEnvelope } from '../../helpers/server/assertions.js';
import { buildSnippet, IAM_USER, OTHER_PROGRAM_CODE, startIamServer } from '../../helpers/server/iam-authz-server.js';
import { testUlid } from '../../helpers/server/seeded-random.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const PATH = '/api/audit-events';
const HAVEN = 'HAVEN';

const SNIP_HAVEN = buildSnippet({ programCode: HAVEN, name: 'Haven greeting snippet' });
const SNIP_OTHER = buildSnippet({ programCode: OTHER_PROGRAM_CODE, name: 'Other greeting snippet' });

let eventSeq = 0;

/** A stored audit event at `atIso`; its ID sorts by `atIso`, then by creation order. */
function auditEvent({ atIso, action, entityType = 'snippet', entityId, programCode, actor }) {
  eventSeq += 1;
  return {
    id: `AUD-${testUlid(eventSeq, Date.parse(atIso))}`,
    atIso,
    actorUserId: actor.id,
    actorRole: actor.role,
    actorNameSnapshot: actor.name,
    source: 'user',
    jobName: null,
    requestId: null,
    action,
    entityType,
    entityId,
    programCode,
    reason: null,
    details: {},
  };
}

const at = (day, hour = 10) => `2026-09-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00:00.000Z`;

const E = {
  havenCreated: auditEvent({ atIso: at(1), action: 'snippet.created', entityId: SNIP_HAVEN.id, programCode: HAVEN, actor: IAM_USER.admin }),
  havenUpdatedByLead: auditEvent({ atIso: at(2), action: 'snippet.updated', entityId: SNIP_HAVEN.id, programCode: HAVEN, actor: IAM_USER.qaLead }),
  otherCreated: auditEvent({ atIso: at(3), action: 'snippet.created', entityId: SNIP_OTHER.id, programCode: OTHER_PROGRAM_CODE, actor: IAM_USER.admin }),
  userUpdated: auditEvent({ atIso: at(4), action: 'user.updated', entityType: 'user', entityId: IAM_USER.qas.id, programCode: null, actor: IAM_USER.admin }),
  otherUpdated: auditEvent({ atIso: at(5), action: 'snippet.updated', entityId: SNIP_OTHER.id, programCode: OTHER_PROGRAM_CODE, actor: IAM_USER.outsider }),
  havenUpdatedByQas: auditEvent({ atIso: at(6), action: 'snippet.updated', entityId: SNIP_HAVEN.id, programCode: HAVEN, actor: IAM_USER.qas }),
  // Two events at the same instant: the later-created one has the greater ID and comes first.
  havenTieFirst: auditEvent({ atIso: at(7), action: 'snippet.updated', entityId: SNIP_HAVEN.id, programCode: HAVEN, actor: IAM_USER.qaLead }),
  havenTieSecond: auditEvent({ atIso: at(7), action: 'snippet.deleted', entityId: SNIP_HAVEN.id, programCode: HAVEN, actor: IAM_USER.admin }),
  // The newest events are out of a HAVEN user's scope, so a page filtered after pagination would come back short.
  otherLate1: auditEvent({ atIso: at(8), action: 'snippet.updated', entityId: SNIP_OTHER.id, programCode: OTHER_PROGRAM_CODE, actor: IAM_USER.admin }),
  otherLate2: auditEvent({ atIso: at(9), action: 'snippet.updated', entityId: SNIP_OTHER.id, programCode: OTHER_PROGRAM_CODE, actor: IAM_USER.admin }),
  otherLate3: auditEvent({ atIso: at(10), action: 'snippet.updated', entityId: SNIP_OTHER.id, programCode: OTHER_PROGRAM_CODE, actor: IAM_USER.outsider }),
};

// Stored in an order that is neither oldest nor newest first, so the route must sort.
const STORED = [E.otherLate1, E.havenCreated, E.userUpdated, E.havenTieSecond, E.otherCreated, E.havenTieFirst, E.otherLate3, E.havenUpdatedByLead, E.otherUpdated, E.havenUpdatedByQas, E.otherLate2];

/** Newest first by (atIso, id). */
function newestFirst(events) {
  return [...events].sort((a, b) => (a.atIso === b.atIso ? (a.id < b.id ? 1 : -1) : a.atIso < b.atIso ? 1 : -1));
}

const ids = (events) => events.map((e) => e.id);
/** The events of a page other than the `user.signed_in` events the test's own sign-ins committed (see the header). */
const withoutSignIns = (events) => events.filter((e) => e.action !== 'user.signed_in');
const ALL_NEWEST_FIRST = newestFirst(STORED);
const isHavenSnippet = (e) => e.entityId === SNIP_HAVEN.id;
const isOtherSnippet = (e) => e.entityId === SNIP_OTHER.id;

afterEach(async () => {
  await closeAllTestServers();
});

async function startAuditServer(events = STORED) {
  return startIamServer({ snippets: [SNIP_HAVEN, SNIP_OTHER], extraCollections: { auditEvents: events } });
}

/** One page of GET /api/audit-events as `client`, asserted as a list read. */
async function page(client, query = {}) {
  const res = await client.get(PATH, { query });
  const body = expectReadEnvelope(res, { list: true });
  return { data: body.data, nextCursor: body.meta.nextCursor };
}

/** Every page from the first, following meta.nextCursor; the pages are returned too. */
async function walk(client, query = {}) {
  const pages = [];
  let cursor;
  for (let i = 0; i < 50; i += 1) {
    const result = await page(client, cursor ? { ...query, cursor } : query);
    pages.push(result.data);
    if (result.nextCursor === null) return { events: pages.flat(), pages };
    cursor = result.nextCursor;
  }
  throw new Error('The cursor walk did not end within 50 pages.');
}

describe('GET /api/audit-events: envelope and order', () => {
  // @spec DATA-AUDIT-019
  it('answers an Administrator with every event, newest first by atIso then id, the stored fields unchanged and nextCursor null', async () => {
    const server = await startAuditServer();
    const admin = await server.signIn('admin');

    const { data, nextCursor } = await page(admin);

    // The sign-in event is the newest, so it leads the page.
    expect(data[0]).toMatchObject({ action: 'user.signed_in', entityId: IAM_USER.admin.id });
    expect(ids(withoutSignIns(data))).toEqual(ids(ALL_NEWEST_FIRST));
    expect(nextCursor).toBeNull();
    const tie = data.filter((e) => e.atIso === at(7)).map((e) => e.id);
    expect(tie, 'the greater ID first at one instant').toEqual([E.havenTieSecond.id, E.havenTieFirst.id]);
    expect(data.find((e) => e.id === E.havenUpdatedByLead.id)).toEqual(E.havenUpdatedByLead);
  });
});

describe('DATA-AUDIT-019: the filters', () => {
  const cases = [
    { filter: 'entityType', query: { entityType: 'user' }, expected: [E.userUpdated] },
    { filter: 'entityId', query: { entityId: SNIP_OTHER.id }, expected: STORED.filter(isOtherSnippet) },
    { filter: 'actorUserId', query: { actorUserId: IAM_USER.qaLead.id }, expected: [E.havenUpdatedByLead, E.havenTieFirst] },
    { filter: 'programCode', query: { programCode: OTHER_PROGRAM_CODE }, expected: STORED.filter((e) => e.programCode === OTHER_PROGRAM_CODE) },
    { filter: 'action', query: { action: 'snippet.created' }, expected: [E.havenCreated, E.otherCreated] },
    { filter: 'fromIso', query: { fromIso: '2026-09-06T00:00:00.000Z' }, expected: STORED.filter((e) => e.atIso > '2026-09-06T00:00:00.000Z') },
    { filter: 'toIso', query: { toIso: '2026-09-03T23:00:00.000Z' }, expected: [E.havenCreated, E.havenUpdatedByLead, E.otherCreated] },
    {
      filter: 'fromIso with toIso',
      query: { fromIso: '2026-09-02T00:00:00.000Z', toIso: '2026-09-05T00:00:00.000Z' },
      expected: [E.havenUpdatedByLead, E.otherCreated, E.userUpdated],
    },
    {
      filter: 'several filters together (all must match)',
      query: { programCode: HAVEN, actorUserId: IAM_USER.admin.id, entityType: 'snippet' },
      expected: [E.havenCreated, E.havenTieSecond],
    },
  ];

  // @spec DATA-AUDIT-019
  it.each(cases)('$filter keeps only the matching events, newest first', async ({ query, expected }) => {
    const server = await startAuditServer();
    const admin = await server.signIn('admin');

    const { data, nextCursor } = await page(admin, query);

    expect(ids(withoutSignIns(data))).toEqual(ids(newestFirst(expected)));
    expect(nextCursor).toBeNull();
  });

  // @spec DATA-AUDIT-019
  it('returns an empty page, not an error, when no event matches', async () => {
    const server = await startAuditServer();
    const admin = await server.signIn('admin');

    const { data, nextCursor } = await page(admin, { entityType: 'recurrence_case' });

    expect(data).toEqual([]);
    expect(nextCursor).toBeNull();
  });

  // @spec DATA-AUDIT-019
  it('pages with limit and cursor: every page holds `limit` events but the last, and the walk returns each event once in order', async () => {
    const server = await startAuditServer();
    const admin = await server.signIn('admin');

    const { events, pages } = await walk(admin, { limit: 3 });

    expect(ids(withoutSignIns(events))).toEqual(ids(ALL_NEWEST_FIRST));
    expect(new Set(ids(events)).size).toBe(events.length);
    expect(pages.slice(0, -1).every((p) => p.length === 3)).toBe(true);
    expect(pages.at(-1).length).toBeGreaterThan(0);
    expect(pages.at(-1).length).toBeLessThanOrEqual(3);
  });

  // @spec DATA-AUDIT-019
  it('keeps the filters on every page of a cursor walk', async () => {
    const server = await startAuditServer();
    const admin = await server.signIn('admin');

    const { events } = await walk(admin, { entityId: SNIP_HAVEN.id, limit: 2 });

    expect(ids(events)).toEqual(ids(newestFirst(STORED.filter(isHavenSnippet))));
  });
});

describe('GET /api/audit-events: limit (G239)', () => {
  const many = Array.from({ length: 205 }, (_, i) =>
    auditEvent({
      atIso: new Date(Date.parse('2026-08-01T00:00:00.000Z') + i * 60_000).toISOString(),
      action: 'snippet.updated',
      entityId: SNIP_HAVEN.id,
      programCode: HAVEN,
      actor: IAM_USER.qaLead,
    }),
  );

  // @spec DATA-AUDIT-019
  it('returns 50 events by default and at most 200 with limit=200, with a cursor to the rest', async () => {
    const server = await startAuditServer(many);
    const admin = await server.signIn('admin');

    const stored = { action: 'snippet.updated' };
    const first = await page(admin, stored);
    expect(first.data).toHaveLength(50);
    expect(ids(first.data)).toEqual(ids(newestFirst(many).slice(0, 50)));
    expect(typeof first.nextCursor).toBe('string');

    const widest = await page(admin, { ...stored, limit: 200 });
    expect(widest.data).toHaveLength(200);
    expect(typeof widest.nextCursor).toBe('string');
    const rest = await page(admin, { ...stored, limit: 200, cursor: widest.nextCursor });
    expect(ids(rest.data)).toEqual(ids(newestFirst(many).slice(200)));
    expect(rest.nextCursor).toBeNull();
  });

  // @spec DATA-AUDIT-019
  it.each(['0', '201', 'ten'])('refuses limit=%s with 422 VALIDATION_FAILED', async (limit) => {
    const server = await startAuditServer();
    const admin = await server.signIn('admin');

    const res = await admin.get(PATH, { query: { limit } });

    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED' });
  });
});

describe('DATA-AUDIT-020: the caller\'s IAM scope, applied before pagination', () => {
  // @spec DATA-AUDIT-020
  it('answers 401 to a request without a session', async () => {
    const server = await startAuditServer();

    const res = await server.anonymous.get(PATH);

    expectErrorEnvelope(res, { status: 401, code: 'UNAUTHENTICATED' });
  });

  // @spec DATA-AUDIT-020
  it.each([
    { who: 'a HAVEN QAS', key: 'qas', visible: isHavenSnippet },
    { who: 'a HAVEN QA Lead', key: 'qaLead', visible: isHavenSnippet },
    { who: 'an OTHER-program QAS', key: 'outsider', visible: isOtherSnippet },
  ])('shows $who only the events of entities they can see, and no user.* event', async ({ key, visible }) => {
    const server = await startAuditServer();
    const client = await server.signIn(key);

    const { data, nextCursor } = await page(client);

    expect(ids(data)).toEqual(ids(newestFirst(STORED.filter(visible))));
    expect(data.some((e) => e.action.startsWith('user.'))).toBe(false);
    expect(nextCursor).toBeNull();
  });

  // @spec DATA-AUDIT-020
  it('fills each page of a scoped caller with visible events: the newest stored events are out of scope, and no page comes back short', async () => {
    const server = await startAuditServer();
    const qas = await server.signIn('qas');
    const visible = newestFirst(STORED.filter(isHavenSnippet));
    expect(ALL_NEWEST_FIRST.slice(0, 3).every(isOtherSnippet), 'fixture: the three newest events are OTHER events').toBe(true);

    const first = await page(qas, { limit: 2 });
    expect(ids(first.data)).toEqual(ids(visible.slice(0, 2)));
    expect(typeof first.nextCursor).toBe('string');

    const { events, pages } = await walk(qas, { limit: 2 });
    expect(ids(events)).toEqual(ids(visible));
    expect(pages.slice(0, -1).every((p) => p.length === 2), 'every page but the last is full').toBe(true);
    expect(pages.at(-1).length).toBeGreaterThan(0);
  });

  // @spec DATA-AUDIT-020
  it('never widens the scope through a filter: a HAVEN user filtering on OTHER, an OTHER entity or user events gets an empty page', async () => {
    const server = await startAuditServer();
    const lead = await server.signIn('qaLead');

    for (const query of [{ programCode: OTHER_PROGRAM_CODE }, { entityId: SNIP_OTHER.id }, { entityType: 'user' }, { action: 'user.updated' }]) {
      const { data, nextCursor } = await page(lead, query);
      expect(data, JSON.stringify(query)).toEqual([]);
      expect(nextCursor).toBeNull();
    }
  });

  // @spec DATA-AUDIT-020
  it('gives an Administrator the user.* events a scoped caller never receives', async () => {
    const server = await startAuditServer();
    const admin = await server.signIn('admin');
    const qas = await server.signIn('qas');

    expect(ids(withoutSignIns((await page(admin, { entityType: 'user' })).data))).toEqual([E.userUpdated.id]);
    expect((await page(qas, { entityType: 'user', entityId: IAM_USER.qas.id })).data).toEqual([]);
  });
});
