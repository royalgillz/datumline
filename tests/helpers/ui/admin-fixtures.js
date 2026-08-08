// Master-data fixtures and the Administrator app harness for the client tests
// of the slice-10 administration screens (sub-slice 10a, area A12; decisions
// G222 to G225 in docs/research/slice10/decisions-10.md).
//
//   PROGRAMS, RUBRICS, FLAGS, CARE_NAVIGATORS   frozen master records in the
//                              shapes of the master-data design, Data Model
//                              (program `id` is its code; DATA's record
//                              envelope with `version`).
//   ADMIN_BOOTSTRAP            the GET /api/bootstrap body of the test
//                              Administrator: programs, rubrics, flags, Care
//                              Navigators, snippets and the user directory.
//   fakeAdminApi({ handlers }) the scripted fetch double of
//                              tests/helpers/server/boot-fake-api.js signed in
//                              as that Administrator, answering the master-data
//                              reads (GET /api/programs with `status`, GET
//                              /api/programs/:code, rubrics, flags with
//                              `programCode`, `kind` and `status`, Care
//                              Navigators, snippets, settings), the
//                              deactivation preview (no open work) and every
//                              master-data write with the record at version + 1.
//                              `handlers` maps "METHOD /path" to a responder or
//                              a list of responders taken in turn, ahead of the
//                              defaults.
//   openAdminScreen(options)   renders the real App at `hash` with that fake,
//                              real timers, the live stream globals installed;
//                              returns { fake, user, navigateTo, writes }.
//   closeAdminScreen()         undoes openAdminScreen's globals.
//   Screen helpers             mainRegion, openDialog, sectionOf, rowsOf,
//                              rowContaining, runCommand, runRowCommand,
//                              chooseOption, confirmIfAsked, checklistOf.
//
// Staged under tests/_pending/slice10/helpers/ui/; the 10a pre-flight moves it
// to tests/helpers/ui/admin-fixtures.js, so the imports below are relative to
// that final place.
//
// Test data only: every name, code and ID is fictional.

import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { createFakeApi, hang, reply, replyError, STORE_EPOCH } from '../server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow } from '../server/signin-app-harness.js';
import { createFakeEventSources, installLiveGlobals, scriptLiveRoutes } from './fake-event-source.js';
import { authMeFor, bootstrapWithDirectory, DIRECTORY_USERS } from './work-item-fixtures.js';

export const FIND = Object.freeze({ timeout: 15000 });

const CREATED_ISO = '2026-09-01T14:00:00.000Z';
const ADMIN = authMeFor('administrator');
export const ADMIN_USER_ID = ADMIN.data.user.id;

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFreeze(inner);
  }
  return value;
}

function envelope(version, fields, { softDelete = true } = {}) {
  return {
    version,
    createdAtIso: CREATED_ISO,
    createdByUserId: ADMIN_USER_ID,
    updatedAtIso: CREATED_ISO,
    updatedByUserId: ADMIN_USER_ID,
    ...(softDelete ? { deleted: null } : {}),
    ...fields,
  };
}

const BANDS = [
  { key: 'meets_standard', minScore: 85 },
  { key: 'medium', minScore: 75 },
  { key: 'high', minScore: 65 },
  { key: 'critical', minScore: 0 },
];

// ---------------------------------------------------------------------------
// Master records

export const RUBRICS = deepFreeze({
  greeting: envelope(2, { id: 'RUB-01JA4M3Z8K0000000000000001', code: 'L1', name: 'Greeting and verification', description: 'Opens the call and verifies identity.', category: 'Communication', ratingGuidance: {}, naCriteria: '', status: 'active', revision: 1 }),
  needs: envelope(2, { id: 'RUB-01JA4M3Z8K0000000000000002', code: 'L2', name: 'Needs assessment', description: 'Finds the reason for the call.', category: 'Assessment', ratingGuidance: {}, naCriteria: '', status: 'active', revision: 1 }),
});

