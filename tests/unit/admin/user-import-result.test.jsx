// App-level tests for the result of a user import on #/users: the users kind
// of the shared import Sheet (src/admin/ImportSheet.jsx, 10a, opened by
// "Import" on src/admin/UsersPage.jsx) and its "Create setup links" offer
// (sub-slice 10b, area B9; decisions G222, G223, G232 and G241 of
// docs/research/slice10/decisions-10.md).
//
// Expected behavior comes from the identity-access design (User CSV Import:
// "After commit, the result screen offers Create setup links for the N new
// users, which calls issueSetupLinks and shows the links once in a copyable
// list"; Actions: `POST /api/users/actions/issueSetupLinks {items: [{userId,
// baseVersion}]}` in DATA's per-item mode, each result carrying its link
// once), the master-data design (Shared CSV Import Mechanism: preview then
// commit `{fileName, contentBase64, previewToken}`; the commit's `data` is
// the created and merged records and `effects` lists them as refs) and the
// data-platform design (per-item bulk response `200 { data: { results: [{
// id, outcome, record?, error? }] } }`).
//
// Shapes the fake answers with:
//   - the commit: `data` the two created users (version 1, Not set up) and
//     the one merged user, `effects.created` the two created refs and
//     `effects.changed` the merged one, so "N new users" is 2;
//   - issueSetupLinks: an applied item carries `link` and `expiresAtIso`
//     beside `record` (the item position the B2 tests read first; G232's
//     spec fixes it in the 10b pre-flight).
//
// DOM contract these tests rely on (G222 owner design and 10a's
// ImportSheet): "Import" opens a Sheet with a file input
// (input[type=file]); a chosen file is previewed; "Commit" commits; the
// result offers a button "Create setup links for the 2 new users"; the links
// are listed (list items or table rows) each with a Copy button, or with one
// "Copy all" button.
//
// The App is the black box (tests/helpers/ui/admin-fixtures.js
// openAdminScreen, 10a). Clipboard: stubClipboard of
// tests/helpers/ui/evaluation-projections.js.
//
// Final location: tests/unit/admin/user-import-result.test.jsx (Vitest
// project "ui"). Test data only: every name, email, link and ID is fictional.

import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetBrowserState } from '../helpers/shell.jsx';

import { reply, STORE_EPOCH, userId } from '../../helpers/server/boot-fake-api.js';
import { ADMIN_BOOTSTRAP, ADMIN_USER_ID, closeAdminScreen, FIND, mainRegion, openAdminScreen, openDialog, squash } from '../../helpers/ui/admin-fixtures.js';
import { stubClipboard } from '../../helpers/ui/evaluation-projections.js';

const ISO = '2026-09-01T14:00:00.000Z';
const PREVIEW_PATH = '/api/users/queries/importPreview';
const COMMIT_PATH = '/api/users/actions/importCommit';
const LINKS_PATH = '/api/users/actions/issueSetupLinks';
const PREVIEW_TOKEN = 'a'.repeat(64);
const CSV = 'name,email,role,programs\nAvery Import,avery.import@test.local,QAS,HAVEN\nBlake Import,blake.import@test.local,QAS,HAVEN\nRiley Lead,riley.lead@test.local,QA Lead,HARBOR\n';

function userRecord(n, fields) {
  return {
    id: userId(n),
    version: 1,
    createdAtIso: ISO,
    createdByUserId: ADMIN_USER_ID,
    updatedAtIso: ISO,
    updatedByUserId: ADMIN_USER_ID,
    status: 'active',
    deactivation: null,
    credentialState: { hasPassword: false, linkedProviders: [], pendingLink: null },
    signInStatus: 'Not set up',
    lastSignInAtIso: null,
    activeSessionCount: 0,
    linkedIdentities: [],
    ...fields,
  };
}

const AVERY = userRecord(51, { name: 'Avery Import', email: 'avery.import@test.local', role: 'qas', programCodes: ['HAVEN'] });
const BLAKE = userRecord(52, { name: 'Blake Import', email: 'blake.import@test.local', role: 'qas', programCodes: ['HAVEN'] });
const RILEY = userRecord(31, {
  version: 4,
  name: 'Riley Lead',
  email: 'riley.lead@test.local',
  role: 'qa_lead',
  programCodes: ['HAVEN', 'HARBOR'],
  credentialState: { hasPassword: true, linkedProviders: [], pendingLink: null },
  signInStatus: 'Password set',
});

const LINKS = Object.freeze({
  [AVERY.id]: 'http://localhost:5174/#/set-password?token=TESTavery000000000000000000000000000000000000',
  [BLAKE.id]: 'http://localhost:5174/#/set-password?token=TESTblake000000000000000000000000000000000000',
});

const meta = (extra = {}) => ({ storeEpoch: STORE_EPOCH, storeRev: 42, ...extra });
const ref = (u, op) => ({ collection: 'users', id: u.id, version: u.version, op });

