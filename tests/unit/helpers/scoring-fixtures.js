// Scoring-form fixtures and the App harness for the client tests of the
// scoring form (build slice 4, sub-slices 4b and 4c): every test under
// tests/unit/scoring/ and the score-mode tests under tests/unit/evaluation/.
//
//   NEW_FORM_HASH, NEW_ID        the New evaluation route and the ID the
//                                fake server gives the first create.
//   PROGRAMS                     the two fictional programs: HAVEN (the
//                                fixtures' rubrics L1 to L3 and flags CF-01,
//                                RF-04, RF-07) and NORTH (L1, L2 and RF-04,
//                                so a program change can be seen clearing
//                                ratings and flags that both programs offer).
//   COPY                         the scoring-form copy the tests look for.
//   draftConfig(programCode)     MDATA's draft configuration (POST
//                                /api/programs/queries/draftConfig) with
//                                rating guidance on every rubric.
//   bootstrapSnippets()          the snippets GET /api/bootstrap carries from
//                                build slice 4 (one rubric comment and one
//                                flag comment snippet for HAVEN).
//   programRecord(code)          a bootstrap program with its encounter types.
//   neverSubmittedDraft(o)       the assigned QAS's never-submitted draft, full
//                                projection: L1 5, L2 2 rated, L3 unrated, no
//                                flags; `sla: false` gives a draft saved
//                                without an encounter (no attempt).
//   EMPTY_CONTENT, applyPatch    the content of a form not yet created and
//                                EVAL's patch semantics, as the fake server
//                                applies them.
//   openScoringForm(options)     renders the real App signed in as `role` at
//                                `hash` (default #/evaluations/new) under fake
//                                timers at START_ISO, with a fake server that
//                                answers the draft configuration, the record
//                                reads, the create, the `update` action and
//                                submitPreview, and records every request.
//   closeScoringForm()           undoes openScoringForm's globals.
//   DOM readers                  scoringFormRoot, sectionHeading, callDetails,
//                                fieldControl, scorePanel, scoreBar,
//                                ratingGroup, checkedRatings, flagCheckbox,
//                                guardDialog, breadcrumbText, topBar.
//   Actions                      rate, setEncounter, typeInto, chooseOption.
//   Request readers              isWrite, idempotencyKey.
//
// Shapes follow docs/intent/master-data/master-data-design.md (Draft
// configuration; the bootstrap's programs with `encounterTypes`; Snippet),
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (Endpoints:
// `POST /api/evaluations` with `{ programCode, content, submit?,
// configRevision?, activeSeconds? }` and `201`; `POST
// /api/evaluations/:id/actions/<name>` with `{ baseVersion, ...inputs }`;
// `update` takes `{ baseVersion, content }` with the patch semantics of
// "Saving content: the patch"; the QAS Submission SLA opens on the first
// committed save holding a program and a valid encounter) and the
// data-platform design (DATA's read envelope, `Idempotency-Key`).
//
// DOM contract the scoring tests rely on (scoring-form design, Layout, Call
// Details, Score Panel, Keyboard Model):
//   - the form root carries UI-NAV's `data-shortcut-region` attribute and
//     holds the section headings (h2) "Call details" and "Red Flags and
//     Critical Failures";
//   - each Call details field is a labelled control: "Program", "Care
//     Navigator", "MRN", "Encounter type", "Encounter date and time",
//     "Source reference"; once the evaluation exists the Program is
//     definition-list text (a `dt` "Program" and its `dd`), not a control;
//   - each rubric's rating is a radiogroup named "Rating for {code} {name}"
//     whose radios' names start with "5", "4", "3", "2", "1" or "N/A";
//   - each flag is a checkbox whose name contains its code;
//   - the overall comment is the textbox labelled "Overall comment";
//   - the score panel is an `aside` labelled "Score summary" holding the
//     Save draft and Review and submit buttons;
//   - below 1024 px the sticky bottom bar is the element with
//     `data-slot="score-bar"`; its expand control is the button inside it
//     that carries `aria-expanded`;
//   - the unsaved-changes guard's dialog reads "Leave without saving?"
//     (shell-and-navigation design, Unsaved-Changes Guard).
//
// Final location: tests/unit/helpers/scoring-fixtures.js (imports below are
// relative to that location).
//
// Test data only: every name, MRN, program and ID is fictional.

import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';

import { createFakeApi, hang, reply, replyError, START_ISO, STORE_EPOCH, useBootClock } from '../../helpers/server/boot-fake-api.js';
import {
  CN_ID,
  DRAFT_CONFIG_REVISION,
  ENT_ID,
  formConfig,
  result,
  SNIPPET,
  validContent,
} from '../../helpers/server/eval-domain-fixtures.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow, settle } from '../../helpers/server/signin-app-harness.js';
import {
  changeEvent,
  createFakeEventSources,
  eventSourceTarget,
  heartbeatEvent,
  installLiveGlobals,
  scriptLiveRoutes,
} from '../../helpers/ui/fake-event-source.js';
import {
  activeAttemptOf,
  careNavigatorRecord,
  DIRECTORY,
  EVAL_ID,
  evaluationProjection,
  mainRegion,
  MY_WORK_PATH,
  PEOPLE,
  squash,
  storedAttempt,
  TEXT,
} from '../../helpers/ui/evaluation-projections.js';
import { authMeFor, bootstrapWithDirectory, ulidId } from '../../helpers/ui/work-item-fixtures.js';
import { resetBrowserState, setViewportWidth } from './shell.jsx';

export { CN_ID, DRAFT_CONFIG_REVISION, ENT_ID, EVAL_ID, PEOPLE, START_ISO, settle };

export const NEW_FORM_HASH = '#/evaluations/new';
/** The ID the fake server gives the first create of a test. */
export const NEW_ID = 'EV-1101';
export const ORG_TIMEZONE = 'America/New_York';
/** A valid encounter at START_ISO (Thursday 2026-10-08 12:00 EDT): earlier the same morning. */
export const ENCOUNTER_LOCAL = '2026-10-08T09:30';

export const CN_TWO_ID = ulidId('CN', 2);
export const ENT_INBOUND_ID = ulidId('ENT', 2);
export const NORTH_CONFIG_REVISION = 'cfg-7e01c4b9a2d85f13';

export const COPY = Object.freeze({
  newHeading: 'New evaluation',
  startHint: 'Saving a valid encounter date and time starts the QAS Submission SLA. It counts your working time from that save, not from the call.',
  programChange: 'Changing the program clears all ratings and flags.',
  programLocked: 'Program cannot change after the first save',
  slaNotStarted: 'SLA not started',
  guardTitle: 'Leave without saving?',
  callDetails: 'Call details',
  flagsHeading: 'Red Flags and Critical Failures',
  overallComment: 'Overall comment',
  scoreSummary: 'Score summary',
});

/** The bootstrap program records, with encounter types in MDATA's stored shape. */
export const PROGRAMS = Object.freeze({
  HAVEN: Object.freeze({ code: 'HAVEN', name: 'Haven' }),
  NORTH: Object.freeze({ code: 'NORTH', name: 'Northside Outreach' }),
});

const ENCOUNTER_TYPES = Object.freeze([
  Object.freeze({ id: ENT_ID, label: 'Outbound follow-up', status: 'active' }),
  Object.freeze({ id: ENT_INBOUND_ID, label: 'Inbound call', status: 'active' }),
]);

/** A program as GET /api/bootstrap carries it. */
export function programRecord(code = 'HAVEN') {
  const program = PROGRAMS[code];
  if (!program) throw new Error(`Unknown fixture program ${code}`);
  return {
    id: code,
    code,
    name: program.name,
    status: 'active',
    timezone: ORG_TIMEZONE,
    encounterTypes: ENCOUNTER_TYPES.map((entry) => ({ ...entry })),
    returnReasons: [],
  };
}

/**
 * MDATA's draft configuration for `programCode`: HAVEN carries the
 * fixtures' formConfig() (L1 40, L2 30, L3 30, flags CF-01, RF-04, RF-07,
 * rating guidance on every rubric); NORTH carries L1 and L2 at 50 each and
 * RF-04 only.
 */
export function draftConfig(programCode = 'HAVEN', overrides = {}) {
  const base = formConfig();
  const north = programCode === 'NORTH';
  const rubrics = north
    ? base.rubrics.filter((r) => r.code !== 'L3').map((r) => ({ ...r, weight: 50 }))
    : base.rubrics;
  const offeredFlags = north ? base.offeredFlags.filter((f) => f.code === 'RF-04') : base.offeredFlags;
  return {
    programCode,
    programName: PROGRAMS[programCode]?.name ?? programCode,
    programStatus: 'active',
    programRevision: 4,
    complete: true,
    configRevision: north ? NORTH_CONFIG_REVISION : DRAFT_CONFIG_REVISION,
    rubrics,
    classificationBands: base.classificationBands,
    offeredFlags,
    careNavigators: [
      { careNavigatorId: CN_ID, name: 'Test Navigator One' },
      { careNavigatorId: CN_TWO_ID, name: 'Test Navigator Two' },
    ],
    encounterTypes: ENCOUNTER_TYPES.map(({ id, label }) => ({ encounterTypeId: id, label })),
    ...overrides,
  };
}

function snippetEnvelope(n) {
  return {
    version: 1,
    createdAtIso: '2026-09-01T17:00:00.000Z',
    createdByUserId: PEOPLE.administrator.id,
    updatedAtIso: '2026-09-01T17:00:00.000Z',
    updatedByUserId: PEOPLE.administrator.id,
    deleted: null,
    revision: n,
  };
}

/** The non-deleted HAVEN snippets the bootstrap carries from build slice 4. */
export function bootstrapSnippets() {
  return [
    { ...SNIPPET, ...snippetEnvelope(1) },
    {
      ...snippetEnvelope(2),
      id: ulidId('SNP', 2),
      programCode: 'HAVEN',
      fieldKind: 'flag_comment',
      title: 'Follow-up not booked',
      body: 'The {flag} applies: the follow-up was agreed but not booked; see {timestamp}.',
      rubricCode: null,
      ratingBand: null,
      flagCode: 'RF-04',
      status: 'active',
    },
  ];
}

/** The content of a form not yet created. */
export const EMPTY_CONTENT = Object.freeze({
  careNavigatorId: null,
  careNavigatorNameSnapshot: null,
  mrn: null,
  encounterTypeId: null,
  encounterTypeNameSnapshot: null,
  encounterLocal: null,
  timezone: ORG_TIMEZONE,
  encounterAtIso: null,
  sourceReference: null,
  results: {},
  flags: {},
  overallComment: null,
});

/**
 * EVAL's patch semantics: a present field is set, `null` clears it,
 * `results.<code>` merges field by field, `flags.<code>: null` deselects.
 */
export function applyPatch(content, patch = {}) {
  const next = { ...content, results: { ...(content.results ?? {}) }, flags: { ...(content.flags ?? {}) } };
  for (const [key, value] of Object.entries(patch ?? {})) {
    if (key === 'results') {
      for (const [code, fields] of Object.entries(value ?? {})) {
        next.results[code] = fields === null ? null : { ...result(null), ...(next.results[code] ?? {}), ...fields };
      }
    } else if (key === 'flags') {
      for (const [code, fields] of Object.entries(value ?? {})) {
        if (fields === null) delete next.flags[code];
        else next.flags[code] = { ...(next.flags[code] ?? {}), ...fields };
      }
    } else {
      next[key] = value;
    }
  }
  return next;
}

/**
 * The assigned QAS's never-submitted draft, full projection, read in score
 * mode: L1 5, L2 2 with its comment and evidence, L3 unrated, no flags.
 *   sla               true (default): the QAS Submission attempt is open;
 *                     false: no encounter saved, no attempt.
 *   calendarTimeZone  the open attempt's `calendarSnapshot.timezone`.
 */
export function neverSubmittedDraft({ id = EVAL_ID, version = 7, sla = true, calendarTimeZone, content, allowedActions = ['update', 'submit', 'deleteDraft'], ...overrides } = {}) {
  let stored = null;
  if (sla) {
    stored = storedAttempt({ n: 1, stageType: 'qas_submission', owner: PEOPLE.qas });
    if (calendarTimeZone) stored = { ...stored, calendarSnapshot: { ...stored.calendarSnapshot, timezone: calendarTimeZone } };
  }
  const draftContent =
    content ??
    validContent({
      results: { L1: result(5), L2: result(2, { comment: TEXT.l2Comment, evidenceTimestamp: '03:10' }) },
      flags: {},
      overallComment: null,
      ...(sla ? {} : { encounterLocal: null, encounterAtIso: null }),
    });
  return evaluationProjection({
    id,
    version,
    status: 'draft',
    versionCount: 0,
    content: draftContent,
    score: null,
    scoreClassification: null,
    effectiveSeverity: null,
    submittedAtIso: null,
    slaAttempts: stored ? [stored] : [],
    activeAttempt: stored ? activeAttemptOf(stored) : null,
    allowedActions,
    draftConfigRevision: DRAFT_CONFIG_REVISION,
    ...overrides,
  });
}

/** The record a create or save returns: a draft with an open attempt once the content holds an encounter. */
function savedDraft({ id, version, programCode, content }) {
  const stored = content.encounterLocal ? storedAttempt({ n: 1, stageType: 'qas_submission', owner: PEOPLE.qas }) : null;
  return evaluationProjection({
    id,
    version,
    status: 'draft',
    versionCount: 0,
    programCode,
    programNameSnapshot: PROGRAMS[programCode]?.name ?? programCode,
    content,
    score: null,
    scoreClassification: null,
    effectiveSeverity: null,
    submittedAtIso: null,
    slaAttempts: stored ? [stored] : [],
    activeAttempt: stored ? activeAttemptOf(stored) : null,
    allowedActions: ['update', 'submit', 'deleteDraft'],
    draftConfigRevision: DRAFT_CONFIG_REVISION,
    // Stamped now, as the server stamps a write; DATA samples the server clock from it.
    updatedAtIso: new Date().toISOString(),
  });
}

// ---------------------------------------------------------------------------
// The App at a scoring-form route

let current = null;

/** True for an evaluation write: the create or a record action. */
export function isWrite(request) {
  return request.method === 'POST' && (request.path === '/api/evaluations' || /^\/api\/evaluations\/[^/]+\/actions\//.test(request.path));
}

/** The request's Idempotency-Key header (headers are recorded lower-cased). */
export function idempotencyKey(request) {
  return request.headers?.['idempotency-key'] ?? null;
}

/**
 * Render the App signed in as `role` at `hash`, under fake timers at
 * START_ISO, at a viewport `width` (default 1280).
 *   programCodes      the signed-in user's programs (default ['HAVEN']);
 *                     each is an active program in the bootstrap.
 *   records           projections answered by GET /api/evaluations/:id;
 *                     an ID with no record answers 404 NOT_FOUND.
 *   draftConfigs      { [programCode]: configuration } (default
 *                     draftConfig(code) for each program).
 *   createResponders  responders taken first, in order, by POST
 *                     /api/evaluations (reply, replyError, networkError,
 *                     deferred, or a function of the request); afterwards
 *                     the server creates the draft and answers 201.
 *   actionResponders  { [actionName]: responder[] }, taken first by POST
 *                     /api/evaluations/:id/actions/<actionName>; afterwards
 *                     `update` applies the patch and answers 200, and any
 *                     other action hangs.
 *   previewResponder  the answer of POST /api/evaluations/queries/submitPreview
 *                     (default: no fields, no duplicate matches).
 * Returns the controls the tests use.
 */
export async function openScoringForm({
  role = 'qas',
  hash = NEW_FORM_HASH,
  programCodes = ['HAVEN'],
  records = [],
  draftConfigs,
  createResponders = [],
  actionResponders = {},
  previewResponder,
  width = 1280,
  stream = true,
} = {}) {
  resetBrowserState();
  setViewportWidth(width);
  useBootClock();

  const authMe = authMeFor(role);
  authMe.data.user.programCodes = role === 'administrator' ? [] : [...programCodes];
  const configs = draftConfigs ?? Object.fromEntries(programCodes.map((code) => [code, draftConfig(code)]));
  const server = {
    records: new Map(records.map((r) => [r.id, r])),
    storeRev: 42,
    nextNumber: Number(NEW_ID.slice(3)),
    createQueue: [...createResponders],
    actionQueues: Object.fromEntries(Object.entries(actionResponders).map(([name, list]) => [name, [].concat(list)])),
  };
  const meta = () => ({ storeEpoch: STORE_EPOCH, storeRev: server.storeRev });

  /** The default create: store a draft with the next ID and answer 201. */
  function acceptCreate(request) {
    const id = `EV-${server.nextNumber}`;
    server.nextNumber += 1;
    const body = request.body ?? {};
    const record = savedDraft({ id, version: 1, programCode: body.programCode, content: applyPatch({ ...EMPTY_CONTENT }, body.content) });
    server.records.set(id, record);
    server.storeRev += 1;
    return reply(201, { data: record, meta: meta() }, { headers: { Location: `/api/evaluations/${id}` } });
  }

  /** The default `update`: apply the patch to the stored record and answer 200. */
  function acceptUpdate(id, request) {
    const record = server.records.get(id);
    if (!record) return replyError(404, 'NOT_FOUND', 'Evaluation not found.');
    const content = applyPatch(record.content, request.body?.content);
    const saved = savedDraft({ id, version: record.version + 1, programCode: record.programCode, content });
    const next = { ...saved, slaAttempts: record.activeAttempt ? record.slaAttempts : saved.slaAttempts, activeAttempt: record.activeAttempt ?? saved.activeAttempt };
    server.records.set(id, next);
    server.storeRev += 1;
    return reply(200, { data: next, meta: meta() });
  }

  function take(queue, request) {
    const next = queue.shift();
    return typeof next === 'function' ? next(request) : next;
  }

  // Record reads and record actions are routed by pattern; anything else unscripted hangs.
  function route(request) {
    const read = /^\/api\/evaluations\/([^/]+)$/.exec(request.path);
    if (request.method === 'GET' && read) {
      const record = server.records.get(decodeURIComponent(read[1]));
      return record ? reply(200, { data: record, meta: meta() }) : replyError(404, 'NOT_FOUND', 'Evaluation not found.');
    }
    const action = /^\/api\/evaluations\/([^/]+)\/actions\/([^/]+)$/.exec(request.path);
    if (request.method === 'POST' && action) {
      const [, id, name] = action;
      const queue = server.actionQueues[name];
      if (queue && queue.length > 0) return take(queue, request);
      if (name === 'update') return acceptUpdate(decodeURIComponent(id), request);
    }
    return hang();
  }

  const bootstrap = bootstrapWithDirectory(authMe, DIRECTORY);
  bootstrap.data.programs = programCodes.map((code) => programRecord(code));
  // A program's zone is its calendar's (display timezone rule, step 3): the bootstrap carries one calendar per program.
  bootstrap.data.programCalendars = programCodes.map((code) => ({ programCode: code, timezone: ORG_TIMEZONE }));
  bootstrap.data.careNavigators = [careNavigatorRecord()];
  bootstrap.data.snippets = bootstrapSnippets();
  bootstrap.data.settings = { ...bootstrap.data.settings, evaluation: { minEncounterDate: '2026-01-01' } };

  const fake = scriptSignedInFlow(createFakeApi({ unmatched: route }), { authMe, bootstrap: reply(200, bootstrap) });
  const emptyList = () => reply(200, { data: [], meta: { ...meta(), nextCursor: null } });
  fake.on('GET', '/api/evaluations', emptyList);
  fake.on('GET', '/api/notifications', emptyList);
  fake.on('GET', '/api/users', emptyList);
  fake.on('POST', MY_WORK_PATH, () => reply(200, { data: { items: [] }, meta: { ...meta(), nextChangeAtIso: null } }));
  fake.on(
    'POST',
    '/api/notifications/queries/summary',
    () => reply(200, { data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta: meta() }),
  );
  fake.on('POST', '/api/programs/queries/draftConfig', (request) => {
    const config = configs[request.body?.programCode];
    return config ? reply(200, { data: config, meta: meta() }) : replyError(404, 'NOT_FOUND', 'Program not found.');
  });
  fake.on('POST', '/api/evaluations', (request) => (server.createQueue.length > 0 ? take(server.createQueue, request) : acceptCreate(request)));
  fake.on(
    'POST',
    '/api/evaluations/queries/submitPreview',
    previewResponder ??
      ((request) =>
        reply(200, {
          data: {
            evaluationId: request.body?.evaluationId ?? null,
            canSubmit: true,
            fields: {},
            duplicateMatches: [],
            breachRequirement: null,
            rework: null,
            configRevision: configs[request.body?.programCode ?? 'HAVEN']?.configRevision ?? DRAFT_CONFIG_REVISION,
          },
          meta: meta(),
        })),
  );
  scriptLiveRoutes(fake);

  const live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  current = { live };
  const view = await renderApp({ fake, hash });
  await settle(40);

  let source = null;
  if (stream) {
    source = live.sources.live().find((s) => eventSourceTarget(s).path === '/api/events') ?? null;
    if (source) {
      await act(async () => {
        source.open();
        source.emit('heartbeat', heartbeatEvent(new Date().toISOString()));
      });
      await settle(20);
    }
  }

  // Testing Library's async wrapper waits on setTimeout(0) after every user-event call and advances it
  // only through a `jest` global; under Vitest fake timers it is given vi's clock (resetAppGlobals removes it).
  vi.stubGlobal('jest', { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) });
  return {
    view,
    fake,
    server,
    authMe,
    user: userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) }),
    /** Every evaluation write sent so far (creates and record actions), in order. */
    writes: () => fake.requests.filter(isWrite),
    /** Every create sent so far. */
    creates: () => fake.requestsTo('POST', '/api/evaluations'),
    /** Every `name` action sent for `id` so far. */
    actions: (id, name) => fake.requestsTo('POST', `/api/evaluations/${id}/actions/${name}`),
    /** Every draft configuration query sent so far. */
    draftConfigRequests: () => fake.requestsTo('POST', '/api/programs/queries/draftConfig'),
    /** The server's default create, for releasing a deferred create responder. */
    acceptCreate,
    /** Store `record` as the server's current version and send its `updated` change ref. */
    async replaceRecord(record) {
      if (!source) throw new Error('The live stream is not open');
      server.records.set(record.id, record);
      server.storeRev += 1;
      const { payload, id } = changeEvent(server.storeRev, [{ collection: 'evaluations', id: record.id, version: record.version, op: 'updated' }]);
      await act(async () => {
        source.emit('change', payload, { id });
      });
      await settle(40);
    },
    /** Remove the record from the server (its read answers 404) and send an `updated` change ref with a higher version. */
    async removeRecord(id) {
      if (!source) throw new Error('The live stream is not open');
      const version = (server.records.get(id)?.version ?? 0) + 1;
      server.records.delete(id);
      server.storeRev += 1;
      const { payload, id: eventId } = changeEvent(server.storeRev, [{ collection: 'evaluations', id, version, op: 'updated' }]);
      await act(async () => {
        source.emit('change', payload, { id: eventId });
      });
      await settle(40);
    },
    /** An in-app move to `hash` (pushState plus hashchange, as a link click does). */
    async navigateTo(target) {
      const oldURL = window.location.href;
      await act(async () => {
        window.history.pushState(null, '', `${window.location.pathname}${window.location.search}${target}`);
        window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL: window.location.href }));
      });
      await settle(40);
    },
  };
}