/** Three programs: two Active, one Inactive and incomplete. */
export const PROGRAMS = deepFreeze({
  haven: envelope(
    4,
    {
      id: 'HAVEN',
      name: 'Haven Care Line',
      description: 'Inbound care navigation for the pilot.',
      rubrics: [
        { rubricCode: 'L1', weight: 40 },
        { rubricCode: 'L2', weight: 60 },
      ],
      classificationBands: BANDS,
      encounterTypes: [
        { id: 'ENT-01JA4M3Z8K0000000000000001', label: 'Inbound call', status: 'active' },
        { id: 'ENT-01JA4M3Z8K0000000000000002', label: 'Outbound call', status: 'active' },
      ],
      returnReasons: [
        { code: 'rating_too_high', label: 'Rating too high', status: 'active' },
        { code: 'evidence_missing', label: 'Evidence missing', status: 'active' },
        { code: 'na_misapplied', label: 'N/A misapplied', status: 'inactive' },
      ],
      status: 'active',
      revision: 3,
    },
    { softDelete: false },
  ),
  harbor: envelope(
    2,
    {
      id: 'HARBOR',
      name: 'Harbor Outreach',
      description: '',
      rubrics: [{ rubricCode: 'L1', weight: 100 }],
      classificationBands: BANDS,
      encounterTypes: [{ id: 'ENT-01JA4M3Z8K0000000000000003', label: 'Outbound call', status: 'active' }],
      returnReasons: [{ code: 'rating_too_low', label: 'Rating too low', status: 'active' }],
      status: 'active',
      revision: 1,
    },
    { softDelete: false },
  ),
  spare: envelope(
    1,
    {
      id: 'SPARE',
      name: 'Spare Pilot',
      description: 'Prepared, not yet live.',
      rubrics: [],
      classificationBands: BANDS,
      encounterTypes: [],
      returnReasons: [{ code: 'rating_too_high', label: 'Rating too high', status: 'active' }],
      status: 'inactive',
      revision: 1,
    },
    { softDelete: false },
  ),
});

/** Two flags of each kind, all Active, with distinct versions. */
export const FLAGS = deepFreeze({
  rf1: envelope(3, { id: 'FLG-01JA4M3Z8K0000000000000001', code: 'RF-01', kind: 'red_flag', name: 'Callback missed', description: 'A promised callback was not made.', severity: 'high', relatedRubricCode: null, programCodes: ['HAVEN'], status: 'active', revision: 1 }),
  rf2: envelope(5, { id: 'FLG-01JA4M3Z8K0000000000000002', code: 'RF-02', kind: 'red_flag', name: 'Wrong referral', description: 'Referred to the wrong service.', severity: 'medium', relatedRubricCode: null, programCodes: ['HARBOR'], status: 'active', revision: 2 }),
  cf1: envelope(2, { id: 'FLG-01JA4M3Z8K0000000000000003', code: 'CF-01', kind: 'critical_failure', name: 'Privacy breach', description: 'Shared details without verification.', severity: 'critical', relatedRubricCode: 'L1', programCodes: ['HAVEN', 'HARBOR'], status: 'active', revision: 1 }),
  cf2: envelope(7, { id: 'FLG-01JA4M3Z8K0000000000000004', code: 'CF-02', kind: 'critical_failure', name: 'Unsafe advice', description: 'Gave advice outside the script.', severity: 'critical', relatedRubricCode: null, programCodes: ['HARBOR'], status: 'active', revision: 3 }),
});

export const CARE_NAVIGATORS = deepFreeze({
  riley: envelope(2, { id: 'CN-01JA4M3Z8K0000000000000001', name: 'Riley Morgan', employeeId: 'E-1001', programCodes: ['HAVEN'], status: 'active' }),
  casey: envelope(1, { id: 'CN-01JA4M3Z8K0000000000000002', name: 'Casey Lin', employeeId: null, programCodes: ['HARBOR'], status: 'active' }),
});

const ORGANIZATION = Object.freeze({ name: 'CARE NETWORK Pilot', endorsementLine: 'CARE NETWORK PILOT · CALL QUALITY', supportContact: 'qa-help@example.test', timezone: 'America/New_York' });

function buildBootstrap() {
  const body = bootstrapWithDirectory(ADMIN, Object.values(DIRECTORY_USERS));
  body.data.programs = structuredClone(Object.values(PROGRAMS));
  body.data.rubrics = structuredClone(Object.values(RUBRICS));
  body.data.flags = structuredClone(Object.values(FLAGS));
  body.data.careNavigators = structuredClone(Object.values(CARE_NAVIGATORS));
  body.data.snippets = [];
  body.data.settings = { organization: { ...ORGANIZATION }, evaluation: { minEncounterDate: '2026-01-01' } };
  return body;
}

