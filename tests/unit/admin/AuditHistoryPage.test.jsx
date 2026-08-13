// The audit history page, src/admin/AuditHistoryPage.jsx registered as
// PAGE_COMPONENTS `audit` for #/audit (build slice 10, sub-slice 10b, area
// B12; decisions G222, G223, G225, G226 and G239 in
// docs/research/slice10/decisions-10.md): a DataTable of GET
// /api/audit-events, its filters held in the hash query and serialized
// through adminListQuery('audit', params), action codes shown through
// AUDIT_ACTION_LABELS, and times in settings.organization.timezone
// (UI-DS-TZ-005).
//
// Staged under tests/_pending/slice10/unit/admin/; the 10b pre-flight moves it
// to tests/unit/admin/, so the relative imports below are relative to that
// final place. admin-fixtures.js is staged by 10a at
// tests/_pending/slice10/helpers/ui/ and moved to tests/helpers/ui/.
//
// Expected behavior comes from:
//   - docs/intent/workspace-ui/design-system/design-system-specs.md
//     UI-DS-TZ-005 (cross-program audit history belongs to no program) and
//     UI-DS-LABEL-001 (domain keys only through the label maps);
//   - docs/intent/workspace-ui/shell-and-navigation/shell-and-navigation-specs.md
//     UI-NAV-URL-001 (a list page's filters in the hash query);
//   - the data-platform design (Audit Event Store; API table: the filters of
//     GET /api/audit-events) and decision G239 (`{ data, meta.nextCursor }`);
//   - decisions G225 (administration lists keep their parameters through
//     adminListQuery) and G226 (AUDIT_ACTION_LABELS over the frozen
//     AUDIT_ACTION_CODES list).
//
// Contract choices where no design fixes the detail yet (the G222 owner
// design records them in the 10b pre-flight):
//   - the audit list's hash parameters carry the API filter names
//     (entityType, entityId, actorUserId, programCode, action, fromIso,
//     toIso), so the page passes them to GET /api/audit-events unchanged;
//   - each event is one table row (`tr` or role "row") holding its time;
//   - every instant renders through DateTime as `<time dateTime={iso}>`.
// The time zone test uses events with no program: whether an event of one
// program shows in that program's calendar zone is left to the G222 owner
// design.
//
// Vitest project 'ui' (jsdom), real timers. Test data only: every name and ID
// is fictional.

import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { formatDateTime } from '../../../src/ui/format.js';
import { AUDIT_ACTION_LABELS, AUDIT_ENTITY_LABELS } from '../../../src/ui/labels.js';
import { reply, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { ADMIN_BOOTSTRAP, ADMIN_USER_ID, FIND, closeAdminScreen, mainRegion, openAdminScreen, squash } from '../../helpers/ui/admin-fixtures.js';

vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const AUDIT_PATH = '/api/audit-events';
// The organization zone (UTC+5, no daylight saving) differs from the machine zone.
const ORG_ZONE = 'Asia/Karachi';
const MACHINE_ZONE = 'Pacific/Kiritimati';
const ORIGINAL_TZ = process.env.TZ;

/** A served audit event with no program unless `programCode` is given. */
function auditEvent(n, { atIso, action, entityType, entityId, programCode = null }) {
  return {
    id: `AUD-01JA9G0V8K${String(n).padStart(16, '0')}`,
    atIso,
    actorUserId: ADMIN_USER_ID,
    actorRole: 'administrator',
    actorNameSnapshot: 'Test Administrator',
    source: 'user',
    jobName: null,
    requestId: `req-${n}`,
    action,
    entityType,
    entityId,
    programCode,
    reason: null,
    details: {},
  };
}

const EVENTS = Object.freeze([
  auditEvent(3, { atIso: '2026-10-08T15:20:00.000Z', action: 'job.run_requested', entityType: 'job', entityId: 'sla.scan' }),
  auditEvent(2, { atIso: '2026-10-08T11:05:00.000Z', action: 'user.updated', entityType: 'user', entityId: 'USR-01JA9G0V8K0000000000000077' }),
  auditEvent(1, { atIso: '2026-10-07T21:45:00.000Z', action: 'settings.organization_updated', entityType: 'settings', entityId: 'settings' }),
]);

function listReply(events) {
  return reply(200, { data: structuredClone(events), meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null } });
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
  process.env.TZ = MACHINE_ZONE;
});

afterEach(() => {
  closeAdminScreen();
  resetBrowserState();
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
});