/** Undo openScoringForm: the rendered App (so a test may open a second one), live globals, App globals and fake timers. */
export function closeScoringForm() {
  cleanup();
  current?.live.restore();
  current = null;
  resetAppGlobals();
  vi.useRealTimers();
}

// ---------------------------------------------------------------------------
// Reading the form

/** The h2 in main whose text is `name` (whitespace ignored), or null. */
export function sectionHeading(name) {
  return [...(mainRegion()?.querySelectorAll('h2') ?? [])].find((h) => squash(h.textContent) === squash(name)) ?? null;
}

/** The scoring form root: the `data-shortcut-region` element in main that holds the Call details heading. */
export function scoringFormRoot() {
  const heading = sectionHeading(COPY.callDetails);
  return heading?.closest('[data-shortcut-region]') ?? null;
}

/** The Call details section: the section (or, failing that, the parent) of its heading. */
export function callDetails() {
  const heading = sectionHeading(COPY.callDetails);
  return heading?.closest('section') ?? heading?.parentElement ?? null;
}

/** The control labelled `label` inside `root` (default Call details), or null. */
export function fieldControl(label, root = callDetails()) {
  return root ? within(root).queryByLabelText(label, { exact: true }) : null;
}

/** The score panel: the `aside` labelled "Score summary", or null. */
export function scorePanel() {
  const byRole = screen.queryAllByRole('complementary', { name: COPY.scoreSummary });
  if (byRole.length > 0) return byRole[0];
  return (
    [...document.querySelectorAll('aside')].find((el) => {
      const named = el.getAttribute('aria-label') ?? (el.getAttribute('aria-labelledby') ?? '').split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' ');
      return squash(named) === squash(COPY.scoreSummary);
    }) ?? null
  );
}