/** The GET /api/bootstrap body of the test Administrator. */
export const ADMIN_BOOTSTRAP = deepFreeze(buildBootstrap());

// ---------------------------------------------------------------------------
// The fetch double

const meta = (extra = {}) => ({ storeEpoch: STORE_EPOCH, storeRev: 42, ...extra });
const listBody = (data) => ({ data, meta: meta({ nextCursor: null, total: data.length }) });

/** Rows whose fields match the request's list filters (`programCode` matches array membership). */
function filtered(rows, request, arrayFields = {}) {
  const params = new URLSearchParams(request.query);
  return rows.filter((row) => {
    for (const [key, value] of params) {
      if (['limit', 'cursor', 'sort', 'includeDeleted'].includes(key) || value === 'all') continue;
      const field = arrayFields[key];
      if (field) {
        if (!(row[field] ?? []).includes(value)) return false;
      } else if (key in row && String(row[key]) !== value) {
        return false;
      }
    }
    return true;
  });
}

const COLLECTIONS = Object.freeze({
  programs: () => Object.values(PROGRAMS),
  rubrics: () => Object.values(RUBRICS),
  flags: () => Object.values(FLAGS),
  'care-navigators': () => Object.values(CARE_NAVIGATORS),
  snippets: () => [],
});

/** The defaults for paths a test does not script: record reads, the preview and every master-data write. */
function defaultRoute(request) {
  const parts = request.path.split('/').filter(Boolean); // ['api', collection, ...]
  const [, collection, id, kind] = parts;
  const records = COLLECTIONS[collection];
  if (request.method === 'GET' && records && parts.length === 3) {
    const record = records().find((r) => r.id === id);
    return record ? reply(200, { data: structuredClone(record), meta: meta() }) : replyError(404, 'NOT_FOUND', 'Not found.');
  }
  if (request.method === 'POST' && request.path === '/api/programs/queries/deactivationPreview') {
    return reply(200, { data: { programCode: request.body?.programCode, openWork: [] }, meta: meta() });
  }
  if (request.method === 'POST' && request.path === '/api/flags/actions/setProgramAssignment') {
    const { programCode, items = [] } = request.body ?? {};
    const data = items.map((item) => {
      const flag = Object.values(FLAGS).find((f) => f.id === item.flagId);
      const codes = new Set(flag?.programCodes ?? []);
      if (item.assigned) codes.add(programCode);
      else codes.delete(programCode);
      return { ...structuredClone(flag), programCodes: [...codes], version: (flag?.version ?? 0) + 1 };
    });
    return reply(200, { data, meta: meta() });
  }
  if (request.method === 'POST' && records && parts.length === 5 && kind === 'actions') {
    const record = records().find((r) => r.id === id);
    if (!record) return replyError(404, 'NOT_FOUND', 'Not found.');
    return reply(200, { data: { ...structuredClone(record), version: record.version + 1 }, meta: meta() });
  }
  return hang();
}

/**
 * The scripted fetch double signed in as the test Administrator. `handlers`
 * maps "METHOD /path" to a responder (or a list taken in turn, the last one
 * repeating); `bootstrap` replaces ADMIN_BOOTSTRAP.
 */