/** The Administrator bootstrap with the organization zone set to ORG_ZONE. */
function bootstrapInOrgZone() {
  const body = structuredClone(ADMIN_BOOTSTRAP);
  body.data.settings.organization.timezone = ORG_ZONE;
  return body;
}

/** Open #/audit`query` with GET /api/audit-events answering `events`, and wait for the rows. */
async function openAudit({ query = '', events = EVENTS } = {}) {
  const page = await openAdminScreen({ hash: `#/audit${query}`, bootstrap: bootstrapInOrgZone(), handlers: { [`GET ${AUDIT_PATH}`]: listReply(events) } });
  await waitFor(() => expect(page.fake.requestsTo('GET', AUDIT_PATH).length).toBeGreaterThan(0), FIND);
  await waitFor(() => {
    for (const event of events) expect(rowAt(event.atIso), `a row for ${event.id}`).not.toBeNull();
  }, FIND);
  return page;
}

/** The table row holding the `<time>` of `iso`. */
function rowAt(iso) {
  return mainRegion().querySelector(`time[datetime="${iso}"]`)?.closest('tr, [role="row"]') ?? null;
}

/** The query parameters of the last GET /api/audit-events. */
function lastAuditQuery(fake) {
  const request = fake.requestsTo('GET', AUDIT_PATH).at(-1);
  return Object.fromEntries(new URLSearchParams(request.query));
}

describe('audit history times', () => {
  // @spec UI-DS-TZ-005, UI-ADMIN-AUDIT-001
  it('shows each event time in the organization time zone, not the machine zone', async () => {
    await openAudit();

    for (const event of EVENTS) {
      const time = rowAt(event.atIso).querySelector(`time[datetime="${event.atIso}"]`);
      expect(time, `a <time> for ${event.id}`).not.toBeNull();
      expect(time.getAttribute('title')).toBe(formatDateTime(event.atIso, { timeZone: ORG_ZONE }));
      expect(time.getAttribute('title')).not.toBe(formatDateTime(event.atIso, { timeZone: MACHINE_ZONE }));
      expect(squash(rowAt(event.atIso).textContent)).not.toContain('(timezone missing)');
    }
  });
});

describe('audit action codes', () => {
  // @spec UI-DS-LABEL-001, UI-ADMIN-AUDIT-001
  it('names each action through AUDIT_ACTION_LABELS and never shows the raw code', async () => {
    await openAudit();

    for (const event of EVENTS) {
      const label = AUDIT_ACTION_LABELS[event.action];
      expect(typeof label === 'string' && label.length > 0, `AUDIT_ACTION_LABELS has ${event.action}`).toBe(true);
      expect(squash(rowAt(event.atIso).textContent)).toContain(label);
    }
    const text = squash(mainRegion().textContent);
    for (const event of EVENTS) expect(text).not.toContain(event.action);
  });
});

describe('audit history reasons', () => {
  // @spec EVAL-REOPEN-013, UI-ADMIN-AUDIT-001
  it("shows an Administrator reopening's reason in the Reason column of its row", async () => {
    const REOPEN_REASON = 'Reopened to recheck the L2 rating after a call audio review.';
    const reopened = {
      ...auditEvent(4, { atIso: '2026-10-08T16:40:00.000Z', action: 'evaluation.reopened', entityType: 'evaluation', entityId: 'EV-1034', programCode: 'HAVEN' }),
      reason: REOPEN_REASON,
      details: { destination: 'qa_lead_review' },
    };
    await openAudit({ events: [reopened, ...EVENTS] });

    const row = rowAt(reopened.atIso);
    expect(squash(row.textContent)).toContain(squash(AUDIT_ACTION_LABELS['evaluation.reopened']));
    const table = row.closest('table');
    const headers = [...table.querySelectorAll('thead th')].map((th) => squash(th.textContent));
    const reasonColumn = headers.indexOf(squash('Reason'));
    expect(reasonColumn, 'a Reason column').toBeGreaterThanOrEqual(0);
    expect(squash(row.querySelectorAll('td, th')[reasonColumn].textContent)).toBe(squash(REOPEN_REASON));
  });
});

