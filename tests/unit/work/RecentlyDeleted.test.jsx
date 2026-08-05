// Recently deleted, src/work/RecentlyDeleted.jsx registered as
// PAGE_COMPONENTS `deleted` for #/deleted (build slice 4, sub-slice 4c, area
// C8; decision G90): the list of soft-deleted drafts on the shared DataTable,
// read through the deleted-only filter `includeDeleted=only` (decision G69),
// with the columns ID, Care Navigator, Deleted, Deleted by and Reason, rows
// whose ID links to the evaluation page (whose deleted banner offers
// Restore), no row action, an empty state, and the page open only to the
// assigned QAS and Administrators (the screen half of EVAL-DELETE-004; the
// server half is tests/api/evaluations/recently-deleted-list.test.js).
//
// Staged under tests/_pending/unit/work/; the 4c pre-flight moves it
// unchanged to tests/unit/work/, so the imports below are relative to that
// final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Table View and
// List Conventions: Recently deleted uses DataTable; Build Slices row 4),
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (Visibility:
// a deleted draft is visible to its assigned QAS and Administrators;
// EvaluationSummary with `deleted: { atIso, byUserId, reason }` for readers
// allowed to see deleted drafts, G69), the shell-and-navigation design (the
// #/deleted route needs evaluation.author or evaluation.administer; the
// not-permitted page) and decisions G69 and G90 in
// docs/research/slice4/decisions-4.md. The empty-state copy "No deleted
// drafts" is the owner decision on G90; the list itself is UI-WORK-TABLE-040.
//
// Vitest project 'ui' (jsdom), real timers. Test data only: every name, MRN
// and ID is fictional.

import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { maskMrn } from '../../../src/domain/masking.js';
import { PAGE_COMPONENTS } from '../../../src/shell/RoutedPage.jsx';
import { RecentlyDeleted } from '../../../src/work/RecentlyDeleted.jsx';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { createFakeApi, reply, replyError, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow } from '../../helpers/server/signin-app-harness.js';
import { CN_ID } from '../../helpers/server/eval-domain-fixtures.js';
import { createFakeEventSources, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import { DIRECTORY, PEOPLE, TEXT } from '../../helpers/ui/evaluation-projections.js';
import { authMeFor, bootstrapWithDirectory, DIRECTORY_USERS } from '../../helpers/ui/work-item-fixtures.js';

vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const FIND = { timeout: 15000 };
const LIST_PATH = '/api/evaluations';
const MY_WORK_PATH = '/api/work-items/queries/myWork';
const SUMMARY_PATH = '/api/notifications/queries/summary';
const HEADERS = ['ID', 'Care Navigator', 'Deleted', 'Deleted by', 'Reason'];
const NOT_PERMITTED = 'This page is not available for your role';
const QAS_DELETE_REASON = 'Deleted by the assigned QAS.';

const OWN_DELETED = 'EV-1701';
const OTHER_QAS_DELETED = 'EV-1702';

/** A soft-deleted draft's EvaluationSummary row, as a reader allowed to see deleted drafts gets it (G69). */
function deletedRow(id, { assignedQasUserId = PEOPLE.qas.id, deletedBy = PEOPLE.qas.id, reason = QAS_DELETE_REASON, careNavigatorNameSnapshot = 'Test Navigator One' } = {}) {
  return {
    id,
    version: 5,
    status: 'draft',
    programCode: 'HAVEN',
    careNavigatorId: CN_ID,
    careNavigatorNameSnapshot,
    qasUserId: assignedQasUserId,
    assignedQasUserId,
    assignedOpsUserId: null,
    score: null,
    scoreClassification: null,
    effectiveSeverity: null,
    flags: [],
    mrnMasked: maskMrn(`SYN-70${id.slice(3)}`),
    encounterTypeId: null,
    encounterLocal: null,
    encounterAtIso: null,
    timezone: 'America/New_York',
    createdAtIso: '2026-10-05T17:00:00.000Z',
    updatedAtIso: '2026-10-06T17:00:00.000Z',
    coachingDraftSavedAtIso: null,
    deleted: { atIso: '2026-10-06T17:00:00.000Z', byUserId: deletedBy, reason },
    allowedActions: ['restoreDraft'],
    activeAttempt: null,
  };
}

let live;

/** Render the App signed in as `role` at #/deleted; GET /api/evaluations answers `rows` for includeDeleted=only. */
async function openRecentlyDeleted(role, rows, { list } = {}) {
  setViewportWidth(1280);
  const authMe = authMeFor(role);
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrapWithDirectory(authMe, DIRECTORY)) });
  fake.on('POST', MY_WORK_PATH, reply(200, { data: { items: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } }));
  fake.on(
    'POST',
    SUMMARY_PATH,
    reply(200, { data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42 } }),
  );
  // `list` is a sequence of responders (createFakeApi takes each in turn, the last one repeating).
  fake.on(
    'GET',
    LIST_PATH,
    ...(list ?? [
      (request) => {
        const only = new URLSearchParams(request.query).get('includeDeleted') === 'only';
        const data = only ? rows : [];
        return reply(200, { data, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null, total: data.length, excluded: {} } });
      },
    ]),
  );
  scriptLiveRoutes(fake);
  live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  await renderApp({ fake, hash: '#/deleted' });
  await screen.findByRole('heading', { level: 1 }, FIND);
  return { fake };
}

function main() {
  return document.getElementById('main-content');
}

/** List requests other than the live client's `?ids=` refetches. */
function listRequests(fake) {
  return fake.requestsTo('GET', LIST_PATH).filter((r) => !new URLSearchParams(r.query).has('ids'));
}