export function fakeAdminApi({ handlers = {}, bootstrap = ADMIN_BOOTSTRAP } = {}) {
  const fake = scriptSignedInFlow(createFakeApi({ unmatched: defaultRoute }), { authMe: ADMIN, bootstrap: reply(200, structuredClone(bootstrap)) });
  fake.on('POST', '/api/work-items/queries/myWork', reply(200, { data: { items: [] }, meta: meta({ nextChangeAtIso: null }) }));
  fake.on('POST', '/api/notifications/queries/summary', reply(200, { data: { recipientUserId: ADMIN_USER_ID, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta: meta() }));
  fake.on('GET', '/api/notifications', reply(200, listBody([])));
  fake.on('GET', '/api/evaluations', reply(200, listBody([])));
  fake.on('GET', '/api/users', reply(200, listBody(structuredClone(bootstrap.data.users))));
  fake.on('GET', '/api/programs', (request) => reply(200, listBody(structuredClone(filtered(Object.values(PROGRAMS), request)))));
  fake.on('GET', '/api/rubrics', (request) => reply(200, listBody(structuredClone(filtered(Object.values(RUBRICS), request)))));
  fake.on('GET', '/api/flags', (request) => reply(200, listBody(structuredClone(filtered(Object.values(FLAGS), request, { programCode: 'programCodes' })))));
  fake.on('GET', '/api/care-navigators', (request) =>
    reply(200, listBody(structuredClone(filtered(Object.values(CARE_NAVIGATORS), request, { programCode: 'programCodes' })))),
  );
  fake.on('GET', '/api/snippets', reply(200, listBody([])));
  fake.on('GET', '/api/settings/settings', reply(200, { data: { id: 'settings', version: 3, organization: { ...ORGANIZATION }, evaluation: { minEncounterDate: '2026-01-01' } }, meta: meta() }));
  scriptLiveRoutes(fake);
  for (const [key, responders] of Object.entries(handlers)) {
    const [method, path] = key.split(' ');
    fake.on(method, path, ...[].concat(responders));
  }
  return fake;
}

// ---------------------------------------------------------------------------
// The App

let live = null;

/**
 * Render the real App signed in as the test Administrator at `hash` and wait
 * for the routed page's h1. Real timers.
 */
export async function openAdminScreen({ hash = '#/programs', handlers, bootstrap } = {}) {
  const fake = fakeAdminApi({ handlers, bootstrap });
  live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  await renderApp({ fake, hash });
  await screen.findByRole('heading', { level: 1 }, FIND);
  return {
    fake,
    user: userEvent.setup(),
    /** Every POST to `path` so far. */
    writes: (path) => fake.requestsTo('POST', path),
    /** An in-app move to `target` (pushState plus hashchange, as a link click does). */
    async navigateTo(target) {
      const oldURL = window.location.href;
      await act(async () => {
        window.history.pushState(null, '', `${window.location.pathname}${window.location.search}${target}`);
        window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL: window.location.href }));
      });
    },
  };
}

/** Undo openAdminScreen: live globals and App globals. */
export function closeAdminScreen() {
  live?.restore();
  live = null;
  resetAppGlobals();
}

// ---------------------------------------------------------------------------
// Reading and operating the screens

export const squash = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

/** The routed page's main element. */
export function mainRegion() {
  return document.getElementById('main-content') ?? document.querySelector('main');
}

/** The open dialog (Sheet, Dialog or ConfirmDialog) whose text matches `pattern`, or the last open one; null when none. */
export function openDialog(pattern) {
  const dialogs = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')];
  if (!pattern) return dialogs.at(-1) ?? null;
  return dialogs.reverse().find((d) => pattern.test(squash(d.textContent))) ?? null;
}

/**
 * The section of `root` introduced by a heading (h2 to h4 or legend) or named
 * group whose text matches `pattern`: the nearest ancestor of that heading that
 * also holds `needs` (a selector, default a table, list or checkbox).
 */
export function sectionOf(pattern, { root = mainRegion(), needs = 'table, [role="table"], ul, ol, [role="list"], [role="checkbox"], input[type="checkbox"]' } = {}) {
  const named = within(root).queryAllByRole('group', { name: pattern, hidden: true });
  if (named.length > 0) return named[0];
  const headings = [...root.querySelectorAll('h2, h3, h4, legend')].filter((h) => pattern.test(squash(h.textContent)));
  for (const heading of headings) {
    for (let node = heading.parentElement; node && node !== root.parentElement; node = node.parentElement) {
      if (node.querySelector(needs)) return node;
    }
  }
  return null;
}

/** The rows of a section: table body rows (rows with cells), else list items. */
export function rowsOf(section) {
  const tableRows = within(section)
    .queryAllByRole('row', { hidden: true })
    .filter((row) => within(row).queryAllByRole('cell', { hidden: true }).length > 0 || row.querySelector('td'));
  if (tableRows.length > 0) return tableRows;
  return within(section).queryAllByRole('listitem', { hidden: true });
}