function previewBody(rows) {
  const counts = { create: 0, merge: 0, unchanged: 0, skip: 0 };
  for (const row of rows) counts[row.outcome] += 1;
  return { data: { encoding: 'utf-8', ignoredColumns: [], rows, counts, previewToken: PREVIEW_TOKEN }, meta: meta() };
}

const ROWS_TWO_NEW = [
  { line: 2, outcome: 'create', reason: null, notes: [], unresolvedProgramTokens: [], matchedId: null, matchedVersion: null, values: { name: 'Avery Import', email: 'avery.import@test.local', role: 'qas', programCodes: ['HAVEN'] } },
  { line: 3, outcome: 'create', reason: null, notes: [], unresolvedProgramTokens: [], matchedId: null, matchedVersion: null, values: { name: 'Blake Import', email: 'blake.import@test.local', role: 'qas', programCodes: ['HAVEN'] } },
  { line: 4, outcome: 'merge', reason: null, notes: [], unresolvedProgramTokens: [], matchedId: RILEY.id, matchedVersion: 3, values: { name: 'Riley Lead', email: 'riley.lead@test.local', role: 'qa_lead', programCodes: ['HARBOR'] } },
];

const commitTwoNew = () =>
  reply(200, { data: structuredClone([AVERY, BLAKE, RILEY]), effects: { created: [ref(AVERY, 'created'), ref(BLAKE, 'created')], changed: [ref(RILEY, 'updated')] }, meta: meta({ auditEventIds: [], idempotentReplay: false }) });

function linksReply(request, { failId } = {}) {
  const results = (request.body?.items ?? []).map(({ userId: id }) => {
    if (id === failId) return { id, outcome: 'failed', error: { code: 'STALE_VERSION', message: 'This user changed since you loaded it.', fields: {}, details: {} } };
    const record = [AVERY, BLAKE].find((u) => u.id === id);
    return {
      id,
      outcome: 'applied',
      record: { ...structuredClone(record), signInStatus: 'Setup link issued' },
      link: LINKS[id],
      expiresAtIso: '2026-09-04T14:00:00.000Z',
    };
  });
  return reply(200, { data: { results }, meta: meta({ idempotentReplay: false }) });
}

function bootstrapWithRiley() {
  const body = structuredClone(ADMIN_BOOTSTRAP);
  body.data.users.push({ id: RILEY.id, name: RILEY.name, role: RILEY.role, status: 'active', programCodes: ['HAVEN'] });
  return body;
}

function openImport(handlers) {
  return openAdminScreen({
    hash: '#/users',
    bootstrap: bootstrapWithRiley(),
    handlers: {
      'GET /api/users': reply(200, { data: [structuredClone({ ...RILEY, version: 3, programCodes: ['HAVEN'] })], meta: meta({ nextCursor: null, total: 1 }) }),
      [`POST ${PREVIEW_PATH}`]: reply(200, previewBody(ROWS_TWO_NEW)),
      [`POST ${COMMIT_PATH}`]: commitTwoNew(),
      [`POST ${LINKS_PATH}`]: (request) => linksReply(request),
      ...handlers,
    },
  });
}

function textShown(text) {
  if ((document.body.textContent ?? '').includes(text)) return true;
  return [...document.querySelectorAll('input, textarea')].some((el) => (el.value ?? '').includes(text));
}

async function findDialog(pattern) {
  let found = null;
  await waitFor(() => {
    found = openDialog(pattern);
    if (!found) throw new Error(`No open dialog matching ${pattern}`);
  }, FIND);
  return found;
}

/** Open Import, choose the CSV, wait for the preview, Commit; returns the Sheet. */
async function importAndCommit(user, fake) {
  await user.click(within(mainRegion()).getByRole('button', { name: /^Import/i }));
  const sheet = await findDialog(/import/i);
  const input = sheet.querySelector('input[type="file"]') ?? document.querySelector('input[type="file"]');
  expect(input).not.toBeNull();
  await user.upload(input, new File([CSV], 'users.csv', { type: 'text/csv' }));
  await waitFor(() => expect(fake.requestsTo('POST', PREVIEW_PATH)).toHaveLength(1), FIND);
  const commit = await within(sheet).findByRole('button', { name: /^Commit/i }, FIND);
  await waitFor(() => expect(commit.disabled).toBe(false), FIND);
  await user.click(commit);
  await waitFor(() => expect(fake.requestsTo('POST', COMMIT_PATH)).toHaveLength(1), FIND);
  expect(fake.requestsTo('POST', COMMIT_PATH)[0].body).toMatchObject({ fileName: 'users.csv', previewToken: PREVIEW_TOKEN });
  return sheet;
}

let clipboard;

