// @vitest-environment node
//
// API tests for NOTIF's read endpoints (sub-slice 3a, area A6):
// GET /api/notifications (filters, limit, cursor paging), GET
// /api/notifications/:id, GET /api/notifications?ids=, the derived
// `linkAvailable` flag on every returned notification, and notifications kept
// in the list after the recipient's program scope changes.
//
// Staged under tests/_pending/api/notifications/; the 3a pre-flight moves it
// unchanged to tests/api/notifications/, so the imports below are relative to
// that final place.
//
// Expected behavior comes from docs/intent/notifications/notifications-design.md
// (Read API: the endpoint table and the errors table; Deep Links: the derived
// `linkAvailable` flag, computed at read time as IAM `canSee(caller,
// collection, linked record)` and never stored, and "NOTIF does not hide
// notifications retroactively when scope or assignment changes") and its
// specs NOTIF-API-001 to 008, NOTIF-API-020, NOTIF-ERR-007 and NOTIF-LINK-013;
// from docs/intent/data-platform/data-platform-design.md (Shared conventions:
// list envelope `{ data, meta: { storeEpoch, storeRev, nextCursor, missing? } }`,
// query parameters failing at `query.<name>`); and from
// docs/intent/identity-access/identity-access-design.md (the `system` link
// target: `canSee` answers with the actor's `isAdministrator`).
//
// Every scenario runs on a fresh server with the production assembly and the
// `notifprobe` component (notif-test-server.js), driven by real producers:
//   - the probe's `emit` hands NOTIF `system_job_failing` requests (category
//     `system`, priority `action`, every active Administrator: admin and
//     admin2). Requests queued in one emit commit in one transaction, so their
//     notifications share one `createdAtIso` and differ only by `id`;
//   - a Program Director's immediate calendar request reaches the
//     Administrators as `sla_configuration_request_pending_approval`
//     (`governance`, `action`); admin2's approval activates it, which closes
//     those items and tells admin `sla_configuration_request_activated`
//     (`governance`, `info`);
//   - a High HAVEN submission tells both HAVEN QA Leads (qaLead, qaLead2)
//     `evaluation_submitted` (`workflow`, `action`, an evaluation link).
// The expected list of a caller is always computed from the committed store
// (notif-test-server notificationsFor), ordered by `(createdAtIso, id)`
// descending, so the tests do not depend on how many recipients each rule has.
//
// Assumption where the NOTIF design defers to DATA: a query parameter NOTIF
// does not define (such as `recipientUserId`) is refused like any unknown list
// parameter, `422 VALIDATION_FAILED` at `query.<name>` (DATA shared
// conventions, list parameters).
//
// Test data only: every name, email and MRN is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { MINUTE_MS, systemJobFailing } from '../../helpers/server/notif-fixtures.js';
import { NOTIF_ACCOUNTS as ACC, prepareNotifStore, startNotifServer } from '../../helpers/server/notif-test-server.js';
import { emitOk, expectStatus, itemOf, moveOutOfHavenByStoreEdit, submitHigh } from '../../helpers/server/notif-work-items.js';
import { actedRequest, closeAtFive, createdRequest, DECISION_REASON } from '../../helpers/server/sla-governance-steps.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const SETUP_MS = 180_000;
const TEST_MS = 120_000;
const LIST_PATH = '/api/notifications';

/** A well-formed notification ID that no record carries. */
const UNKNOWN_NOTIFICATION_ID = 'NOTIF-01JA4M2Q7X9K3T5V8B0C6D1E2F';

let prepared;
let h = null;

beforeAll(async () => {
  prepared = await prepareNotifStore();
}, SETUP_MS);

afterEach(async () => {
  if (h) await h.close();
  h = null;
  await closeAllTestServers();
});

async function start() {
  h = await startNotifServer({ document: prepared.document, fixture: prepared.fixture });
  return h;
}