describe('audit history columns', () => {
  // @spec UI-ADMIN-AUDIT-001
  it('shows one row per served event in the served order (newest first) under Time, Actor, Action, Record, Program and Reason', async () => {
    const programmed = auditEvent(4, { atIso: '2026-10-08T16:40:00.000Z', action: 'evaluation.reopened', entityType: 'evaluation', entityId: 'EV-1034', programCode: 'HAVEN' });
    const events = [programmed, ...EVENTS];
    await openAudit({ events });
    const table = rowAt(programmed.atIso).closest('table');
    const headers = [...table.querySelectorAll('thead th')].map((th) => squash(th.textContent)).filter(Boolean);
    expect(headers).toEqual(['Time', 'Actor', 'Action', 'Record', 'Program', 'Reason']);
    const rows = [...table.querySelectorAll('tbody tr')];
    expect(rows).toHaveLength(events.length);
    expect(rows.map((row) => row.querySelector('time').getAttribute('datetime'))).toEqual(events.map((e) => e.atIso));
    const cell = (event, name) => squash(rowAt(event.atIso).querySelectorAll('td, th')[headers.indexOf(name)].textContent);
    expect(cell(programmed, 'Actor')).toBe('Test Administrator');
    expect(cell(programmed, 'Record')).toBe(`${AUDIT_ENTITY_LABELS.evaluation} EV-1034`);
    expect(cell(programmed, 'Program')).toBe('Haven Care Line');
    expect(cell(EVENTS[0], 'Record')).toBe(`${AUDIT_ENTITY_LABELS.job} sla.scan`);
    expect(cell(EVENTS[0], 'Program')).toBe('');
  });

  // @spec UI-ADMIN-AUDIT-010
  it('names the program by its name, never its code, and offers the Program filter by name', async () => {
    const programmed = auditEvent(4, { atIso: '2026-10-08T16:40:00.000Z', action: 'evaluation.reopened', entityType: 'evaluation', entityId: 'EV-1034', programCode: 'HAVEN' });
    const { user } = await openAudit({ events: [programmed, ...EVENTS] });
    const row = rowAt(programmed.atIso);
    expect(squash(row.textContent)).toContain('Haven Care Line');
    expect(squash(row.textContent)).not.toMatch(/\bHAVEN\b/);
    await user.click(within(mainRegion()).getByRole('combobox', { name: 'Program' }));
    const options = (await screen.findAllByRole('option', {}, FIND)).map((o) => squash(o.textContent));
    expect(options).toEqual(['All programs', 'Haven Care Line', 'Harbor Outreach', 'Spare Pilot']);
  });

  // @spec UI-ADMIN-AUDIT-009
  it('writes the record type on one line and the whole record ID on its own line beneath it, in the ID font', async () => {
    const request = auditEvent(5, { atIso: '2026-10-08T16:50:00.000Z', action: 'sla_configuration_request.approved', entityType: 'sla_configuration_request', entityId: 'SCR-01M46CP7000HMJ6PQZFV4YDA4R' });
    await openAudit({ events: [request, ...EVENTS] });
    const row = rowAt(request.atIso);
    const id = [...row.querySelectorAll('span, a')].find((el) => el.textContent === request.entityId);
    expect(id, 'the ID in an element of its own').toBeDefined();
    const classes = (id.getAttribute('class') ?? '').split(/\s+/);
    expect(classes).toContain('font-mono');
    expect(classes).toContain('block');
    expect(classes).not.toContain('break-all');
    expect(classes).toContain('[overflow-wrap:anywhere]');
    // One unbroken line while the content region (a size container) is at least 70rem wide, where it holds the whole
    // ID beside the other minimums; no viewport breakpoint outside UI-DS-STYLE-019's five.
    expect(classes).toContain('@min-[70rem]:whitespace-nowrap');
    expect(classes.some((c) => c.startsWith('min-['))).toBe(false);
    expect(id.closest('.\\@container'), 'the content region is the size container').not.toBeNull();
    expect(squash(id.previousElementSibling?.textContent ?? '')).toBe(squash(AUDIT_ENTITY_LABELS.sla_configuration_request));
  });

  // @spec UI-ADMIN-AUDIT-007
  it('names an event with no actor user "System (jobName)" when jobName is set and "System" when it is null, whatever its source', async () => {
    const system = (n, atIso, jobName, source) => ({
      ...auditEvent(n, { atIso, action: 'evaluation.sla_breached', entityType: 'evaluation', entityId: `EV-10${n}` }),
      actorUserId: null,
      actorRole: null,
      actorNameSnapshot: 'System',
      source,
      jobName,
      requestId: null,
    });
    const seededJob = system(7, '2026-10-08T17:30:00.000Z', 'sla.scan', 'seed');
    const seededPlain = system(6, '2026-10-08T17:20:00.000Z', null, 'seed');
    const liveJob = system(5, '2026-10-08T17:10:00.000Z', 'sla.scan', 'job');
    const events = [seededJob, seededPlain, liveJob, ...EVENTS];
    await openAudit({ events });
    const table = rowAt(seededJob.atIso).closest('table');
    const headers = [...table.querySelectorAll('thead th')].map((th) => squash(th.textContent)).filter(Boolean);
    const actor = (event) => squash(rowAt(event.atIso).querySelectorAll('td, th')[headers.indexOf('Actor')].textContent);
    expect(actor(seededJob)).toBe('System (sla.scan)');
    expect(actor(seededPlain)).toBe('System');
    expect(actor(liveJob)).toBe('System (sla.scan)');
    expect(actor(EVENTS[0])).toBe('Test Administrator');
  });
});