/** The row of `section` whose text contains `text`. */
export function rowContaining(section, text) {
  return rowsOf(section).find((row) => squash(row.textContent).includes(text)) ?? null;
}

function enabledButtonNamed(root, name) {
  return within(root)
    .queryAllByRole('button', { name })
    .find((b) => !b.disabled && b.getAttribute('aria-disabled') !== 'true');
}

/** Open the overflow menu of `root` (its menu button) and return the menu. */
export async function openOverflowMenu(user, root) {
  const trigger = [...root.querySelectorAll('button[aria-haspopup="menu"]')].at(-1);
  if (!trigger) throw new Error('No overflow menu button');
  await user.click(trigger);
  return screen.findByRole('menu', {}, FIND);
}

/**
 * Run the command `name` (a RegExp) from `root`: its button when one is shown,
 * otherwise the item of the root's overflow menu ("More actions" in a page
 * header, the row overflow on a row).
 */
export async function runCommand(user, name, root = mainRegion()) {
  const button = enabledButtonNamed(root, name);
  if (button) {
    await user.click(button);
    return;
  }
  const menu = await openOverflowMenu(user, root);
  await user.click(within(menu).getByRole('menuitem', { name }));
}

/** Run the row action `name` through the row's overflow menu (UI-DS-PAGE-010). */
export async function runRowCommand(user, row, name) {
  const menu = await openOverflowMenu(user, row);
  await user.click(within(menu).getByRole('menuitem', { name }));
}

/**
 * Pick `option` in the filter or field labelled `label` (RegExp): a native
 * select, a Select or Combobox (role combobox), or a radio group (segmented
 * control).
 */
export async function chooseOption(user, label, option, root = mainRegion()) {
  const groups = within(root).queryAllByRole('radiogroup', { name: label });
  if (groups.length > 0) {
    await user.click(within(groups[0]).getByRole('radio', { name: option }));
    return;
  }
  const control = within(root).getByLabelText(label);
  if (control.tagName === 'SELECT') {
    const match = [...control.options].find((o) => (option instanceof RegExp ? option.test(o.textContent) : o.textContent.trim() === option));
    await user.selectOptions(control, match ?? option);
    return;
  }
  await user.click(control);
  await user.click(await screen.findByRole('option', { name: option }, FIND));
}

/**
 * After a command, confirm the dialog it opened, if it opened one, with the
 * button `name`; returns once `sent()` is true.
 */
export async function confirmIfAsked(user, name, sent) {
  await waitFor(() => {
    if (!sent() && !openDialog()) throw new Error('neither a request nor a dialog yet');
  }, FIND);
  if (!sent()) {
    const dialog = openDialog();
    await user.click(within(dialog).getByRole('button', { name }));
  }
  await waitFor(() => {
    if (!sent()) throw new Error('not sent');
  }, FIND);
}

/** The checkbox in `root` whose accessible name contains `code`. */
export function checkboxFor(root, code) {
  return within(root)
    .queryAllByRole('checkbox', { hidden: true })
    .find((box) => squash(box.getAttribute('aria-label') ?? '').includes(code) || squash(nameOfControl(box)).includes(code));
}

function nameOfControl(control) {
  const labelledBy = control.getAttribute('aria-labelledby');
  if (labelledBy) return labelledBy.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' ');
  if (control.id) {
    const label = document.querySelector(`label[for="${CSS.escape(control.id)}"]`);
    if (label) return label.textContent;
  }
  return control.closest('label')?.textContent ?? '';
}

/**
 * The smallest element around a choice control (checkbox or option) of
 * `root` whose text names `text`: the choice's row, holding its label and tag.
 */
export function choiceRow(root, text) {
  // Radix adds a hidden (aria-hidden) native input beside each checkbox inside a form; it is not a control.
  const CONTROLS = '[role="checkbox"], input[type="checkbox"]:not([aria-hidden="true"]), [role="option"], [role="menuitemcheckbox"]';
  const controls = [...root.querySelectorAll(CONTROLS)];
  for (const control of controls) {
    for (let node = control; node && node !== root; node = node.parentElement) {
      if (squash(node.textContent).includes(text)) {
        const inside = node.querySelectorAll(CONTROLS).length;
        if (node === control || inside <= 1) return node;
        break;
      }
    }
  }
  return null;
}
