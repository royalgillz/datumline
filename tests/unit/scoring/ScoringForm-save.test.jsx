// App-level tests for saving from the scoring form (sub-slice 4b, area B2):
// Save draft on a new form and on an own draft, the implicit start save, the
// single-flight write queue as the server sees it (one request at a time, the
// create first and once, held edits sent after the create returns, a new
// Idempotency-Key per intent and the same key on Retry), retryable and final
// failures, and the score panel's save-state indicator.
//
// Staged under tests/_pending/unit/scoring/; the 4b pre-flight moves it
// unchanged to tests/unit/scoring/, so the imports below are relative to that
// final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/scoring-form/scoring-form-design.md (Lifecycle in
// the Form, Write Queue, Score Panel: the save-state row and the buttons,
// Validation and Errors: field errors in place), the evaluation-workflow
// design (create, update; the client rules EVAL-CREATE-004 to 022 and
// EVAL-FORM-006, 007), the data-platform design (one Idempotency-Key per user
// intent, reused on retry; the retryable split) and
// docs/research/slice4/decisions-4.md G60 (writes are DATA intents) and G81
// (one header in score mode).
//
// The App is the black box: the real App signed in as the QAS at
// #/evaluations/new or #/evaluations/{id}, the fake API of
// tests/helpers/server/boot-fake-api.js capturing every request (method, path,
// headers, parsed body), a small in-memory server answering the record reads,
// the draft configuration query, the create and `update`. Fake timers at
// START_ISO (Thursday 2026-10-08 12:00 EDT, 16:00Z).
//
// DOM contract the tests rely on:
//   - the score panel is an aside labelled "Score summary" holding the
//     save-state text, the "Save draft" button and, while a write is blocked
//     or has failed, the "Retry" and "Discard" buttons and "Copy request ID";
//   - Call details fields are labelled "Program" (a Select, combobox role),
//     "MRN" and "Encounter date and time" (a datetime-local input); the
//     overall comment is the Textarea labelled "Overall comment"; a field
//     error sets aria-invalid on the control and is referenced by
//     aria-describedby.
//
// The harness is local to this file; the 4b pre-flight may move it into
// tests/unit/helpers/scoring-fixtures.js (area B1) once that helper exists.
//
// Vitest project 'ui' (jsdom). Test data only: every name, ID and MRN is
// fictional.

import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { advance, createFakeApi, deferred, networkError, reply, replyError, STORE_EPOCH, useBootClock } from '../../helpers/server/boot-fake-api.js';
import { CN_ID, ENT_ID, formConfig, result, selectedFlag, validContent } from '../../helpers/server/eval-domain-fixtures.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow, settle } from '../../helpers/server/signin-app-harness.js';
import { activeAttemptOf, careNavigatorRecord, DIRECTORY, MY_WORK_PATH, ownDraft, PEOPLE, storedAttempt, stubClipboard } from '../../helpers/ui/evaluation-projections.js';
import { createFakeEventSources, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import { authMeFor, bootstrapWithDirectory } from '../../helpers/ui/work-item-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EV_ID = 'EV-1034';
const NEW_ID = 'EV-1040';
const CREATE_PATH = '/api/evaluations';
const updatePath = (id) => `/api/evaluations/${id}/actions/update`;
const STARTED_ISO = '2026-10-08T13:00:00.000Z';
const COMMENT = 'Clear and polite call with a full closing summary.';

// ---------------------------------------------------------------------------
// Harness

let live = null;
let clipboard = null;

function meta(server) {
  return { storeEpoch: STORE_EPOCH, storeRev: server.storeRev };
}

function actionEnvelope(server, record) {
  server.storeRev += 1;
  return { data: record, effects: { created: [], changed: [] }, meta: { ...meta(server), auditEventIds: [], idempotentReplay: false } };
}

/** A new form's stored content once created: everything not sent is empty. */
function storedFromCreate(content) {
  return {
    careNavigatorId: null,
    careNavigatorNameSnapshot: null,
    mrn: null,
    encounterTypeId: null,
    encounterTypeNameSnapshot: null,
    encounterLocal: null,
    timezone: 'America/New_York',
    encounterAtIso: null,
    sourceReference: null,
    results: {},
    flags: {},
    overallComment: null,
    ...content,
  };
}

/** EVAL's patch semantics: an explicit null clears, `flags.<code>: null` deselects, results merge per field. */
function applyPatch(content, patch) {
  const next = structuredClone(content);
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'results' || key === 'flags') {
      for (const [code, item] of Object.entries(value)) {
        if (item === null) delete next[key][code];
        else next[key][code] = { ...(next[key][code] ?? {}), ...item };
      }
    } else {
      next[key] = value;
    }
  }
  return next;
}

function draftConfigOf(programCode) {
  return {
    programCode,
    programName: programCode === 'HAVEN' ? 'Haven' : 'Beacon',
    programStatus: 'active',
    programRevision: 4,
    complete: true,
    ...formConfig(),
    careNavigators: [{ careNavigatorId: CN_ID, name: 'Test Navigator One' }],
    encounterTypes: [{ encounterTypeId: ENT_ID, label: 'Outbound follow-up' }],
  };
}

/**
 * Render the App signed in as the QAS at `hash` (default the first record's
 * page). `twoPrograms` gives the QAS a second active program, so nothing is
 * preselected on a new form; `organizationTimezone` replaces
 * settings.organization.timezone. Returns the fake, the server and the default
 * write answers (`answers.create`, `answers.update`) that a test may queue
 * behind its own responders.
 */