/** The narrow layout's sticky bottom bar, or null. */
export function scoreBar() {
  return document.querySelector('[data-slot="score-bar"]');
}

/** The rating radiogroup of rubric `code`, or null. */
export function ratingGroup(code) {
  return screen.queryAllByRole('radiogroup', { name: new RegExp(`^Rating for ${code}\\b`) })[0] ?? null;
}

/** The checked rating radios of every rubric. */
export function checkedRatings() {
  return screen
    .queryAllByRole('radiogroup', { name: /^Rating for / })
    .flatMap((group) => within(group).queryAllByRole('radio').filter((radio) => radio.checked || radio.getAttribute('aria-checked') === 'true'));
}

/** The checkbox of flag `code`, or null. */
export function flagCheckbox(code) {
  return screen.queryAllByRole('checkbox', { name: new RegExp(code) })[0] ?? null;
}

/** The unsaved-changes guard's dialog, or null. */
export function guardDialog() {
  return [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find((d) => (d.textContent ?? '').includes(COPY.guardTitle)) ?? null;
}

/** The top bar (the page's banner landmark). */
export function topBar() {
  return document.querySelector('header');
}

/** The breadcrumb trail's text with whitespace removed ("" when there is none). */
export function breadcrumbText() {
  return squash(topBar()?.querySelector('nav[aria-label="Breadcrumb"]')?.textContent ?? '');
}

// ---------------------------------------------------------------------------
// Acting on the form

/** Rate rubric `code` with 5..1 or 'N/A' by clicking its segment. */
export async function rate(user, code, rating) {
  const group = ratingGroup(code);
  if (!group) throw new Error(`No rating group for ${code}`);
  const name = rating === 'N/A' ? /^N\/A/ : new RegExp(`^${rating}(\\b|:)`);
  await user.click(within(group).getByRole('radio', { name }));
  await settle(10);
}

/** Enter the encounter date and time (a datetime-local value) and leave the field. */
export async function setEncounter(value = ENCOUNTER_LOCAL) {
  const input = fieldControl('Encounter date and time');
  if (!input) throw new Error('No Encounter date and time field');
  await act(async () => {
    fireEvent.change(input, { target: { value } });
    fireEvent.blur(input);
  });
  await settle(20);
}

/** Replace the text of the control labelled `label` inside `root`. */
export async function typeInto(user, label, text, root = callDetails()) {
  const control = fieldControl(label, root);
  if (!control) throw new Error(`No field labelled ${label}`);
  await user.clear(control);
  if (text) await user.type(control, text);
  await settle(10);
}

/** Open a Select or Combobox control and choose the option named `optionName`. */
export async function chooseOption(user, control, optionName) {
  await user.click(control);
  await settle(10);
  await user.click(within(document.body).getByRole('option', { name: optionName }));
  await settle(20);
}