/** Newest first: `(createdAtIso, id)` descending. */
function newestFirst(a, b) {
  if (a.createdAtIso !== b.createdAtIso) return a.createdAtIso < b.createdAtIso ? 1 : -1;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

/** The committed notifications of an account, newest first, optionally filtered. */
function expectedFor(key, keep = () => true) {
  return h.notificationsFor(key).filter(keep).sort(newestFirst);
}

function ids(list) {
  return list.map((n) => n.id);
}

/** GET /api/notifications as an account with query parameters; resolves to the raw response. */
async function list(key, query) {
  return (await h.as(key)).get(LIST_PATH, { query });
}

/** A system_job_failing request for a job name, keyed by the current server date. */
function jobFailing(jobName) {
  return systemJobFailing(jobName, { dateIso: h.clock.nowIso() });
}

/**
 * Fills the Administrators' inboxes with every category and priority the
 * filters need, at four instants a minute apart:
 *   t1  two system items in one transaction (one shared createdAtIso);
 *   t2  a governance `action` item (pending approval);
 *   t3  admin2's approval: the pending items close and admin gets a governance `info` item;
 *   t4  three more system items in one transaction.
 * Resolves to the request record.
 */
async function fillAdminInbox() {
  h.advance(MINUTE_MS);
  await emitOk(h, [jobFailing('probe.alpha'), jobFailing('probe.bravo')]);

  h.advance(MINUTE_MS);
  const calendar = h.records('programCalendars').find((r) => r.programCode === 'HAVEN');
  const request = await createdRequest(await h.as('director'), { programCode: 'HAVEN', baseRevision: calendar.revision, proposedValue: closeAtFive(calendar) });
  expect(request.status).toBe('pending_approval');

  h.advance(MINUTE_MS);
  const approved = await actedRequest(await h.as('admin2'), request.id, 'approve', { baseVersion: request.version, reason: DECISION_REASON });
  expect(approved.status).toBe('activated');

  h.advance(MINUTE_MS);
  await emitOk(h, [jobFailing('probe.charlie'), jobFailing('probe.delta'), jobFailing('probe.echo')]);

  // Preconditions the filter and paging tests rely on.
  const mine = h.notificationsFor('admin');
  expect(new Set(mine.map((n) => n.category))).toEqual(new Set(['system', 'governance']));
  expect(mine.some((n) => n.category === 'governance' && n.priority === 'action')).toBe(true);
  expect(mine.some((n) => n.category === 'governance' && n.priority === 'info')).toBe(true);
  expect(mine.filter((n) => n.category === 'system')).toHaveLength(5);
  return request;
}

/** Walks GET /api/notifications page by page; resolves to the pages of IDs and the last meta. */
async function walk(key, query, limit) {
  const pages = [];
  let cursor;
  let meta = null;
  do {
    const res = await list(key, { ...query, limit, cursor });
    expectStatus(res, 200, `GET ${LIST_PATH} page ${pages.length + 1}`);
    pages.push(ids(res.body.data));
    meta = res.body.meta;
    cursor = meta.nextCursor;
    if (cursor !== null) expect(typeof cursor).toBe('string');
  } while (cursor !== null && pages.length < 100);
  return { pages, meta };
}

describe('GET /api/notifications', () => {
  // @spec NOTIF-API-002, NOTIF-API-020
  it(
    "returns only the caller's notifications, newest first by (createdAtIso, id), each with linkAvailable and the storeRev",
    async () => {
      await start();
      await fillAdminInbox();
      const expected = expectedFor('admin');
      // Ties on createdAtIso exist, so the id tie-break is exercised.
      expect(new Set(expected.map((n) => n.createdAtIso)).size).toBeLessThan(expected.length);

      const res = await list('admin');

      expectStatus(res, 200, 'GET /api/notifications as admin');
      expect(ids(res.body.data)).toEqual(ids(expected));
      // System and governance links are visible to an Administrator (IAM canSee).
      expect(res.body.data).toEqual(expected.map((n) => ({ ...n, linkAvailable: true })));
      expect(res.body.meta).toMatchObject({ storeRev: h.storeRev(), storeEpoch: h.storeEpoch(), nextCursor: null });
      for (const n of res.body.data) expect(n.recipientUserId).toBe(ACC.admin.id);

      // admin2 has its own copies of the system items, never admin's.
      const other = await list('admin2');
      expectStatus(other, 200, 'GET /api/notifications as admin2');
      expect(ids(other.body.data)).toEqual(ids(expectedFor('admin2')));
      expect(ids(other.body.data).filter((id) => ids(expected).includes(id))).toEqual([]);
    },
    TEST_MS,
  );

  // @spec NOTIF-API-003
  it(
    'applies unread, category and priority together, a comma-separated value matching any of its keys',
    async () => {
      await start();
      await fillAdminInbox();
      // One system item read, so `unread` splits the list.
      const [readOne] = expectedFor('admin', (n) => n.category === 'system');
      expectStatus(await (await h.as('admin')).action('notifications', readOne.id, 'markRead', { baseVersion: readOne.version }), 200, 'markRead');

      const cases = [
        [{ unread: 'true' }, (n) => n.readAtIso === null],
        [{ unread: 'false' }, (n) => n.readAtIso !== null],
        [{ category: 'system' }, (n) => n.category === 'system'],
        [{ category: 'governance' }, (n) => n.category === 'governance'],
        [{ category: 'system,governance' }, () => true],
        [{ category: 'workflow,sla' }, () => false],
        [{ priority: 'info' }, (n) => n.priority === 'info'],
        [{ priority: 'action,escalation' }, (n) => n.priority === 'action' || n.priority === 'escalation'],
        [{ category: 'governance', priority: 'action' }, (n) => n.category === 'governance' && n.priority === 'action'],
        [{ unread: 'true', category: 'system' }, (n) => n.readAtIso === null && n.category === 'system'],
        [
          { unread: 'true', category: 'system,governance', priority: 'info,action' },
          (n) => n.readAtIso === null && ['system', 'governance'].includes(n.category) && ['info', 'action'].includes(n.priority),
        ],
      ];
      for (const [query, keep] of cases) {
        const res = await list('admin', query);
        expectStatus(res, 200, `GET ${LIST_PATH} ${JSON.stringify(query)}`);
        expect(ids(res.body.data), JSON.stringify(query)).toEqual(ids(expectedFor('admin', keep)));
      }
    },
    TEST_MS,
  );

  // @spec NOTIF-API-004
  it(
    'returns at most 50 without limit, and accepts limit 1 and limit 200',
    async () => {
      await start();
      h.advance(MINUTE_MS);
      const names = Array.from({ length: 55 }, (_, i) => `probe.job-${String(i + 1).padStart(2, '0')}`);
      await emitOk(h, names.map(jobFailing));
      const expected = expectedFor('admin');
      expect(expected.length).toBeGreaterThan(50);

      const byDefault = await list('admin');
      expectStatus(byDefault, 200, 'GET without limit');
      expect(ids(byDefault.body.data)).toEqual(ids(expected).slice(0, 50));
      expect(byDefault.body.meta.nextCursor).not.toBeNull();

      const one = await list('admin', { limit: 1 });
      expectStatus(one, 200, 'GET limit=1');
      expect(ids(one.body.data)).toEqual(ids(expected).slice(0, 1));

      const max = await list('admin', { limit: 200 });
      expectStatus(max, 200, 'GET limit=200');
      expect(ids(max.body.data)).toEqual(ids(expected));
      expect(max.body.meta.nextCursor).toBeNull();
    },
    TEST_MS,
  );

  // @spec NOTIF-API-005, NOTIF-API-006
  it(
    'pages with an opaque cursor without skipping or repeating notifications that share a createdAtIso, and ends with nextCursor null',
    async () => {
      await start();
      await fillAdminInbox();
      // A third batch of five in one transaction: page boundaries fall inside a tie.
      h.advance(MINUTE_MS);
      await emitOk(h, ['probe.f1', 'probe.f2', 'probe.f3', 'probe.f4', 'probe.f5'].map(jobFailing));
      const expected = ids(expectedFor('admin'));

      for (const limit of [1, 2, 3, 4]) {
        const { pages } = await walk('admin', {}, limit);
        const flat = pages.flat();
        expect(flat, `limit ${limit}`).toEqual(expected);
        expect(new Set(flat).size).toBe(flat.length);
        for (const page of pages.slice(0, -1)) expect(page).toHaveLength(limit);
      }

      // A filtered walk pages the same way.
      const { pages } = await walk('admin', { category: 'system' }, 2);
      expect(pages.flat()).toEqual(ids(expectedFor('admin', (n) => n.category === 'system')));

      // A page that returns the last notification carries nextCursor null.
      const exact = await list('admin', { limit: expected.length });
      expectStatus(exact, 200, 'GET with limit equal to the count');
      expect(ids(exact.body.data)).toEqual(expected);
      expect(exact.body.meta.nextCursor).toBeNull();
    },
    TEST_MS,
  );

  // @spec NOTIF-API-001
  it(
    'accepts no recipient parameter: naming another user is refused at query.recipientUserId',
    async () => {
      await start();
      await fillAdminInbox();

      const res = await list('admin', { recipientUserId: ACC.admin2.id });

      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      expect(Object.keys(res.body.error.fields)).toContain('query.recipientUserId');
    },
    TEST_MS,
  );
});

describe('GET /api/notifications errors', () => {
  // @spec NOTIF-ERR-007
  it(
    'answers 422 VALIDATION_FAILED at query.<name> for each invalid parameter, and lists every failing parameter at once',
    async () => {
      await start();
      await fillAdminInbox();

      const single = [
        [{ category: 'billing' }, 'query.category'],
        [{ category: 'system,billing' }, 'query.category'],
        [{ priority: 'urgent' }, 'query.priority'],
        [{ priority: 'info,urgent' }, 'query.priority'],
        [{ unread: 'yes' }, 'query.unread'],
        [{ unread: '1' }, 'query.unread'],
        [{ limit: 0 }, 'query.limit'],
        [{ limit: 201 }, 'query.limit'],
        [{ cursor: 'not a cursor' }, 'query.cursor'],
      ];
      for (const [query, path] of single) {
        const res = await list('admin', query);
        expect(res.status, JSON.stringify(query)).toBe(422);
        expect(res.body.error.code).toBe('VALIDATION_FAILED');
        expect(Object.keys(res.body.error.fields), JSON.stringify(query)).toEqual([path]);
      }

      const all = await list('admin', { category: 'billing', priority: 'urgent', unread: 'maybe', limit: 500, cursor: '%%%' });
      expect(all.status).toBe(422);
      expect(all.body.error.code).toBe('VALIDATION_FAILED');
      expect(Object.keys(all.body.error.fields).sort()).toEqual(['query.category', 'query.cursor', 'query.limit', 'query.priority', 'query.unread']);
    },
    TEST_MS,
  );
});

describe('GET /api/notifications/:id and ?ids=', () => {
  // @spec NOTIF-API-007, NOTIF-API-001, NOTIF-API-020
  it(
    "returns the caller's own notification, and 404 NOT_FOUND alike for another user's and for an unknown ID",
    async () => {
      await start();
      await fillAdminInbox();
      const [mine] = expectedFor('admin');
      const [theirs] = expectedFor('admin2');
      const client = await h.as('admin');

      const own = await client.get(`${LIST_PATH}/${mine.id}`);
      expectStatus(own, 200, 'GET own notification');
      expect(own.body.data).toEqual({ ...mine, linkAvailable: true });
      expect(own.body.meta).toMatchObject({ storeRev: h.storeRev() });

      const others = await client.get(`${LIST_PATH}/${theirs.id}`);
      const unknown = await client.get(`${LIST_PATH}/${UNKNOWN_NOTIFICATION_ID}`);
      expect(others.status).toBe(404);
      expect(others.body.error.code).toBe('NOT_FOUND');
      expect(unknown.status).toBe(404);
      expect(unknown.body.error.code).toBe('NOT_FOUND');
      const withoutRequestId = (body) => {
        const { requestId, ...details } = body.error.details ?? {};
        return { ...body.error, details };
      };
      expect(withoutRequestId(others.body)).toEqual(withoutRequestId(unknown.body));
    },
    TEST_MS,
  );

  // @spec NOTIF-API-001
  it(
    'accepts no recipient parameter on the record read: naming any user is refused at query.recipientUserId, and never returns another user record',
    async () => {
      await start();
      await fillAdminInbox();
      const [mine] = expectedFor('admin');
      const [theirs] = expectedFor('admin2');
      const client = await h.as('admin');

      for (const [id, recipient] of [
        [mine.id, ACC.admin2.id],
        [mine.id, ACC.admin.id],
        [theirs.id, ACC.admin2.id],
      ]) {
        const res = await client.get(`${LIST_PATH}/${id}`, { query: { recipientUserId: recipient } });
        expect(res.status, `${id} as ${recipient}`).toBe(422);
        expect(res.body.error.code).toBe('VALIDATION_FAILED');
        expect(Object.keys(res.body.error.fields)).toEqual(['query.recipientUserId']);
        expect(res.body).not.toHaveProperty('data');
      }
    },
    TEST_MS,
  );

  // @spec NOTIF-API-008, NOTIF-API-001, NOTIF-API-020
  it(
    "returns only the caller's records among the named IDs and lists another user's and unknown IDs in meta.missing",
    async () => {
      await start();
      await fillAdminInbox();
      const [first, second] = expectedFor('admin');
      const [theirs] = expectedFor('admin2');

      const res = await list('admin', { ids: [first.id, theirs.id, second.id, UNKNOWN_NOTIFICATION_ID] });

      expectStatus(res, 200, 'GET ?ids=');
      expect(ids(res.body.data).sort()).toEqual([first.id, second.id].sort());
      for (const n of res.body.data) {
        const stored = h.notificationById(n.id);
        expect(n).toEqual({ ...stored, linkAvailable: true });
      }
      expect([...res.body.meta.missing].sort()).toEqual([theirs.id, UNKNOWN_NOTIFICATION_ID].sort());
    },
    TEST_MS,
  );
});

describe('linkAvailable and a change of program scope', () => {
  // @spec NOTIF-LINK-013, NOTIF-API-020
  it(
    'keeps every notification of a QA Lead moved out of HAVEN, now with linkAvailable false on each read, and never stores the flag',
    async () => {
      await start();
      const evaluation = await submitHigh(h, 1);
      const item = itemOf(h, { entityId: evaluation.id, type: 'evaluation_submitted', recipientKey: 'qaLead' });
      const colleague = itemOf(h, { entityId: evaluation.id, type: 'evaluation_submitted', recipientKey: 'qaLead2' });

      const before = await list('qaLead');
      expectStatus(before, 200, 'GET as qaLead before the move');
      const beforeIds = ids(before.body.data);
      expect(beforeIds).toContain(item.id);
      expect(before.body.data.find((n) => n.id === item.id).linkAvailable).toBe(true);

      // A store edit: qaLead now holds OTHER only; new sessions see the new scope.
      await moveOutOfHavenByStoreEdit(h, 'qaLead');
      h.advance(MINUTE_MS);

      const after = await list('qaLead');
      expectStatus(after, 200, 'GET as qaLead after the move');
      expect(ids(after.body.data)).toEqual(beforeIds);
      expect(after.body.data.find((n) => n.id === item.id).linkAvailable).toBe(false);

      const client = await h.as('qaLead');
      const one = await client.get(`${LIST_PATH}/${item.id}`);
      expectStatus(one, 200, 'GET :id after the move');
      expect(one.body.data).toMatchObject({ id: item.id, linkAvailable: false });

      const byIds = await list('qaLead', { ids: [item.id] });
      expectStatus(byIds, 200, 'GET ?ids= after the move');
      expect(byIds.body.data).toEqual([expect.objectContaining({ id: item.id, linkAvailable: false })]);

      const summary = await client.query('notifications', 'summary', {});
      expectStatus(summary, 200, 'summary after the move');
      expect(summary.body.data.latest.find((n) => n.id === item.id)).toMatchObject({ linkAvailable: false });

      // qaLead2 still holds HAVEN: the same evaluation is still visible to them.
      const colleagueList = await list('qaLead2');
      expect(colleagueList.body.data.find((n) => n.id === colleague.id).linkAvailable).toBe(true);

      const marked = await client.action('notifications', item.id, 'markRead', { baseVersion: h.notificationById(item.id).version });
      expectStatus(marked, 200, 'markRead after the move');
      expect(marked.body.data).toMatchObject({ id: item.id, linkAvailable: false });

      // The flag is derived per response: no stored notification carries it.
      expect(h.notificationById(item.id)).not.toHaveProperty('linkAvailable');
      const document = await h.readDocument();
      for (const n of document.notifications) expect(n).not.toHaveProperty('linkAvailable');
    },
    TEST_MS,
  );
});