function text(element) {
  return (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/** The body rows of the table in main. */
async function bodyRows() {
  const table = await within(main()).findByRole('table', {}, FIND);
  return within(table)
    .getAllByRole('row')
    .filter((row) => within(row).queryAllByRole('cell').length > 0);
}

beforeEach(() => {
  resetBrowserState();
});

afterEach(() => {
  live?.restore();
  live = undefined;
  resetAppGlobals();
  resetBrowserState();
});

// ---------------------------------------------------------------------------

describe('the Recently deleted page', () => {
  // @spec UI-WORK-TABLE-001, UI-WORK-TABLE-040
  it('registers RecentlyDeleted as the page of the `deleted` route', () => {
    expect(PAGE_COMPONENTS.deleted).toBe(RecentlyDeleted);
  });

  // @spec UI-WORK-TABLE-001, UI-WORK-TABLE-040, EVAL-DELETE-004
  it('lists the QAS\'s deleted drafts on the shared DataTable, read through includeDeleted=only', async () => {
    const { fake } = await openRecentlyDeleted('qas', [deletedRow(OWN_DELETED)]);

    await waitFor(() => expect(listRequests(fake).length).toBeGreaterThan(0), FIND);
    for (const request of listRequests(fake)) expect(new URLSearchParams(request.query).get('includeDeleted')).toBe('only');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Recently deleted');

    const rows = await bodyRows();
    expect(main().querySelector('[data-slot="data-table"]')).not.toBeNull();
    expect(rows).toHaveLength(1);
  });

  // @spec UI-WORK-TABLE-001, UI-WORK-TABLE-040
  it('shows the columns ID, Care Navigator, Deleted, Deleted by and Reason, with the ID linking to the evaluation page and no row action', async () => {
    await openRecentlyDeleted('administrator', [
      deletedRow(OWN_DELETED),
      deletedRow(OTHER_QAS_DELETED, {
        assignedQasUserId: DIRECTORY_USERS.inactiveQas.id,
        deletedBy: PEOPLE.administrator.id,
        reason: TEXT.deleteReason,
        careNavigatorNameSnapshot: 'Test Navigator Two',
      }),
    ]);
    const rows = await bodyRows();
    const table = within(main()).getByRole('table');
    const headers = within(table)
      .getAllByRole('columnheader')
      .map((th) => text(th));
    for (const header of HEADERS) expect(headers, header).toContain(header);

    expect(rows).toHaveLength(2);
    const own = rows.find((row) => text(row).includes(OWN_DELETED));
    const other = rows.find((row) => text(row).includes(OTHER_QAS_DELETED));
    expect(within(own).getByRole('link', { name: OWN_DELETED }).getAttribute('href')).toBe(`#/evaluations/${OWN_DELETED}`);
    expect(text(own)).toContain('Test Navigator One');
    expect(text(own)).toContain(PEOPLE.qas.name);
    expect(text(own)).toContain(QAS_DELETE_REASON);
    expect(text(own)).toMatch(/Oct/);
    expect(text(other)).toContain('Test Navigator Two');
    expect(text(other)).toContain(PEOPLE.administrator.name);
    expect(text(other)).toContain(TEXT.deleteReason);
    // No row action: Restore is offered on the evaluation page's deleted banner.
    for (const row of rows) expect(within(row).queryAllByRole('button')).toEqual([]);
  });

  // @spec UI-WORK-TABLE-001, UI-WORK-TABLE-040
  it('shows the empty state when no draft is deleted', async () => {
    await openRecentlyDeleted('qas', []);
    await within(main()).findByText('No deleted drafts', {}, FIND);
    expect(within(main()).queryAllByRole('row').filter((row) => within(row).queryAllByRole('cell').length > 0)).toEqual([]);
  });

  // @spec UI-WORK-TABLE-001, UI-WORK-TABLE-040
  it('shows a load failure with the message and Retry, and no skeleton', async () => {
    const message = 'Groundline hit an unexpected error. Try again.';
    const { fake } = await openRecentlyDeleted('qas', [deletedRow(OWN_DELETED)], {
      list: [replyError(500, 'INTERNAL', message, { requestId: 'req-deleted-0007' }), reply(200, { data: [deletedRow(OWN_DELETED)], meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null, total: 1, excluded: {} } })],
    });
    await within(main()).findByText(message, {}, FIND);
    expect(main().querySelectorAll('[data-slot="skeleton"]')).toHaveLength(0);
    const before = listRequests(fake).length;
    fireEvent.click(within(main()).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(listRequests(fake).length).toBeGreaterThan(before), FIND);
    expect(await bodyRows()).toHaveLength(1);
  });
});

describe('who may open Recently deleted', () => {
  // @spec EVAL-DELETE-004
  it('opens for an Administrator, read through includeDeleted=only', async () => {
    const { fake } = await openRecentlyDeleted('administrator', [deletedRow(OWN_DELETED)]);
    await bodyRows();
    expect(listRequests(fake).every((r) => new URLSearchParams(r.query).get('includeDeleted') === 'only')).toBe(true);
    expect(within(main()).queryByText(NOT_PERMITTED)).toBeNull();
  });

  // @spec EVAL-DELETE-004
  it.each(['qa_lead', 'ops_personnel', 'ops_lead', 'program_director'])('shows %s the not-permitted page and reads no deleted drafts', async (role) => {
    const { fake } = await openRecentlyDeleted(role, [deletedRow(OWN_DELETED)]);
    await within(main()).findByText(NOT_PERMITTED, {}, FIND);
    expect(within(main()).queryByRole('table')).toBeNull();
    expect(listRequests(fake).filter((r) => new URLSearchParams(r.query).has('includeDeleted'))).toEqual([]);
  });
});
