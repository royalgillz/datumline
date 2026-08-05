// App-level tests for configuration drift on the scoring form (build slice 4,
// sub-slice 4b, area B7): src/scoring/DriftNotice.jsx inside
// src/scoring/ScoringForm.jsx (decisions-4 G78). Covered here: the pinned
// `configRevision`, the two detection paths (a `change` ref for the program,
// its rubrics or its flags; a record read whose `configDrift.configRevision`
// differs from the pinned revision), the blocking notice and its lines
// (Added, Removed with the will-be-removed statement, Weights changed,
// Thresholds changed, Flag severity changed, the closing sentence), the
// read-only "No longer in this rubric" rows with their typed text in a
// `PreservedText` block, the acknowledgement (disabled buttons with the hint,
// the drift-apply save sent even with an empty patch), the score preview
// switching before acknowledgement, the same notice at the pre-submission
// review step, the pinned revision on submit, and `409 CONFIG_CHANGED` on
// submit.
//
// Staged under tests/_pending/unit/scoring/; the 4b pre-flight moves it to
// tests/unit/scoring/, so the imports below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/scoring-form/scoring-form-design.md (Configuration
// Drift; Pre-Submission Review: the Configuration changed section, Submit and
// the `409 CONFIG_CHANGED` row; Score Panel), the evaluation-workflow design
// (Configuration drift: `configDrift` with `changedWeights` `[{ code, from,
// to }]` and `changedBands` `[{ key, from, to }]`; submitPreview's response)
// and the master-data design (draft configuration and `configRevision`;
// change refs for programs, rubrics and flags).
//
// Shapes the tests rely on:
//   - the notice is the deepest element in main whose text begins with "The
//     Haven scoring configuration changed." (the program's name; its code
//     HAVEN, as in the design's example, is accepted too) and holds "The
//     score preview now uses the new configuration.";
//   - the acknowledgement is the checkbox (or button) named "I have reviewed
//     these changes";
//   - Save draft and Review and submit are the buttons of the score panel
//     (the aside labelled "Score summary"); a button counts as disabled when
//     it has `disabled` or `aria-disabled="true"`;
//   - the review step's submit button is named "Submit for QA Lead review";
//   - change refs arrive on the live stream as DATA `change` events with
//     refs `{ collection: 'programs' | 'rubrics' | 'flags', id, version, op }`
//     (the bootstrap program's id is its code; rubric and flag ids are the
//     draft configuration's `rubricId` and `flagId`).
//
// The server-reported `configDrift` carries no flag severity changes (EVAL's
// shape lists added and removed codes, `changedWeights` and `changedBands`),
// so "Flag severity changed" is tested on a form not yet created, where the
// form compares the pinned and fetched configurations.
//
// The App is the black box (tests/unit/helpers/scoring-fixtures.js
// openScoringForm), fake timers at START_ISO (Thursday 2026-10-08 12:00 EDT).
// The EventSource double of tests/helpers/ui/fake-event-source.js is captured
// through vi.mock so the tests can send master-data change refs on the open
// stream.
//
// Vitest project 'ui' (jsdom). Test data only: every name, MRN and ID is
// fictional.

import { act, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { computeWeightedScore } from '../../../src/domain/scoring.js';
import { formatScore } from '../../../src/ui/format.js';
import { deferred, replyError, reply, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { DRAFT_CONFIG_REVISION, result, selectedFlag, validContent } from '../../helpers/server/eval-domain-fixtures.js';
import { changeEvent, eventSourceTarget } from '../../helpers/ui/fake-event-source.js';
import { mainRegion, TEXT } from '../../helpers/ui/evaluation-projections.js';
import {
  closeScoringForm,
  draftConfig,
  EVAL_ID,
  flagCheckbox,
  NEW_FORM_HASH,
  neverSubmittedDraft,
  openScoringForm,
  programRecord,
  rate,
  ratingGroup,
  scorePanel,
  settle,
} from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

// Capture the tab's EventSource double that openScoringForm installs, so a
// test can emit change refs for master data on the open stream.
const liveSources = vi.hoisted(() => ({ current: null }));
vi.mock('../../helpers/ui/fake-event-source.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    createFakeEventSources: () => {
      liveSources.current = actual.createFakeEventSources();
      return liveSources.current;
    },
  };
});

afterEach(() => {
  vi.restoreAllMocks();
  closeScoringForm();
  liveSources.current = null;
});

const REV_B = 'cfg-9d41a7c2e05b3f86';
const NOTICE_START = /^The (Haven|HAVEN) scoring configuration changed\./;
const NOTICE_END = 'The score preview now uses the new configuration.';
const ACK_NAME = /I have reviewed these changes/;
const DRIFT_HINT = 'Review the configuration changes above to continue.';
const TAG_REMOVED = 'No longer in this rubric';
const RF07_COMMENT = 'Caller was placed on hold for two minutes without notice.';
const STEP_REVIEW = /[?&]step=review\b/;

// ---------------------------------------------------------------------------
// Configurations and drift

/** An empty `configDrift` for revision `configRevision`, with `fields` set. */
function drift(fields = {}, configRevision = REV_B) {
  return {
    configRevision,
    removedRubricCodes: [],
    addedRubricCodes: [],
    removedFlagCodes: [],
    addedFlagCodes: [],
    changedWeights: [],
    changedBands: [],
    ...fields,
  };
}

/** HAVEN's draft configuration at revision REV_B after `edit(config)`. */
function havenB(edit = () => {}) {
  const config = draftConfig('HAVEN');
  edit(config);
  config.configRevision = REV_B;
  return config;
}