describe('audit history user records', () => {
  // @spec UI-ADMIN-AUDIT-006
  it("names a user record by the user's name, linked to the user page, and keeps the ID of a user the directory lacks", async () => {
    const admin = bootstrapInOrgZone().data.users.find((u) => u.id === ADMIN_USER_ID);
    const known = auditEvent(4, { atIso: '2026-10-08T15:40:00.000Z', action: 'user.updated', entityType: 'user', entityId: ADMIN_USER_ID });
    await openAudit({ events: [known, ...EVENTS] });
    const row = rowAt(known.atIso);
    const link = within(row).getByRole('link', { name: admin.name });
    expect(link.getAttribute('href')).toMatch(new RegExp(`#/users/${ADMIN_USER_ID}$`));
    expect(squash(row.textContent)).not.toContain(ADMIN_USER_ID);
    expect(squash(rowAt(EVENTS[1].atIso).textContent)).toContain('USR-01JA9G0V8K0000000000000077');
  });
});

describe('audit history filters in the hash query', () => {
  // @spec UI-NAV-URL-001, UI-ADMIN-AUDIT-002
  it('reads the filters from the hash query and sends them to GET /api/audit-events', async () => {
    const { fake } = await openAudit({
      query: `?entityType=user&actorUserId=${ADMIN_USER_ID}&fromIso=2026-10-01T00:00:00.000Z`,
      events: [EVENTS[1]],
    });

    expect(lastAuditQuery(fake)).toMatchObject({ entityType: 'user', actorUserId: ADMIN_USER_ID, fromIso: '2026-10-01T00:00:00.000Z' });
  });

  // @spec UI-NAV-URL-001, UI-ADMIN-AUDIT-002
  it('sends no filter for #/audit with no query', async () => {
    const { fake } = await openAudit();

    const query = lastAuditQuery(fake);
    for (const name of ['entityType', 'entityId', 'actorUserId', 'programCode', 'action', 'fromIso', 'toIso', 'cursor']) {
      expect(query[name], name).toBeUndefined();
    }
  });
});

describe('audit history paging', () => {
  // @spec UI-ADMIN-AUDIT-003
  it('offers "Load more" while meta.nextCursor is set, sends the same filters with that cursor, and appends the rows', async () => {
    const CURSOR = 'TESTcursorPage2';
    const pages = (request) => {
      const cursor = new URLSearchParams(request.query).get('cursor');
      const [data, nextCursor] = cursor === CURSOR ? [[EVENTS[2]], null] : [[EVENTS[0], EVENTS[1]], CURSOR];
      return reply(200, { data: structuredClone(data), meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor } });
    };
    const { fake, user } = await openAdminScreen({ hash: '#/audit?entityType=user', bootstrap: bootstrapInOrgZone(), handlers: { [`GET ${AUDIT_PATH}`]: pages } });
    await waitFor(() => expect(rowAt(EVENTS[1].atIso)).not.toBeNull(), FIND);
    expect(rowAt(EVENTS[2].atIso)).toBeNull();

    const more = await within(mainRegion()).findByRole('button', { name: /^Load more$/ }, FIND);
    await user.click(more);
    await waitFor(() => expect(rowAt(EVENTS[2].atIso)).not.toBeNull(), FIND);
    expect(lastAuditQuery(fake)).toEqual({ entityType: 'user', cursor: CURSOR });
    for (const event of EVENTS) expect(rowAt(event.atIso), event.id).not.toBeNull();
    await waitFor(() => expect(within(mainRegion()).queryByRole('button', { name: /^Load more$/ })).toBeNull(), FIND);
  });
});