async function openForm({ records = [], hash, twoPrograms = false, organizationTimezone } = {}) {
  useBootClock();
  const authMe = authMeFor('qas');
  if (twoPrograms) authMe.data.user.programCodes = ['HAVEN', 'BEACON'];
  const bootstrap = bootstrapWithDirectory(authMe, DIRECTORY);
  bootstrap.data.careNavigators = [careNavigatorRecord()];
  if (twoPrograms) {
    bootstrap.data.programs.push({
      id: 'BEACON',
      code: 'BEACON',
      name: 'Beacon',
      status: 'active',
      timezone: 'America/New_York',
      encounterTypes: ['Inbound call'],
      returnReasons: [],
    });
  }
  // A program's zone is its calendar's (display timezone rule, step 3): the bootstrap carries one calendar per program.
  bootstrap.data.programCalendars = bootstrap.data.programs.map((p) => ({ programCode: p.code ?? p.id, timezone: p.timezone ?? 'America/New_York' }));
  if (organizationTimezone) bootstrap.data.settings.organization.timezone = organizationTimezone;

  const server = { records: new Map(records.map((r) => [r.id, r])), storeRev: 42 };
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrap) });

  const answers = {
    create(request) {
      const content = storedFromCreate(request.body.content);
      const created = ownDraft({
        id: NEW_ID,
        version: 1,
        content,
        encounterFirstEnteredAtIso: content.encounterLocal ? new Date().toISOString() : null,
        slaAttempts: [],
        activeAttempt: null,
      });
      server.records.set(NEW_ID, created);
      return reply(201, actionEnvelope(server, created));
    },
    update(request) {
      const id = request.path.split('/')[3];
      const current = server.records.get(id);
      const updated = {
        ...current,
        version: current.version + 1,
        content: applyPatch(current.content, request.body.content),
        encounterFirstEnteredAtIso: current.encounterFirstEnteredAtIso ?? (request.body.content.encounterLocal ? new Date().toISOString() : null),
        updatedAtIso: new Date().toISOString(),
      };
      server.records.set(id, updated);
      return reply(200, actionEnvelope(server, updated));
    },
  };

  for (const id of new Set([...server.records.keys(), NEW_ID])) {
    fake.on('GET', `/api/evaluations/${id}`, () =>
      server.records.has(id) ? reply(200, { data: server.records.get(id), meta: meta(server) }) : replyError(404, 'NOT_FOUND', 'Evaluation not found.'),
    );
    fake.on('POST', updatePath(id), (request) => answers.update(request));
  }
  fake.on('POST', CREATE_PATH, (request) => answers.create(request));
  fake.on('POST', '/api/programs/queries/draftConfig', (request) => reply(200, { data: draftConfigOf(request.body.programCode), meta: meta(server) }));
  for (const cn of bootstrap.data.careNavigators) fake.on('GET', `/api/care-navigators/${cn.id}`, reply(200, { data: cn, meta: meta(server) }));

  const emptyList = () => reply(200, { data: [], meta: { ...meta(server), nextCursor: null } });
  fake.on('GET', '/api/evaluations', emptyList);
  fake.on('GET', '/api/notifications', emptyList);
  fake.on('GET', '/api/users', emptyList);
  fake.on('POST', MY_WORK_PATH, () => reply(200, { data: { items: [] }, meta: { ...meta(server), nextChangeAtIso: null } }));
  fake.on(
    'POST',
    '/api/notifications/queries/summary',
    () => reply(200, { data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta: meta(server) }),
  );
  scriptLiveRoutes(fake);

  live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  const view = await renderApp({ fake, hash: hash ?? `#/evaluations/${records[0]?.id ?? EV_ID}` });
  await settle(40);
  return { view, fake, server, answers, authMe };
}