function setWeights(config, weights) {
  config.rubrics = config.rubrics.map((r) => (r.code in weights ? { ...r, weight: weights[r.code] } : r));
}

const RUBRIC_L4 = Object.freeze({
  rubricId: 'RUB-01JA4M3Z8K0000000000000204',
  code: 'L4',
  name: 'Hold etiquette',
  description: 'Asks before placing the caller on hold and thanks them afterwards.',
  category: 'Communication',
  weight: 10,
  ratingGuidance: {
    1: 'Hold etiquette: not done.',
    2: 'Hold etiquette: attempted with major gaps.',
    3: 'Hold etiquette: done with minor gaps.',
    4: 'Hold etiquette: done well.',
    5: 'Hold etiquette: done well and confirmed with the caller.',
  },
  naCriteria: 'The caller was never placed on hold.',
  revision: 1,
});

const FLAG_RF09 = Object.freeze({
  flagId: 'FLG-01JA4M3Z8K0000000000000309',
  code: 'RF-09',
  kind: 'red_flag',
  name: 'Callback number not confirmed',
  description: 'The navigator did not confirm a callback number.',
  severity: 'medium',
  relatedRubricCode: null,
  revision: 1,
});

/** submitPreview's answer for the current server record and configuration. */
function previewFor(state) {
  return (request) => {
    // `state.hold`, when set, answers the next preview instead (a deferred).
    if (state.hold) {
      const held = state.hold;
      state.hold = null;
      return held;
    }
    const id = request.body?.evaluationId ?? null;
    const record = id ? state.app?.server.records.get(id) : null;
    return reply(200, {
      data: {
        evaluationId: id,
        version: record?.version ?? null,
        header: {
          programCode: 'HAVEN',
          careNavigatorId: record?.content?.careNavigatorId ?? null,
          careNavigatorNameSnapshot: record?.content?.careNavigatorNameSnapshot ?? null,
          mrnMasked: record?.content?.mrnMasked ?? null,
          encounterTypeNameSnapshot: record?.content?.encounterTypeNameSnapshot ?? null,
          encounterLocal: record?.content?.encounterLocal ?? null,
          timezone: record?.content?.timezone ?? 'America/New_York',
          sourceReference: record?.content?.sourceReference ?? null,
        },
        completion: { rated: 3, total: 3 },
        score: 94,
        scoreClassification: 'meets_standard',
        effectiveSeverity: 'meets_standard',
        flags: [],
        fields: {},
        duplicateMatches: [],
        breachRequirement: null,
        attempt: null,
        configRevision: state.configs.HAVEN.configRevision,
        rework: null,
        canSubmit: true,
      },
      meta: { storeEpoch: STORE_EPOCH, storeRev: state.app?.server.storeRev ?? 42 },
    });
  };
}

/**
 * Open the scoring form with a mutable configuration map: a test replaces
 * `state.configs.HAVEN` and the next draft configuration query answers it.
 */
async function open({ hash = NEW_FORM_HASH, records = [], config = draftConfig('HAVEN'), actionResponders } = {}) {
  const state = { app: null, configs: { HAVEN: config } };
  state.app = await openScoringForm({ hash, records, draftConfigs: state.configs, actionResponders, previewResponder: previewFor(state) });
  scriptMasterReads(state);
  return state;
}

/** Answer the record reads a master-data change ref may trigger. */
function scriptMasterReads(state) {
  const meta = () => ({ storeEpoch: STORE_EPOCH, storeRev: state.app.server.storeRev });
  const envelope = { version: 99, createdAtIso: '2026-09-01T17:00:00.000Z', updatedAtIso: '2026-10-08T15:59:00.000Z', deleted: null };
  const program = () => ({ ...programRecord('HAVEN'), ...envelope });
  const rubrics = () => state.configs.HAVEN.rubrics.map((r) => ({ ...r, id: r.rubricId, programCode: 'HAVEN', status: 'active', ...envelope }));
  const flags = () => state.configs.HAVEN.offeredFlags.map((f) => ({ ...f, id: f.flagId, programCodes: ['HAVEN'], status: 'active', ...envelope }));
  const list = (rows) => () => reply(200, { data: rows(), meta: { ...meta(), nextCursor: null } });
  const fake = state.app.fake;
  fake.on('GET', '/api/programs', list(() => [program()]));
  fake.on('GET', '/api/programs/HAVEN', () => reply(200, { data: program(), meta: meta() }));
  fake.on('GET', '/api/rubrics', list(rubrics));
  fake.on('GET', '/api/flags', list(flags));
  for (const r of draftConfig('HAVEN').rubrics) fake.on('GET', `/api/rubrics/${r.rubricId}`, () => reply(200, { data: rubrics().find((x) => x.id === r.rubricId) ?? null, meta: meta() }));
  for (const f of draftConfig('HAVEN').offeredFlags) fake.on('GET', `/api/flags/${f.flagId}`, () => reply(200, { data: flags().find((x) => x.id === f.flagId) ?? null, meta: meta() }));
}

/** Send one master-data change ref on the open live stream. */
async function emitChange(state, collection, id) {
  const source = liveSources.current?.live().find((s) => eventSourceTarget(s).path === '/api/events');
  if (!source) throw new Error('The live stream is not open');
  state.app.server.storeRev += 1;
  const { payload, id: eventId } = changeEvent(state.app.server.storeRev, [{ collection, id, version: 99, op: 'updated' }]);
  await act(async () => {
    source.emit('change', payload, { id: eventId });
  });
  await settle(40);
}