// Each test renders the App (data-platform design, Test seams: App renders in jsdom tests).
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

beforeEach(() => {
  resetBrowserState();
});

afterEach(() => {
  clipboard?.restore();
  clipboard = undefined;
  closeAdminScreen();
});

describe('the user import result', () => {
  // @spec IAM-IMPORT-022, MDATA-CSV-001, UI-ADMIN-USER-005, UI-ADMIN-USER-006
  it('offers "Create setup links for the 2 new users", sends issueSetupLinks for the created users only, and lists each link with Copy', async () => {
    const { user, fake } = await openImport();
    clipboard = stubClipboard();
    await importAndCommit(user, fake);

    const offer = await screen.findByRole('button', { name: /^Create setup links for the 2 new users$/i }, FIND);
    await user.click(offer);
    await waitFor(() => expect(fake.requestsTo('POST', LINKS_PATH)).toHaveLength(1), FIND);
    const request = fake.requestsTo('POST', LINKS_PATH)[0];
    expect(request.headers['idempotency-key']).toBeTruthy();
    expect([...request.body.items].sort((a, b) => a.userId.localeCompare(b.userId))).toEqual([
      { userId: AVERY.id, baseVersion: 1 },
      { userId: BLAKE.id, baseVersion: 1 },
    ]);

    for (const link of Object.values(LINKS)) await waitFor(() => expect(textShown(link)).toBe(true), FIND);
    expect(squash(document.body.textContent)).toContain('Avery Import');
    expect(squash(document.body.textContent)).toContain('Blake Import');

    const copies = screen.getAllByRole('button', { name: /^Copy/i });
    for (const copy of copies) await user.click(copy);
    const copied = clipboard.writeText.mock.calls.map(([text]) => text).join('\n');
    for (const link of Object.values(LINKS)) expect(copied).toContain(link);
  });

  // @spec IAM-IMPORT-022, UI-ADMIN-USER-006
  it('shows the links once: after the result closes and Import opens again, no link is shown and none is stored', async () => {
    const { user, fake } = await openImport();
    const sheet = await importAndCommit(user, fake);
    await user.click(await screen.findByRole('button', { name: /^Create setup links for the 2 new users$/i }, FIND));
    await waitFor(() => expect(textShown(LINKS[AVERY.id])).toBe(true), FIND);

    await user.keyboard('{Escape}');
    await waitFor(() => expect(sheet.isConnected && openDialog(/import/i) === sheet).toBe(false), FIND);
    for (const link of Object.values(LINKS)) expect(textShown(link)).toBe(false);
    for (const store of [window.localStorage, window.sessionStorage]) {
      for (let i = 0; i < store.length; i += 1) expect(store.getItem(store.key(i))).not.toContain('#/set-password?token=');
    }

    await user.click(within(mainRegion()).getByRole('button', { name: /^Import/i }));
    await findDialog(/import/i);
    for (const link of Object.values(LINKS)) expect(textShown(link)).toBe(false);
    expect(screen.queryByRole('button', { name: /^Create setup links/i })).toBeNull();
  });

  // @spec IAM-IMPORT-022, UI-ADMIN-USER-006
  it('lists the link of each applied item and the error of each failed one', async () => {
    const { user, fake } = await openImport({ [`POST ${LINKS_PATH}`]: (request) => linksReply(request, { failId: BLAKE.id }) });
    await importAndCommit(user, fake);
    await user.click(await screen.findByRole('button', { name: /^Create setup links for the 2 new users$/i }, FIND));

    await waitFor(() => expect(textShown(LINKS[AVERY.id])).toBe(true), FIND);
    expect(textShown(LINKS[BLAKE.id])).toBe(false);
    expect(squash(document.body.textContent)).toContain('This user changed since you loaded it.');
  });

  // @spec IAM-IMPORT-022, UI-ADMIN-USER-005
  it('offers no setup links when the commit created no user', async () => {
    const mergeOnly = [ROWS_TWO_NEW[2]];
    const { user, fake } = await openImport({
      [`POST ${PREVIEW_PATH}`]: reply(200, previewBody(mergeOnly)),
      [`POST ${COMMIT_PATH}`]: reply(200, { data: structuredClone([RILEY]), effects: { created: [], changed: [ref(RILEY, 'updated')] }, meta: meta({ auditEventIds: [], idempotentReplay: false }) }),
    });
    const sheet = await importAndCommit(user, fake);
    // The result has replaced the preview (no enabled Commit is left), with no setup-link offer.
    await waitFor(() => {
      const commit = within(sheet).queryByRole('button', { name: /^Commit/i });
      expect(commit === null || commit.disabled).toBe(true);
    }, FIND);
    expect(screen.queryByRole('button', { name: /^Create setup links/i })).toBeNull();
    expect(fake.requestsTo('POST', LINKS_PATH)).toHaveLength(0);
  });
});