afterEach(() => {
  clipboard?.restore();
  clipboard = null;
  live?.restore();
  live = null;
  resetAppGlobals();
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// Records

/** The QAS's own draft whose QAS Submission SLA has started (encounter saved). */
function startedDraft(overrides = {}) {
  return ownDraft({ id: EV_ID, version: 7, encounterFirstEnteredAtIso: STARTED_ISO, ...overrides });
}

/** The QAS's own created draft with no encounter yet: no SLA attempt, no encounterFirstEnteredAtIso. */
function draftWithoutEncounter() {
  return ownDraft({
    id: EV_ID,
    version: 7,
    content: validContent({ encounterLocal: null, encounterAtIso: null, results: {}, flags: {}, overallComment: null }),
    encounterFirstEnteredAtIso: null,
    slaAttempts: [],
    activeAttempt: null,
  });
}

// ---------------------------------------------------------------------------
// DOM

const panel = () => screen.getByRole('complementary', { name: 'Score summary' });
const panelText = () => (panel().textContent ?? '').replace(/[\s]+/g, ' ').trim();
const panelButton = (name) => within(panel()).queryByRole('button', { name });
// The form's own fields: the merge view's conflict groups are labelled by the same field names.
const overallComment = () => screen.getByLabelText(/^Overall comment/, { selector: 'textarea' });
const mrnField = () => screen.getByLabelText(/^MRN/, { selector: 'input' });
const encounterField = () => screen.getByLabelText(/^Encounter date and time/);

function describedText(control) {
  return (control.getAttribute('aria-describedby') ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');
}

async function type(control, value) {
  await act(async () => {
    fireEvent.change(control, { target: { value } });
  });
  await settle();
}

async function enterEncounter(value) {
  const field = encounterField();
  await act(async () => {
    fireEvent.change(field, { target: { value } });
    fireEvent.blur(field);
  });
  await settle(20);
}

async function click(button) {
  expect(button).toBeTruthy();
  await act(async () => {
    fireEvent.click(button);
  });
  await settle(20);
}

const saveDraft = () => click(panelButton('Save draft'));

/** Every evaluation write the client sent (create or action), in order. */
const writes = (fake) => fake.requests.filter((r) => r.method === 'POST' && /^\/api\/evaluations(\/[^/]+\/actions\/[^/]+)?$/.test(r.path));
const keyOf = (request) => request.headers['idempotency-key'];

// ---------------------------------------------------------------------------

describe('Save draft on an own draft', () => {
  // @spec UI-SCORE-SAVE-001, UI-SCORE-SAVE-002, UI-SCORE-SAVE-003
  it('reads Unsaved changes, then Saving while the update is out, then Draft saved with the time in the organization timezone', async () => {
    const page = await openForm({ records: [startedDraft()], organizationTimezone: 'America/Los_Angeles' });
    expect(panelText()).not.toMatch(/Unsaved changes/);

    await type(overallComment(), COMMENT);
    expect(panelText()).toMatch(/Unsaved changes/);

    const gate = deferred();
    page.fake.on('POST', updatePath(EV_ID), gate, (request) => page.answers.update(request));
    await saveDraft();
    expect(panelText()).toMatch(/Saving/);
    expect(panelText()).not.toMatch(/Unsaved changes|Draft saved/);

    await act(async () => {
      gate.release((request) => page.answers.update(request));
    });
    await settle(40);
    // 16:00Z is 9:00 AM in Los Angeles; the record's own zone (New York) would read 12:00 PM.
    expect(panelText()).toMatch(/Draft saved\s*9:0\d\s*AM/);
    expect(panelText()).not.toMatch(/Saving|Unsaved changes/);
  });

  // @spec UI-SCORE-SAVE-006
  it("takes the Draft saved time from the returned record's updatedAtIso, the server clock, not the browser clock", async () => {
    const page = await openForm({ records: [startedDraft()], organizationTimezone: 'America/Los_Angeles' });
    // The server clock stands two hours behind the browser (a frozen showcase clock).
    const serverIso = new Date(Date.now() - 2 * 3600_000).toISOString();
    const update = page.answers.update;
    page.answers.update = (request) => {
      update(request);
      const id = request.path.split('/')[3];
      const record = { ...page.server.records.get(id), updatedAtIso: serverIso };
      page.server.records.set(id, record);
      return reply(200, actionEnvelope(page.server, record));
    };

    await type(overallComment(), COMMENT);
    await saveDraft();
    await settle(40);
    // 14:00Z is 7:00 AM in Los Angeles; the browser clock would read 9:00 AM.
    expect(panelText()).toMatch(/Draft saved\s*7:0\d\s*AM/);
  });

  // @spec UI-SCORE-QUEUE-010, UI-SCORE-QUEUE-014, UI-SCORE-QUEUE-021
  it('sends one update with the changed paths only, baseVersion of the confirmed version and a new key per intent', async () => {
    const page = await openForm({ records: [startedDraft()] });

    await type(overallComment(), COMMENT);
    await saveDraft();
    const [first] = writes(page.fake);
    expect(first.path).toBe(updatePath(EV_ID));
    expect(first.body).toMatchObject({ baseVersion: 7 });
    expect(first.body.content).toEqual({ overallComment: COMMENT });
    expect(keyOf(first)).toMatch(UUID_V4);

    await type(mrnField(), 'TST-0042-7782');
    await saveDraft();
    const [, second] = writes(page.fake);
    expect(second.path).toBe(updatePath(EV_ID));
    expect(second.body).toMatchObject({ baseVersion: 8 });
    expect(second.body.content).toEqual({ mrn: 'TST-0042-7782' });
    expect(keyOf(second)).toMatch(UUID_V4);
    expect(keyOf(second)).not.toBe(keyOf(first));
  });
});

describe('the create of a new form', () => {
  // @spec EVAL-CREATE-004, UI-SCORE-QUEUE-015, EVAL-CREATE-014, EVAL-CREATE-016, UI-SCORE-QUEUE-021
  it('sends Save draft as the create with programCode and content, then every later save as update on the returned ID and version under a new key', async () => {
    const page = await openForm({ hash: '#/evaluations/new' });
    expect(writes(page.fake)).toHaveLength(0);

    await type(mrnField(), 'TST-0099-1001');
    await saveDraft();
    const creates = page.fake.requestsTo('POST', CREATE_PATH);
    expect(creates).toHaveLength(1);
    expect(creates[0].body).toMatchObject({ programCode: 'HAVEN', content: { mrn: 'TST-0099-1001' } });
    expect(creates[0].body.submit).toBeUndefined();
    expect(keyOf(creates[0])).toMatch(UUID_V4);

    await type(overallComment(), COMMENT);
    await saveDraft();
    await type(overallComment(), `${COMMENT} Updated.`);
    await saveDraft();

    expect(page.fake.requestsTo('POST', CREATE_PATH)).toHaveLength(1);
    const updates = page.fake.requestsTo('POST', updatePath(NEW_ID));
    expect(updates).toHaveLength(2);
    expect(updates[0].body).toMatchObject({ baseVersion: 1, content: { overallComment: COMMENT } });
    expect(updates[1].body).toMatchObject({ baseVersion: 2, content: { overallComment: `${COMMENT} Updated.` } });
    expect(new Set([keyOf(creates[0]), keyOf(updates[0]), keyOf(updates[1])]).size).toBe(3);
  });

  // @spec EVAL-CREATE-005
  it('sends no create from Save draft while no program is chosen and shows that a program is required', async () => {
    const page = await openForm({ hash: '#/evaluations/new', twoPrograms: true });

    await type(mrnField(), 'TST-0099-1001');
    await saveDraft();

    expect(writes(page.fake)).toHaveLength(0);
    const program = screen.getByRole('combobox', { name: /^Program/ });
    expect(program.getAttribute('aria-invalid')).toBe('true');
    expect(describedText(program)).toMatch(/required/i);
  });

  // @spec UI-SCORE-CALL-022
  it.each([
    [
      'Save draft',
      async () => {
        await saveDraft();
      },
    ],
    [
      'Ctrl+S',
      async () => {
        await act(async () => {
          fireEvent.keyDown(mrnField(), { key: 's', ctrlKey: true });
        });
        await settle(20);
      },
    ],
    [
      'Review and submit',
      async () => {
        await click(panelButton('Review and submit'));
      },
    ],
    [
      'Save and leave',
      async () => {
        await click(screen.getAllByRole('link', { name: 'My Work' })[0]);
        const dialog = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find((d) => (d.textContent ?? '').includes('Leave without saving?'));
        expect(dialog, 'the unsaved-changes dialog').toBeTruthy();
        await click(within(dialog).getByRole('button', { name: 'Save and leave' }));
        expect(window.location.hash).toBe('#/evaluations/new');
      },
    ],
  ])('shows the program-required message at the Program field and sends nothing for %s alone', async (_trigger, fire) => {
    const page = await openForm({ hash: '#/evaluations/new', twoPrograms: true });
    await type(mrnField(), 'TST-0099-1001');
    const message = 'Choose a program. A program is required to save the draft.';
    // hidden: true reaches the field beneath the leave question, which a failed save keeps open.
    const program = () => screen.getByRole('combobox', { name: /^Program/, hidden: true });
    expect(describedText(program())).not.toContain(message);

    await fire();

    expect(describedText(program())).toContain(message);
    expect(writes(page.fake)).toHaveLength(0);
    expect(page.fake.requests.filter((r) => r.path === '/api/evaluations/queries/submitPreview')).toHaveLength(0);
  });

  // @spec EVAL-CREATE-006, EVAL-CREATE-012, EVAL-CREATE-013, UI-SCORE-QUEUE-001, UI-SCORE-QUEUE-005, UI-SCORE-QUEUE-006, UI-SCORE-QUEUE-017, UI-SCORE-QUEUE-019, UI-SCORE-SAVE-002, UI-SCORE-SAVE-003
  it('sends the start save as the create once a valid encounter is entered, holds edits and saves until it returns, then sends them as one update', async () => {
    const page = await openForm({ hash: '#/evaluations/new' });
    const createGate = deferred();
    const updateGate = deferred();
    page.fake.on('POST', CREATE_PATH, createGate, (request) => page.answers.create(request));
    page.fake.on('POST', updatePath(NEW_ID), updateGate, (request) => page.answers.update(request));

    await enterEncounter('2026-10-02T09:30');
    expect(writes(page.fake)).toHaveLength(1);
    expect(writes(page.fake)[0]).toMatchObject({ path: CREATE_PATH, body: { programCode: 'HAVEN', content: { encounterLocal: '2026-10-02T09:30' } } });

    await type(mrnField(), 'TST-0099-1001');
    await saveDraft();
    await type(overallComment(), COMMENT);
    await saveDraft();
    expect(writes(page.fake)).toHaveLength(1);
    expect(panelText()).toMatch(/Saving/);

    await act(async () => {
      createGate.release((request) => page.answers.create(request));
    });
    await settle(40);
    const updates = page.fake.requestsTo('POST', updatePath(NEW_ID));
    expect(updates).toHaveLength(1);
    expect(updates[0].body).toMatchObject({ baseVersion: 1 });
    expect(updates[0].body.content).toEqual({ mrn: 'TST-0099-1001', overallComment: COMMENT });
    expect(panelText()).toMatch(/Saving/);
    expect(panelText()).not.toMatch(/Draft saved/);

    await act(async () => {
      updateGate.release((request) => page.answers.update(request));
    });
    await settle(40);
    expect(writes(page.fake)).toHaveLength(2);
    expect(page.fake.requestsTo('POST', CREATE_PATH)).toHaveLength(1);
    expect(panelText()).toMatch(/Draft saved/);
  });
});

describe('the start save of a created draft', () => {
  // @spec EVAL-CREATE-022
  it('saves a draft without encounterFirstEnteredAtIso with update as soon as it first holds a valid encounter date-time', async () => {
    const page = await openForm({ records: [draftWithoutEncounter()] });
    expect(writes(page.fake)).toHaveLength(0);

    await enterEncounter('2026-10-02T09:30');
    const sent = writes(page.fake);
    expect(sent).toHaveLength(1);
    expect(sent[0].path).toBe(updatePath(EV_ID));
    expect(sent[0].body).toMatchObject({ baseVersion: 7, content: { encounterLocal: '2026-10-02T09:30' } });
    expect(keyOf(sent[0])).toMatch(UUID_V4);
  });
});

describe('retryable failures', () => {
  // @spec EVAL-CREATE-009, UI-SCORE-QUEUE-022, UI-SCORE-QUEUE-023, UI-SCORE-QUEUE-024, UI-SCORE-QUEUE-025, UI-SCORE-QUEUE-032, UI-SCORE-SAVE-004
  it('blocks a create that met a network error, offers Retry without Discard, resends the same key and body, then runs the held save', async () => {
    const page = await openForm({ hash: '#/evaluations/new' });
    page.fake.on('POST', CREATE_PATH, networkError(), (request) => page.answers.create(request));

    await type(mrnField(), 'TST-0099-1001');
    await saveDraft();
    expect(panelText()).toMatch(/Not saved/);
    expect(panelButton('Retry')).toBeTruthy();
    expect(panelButton('Discard')).toBeNull();

    await act(async () => {
      await advance(120_000);
    });
    expect(writes(page.fake)).toHaveLength(1);

    await type(overallComment(), COMMENT);
    await saveDraft();
    expect(writes(page.fake)).toHaveLength(1);

    await click(panelButton('Retry'));
    const creates = page.fake.requestsTo('POST', CREATE_PATH);
    expect(creates).toHaveLength(2);
    expect(keyOf(creates[1])).toBe(keyOf(creates[0]));
    expect(creates[1].body).toEqual(creates[0].body);

    const updates = page.fake.requestsTo('POST', updatePath(NEW_ID));
    expect(updates).toHaveLength(1);
    expect(updates[0].body).toMatchObject({ baseVersion: 1, content: { overallComment: COMMENT } });
    expect(panelText()).toMatch(/Draft saved/);
  });

  // @spec UI-SCORE-QUEUE-023, UI-SCORE-QUEUE-024, UI-SCORE-QUEUE-026, UI-SCORE-SAVE-004, UI-NAV-SAVE-016
  it('offers Retry and Discard for a blocked update; Discard sends nothing and the next save is a new intent from the confirmed state', async () => {
    const page = await openForm({ records: [startedDraft()] });
    page.fake.on(
      'POST',
      updatePath(EV_ID),
      replyError(503, 'STORE_WRITE_FAILED', 'The change could not be written. Try again.'),
      (request) => page.answers.update(request),
    );

    await type(overallComment(), COMMENT);
    await saveDraft();
    expect(panelText()).toMatch(/Not saved/);
    expect(panelButton('Retry')).toBeTruthy();
    expect(panelButton('Discard')).toBeTruthy();
    const [blocked] = writes(page.fake);

    await click(panelButton('Discard'));
    expect(writes(page.fake)).toHaveLength(1);
    expect(panelText()).toMatch(/Unsaved changes/);
    expect(overallComment().value).toBe(COMMENT);

    await type(mrnField(), 'TST-0042-7782');
    await saveDraft();
    const sent = writes(page.fake);
    expect(sent).toHaveLength(2);
    expect(sent[1].body).toMatchObject({ baseVersion: 7 });
    expect(sent[1].body.content).toEqual({ overallComment: COMMENT, mrn: 'TST-0042-7782' });
    expect(keyOf(sent[1])).not.toBe(keyOf(blocked));
  });
});

describe('a Retry chosen in the top-bar save status (G60)', () => {
  // The popover's Retry reaches the form's registered handler with the retried request, so the queue adopts
  // its 2xx exactly as after the score panel's Retry.
  // @spec UI-SCORE-QUEUE-025, UI-SCORE-QUEUE-032, DATA-STATUS-010, DATA-STATUS-027, UI-NAV-SAVE-016
  it('resends the blocked update under its key, and the queue adopts the answer for the next save', async () => {
    const page = await openForm({ records: [startedDraft()] });
    page.fake.on('POST', updatePath(EV_ID), networkError(), (request) => page.answers.update(request));

    await type(overallComment(), COMMENT);
    await saveDraft();
    expect(panelText()).toMatch(/Not saved/);

    const status = screen.queryAllByRole('button', { name: /Not saved/ }).find((b) => !b.closest('aside'));
    expect(status, 'the top-bar save status').toBeTruthy();
    await click(status);
    const retry = screen.queryAllByRole('button', { name: /^Retry$/, hidden: true }).find((b) => !b.closest('aside'));
    expect(retry, 'Retry in the save-status popover').toBeTruthy();
    await click(retry);

    const [blocked, retried] = writes(page.fake);
    expect(keyOf(retried)).toBe(keyOf(blocked));
    expect(retried.body).toEqual(blocked.body);
    expect(panelText()).toMatch(/Draft saved/);

    await type(mrnField(), 'TST-0042-7782');
    await saveDraft();
    const third = writes(page.fake)[2];
    expect(third.body).toMatchObject({ baseVersion: 8, content: { mrn: 'TST-0042-7782' } });
  });
});

describe('a Discard chosen in the top-bar save status (G60)', () => {
  // The popover's Discard reaches the form's registered discard handler, as the score panel's Discard does.
  // @spec UI-NAV-SAVE-016, UI-SCORE-QUEUE-026
  it('runs the form discard: the panel leaves Not saved, nothing is sent, and the next save is a new intent from the confirmed state', async () => {
    const page = await openForm({ records: [startedDraft()] });
    page.fake.on(
      'POST',
      updatePath(EV_ID),
      replyError(503, 'STORE_WRITE_FAILED', 'The change could not be written. Try again.'),
      (request) => page.answers.update(request),
    );

    await type(overallComment(), COMMENT);
    await saveDraft();
    expect(panelText()).toMatch(/Not saved/);
    const [blocked] = writes(page.fake);

    const status = screen.queryAllByRole('button', { name: /Not saved/ }).find((b) => !b.closest('aside'));
    expect(status, 'the top-bar save status').toBeTruthy();
    await click(status);
    const discard = screen.queryAllByRole('button', { name: /^Discard$/, hidden: true }).find((b) => !b.closest('aside'));
    expect(discard, 'Discard in the save-status popover').toBeTruthy();
    await click(discard);

    expect(writes(page.fake), 'nothing sent by the Discard').toHaveLength(1);
    expect(panelText()).not.toMatch(/Not saved/);
    expect(panelText()).toMatch(/Unsaved changes/);
    expect(panelButton('Retry'), 'no Retry once discarded').toBeNull();
    expect(overallComment().value).toBe(COMMENT);

    await type(mrnField(), 'TST-0042-7782');
    await saveDraft();
    const sent = writes(page.fake);
    expect(sent).toHaveLength(2);
    expect(sent[1].body).toMatchObject({ baseVersion: 7 });
    expect(sent[1].body.content).toEqual({ overallComment: COMMENT, mrn: 'TST-0042-7782' });
    expect(keyOf(sent[1])).not.toBe(keyOf(blocked));
    expect(panelText()).toMatch(/Draft saved/);
  });
});

describe('final failures', () => {
  // @spec EVAL-FORM-007, UI-SCORE-QUEUE-027, UI-SCORE-SAVE-005
  it('on 422 keeps the edits, marks them unsaved, shows the field error in place and the error with Copy request ID in the panel', async () => {
    const message = 'Keep the overall comment free of patient identifiers.';
    const page = await openForm({ records: [startedDraft()] });
    page.fake.on(
      'POST',
      updatePath(EV_ID),
      reply(422, {
        error: {
          code: 'VALIDATION_FAILED',
          message: 'Check the highlighted fields.',
          fields: { 'content.overallComment': message },
          details: { requestId: 'req-validation-failed' },
        },
      }),
      (request) => page.answers.update(request),
    );
    clipboard = stubClipboard();

    await type(overallComment(), COMMENT);
    await saveDraft();

    expect(overallComment().value).toBe(COMMENT);
    expect(overallComment().getAttribute('aria-invalid')).toBe('true');
    expect(describedText(overallComment())).toContain(message);
    expect(panelText()).toMatch(/Not saved/);
    expect(panelText()).toContain('Check the highlighted fields.');
    expect(panelText()).not.toMatch(/Draft saved/);

    await click(panelButton('Copy request ID'));
    expect(clipboard.writeText).toHaveBeenCalledWith('req-validation-failed');

    // Still dirty: the next save sends the kept edit again, on the same confirmed version.
    await saveDraft();
    const sent = writes(page.fake);
    expect(sent).toHaveLength(2);
    expect(sent[1].body).toMatchObject({ baseVersion: 7, content: { overallComment: COMMENT } });
  });

  // @spec UI-SCORE-SAVE-005, UI-SCORE-QUEUE-029
  it('on a final error of a create shows Not saved with the server message as written and Copy request ID, without Retry', async () => {
    const message = 'Something went wrong on the server. Report the request ID if it happens again.';
    const page = await openForm({ hash: '#/evaluations/new' });
    page.fake.on('POST', CREATE_PATH, replyError(500, 'INTERNAL_ERROR', message), (request) => page.answers.create(request));
    clipboard = stubClipboard();

    await type(mrnField(), 'TST-0099-1001');
    await saveDraft();

    expect(panelText()).toMatch(/Not saved/);
    expect(panelText()).toContain(message);
    expect(panelButton('Retry')).toBeNull();
    await click(panelButton('Copy request ID'));
    expect(clipboard.writeText).toHaveBeenCalledWith('req-internal-error');
    expect(mrnField().value).toBe('TST-0099-1001');
  });

  // @spec EVAL-FORM-006, DATA-STATUS-014
  it('on 409 STALE_VERSION keeps every unsaved input and sends nothing more', async () => {
    const page = await openForm({ records: [startedDraft()] });
    const latest = startedDraft({ version: 8, content: validContent({ results: {}, flags: {}, overallComment: 'Written in another tab.' }) });
    page.fake.on('POST', updatePath(EV_ID), replyError(409, 'STALE_VERSION', 'This evaluation changed since you opened it.', { latest }));

    await type(overallComment(), COMMENT);
    await type(mrnField(), 'TST-0042-7782');
    await saveDraft();
    await act(async () => {
      await advance(60_000);
    });

    expect(writes(page.fake)).toHaveLength(1);
    expect(overallComment().value).toBe(COMMENT);
    expect(mrnField().value).toBe('TST-0042-7782');
    // The open merge view is modal: the page behind it is aria-hidden, so the panel is read from the DOM.
    const asides = [...document.querySelectorAll('aside')];
    expect(asides.length, 'the score panel').toBeGreaterThan(0);
    expect(asides.map((a) => a.textContent).join(' ')).not.toMatch(/Draft saved/);

    // The kept inputs can be reapplied: the 409 opens the merge view (UI-SCORE-MERGE-001,
    // scoring-form design, Conflict Merge), which sends nothing until Apply; keeping
    // mine for every conflict and applying lets the next Save draft send them under a
    // new intent on the latest version.
    const [first] = writes(page.fake);
    const view = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find((el) =>
      /review changes/i.test(`${el.getAttribute('aria-label') ?? ''} ${document.getElementById(el.getAttribute('aria-labelledby') ?? '')?.textContent ?? ''}`),
    );
    expect(view, 'the merge view').toBeTruthy();
    for (const radio of within(view).queryAllByRole('radio', { name: /Keep mine/ })) await click(radio);
    await click(within(view).getByRole('button', { name: 'Apply' }));
    await saveDraft();
    const sent = writes(page.fake);
    expect(sent).toHaveLength(2);
    expect(keyOf(sent[1])).toMatch(UUID_V4);
    expect(keyOf(sent[1])).not.toBe(keyOf(first));
    expect(sent[1].body.baseVersion).toBe(8);
    expect(sent[1].body.content).toEqual({ overallComment: COMMENT, mrn: 'TST-0042-7782' });
  });
});

describe('final save failures through the UI-PAGE results table', () => {
  const MOVED_AT = '2026-10-08T15:40:00.000Z';
  const GUARD_MESSAGE = 'This record is not available to you';

  /** The record as another change left it at version 8: Save draft gone, with that change's timeline entry. */
  function movedOn(overrides = {}) {
    const entry = {
      key: `submitted:${MOVED_AT}`,
      atIso: MOVED_AT,
      kind: 'submitted',
      actorUserId: PEOPLE.qas.id,
      actorNameSnapshot: PEOPLE.qas.name,
      actorRole: 'qas',
      reason: null,
      stageType: null,
      attemptId: null,
      outcome: null,
      breachCategoryLabelSnapshot: null,
      versionNumber: null,
      statusAfter: null,
    };
    return startedDraft({ version: 8, allowedActions: [], timeline: [entry], ...overrides });
  }

  /** The block holding a PreservedText titled `title`, or null. */
  function preservedBlock(title) {
    const heading = [...document.querySelectorAll('p')].find((p) => p.textContent.trim() === title);
    return heading?.parentElement ?? null;
  }

  /** Open the draft, type the overall comment and Save draft into `failure`, with `after` as the server's record. */
  async function saveInto(failure, after) {
    const page = await openForm({ records: [startedDraft()] });
    page.fake.on('POST', updatePath(EV_ID), () => {
      if (after) page.server.records.set(EV_ID, after);
      else page.server.records.delete(EV_ID);
      return failure;
    });
    clipboard = stubClipboard();
    await type(overallComment(), COMMENT);
    const before = page.fake.requests.length;
    await saveDraft();
    await settle(40);
    return { page, before };
  }

  const reads = (page, from) => page.fake.requests.slice(from).filter((r) => r.method === 'GET' && r.path === `/api/evaluations/${EV_ID}`);

  // @spec UI-SCORE-QUEUE-029, UI-PAGE-ERR-001, UI-PAGE-ERR-002, UI-SCORE-QUEUE-038
  it('on 409 INVALID_TRANSITION refetches the record and keeps the typed text in the preserved-text state with the reason from its latest entry', async () => {
    const { page, before } = await saveInto(replyError(409, 'INVALID_TRANSITION', 'This action is not allowed in the current state.'), movedOn());

    expect(reads(page, before).length, 'the record is refetched').toBeGreaterThanOrEqual(1);
    const block = preservedBlock(`Your text for ${EV_ID}`);
    expect(block, 'the preserved-text block').not.toBeNull();
    expect(block.textContent).toContain(COMMENT);
    // Each typed field on its own labelled line (UI-SCORE-QUEUE-038).
    expect(block.textContent).toContain(`Overall comment: ${COMMENT}`);
    expect(within(block).getByRole('button', { name: 'Copy text' })).toBeTruthy();
    expect(within(block).getByRole('button', { name: 'Dismiss' })).toBeTruthy();
    expect(document.body.textContent).toMatch(new RegExp(`Save draft is no longer available: ${PEOPLE.qas.name} submitted at 11:40\\s*AM[^.]*\\.`));
    expect(window.location.hash).toBe(`#/evaluations/${EV_ID}`);
    await click(panelButton('Copy request ID'));
    expect(clipboard.writeText).toHaveBeenCalledWith('req-invalid-transition');
  });

  // @spec UI-SCORE-QUEUE-038
  it('shows every typed field of the kept text on its own labelled line', async () => {
    const typed = {
      mrn: 'TST-0042-7781',
      sourceReference: 'CALL-REF-0042',
      l2Comment: 'Missed the follow-up appointment question.',
      l3Justification: 'No closing summary applies to a transfer call.',
      flagComment: 'Caller identity was not confirmed.',
    };
    const content = validContent({
      mrn: typed.mrn,
      sourceReference: typed.sourceReference,
      results: { L1: result(5), L2: result(2, { comment: typed.l2Comment }), L3: result('na', { naJustification: typed.l3Justification }) },
      flags: { 'CF-01': selectedFlag('CF-01', { comment: typed.flagComment }) },
      overallComment: null,
    });
    const page = await openForm({ records: [startedDraft({ content })] });
    page.fake.on('POST', updatePath(EV_ID), () => {
      page.server.records.set(EV_ID, movedOn());
      return replyError(409, 'INVALID_TRANSITION', 'This action is not allowed in the current state.');
    });
    clipboard = stubClipboard();
    await type(overallComment(), COMMENT);
    await saveDraft();
    await settle(40);

    const block = preservedBlock(`Your text for ${EV_ID}`);
    expect(block, 'the preserved-text block').not.toBeNull();
    const lines = [
      `MRN: ${typed.mrn}`,
      `Source reference: ${typed.sourceReference}`,
      `Overall comment: ${COMMENT}`,
      `L2 comment: ${typed.l2Comment}`,
      `L3 N/A justification: ${typed.l3Justification}`,
      `CF-01 comment: ${typed.flagComment}`,
    ];
    const shown = block.textContent;
    for (const line of lines) expect(shown, line).toContain(line);
    // One line per field: the copied text splits into exactly these lines.
    await click(within(block).getByRole('button', { name: 'Copy text' }));
    const copied = String(clipboard.writeText.mock.calls.at(-1)?.[0] ?? '');
    expect(copied.split('\n').filter((line) => line.trim() !== '').sort()).toEqual([...lines].sort());
  });

  // @spec UI-SCORE-QUEUE-029, UI-PAGE-ERR-001
  it('on 403 NOT_CURRENT_OWNER says who now owns the stage, refetches, and keeps the text when Save draft is gone', async () => {
    const owned = storedAttempt({ n: 1, stageType: 'qas_submission', owner: PEOPLE.qa_lead });
    const after = movedOn({ slaAttempts: [owned], activeAttempt: activeAttemptOf(owned) });
    const { page, before } = await saveInto(replyError(403, 'NOT_CURRENT_OWNER', 'Another user now owns this stage.'), after);

    expect(reads(page, before).length, 'the record is refetched').toBeGreaterThanOrEqual(1);
    expect(panelText()).toContain(`${PEOPLE.qa_lead.name} now owns this stage.`);
    const block = preservedBlock(`Your text for ${EV_ID}`);
    expect(block, 'the preserved-text block').not.toBeNull();
    expect(block.textContent).toContain(COMMENT);
    await click(panelButton('Copy request ID'));
    expect(clipboard.writeText).toHaveBeenCalledWith('req-not-current-owner');
  });

  // @spec UI-SCORE-QUEUE-029, UI-PAGE-ERR-001, UI-PAGE-KEEP-009
  it.each([
    ['403 FORBIDDEN', 403, 'FORBIDDEN', 'You do not have access to this evaluation.'],
    ['404 NOT_FOUND', 404, 'NOT_FOUND', 'Evaluation not found.'],
  ])('on %s keeps the user on the route with the record guard in place and the typed text below it', async (_name, status, code, message) => {
    await saveInto(replyError(status, code, message), null);

    expect(window.location.hash).toBe(`#/evaluations/${EV_ID}`);
    const main = document.getElementById('main-content');
    expect(main.textContent).toContain(GUARD_MESSAGE);
    expect(main.querySelector('[data-slot="scoring-workspace"]'), 'the guard replaces the scoring workspace').toBeNull();
    const block = preservedBlock(`Your text for ${EV_ID}`);
    expect(block, 'the preserved-text block').not.toBeNull();
    expect(block.textContent).toContain(COMMENT);
    await click(within(main).getByRole('button', { name: 'Copy request ID' }));
    expect(clipboard.writeText).toHaveBeenCalledWith(`req-${code.toLowerCase().replace(/_/g, '-')}`);
  });

  // @spec UI-SCORE-QUEUE-029, UI-PAGE-ERR-001
  it('on 409 IDEMPOTENCY_CONFLICT shows the design text, keeps the input, and the next Save draft is a new change under a new key', async () => {
    const page = await openForm({ records: [startedDraft()] });
    page.fake.on('POST', updatePath(EV_ID), replyError(409, 'IDEMPOTENCY_CONFLICT', 'This request key was already used with a different body.'), (request) => page.answers.update(request));
    clipboard = stubClipboard();
    await type(overallComment(), COMMENT);
    await saveDraft();

    expect(panelText()).toMatch(/Not saved/);
    expect(panelText()).toContain('This change was already sent with different details.');
    expect(overallComment().value).toBe(COMMENT);
    await click(panelButton('Copy request ID'));
    expect(clipboard.writeText).toHaveBeenCalledWith('req-idempotency-conflict');

    await saveDraft();
    const sent = writes(page.fake);
    expect(sent).toHaveLength(2);
    expect(keyOf(sent[1]), 'a new intent').not.toBe(keyOf(sent[0]));
    expect(sent[1].body).toMatchObject({ baseVersion: 7, content: { overallComment: COMMENT } });
  });

  // @spec UI-PAGE-ERR-001, UI-SCORE-QUEUE-029
  it('handles an unknown code under 401 by its code: a final failure with its message, not a blocked intent kept for Retry', async () => {
    const message = 'An unlisted refusal from the server.';
    const page = await openForm({ records: [startedDraft()] });
    page.fake.on('POST', updatePath(EV_ID), replyError(401, 'UNLISTED_REFUSAL', message), (request) => page.answers.update(request));
    await type(overallComment(), COMMENT);
    await saveDraft();

    expect(panelText()).toMatch(/Not saved/);
    expect(panelText()).toContain(message);
    expect(panelButton('Retry'), 'not kept for Retry').toBeNull();
    expect(panelButton('Discard')).toBeNull();
    // A final failure: the next Save draft is a new intent.
    await saveDraft();
    const sent = writes(page.fake);
    expect(sent).toHaveLength(2);
    expect(keyOf(sent[1])).not.toBe(keyOf(sent[0]));
  });
});

describe('a save answered 401 UNAUTHENTICATED', () => {
  /** IAM's re-authentication dialog ("Sign in again"), or null. */
  const reauthDialog = () =>
    [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find((d) => (d.textContent ?? '').includes('Sign in again')) ?? null;

  // Decision G82: a 401 keeps the intent blocked like a retryable failure; the
  // same user re-authenticates through IAM's dialog and selects Retry, which
  // resends the identical body under the same Idempotency-Key.
  // @spec UI-SCORE-QUEUE-033
  it('keeps the update blocked with its key and body, sends nothing meanwhile, and resends it on Retry after the same user signs in again', async () => {
    const page = await openForm({ records: [startedDraft()] });
    page.fake.on(
      'POST',
      updatePath(EV_ID),
      replyError(401, 'UNAUTHENTICATED', 'Your session has expired. Sign in again to continue.', { reason: 'expired' }),
      (request) => page.answers.update(request),
    );
    page.fake.on('POST', '/api/auth/login', reply(200, page.authMe));

    await type(overallComment(), COMMENT);
    await saveDraft();
    expect(writes(page.fake)).toHaveLength(1);
    expect(reauthDialog(), 'the session expired: IAM asks to sign in again').not.toBeNull();

    await act(async () => {
      await advance(120_000);
    });
    expect(writes(page.fake), 'nothing resent while the session is expired').toHaveLength(1);

    const dialog = reauthDialog();
    fireEvent.change(within(dialog).getByLabelText('Password'), { target: { value: 'test-password' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Sign in' }));
    await settle(60);
    expect(reauthDialog()).toBeNull();
    await act(async () => {
      await advance(120_000);
    });
    expect(writes(page.fake), 'nothing resent after re-authentication until the user retries').toHaveLength(1);
    expect(overallComment().value).toBe(COMMENT);
    expect(panelText()).toMatch(/Not saved/);

    await click(panelButton('Retry'));
    const [blocked, retried] = writes(page.fake);
    expect(retried, 'Retry sends the blocked update again').toBeTruthy();
    expect(keyOf(retried)).toBe(keyOf(blocked));
    expect(retried.body).toEqual(blocked.body);
    expect(panelText()).toMatch(/Draft saved/);
  });
});

describe('the form under UserSwitched', () => {
  // Decision G82 and the scoring-form Decisions row "`401` and `UserSwitched`": the shell renders no
  // routed page under UserSwitched (IAM-CLIENT-006), so no form is shown, the queue sends nothing, and
  // the typed content is neither shown nor offered for copy (the shell banner itself is UI-NAV's).
  // @spec UI-SCORE-QUEUE-034
  it('shows no scoring form, sends nothing more and neither shows nor offers the typed content for copy', async () => {
    const page = await openForm({ records: [startedDraft()] });
    const lead = PEOPLE.qa_lead;
    page.fake.on(
      'POST',
      updatePath(EV_ID),
      replyError(409, 'SESSION_USER_CHANGED', 'This browser is now signed in as someone else.', {
        sessionUser: { id: lead.id, name: lead.name, role: lead.role },
      }),
      (request) => page.answers.update(request),
    );

    await type(overallComment(), COMMENT);
    await saveDraft();
    expect(writes(page.fake)).toHaveLength(1);

    await act(async () => {
      await advance(100);
    });
    expect(screen.queryByLabelText(/^Overall comment/), 'no overall comment').toBeNull();
    expect(screen.queryByLabelText(/^MRN/), 'no Call details').toBeNull();
    expect(screen.queryAllByRole('button', { name: 'Save draft', hidden: true }), 'no Save draft').toHaveLength(0);
    expect(document.querySelector('[data-slot="scoring-workspace"]'), 'no scoring workspace').toBeNull();
    expect(document.body.textContent, 'the typed comment is not shown').not.toContain(COMMENT);

    fireEvent.keyDown(document.body, { key: 's', ctrlKey: true });
    await act(async () => {
      await advance(60_000);
    });
    expect(writes(page.fake), 'no write after the switch').toHaveLength(1);
    expect(screen.queryAllByRole('button', { name: /Copy text/i, hidden: true })).toHaveLength(0);
  });
});