/** Replace the configuration and send a change ref for the program. */
async function driftByChangeRef(state, config) {
  state.configs.HAVEN = config;
  await emitChange(state, 'programs', 'HAVEN');
}

/** Replace the configuration and send the record again with `configDrift` (DRIFT-004 path). */
async function driftByRecordRead(state, config, configDrift, id = EVAL_ID) {
  state.configs.HAVEN = config;
  const record = state.app.server.records.get(id);
  await state.app.replaceRecord({ ...record, version: record.version + 1, configDrift });
}

// ---------------------------------------------------------------------------
// DOM readers

function norm(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

/** The drift notice: the deepest element in `root` holding its opening and closing sentences. */
function driftNotice(root = mainRegion()) {
  const matches = [...(root?.querySelectorAll('*') ?? [])].filter((el) => {
    const text = norm(el.textContent);
    return NOTICE_START.test(text) && text.includes(NOTICE_END);
  });
  return matches.at(-1) ?? null;
}

/** The notice's message text, without its controls. */
function noticeMessage(notice = driftNotice()) {
  const copy = notice.cloneNode(true);
  for (const control of copy.querySelectorAll('button, input, label, [role="checkbox"], [role="button"]')) control.remove();
  return norm(copy.textContent);
}

/** The text of the notice line that starts with `label` (up to the next sentence end). */
function noticeLine(label, message = noticeMessage()) {
  const at = message.indexOf(label);
  if (at < 0) return null;
  const rest = message.slice(at);
  const end = rest.search(/\.(\s|$)/);
  return end < 0 ? rest : rest.slice(0, end + 1);
}

function ackControl(root = mainRegion()) {
  return within(root).queryAllByRole('checkbox', { name: ACK_NAME })[0] ?? within(root).queryAllByRole('button', { name: ACK_NAME })[0] ?? null;
}

async function acknowledge(state) {
  const control = ackControl();
  if (!control) throw new Error('No "I have reviewed these changes" control');
  await state.app.user.click(control);
  await settle(40);
}

function isDisabled(el) {
  return Boolean(el?.disabled) || el?.getAttribute('aria-disabled') === 'true';
}

function panelButton(name) {
  return within(scorePanel()).getByRole('button', { name });
}

function submitButton() {
  return within(mainRegion()).getByRole('button', { name: /Submit for QA Lead review/ });
}

/**
 * The row tagged "No longer in this rubric" that names `code`, or null: the
 * smallest such element, since a flag row names its linked rubric code too,
 * so a whole flags section can also name a rubric code.
 */
function removedRow(code, otherName) {
  const rows = [];
  for (const tag of screen.queryAllByText(TAG_REMOVED, { exact: false })) {
    let el = tag;
    while (el && el !== document.body && !norm(el.textContent).includes(code)) el = el.parentElement;
    if (el && el !== document.body && !norm(el.textContent).includes(otherName)) rows.push(el);
  }
  return rows.sort((a, b) => a.querySelectorAll('*').length - b.querySelectorAll('*').length)[0] ?? null;
}

/** The PreservedText block (Copy text and Dismiss) holding `text`, or null. */
function preservedBlock(text) {
  for (const button of screen.queryAllByRole('button', { name: 'Copy text' })) {
    let el = button.parentElement;
    for (let depth = 0; el && depth < 4; depth += 1, el = el.parentElement) {
      if ((el.textContent ?? '').includes(text)) return el;
    }
  }
  return null;
}

function scoreText(config, results) {
  return formatScore(computeWeightedScore(config.rubrics, results).score);
}

function requestsFrom(state, index) {
  return state.app.fake.requests.slice(index);
}

// ---------------------------------------------------------------------------

describe('pinning and detecting a drift', () => {
  // @spec UI-SCORE-DRIFT-003, MDATA-CFG-013
  it.each([
    ['programs', 'HAVEN'],
    ['rubrics', draftConfig('HAVEN').rubrics[1].rubricId],
    ['flags', draftConfig('HAVEN').offeredFlags[1].flagId],
  ])('fetches the draft configuration again when a change ref for %s arrives on a new form', async (collection, id) => {
    const state = await open();
    const before = state.app.draftConfigRequests().length;
    expect(before).toBeGreaterThan(0);

    await emitChange(state, collection, id);

    const refetches = state.app.draftConfigRequests().slice(before);
    expect(refetches.length).toBeGreaterThan(0);
    expect(refetches.every((r) => r.body?.programCode === 'HAVEN')).toBe(true);
  });

  // @spec UI-SCORE-DRIFT-003, MDATA-CFG-013
  it('refetches the cached program and recomputes the draft configuration on an own draft', async () => {
    const state = await open({ hash: `#/evaluations/${EVAL_ID}`, records: [neverSubmittedDraft()] });
    const index = state.app.fake.requests.length;
    const before = state.app.draftConfigRequests().length;

    await emitChange(state, 'programs', 'HAVEN');

    const later = requestsFrom(state, index);
    expect(later.some((r) => r.method === 'GET' && (r.path === '/api/programs' || r.path === '/api/programs/HAVEN'))).toBe(true);
    expect(state.app.draftConfigRequests().length).toBeGreaterThan(before);
  });

  // @spec UI-SCORE-DRIFT-001
  it('keeps the loaded revision pinned: a refetch with the same configRevision shows no notice', async () => {
    const state = await open();
    await emitChange(state, 'programs', 'HAVEN');

    expect(driftNotice()).toBeNull();
    expect(isDisabled(panelButton('Save draft'))).toBe(false);
  });

  // @spec UI-SCORE-DRIFT-004
  it('fetches the draft configuration when a record read reports a configDrift revision other than the pinned one', async () => {
    const state = await open({ hash: `#/evaluations/${EVAL_ID}`, records: [neverSubmittedDraft()] });
    const before = state.app.draftConfigRequests().length;
    expect(driftNotice()).toBeNull();

    await driftByRecordRead(state, havenB((c) => setWeights(c, { L1: 10, L2: 60 })), drift({ changedWeights: [{ code: 'L1', from: 40, to: 10 }, { code: 'L2', from: 30, to: 60 }] }));

    expect(state.app.draftConfigRequests().length).toBeGreaterThan(before);
    expect(driftNotice()).not.toBeNull();
  });

  // @spec UI-SCORE-DRIFT-004
  it('does not fetch the draft configuration when a record read reports no configDrift', async () => {
    const state = await open({ hash: `#/evaluations/${EVAL_ID}`, records: [neverSubmittedDraft()] });
    const before = state.app.draftConfigRequests().length;

    const record = state.app.server.records.get(EVAL_ID);
    await state.app.replaceRecord({ ...record, version: record.version + 1, configDrift: null });

    expect(state.app.draftConfigRequests().length).toBe(before);
    expect(driftNotice()).toBeNull();
  });

  // @spec UI-SCORE-DRIFT-020
  it('treats a change ref for a rubric or flag it does not know as a trigger, and a programs ref only for its own program', async () => {
    const state = await open();
    const count = () => state.app.draftConfigRequests().length;

    let before = count();
    await emitChange(state, 'rubrics', 'RUB-01JA4M3Z8K0000000000000299');
    expect(count(), 'a rubric newly added to the program').toBeGreaterThan(before);

    before = count();
    await emitChange(state, 'flags', 'FLG-01JA4M3Z8K0000000000000399');
    expect(count(), 'a flag newly added to the program').toBeGreaterThan(before);

    before = count();
    await emitChange(state, 'programs', 'NORTH');
    expect(count(), 'another program').toBe(before);
  });

  // @spec UI-SCORE-DRIFT-020
  it('fetches once per drift revision a record read reports, even while the answer still lags behind it', async () => {
    const state = await open({ hash: `#/evaluations/${EVAL_ID}`, records: [neverSubmittedDraft()] });
    const before = state.app.draftConfigRequests().length;

    // The server still answers the pinned revision, behind the revision the record reports.
    await driftByRecordRead(state, draftConfig('HAVEN'), drift({ changedWeights: [{ code: 'L2', from: 30, to: 60 }] }));
    expect(state.app.draftConfigRequests().length).toBe(before + 1);

    const record = state.app.server.records.get(EVAL_ID);
    await state.app.replaceRecord({ ...record, version: record.version + 1 });
    expect(state.app.draftConfigRequests().length, 'no second fetch for the same revision').toBe(before + 1);
  });

  // @spec EVAL-DRIFT-002
  it('shows the drift of a draft read with configDrift before anything is saved', async () => {
    const config = havenB((c) => setWeights(c, { L1: 10, L2: 60 }));
    const record = neverSubmittedDraft({ configDrift: drift({ changedWeights: [{ code: 'L2', from: 30, to: 60 }] }) });
    const state = await open({ hash: `#/evaluations/${EVAL_ID}`, records: [record], config });

    expect(driftNotice()).not.toBeNull();
    expect(state.app.writes()).toEqual([]);
  });
});

describe('the drift notice', () => {
  // @spec UI-SCORE-DRIFT-005, MDATA-CFG-014
  it('shows a notice above the rubric list beginning "The {program} scoring configuration changed." when the fetched revision differs', async () => {
    const state = await open();
    expect(driftNotice()).toBeNull();

    await driftByChangeRef(state, havenB((c) => setWeights(c, { L1: 10, L2: 60 })));

    const notice = driftNotice();
    expect(notice).not.toBeNull();
    expect(noticeMessage(notice)).toMatch(NOTICE_START);
    const firstRubric = ratingGroup('L1');
    expect(firstRubric).not.toBeNull();
    expect(notice.compareDocumentPosition(firstRubric) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // @spec UI-SCORE-DRIFT-006, EVAL-DRIFT-005
  it('lists added rubrics and flags after "Added:" and shows the added rubric unrated', async () => {
    const state = await open({ hash: `#/evaluations/${EVAL_ID}`, records: [neverSubmittedDraft()] });
    const config = havenB((c) => {
      setWeights(c, { L1: 30, L2: 30, L3: 30 });
      c.rubrics = [...c.rubrics, { ...RUBRIC_L4 }];
      c.offeredFlags = [...c.offeredFlags, { ...FLAG_RF09 }];
    });

    await driftByRecordRead(state, config, drift({ addedRubricCodes: ['L4'], addedFlagCodes: ['RF-09'], changedWeights: [{ code: 'L1', from: 40, to: 30 }] }));

    const added = noticeLine('Added:');
    expect(added).not.toBeNull();
    expect(added).toContain('L4');
    expect(added).toContain('RF-09');

    const l4 = ratingGroup('L4');
    expect(l4).not.toBeNull();
    expect(within(l4).queryAllByRole('radio').filter((r) => r.checked || r.getAttribute('aria-checked') === 'true')).toEqual([]);
    expect(flagCheckbox('RF-09')).not.toBeNull();
    // The design system's Checkbox is a button with role checkbox: its state is aria-checked.
    expect(flagCheckbox('RF-09').checked === true || flagCheckbox('RF-09').getAttribute('aria-checked') === 'true').toBe(false);
  });

  // @spec UI-SCORE-DRIFT-007, UI-SCORE-DRIFT-010, UI-SCORE-DRIFT-011
  it('lists removed items after "Removed:", says their input will be removed on save, keeps them read-only and preserves their text', async () => {
    const content = validContent({
      results: { L1: result(5), L2: result(2, { comment: TEXT.l2Comment, evidenceTimestamp: '03:10' }), L3: result(4) },
      flags: { 'RF-07': selectedFlag('RF-07', { comment: RF07_COMMENT }) },
    });
    const state = await open({ hash: `#/evaluations/${EVAL_ID}`, records: [neverSubmittedDraft({ content })] });
    const config = havenB((c) => {
      c.rubrics = c.rubrics.filter((r) => r.code !== 'L2').map((r) => ({ ...r, weight: 50 }));
      c.offeredFlags = c.offeredFlags.filter((f) => f.code !== 'RF-07');
    });

    await driftByRecordRead(
      state,
      config,
      drift({ removedRubricCodes: ['L2'], removedFlagCodes: ['RF-07'], changedWeights: [{ code: 'L1', from: 40, to: 50 }, { code: 'L3', from: 30, to: 50 }] }),
    );

    // UI-SCORE-DRIFT-007: both listed after "Removed:", each with the will-be-removed statement.
    const message = noticeMessage();
    const removedAt = message.indexOf('Removed:');
    expect(removedAt).toBeGreaterThanOrEqual(0);
    expect(message.slice(removedAt)).toContain('L2');
    expect(message.slice(removedAt)).toContain('RF-07');
    const statements = message.split(/(?<=\.)\s/).filter((s) => /will be removed when you save/.test(s));
    const l2Statement = statements.find((s) => s.includes('L2'));
    const rf07Statement = statements.find((s) => s.includes('RF-07'));
    expect(l2Statement).toBeDefined();
    expect(l2Statement).toMatch(/rating/);
    expect(l2Statement).toMatch(/comment/);
    expect(rf07Statement).toBeDefined();
    expect(rf07Statement).toMatch(/selection/);

    // UI-SCORE-DRIFT-010: still visible, tagged, and read-only.
    const l2Row = removedRow('L2', 'Greeting and verification');
    const rf07Row = removedRow('RF-07', 'Missed follow-up booking');
    expect(l2Row).not.toBeNull();
    expect(rf07Row).not.toBeNull();
    for (const row of [l2Row, rf07Row]) {
      const editable = [...row.querySelectorAll('input, textarea, select, [role="radio"], [role="checkbox"], [contenteditable="true"]')].filter(
        (el) => !isDisabled(el) && !el.readOnly && el.getAttribute('aria-readonly') !== 'true',
      );
      expect(editable).toEqual([]);
    }

    // UI-SCORE-DRIFT-011: the typed text sits in a PreservedText block until dismissed.
    const l2Block = preservedBlock(TEXT.l2Comment);
    expect(preservedBlock(RF07_COMMENT)).not.toBeNull();
    expect(l2Block).not.toBeNull();
    await state.app.user.click(within(l2Block).getByRole('button', { name: 'Dismiss' }));
    await settle(20);
    expect(preservedBlock(TEXT.l2Comment)).toBeNull();
    expect(preservedBlock(RF07_COMMENT)).not.toBeNull();

    // Until the user dismisses it: acknowledging and the drift-apply update (which drops RF-07 from the record)
    // keep the undismissed block and the read-only rows.
    const updatesBefore = state.app.actions(EVAL_ID, 'update').length;
    await acknowledge(state);
    await settle(40);
    expect(state.app.actions(EVAL_ID, 'update').length, 'the drift-apply update').toBe(updatesBefore + 1);
    expect(driftNotice()).toBeNull();
    expect(preservedBlock(RF07_COMMENT), 'the RF-07 text after the drift-apply update').not.toBeNull();
    expect(preservedBlock(TEXT.l2Comment), 'the dismissed L2 block stays dismissed').toBeNull();
    expect(removedRow('L2', 'Greeting and verification')).not.toBeNull();
    expect(removedRow('RF-07', 'Missed follow-up booking')).not.toBeNull();
  });

  // @spec UI-SCORE-DRIFT-007, UI-SCORE-DRIFT-010
  it('makes no will-be-removed statement for a removed rubric or flag that holds no input, and still keeps each as a read-only row', async () => {
    const state = await open({ hash: `#/evaluations/${EVAL_ID}`, records: [neverSubmittedDraft()] });
    const config = havenB((c) => {
      c.rubrics = c.rubrics.filter((r) => r.code !== 'L3');
      c.offeredFlags = c.offeredFlags.filter((f) => f.code !== 'RF-07');
    });

    await driftByRecordRead(state, config, drift({ removedRubricCodes: ['L3'], removedFlagCodes: ['RF-07'] }));

    const message = noticeMessage();
    expect(noticeLine('Removed:', message)).toContain('L3');
    expect(noticeLine('Removed:', message)).toContain('RF-07');
    expect(message).not.toMatch(/will be removed when you save/);

    // UI-SCORE-DRIFT-010: an unrated removed rubric and an unselected removed flag stay visible, tagged and read-only.
    const l3Row = removedRow('L3', 'Greeting and verification');
    const rf07Row = removedRow('RF-07', 'Greeting and verification');
    expect(l3Row, 'the removed L3 row').not.toBeNull();
    expect(rf07Row, 'the removed RF-07 row').not.toBeNull();
    for (const row of [l3Row, rf07Row]) {
      const editable = [...row.querySelectorAll('input, textarea, select, [role="radio"], [role="checkbox"], [contenteditable="true"]')].filter(
        (el) => !isDisabled(el) && !el.readOnly && el.getAttribute('aria-readonly') !== 'true',
      );
      expect(editable).toEqual([]);
    }
    expect(ratingGroup('L3'), 'no rating group for the removed rubric').toBeNull();
  });

  // @spec UI-SCORE-DRIFT-008
  it('takes the weight changes of a created draft from the record\'s configDrift', async () => {
    // Opened after the change: the pinned and fetched configurations agree, so only configDrift can name L1 and L2.
    const config = havenB((c) => setWeights(c, { L1: 10, L2: 60 }));
    const record = neverSubmittedDraft({ configDrift: drift({ changedWeights: [{ code: 'L1', from: 40, to: 10 }, { code: 'L2', from: 30, to: 60 }] }) });
    await open({ hash: `#/evaluations/${EVAL_ID}`, records: [record], config });

    const line = noticeLine('Weights changed:');
    expect(line).not.toBeNull();
    expect(line).toContain('L1');
    expect(line).toContain('L2');
    expect(line).not.toContain('L3');
  });

  // @spec UI-SCORE-DRIFT-008
  it('compares the pinned and fetched configurations for the weight changes of a form not yet created', async () => {
    const state = await open();
    await driftByChangeRef(state, havenB((c) => setWeights(c, { L1: 10, L2: 60 })));

    const line = noticeLine('Weights changed:');
    expect(line).not.toBeNull();
    expect(line).toContain('L1');
    expect(line).toContain('L2');
    expect(line).not.toContain('L3');
  });

  // @spec UI-SCORE-DRIFT-009
  it('ends the notice with "The score preview now uses the new configuration."', async () => {
    const state = await open();
    await driftByChangeRef(state, havenB((c) => setWeights(c, { L1: 10, L2: 60 })));

    expect(noticeMessage().endsWith(NOTICE_END)).toBe(true);
  });

  // @spec UI-SCORE-DRIFT-018
  it('states "Thresholds changed" from the configDrift of a created draft', async () => {
    const config = havenB((c) => {
      c.classificationBands = c.classificationBands.map((b) => (b.key === 'medium' ? { ...b, minScore: 80 } : b));
    });
    const record = neverSubmittedDraft({ configDrift: drift({ changedBands: [{ key: 'medium', from: 75, to: 80 }] }) });
    await open({ hash: `#/evaluations/${EVAL_ID}`, records: [record], config });

    expect(noticeMessage()).toContain('Thresholds changed');
    expect(noticeMessage()).not.toContain('Flag severity changed');
  });

  // @spec UI-SCORE-DRIFT-018
  it('states "Thresholds changed" and "Flag severity changed: RF-07" from comparing the configurations of a form not yet created', async () => {
    const state = await open();
    await driftByChangeRef(
      state,
      havenB((c) => {
        c.classificationBands = c.classificationBands.map((b) => (b.key === 'medium' ? { ...b, minScore: 80 } : b));
        c.offeredFlags = c.offeredFlags.map((f) => (f.code === 'RF-07' ? { ...f, severity: 'high' } : f));
      }),
    );

    const message = noticeMessage();
    expect(message).toContain('Thresholds changed');
    const line = noticeLine('Flag severity changed:', message);
    expect(line).not.toBeNull();
    expect(line).toContain('RF-07');
    expect(line).not.toContain('RF-04');
    expect(line).not.toContain('CF-01');
  });
});

describe('acknowledging the drift', () => {
  // @spec UI-SCORE-DRIFT-021
  it('shows the notice and keeps Save draft and Review and submit disabled on a created draft whose fetched revision differs before its record reports configDrift', async () => {
    const state = await open({ hash: `#/evaluations/${EVAL_ID}`, records: [neverSubmittedDraft()] });
    await driftByChangeRef(state, havenB((c) => setWeights(c, { L1: 10, L2: 60 })));

    expect(state.app.server.records.get(EVAL_ID).configDrift ?? null, 'the record reports no configDrift yet').toBeNull();
    expect(driftNotice()).not.toBeNull();
    expect(isDisabled(panelButton('Save draft'))).toBe(true);
    expect(isDisabled(panelButton('Review and submit'))).toBe(true);

    await acknowledge(state);
    expect(isDisabled(panelButton('Save draft'))).toBe(false);
    expect(isDisabled(panelButton('Review and submit'))).toBe(false);
  });

  // @spec UI-SCORE-DRIFT-012, UI-SCORE-DRIFT-019
  it('disables Save draft and Review and submit with the hint beside them until the drift is acknowledged', async () => {
    const config = havenB((c) => setWeights(c, { L1: 10, L2: 60 }));
    const record = neverSubmittedDraft({ configDrift: drift({ changedWeights: [{ code: 'L1', from: 40, to: 10 }, { code: 'L2', from: 30, to: 60 }] }) });
    const state = await open({ hash: `#/evaluations/${EVAL_ID}`, records: [record], config });

    expect(isDisabled(panelButton('Save draft'))).toBe(true);
    expect(isDisabled(panelButton('Review and submit'))).toBe(true);
    expect(norm(scorePanel().textContent)).toContain(DRIFT_HINT);

    await acknowledge(state);

    expect(isDisabled(panelButton('Save draft'))).toBe(false);
    expect(isDisabled(panelButton('Review and submit'))).toBe(false);
    expect(norm(scorePanel().textContent)).not.toContain(DRIFT_HINT);
  });

  // @spec UI-SCORE-DRIFT-013, EVAL-DRIFT-008
  it('queues a drift-apply update with an empty patch on a created draft, so the notice does not come back', async () => {
    const config = havenB((c) => setWeights(c, { L1: 10, L2: 60 }));
    const record = neverSubmittedDraft({ configDrift: drift({ changedWeights: [{ code: 'L2', from: 30, to: 60 }] }) });
    const state = await open({ hash: `#/evaluations/${EVAL_ID}`, records: [record], config });
    // The server stores the record as the read returned it until an update arrives.
    expect(state.app.actions(EVAL_ID, 'update')).toEqual([]);

    await acknowledge(state);

    const updates = state.app.actions(EVAL_ID, 'update');
    expect(updates).toHaveLength(1);
    expect(updates[0].body.baseVersion).toBe(record.version);
    expect(updates[0].body.content ?? {}).toEqual({});
    expect(isDisabled(panelButton('Save draft'))).toBe(false);

    // The server's next read has no configDrift (the update stored the new basis).
    const saved = state.app.server.records.get(EVAL_ID);
    await state.app.replaceRecord({ ...saved, version: saved.version + 1 });
    expect(driftNotice()).toBeNull();
  });

  // @spec UI-SCORE-DRIFT-013
  it('pins the new revision and enables the buttons without sending anything on a form not yet created', async () => {
    const state = await open();
    await driftByChangeRef(state, havenB((c) => setWeights(c, { L1: 10, L2: 60 })));
    expect(isDisabled(panelButton('Save draft'))).toBe(true);

    await acknowledge(state);

    expect(isDisabled(panelButton('Save draft'))).toBe(false);
    expect(isDisabled(panelButton('Review and submit'))).toBe(false);
    expect(state.app.writes()).toEqual([]);

    // Pinned: another refetch at the same new revision shows no notice again.
    await emitChange(state, 'programs', 'HAVEN');
    expect(driftNotice()).toBeNull();
  });

  // @spec UI-SCORE-DRIFT-014
  it('switches the score preview to the new configuration as soon as it is fetched, before acknowledgement', async () => {
    const state = await open();
    await rate(state.app.user, 'L1', 5);
    await rate(state.app.user, 'L2', 2);
    const results = { L1: { rating: 5 }, L2: { rating: 2 } };
    const oldScore = scoreText(draftConfig('HAVEN'), results);
    expect(norm(scorePanel().textContent)).toContain(oldScore);

    const config = havenB((c) => setWeights(c, { L1: 10, L2: 60 }));
    await driftByChangeRef(state, config);

    const newScore = scoreText(config, results);
    expect(newScore).not.toBe(oldScore);
    expect(ackControl()).not.toBeNull();
    expect(norm(scorePanel().textContent)).toContain(newScore);
    expect(norm(scorePanel().textContent)).not.toContain(oldScore);
  });
});

describe('drift at review and on submit', () => {
  /** Click Review and submit and wait for the review step. */
  async function enterReview(state) {
    await state.app.user.click(panelButton('Review and submit'));
    await settle(60);
    expect(window.location.hash).toMatch(STEP_REVIEW);
  }

  // @spec MDATA-CFG-016, UI-SCORE-DRIFT-001
  it('submits a never-submitted draft with the configRevision of the draft configuration read it scored against', async () => {
    const record = neverSubmittedDraft({ content: validContent() });
    const state = await open({ hash: `#/evaluations/${EVAL_ID}`, records: [record] });

    await enterReview(state);
    expect(isDisabled(submitButton())).toBe(false);
    await state.app.user.click(submitButton());
    await settle(40);

    const submits = state.app.actions(EVAL_ID, 'submit');
    expect(submits).toHaveLength(1);
    expect(submits[0].body.configRevision).toBe(DRAFT_CONFIG_REVISION);
    expect(submits[0].body.baseVersion).toBe(record.version);
  });

  // @spec UI-SCORE-DRIFT-015, UI-SCORE-DRIFT-016, UI-SCORE-DRIFT-017, MDATA-CFG-016
  it('shows the drift at review, keeps Submit disabled until acknowledged, then saves, re-runs the preview and submits the new revision', async () => {
    const record = neverSubmittedDraft({ content: validContent() });
    const state = await open({ hash: `#/evaluations/${EVAL_ID}`, records: [record] });
    // The configuration changes with no change ref seen: only the preview reveals it.
    const config = havenB((c) => setWeights(c, { L1: 20, L2: 20, L3: 60 }));
    state.configs.HAVEN = config;
    state.app.server.records.set(EVAL_ID, { ...record, configDrift: drift({ changedWeights: [{ code: 'L1', from: 40, to: 20 }, { code: 'L2', from: 30, to: 20 }, { code: 'L3', from: 30, to: 60 }] }) });

    await enterReview(state);

    // UI-SCORE-DRIFT-015: the same notice in the step.
    expect(driftNotice()).not.toBeNull();
    expect(noticeLine('Weights changed:')).toContain('L3');
    // UI-SCORE-DRIFT-016: Submit stays disabled while unacknowledged.
    expect(isDisabled(submitButton())).toBe(true);

    const index = state.app.fake.requests.length;
    await acknowledge(state);
    await settle(40);

    // UI-SCORE-DRIFT-017: the drift-apply save, then the preview re-run after it.
    const later = requestsFrom(state, index);
    const updateAt = later.findIndex((r) => r.method === 'POST' && r.path === `/api/evaluations/${EVAL_ID}/actions/update`);
    const previewAt = later.findIndex((r, i) => i > updateAt && r.method === 'POST' && r.path === '/api/evaluations/queries/submitPreview');
    expect(updateAt).toBeGreaterThanOrEqual(0);
    expect(later[updateAt].body.content ?? {}).toEqual({});
    expect(previewAt).toBeGreaterThan(updateAt);
    expect(window.location.hash).toMatch(STEP_REVIEW);
    expect(isDisabled(submitButton())).toBe(false);

    await state.app.user.click(submitButton());
    await settle(40);

    const submits = state.app.actions(EVAL_ID, 'submit');
    expect(submits).toHaveLength(1);
    expect(submits[0].body.configRevision).toBe(REV_B);
    expect(submits[0].body.baseVersion).toBe(record.version + 1);
  });

  // @spec UI-SCORE-REVIEW-026, UI-SCORE-DRIFT-015, UI-SCORE-DRIFT-016, UI-SCORE-DRIFT-017
  it('disables Submit when the configuration drifts while the step is open, and enables it only after the re-run preview answers', async () => {
    const record = neverSubmittedDraft({ content: validContent() });
    const state = await open({ hash: `#/evaluations/${EVAL_ID}`, records: [record] });

    await enterReview(state);
    expect(driftNotice()).toBeNull();
    expect(isDisabled(submitButton()), 'a clean draft can be submitted').toBe(false);

    // The configuration drifts while the step is open: a new revision and its change ref.
    const config = havenB((c) => setWeights(c, { L1: 20, L2: 20, L3: 60 }));
    const changedWeights = [{ code: 'L1', from: 40, to: 20 }, { code: 'L2', from: 30, to: 20 }, { code: 'L3', from: 30, to: 60 }];
    state.app.server.records.set(EVAL_ID, { ...record, configDrift: drift({ changedWeights }) });
    await driftByChangeRef(state, config);

    expect(window.location.hash).toMatch(STEP_REVIEW);
    expect(driftNotice(), 'the drift notice shows in the open step').not.toBeNull();
    expect(isDisabled(submitButton()), 'Submit is disabled by the drift').toBe(true);

    const held = deferred();
    state.hold = held;
    const index = state.app.fake.requests.length;
    await acknowledge(state);
    await settle(40);

    const later = requestsFrom(state, index);
    const updateAt = later.findIndex((r) => r.method === 'POST' && r.path === `/api/evaluations/${EVAL_ID}/actions/update`);
    const previewAt = later.findIndex((r, i) => i > updateAt && r.method === 'POST' && r.path === '/api/evaluations/queries/submitPreview');
    expect(updateAt, 'the drift-apply update is sent').toBeGreaterThanOrEqual(0);
    expect(later[updateAt].body.content ?? {}).toEqual({});
    expect(previewAt, 'a new preview follows the update').toBeGreaterThan(updateAt);
    expect(isDisabled(submitButton()), 'Submit waits for the re-run preview').toBe(true);

    await act(async () => {
      held.release(previewFor(state)(later[previewAt]));
    });
    await settle(40);

    expect(window.location.hash).toMatch(STEP_REVIEW);
    expect(isDisabled(submitButton()), 'Submit is enabled once the preview answered').toBe(false);
  });

  // @spec MDATA-CFG-017
  it('on 409 CONFIG_CHANGED reloads the configuration and shows the drift and the recomputed score on the form for the QAS to confirm', async () => {
    const content = validContent();
    const record = neverSubmittedDraft({ content });
    const config = havenB((c) => setWeights(c, { L1: 20, L2: 20, L3: 60 }));
    const changedWeights = [{ code: 'L1', from: 40, to: 20 }, { code: 'L2', from: 30, to: 20 }, { code: 'L3', from: 30, to: 60 }];
    let state = null;
    const configChanged = () => {
      // The configuration changed between the preview and the submit.
      state.configs.HAVEN = config;
      state.app.server.records.set(EVAL_ID, { ...state.app.server.records.get(EVAL_ID), configDrift: drift({ changedWeights }) });
      return replyError(409, 'CONFIG_CHANGED', 'The program configuration changed after this form loaded. Review the changes, save the draft and submit again.', {
        configRevision: REV_B,
        drift: { removedRubricCodes: [], addedRubricCodes: [], removedFlagCodes: [], addedFlagCodes: [], changedWeights, changedBands: [] },
      });
    };
    state = await open({ hash: `#/evaluations/${EVAL_ID}`, records: [record], actionResponders: { submit: [configChanged] } });
    const oldScore = scoreText(draftConfig('HAVEN'), content.results);
    const newScore = scoreText(config, content.results);
    expect(newScore).not.toBe(oldScore);

    await state.app.user.click(panelButton('Review and submit'));
    await settle(60);
    const before = state.app.draftConfigRequests().length;
    await state.app.user.click(submitButton());
    await settle(60);

    // Back on the form with the configuration reloaded and the drift shown.
    expect(window.location.hash).not.toMatch(STEP_REVIEW);
    expect(state.app.draftConfigRequests().length).toBeGreaterThan(before);
    expect(driftNotice()).not.toBeNull();
    expect(noticeLine('Weights changed:')).toContain('L3');
    expect(norm(scorePanel().textContent)).toContain(newScore);
    // The QAS confirms before resubmitting: nothing is resubmitted on its own.
    expect(isDisabled(panelButton('Review and submit'))).toBe(true);
    expect(state.app.actions(EVAL_ID, 'submit')).toHaveLength(1);
  });
});
