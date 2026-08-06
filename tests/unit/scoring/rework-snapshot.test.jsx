// App-level tests for the configuration a rework is scored against (build
// slice 5, sub-slice 5b, area A7): src/scoring/ScoringForm.jsx on a
// `returned` evaluation takes its rubrics, bands and offered flags from
// `formConfigFromSnapshot(configSnapshot)` (src/domain/configSnapshot.js),
// never from the live draft configuration, and applies no drift handling.
// Covered here: one rubric row per snapshot rubric (a rubric added to the
// program later is not offered), the snapshot's offered flags (a flag
// assigned later is not offered; a flag deactivated or unassigned later stays
// selectable), the score computed with the snapshot's weights, snippet
// context names from the snapshot, and no drift notice on open or after a
// master-data change ref.
//
// Staged under tests/_pending/unit/scoring/; the 5b pre-flight moves it to
// tests/unit/scoring/, so the imports below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/scoring-form/scoring-form-design.md (Rubric Rows,
// Flags, Snippets in Comment Fields: Inserting, Score Panel, Configuration
// Drift: "Rework uses the frozen configSnapshot and never drifts"), the
// evaluation-workflow design (Scoring Form Behavior: the form scores against
// the frozen `configSnapshot` once submitted; Rework) and the master-data
// design (Configuration Snapshot: `formConfigFromSnapshot`, what a later edit
// offers).
//
// The live draft configuration in these tests differs from the snapshot in
// every way a test can see: other weights (L1 20, L2 40, L3 20), L3 renamed
// "Wrap-up recap", RF-04 renamed, a rubric L4 and a flag RF-09 added after the
// first submission, RF-07 unassigned, and another `configRevision`. The
// snapshot is eval-domain-fixtures configSnapshot(): L1 40, L2 30, L3 30
// "Closing summary", CF-01, RF-04 "Missed follow-up booking", RF-07.
//
// The App is the black box (tests/unit/helpers/rework-fixtures.js
// openReworkForm), fake timers at START_ISO. The EventSource double of
// tests/helpers/ui/fake-event-source.js is captured through vi.mock so a test
// can send a master-data change ref on the open stream, as
// ConfigDrift.test.jsx does.
//
// Vitest project 'ui' (jsdom). Test data only: every name, snippet and ID is
// fictional.

import { act, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { formConfigFromSnapshot } from '../../../src/domain/configSnapshot.js';
import { classifyScore } from '../../../src/domain/classification.js';
import { computeWeightedScore } from '../../../src/domain/scoring.js';
import { renderSnippet } from '../../../src/domain/snippets.js';
import { fieldIdForPath } from '../../../src/scoring/fieldPaths.js';
import { formatScore } from '../../../src/ui/format.js';
import { CLASSIFICATION_LABELS, label } from '../../../src/ui/labels.js';
import { reply, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { result, SNIPPET } from '../../helpers/server/eval-domain-fixtures.js';
import { changeEvent, eventSourceTarget } from '../../helpers/ui/fake-event-source.js';
import { mainRegion } from '../../helpers/ui/evaluation-projections.js';
import { openReworkForm, reworkSnapshot, SNAPSHOT_CONFIG_REVISION } from '../helpers/rework-fixtures.js';
import {
  bootstrapSnippets,
  closeScoringForm,
  draftConfig,
  EVAL_ID,
  flagCheckbox,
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

const LIVE_REVISION = 'cfg-3a7c90d1e4b25f86';
const LATER_REVISION = 'cfg-6f02b8e13c9d4a75';
const LIVE_L3_NAME = 'Wrap-up recap';
const LIVE_RF04_NAME = 'Follow-up not arranged';
const SNAPSHOT_L3_NAME = 'Closing summary';
const SNAPSHOT_RF04_NAME = 'Missed follow-up booking';
const FLAG_SNIPPET = bootstrapSnippets().find((s) => s.fieldKind === 'flag_comment');
const DRIFT_NOTICE = /scoring configuration changed/i;
const RETIRED_TAG = 'No longer in this rubric';

const RUBRIC_L4 = Object.freeze({
  rubricId: 'RUB-01JA4M3Z8K0000000000000204',
  code: 'L4',
  name: 'Hold etiquette',
  description: 'Asks before placing the caller on hold and thanks them afterwards.',
  category: 'Communication',
  weight: 20,
  ratingGuidance: null,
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

/**
 * HAVEN's live draft configuration after the evaluation's first submission:
 * other weights, L3 and RF-04 renamed, L4 and RF-09 added, RF-07 unassigned.
 */
function liveConfig(revision = LIVE_REVISION) {
  const config = draftConfig('HAVEN');
  const weights = { L1: 20, L2: 40, L3: 20 };
  config.rubrics = [
    ...config.rubrics.map((r) => ({ ...r, weight: weights[r.code], ...(r.code === 'L3' ? { name: LIVE_L3_NAME } : {}) })),
    { ...RUBRIC_L4 },
  ];
  config.offeredFlags = [
    ...config.offeredFlags.filter((f) => f.code !== 'RF-07').map((f) => (f.code === 'RF-04' ? { ...f, name: LIVE_RF04_NAME } : f)),
    { ...FLAG_RF09 },
  ];
  config.configRevision = revision;
  return config;
}

/** Open the returned evaluation with a mutable live configuration map. */
async function open(options = {}) {
  const configs = { HAVEN: liveConfig() };
  const app = await openReworkForm({ draftConfigs: configs, ...options });
  scriptMasterReads(app, configs);
  return { app, configs };
}

/** Answer the master-data reads a change ref may trigger, from the live configuration. */
function scriptMasterReads(app, configs) {
  const meta = () => ({ storeEpoch: STORE_EPOCH, storeRev: app.server.storeRev });
  const envelope = { version: 99, createdAtIso: '2026-09-01T17:00:00.000Z', updatedAtIso: '2026-10-08T15:59:00.000Z', deleted: null };
  const program = () => ({ ...programRecord('HAVEN'), ...envelope });
  const rubrics = () => configs.HAVEN.rubrics.map((r) => ({ ...r, id: r.rubricId, programCode: 'HAVEN', status: 'active', ...envelope }));
  const flags = () => configs.HAVEN.offeredFlags.map((f) => ({ ...f, id: f.flagId, programCodes: ['HAVEN'], status: 'active', ...envelope }));
  const list = (rows) => () => reply(200, { data: rows(), meta: { ...meta(), nextCursor: null } });
  app.fake.on('GET', '/api/programs', list(() => [program()]));
  app.fake.on('GET', '/api/programs/HAVEN', () => reply(200, { data: program(), meta: meta() }));
  app.fake.on('GET', '/api/rubrics', list(rubrics));
  app.fake.on('GET', '/api/flags', list(flags));
}

/** Send one master-data change ref on the open live stream. */
async function emitChange(app, collection, id) {
  const source = liveSources.current?.live().find((s) => eventSourceTarget(s).path === '/api/events');
  if (!source) throw new Error('The live stream is not open');
  app.server.storeRev += 1;
  const { payload, id: eventId } = changeEvent(app.server.storeRev, [{ collection, id, version: 99, op: 'updated' }]);
  await act(async () => {
    source.emit('change', payload, { id: eventId });
  });
  await settle(40);
}

// ---------------------------------------------------------------------------
// DOM readers and actions

function norm(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The rubric codes of the rating groups in document order (codes of the snapshot or the live configuration). */
function ratingGroupCodes() {
  const candidates = ['L1', 'L2', 'L3', 'L4'];
  return within(mainRegion())
    .queryAllByRole('radiogroup', { name: /^Rating for / })
    .map((group) => candidates.find((code) => ratingGroup(code) === group) ?? null);
}

function rubricRow(code) {
  return mainRegion().querySelector(`[data-rubric-code="${code}"]`);
}

function isDisabled(el) {
  return Boolean(el?.disabled) || el?.getAttribute('aria-disabled') === 'true';
}

function control(path) {
  return document.getElementById(fieldIdForPath(path));
}

function picker() {
  return screen.queryByRole('listbox', { name: 'Snippets' });
}

async function typeAtEnd(user, el, text) {
  const end = el.value.length;
  await user.type(el, text, { initialSelectionStart: end, initialSelectionEnd: end });
  await settle(10);
}

/** Open the picker in `el` and choose its first option with Enter. */
async function insertFirst(user, el) {
  const prefix = el.value.length > 0 && !/\s$/.test(el.value) ? ' /' : '/';
  await typeAtEnd(user, el, prefix);
  expect(picker(), 'the picker is open').not.toBeNull();
  await user.keyboard('{Enter}');
  await settle(20);
}

/** The score panel's score part (`data-slot="score-panel-score"`, as ScorePanel.jsx renders it). */
function scoreText() {
  return norm(scorePanel()?.querySelector('[data-slot="score-panel-score"]')?.textContent);
}

function buttonDisabled(name) {
  return isDisabled(within(scorePanel()).getByRole('button', { name }));
}

// ---------------------------------------------------------------------------

describe('rubrics from the snapshot', () => {
  // @spec UI-SCORE-RUBRIC-002, MDATA-SNAP-015, MDATA-SNAP-016, MDATA-SNAP-017, EVAL-FORM-002
  it('renders one rubric row per snapshot rubric, with its snapshot name and weight, and never the rubric added after first submission', async () => {
    await open();
    const snapshot = formConfigFromSnapshot(reworkSnapshot());
    expect(ratingGroupCodes()).toEqual(snapshot.rubrics.map((r) => r.code));
    expect(ratingGroup('L4'), 'L4 was added to the program later').toBeNull();
    expect(rubricRow('L4')).toBeNull();

    expect(screen.queryAllByRole('radiogroup', { name: `Rating for L3 ${SNAPSHOT_L3_NAME}` })).toHaveLength(1);
    expect(norm(mainRegion().textContent)).not.toContain(LIVE_L3_NAME);
    for (const rubric of snapshot.rubrics) {
      expect(norm(rubricRow(rubric.code)?.textContent), `${rubric.code} weight`).toContain(`Weight ${rubric.weight}%`);
    }
  });
});

describe('flags from the snapshot', () => {
  // @spec UI-SCORE-FLAG-002, MDATA-SNAP-015, MDATA-SNAP-016, MDATA-SNAP-018
  it("lists exactly the snapshot's offered flags, never a flag assigned to the program after first submission", async () => {
    await open();
    for (const code of ['CF-01', 'RF-04', 'RF-07']) expect(flagCheckbox(code), code).not.toBeNull();
    expect(flagCheckbox('RF-09'), 'RF-09 was assigned later').toBeNull();
    // Names come from the snapshot too.
    expect(norm(mainRegion().textContent)).toContain(SNAPSHOT_RF04_NAME);
    expect(norm(mainRegion().textContent)).not.toContain(LIVE_RF04_NAME);
  });

  // @spec MDATA-SNAP-019, UI-SCORE-FLAG-002
  it('keeps a snapshot flag selectable after it was unassigned from the program, and saves its selection', async () => {
    const { app } = await open();
    const rf07 = flagCheckbox('RF-07');
    expect(isDisabled(rf07), 'RF-07 is selectable').toBe(false);
    expect(norm(rf07.closest('[data-flag-code], li, label')?.textContent ?? '')).not.toContain(RETIRED_TAG);
    expect(norm(mainRegion().textContent)).not.toContain(RETIRED_TAG);

    await app.user.click(rf07);
    await settle(20);
    expect(rf07.checked || rf07.getAttribute('aria-checked') === 'true').toBe(true);
    await app.user.type(control('content.flags.RF-07.evidenceTimestamp'), '02:15');
    await settle(10);
    await app.user.click(within(scorePanel()).getByRole('button', { name: 'Save draft' }));
    await settle(40);
    const updates = app.actions(EVAL_ID, 'update');
    expect(updates).toHaveLength(1);
    expect(updates[0].body.content.flags['RF-07']).toMatchObject({ evidenceTimestamp: '02:15' });
  });
});

describe('the score from the snapshot', () => {
  // @spec UI-SCORE-PANEL-005, EVAL-FORM-002, MDATA-SNAP-015
  it("shows formatScore of computeWeightedScore under the snapshot's weights, before and after a rating change", async () => {
    const { app } = await open();
    const record = app.record;
    const snapshotRubrics = formConfigFromSnapshot(record.configSnapshot).rubrics;
    const expected = formatScore(computeWeightedScore(snapshotRubrics, record.content.results).score);
    const live = formatScore(computeWeightedScore(liveConfig().rubrics, record.content.results).score);
    expect(expected, 'the fixtures tell the two configurations apart').not.toBe(live);
    expect(norm(scorePanel().textContent)).toContain(expected);
    expect(norm(scorePanel().textContent)).not.toContain(live);

    await rate(app.user, 'L3', 2);
    const results = { ...record.content.results, L3: result(2) };
    const after = formatScore(computeWeightedScore(snapshotRubrics, results).score);
    const liveAfter = formatScore(computeWeightedScore(liveConfig().rubrics, results).score);
    expect(after).not.toBe(liveAfter);
    expect(norm(scorePanel().textContent)).toContain(after);
    expect(norm(scorePanel().textContent)).not.toContain(liveAfter);
  });
});

describe('the classification from the snapshot', () => {
  // @spec MDATA-SNAP-015, EVAL-FORM-002
  it("classifies the score with the snapshot's bands, never the live configuration's", async () => {
    const configs = { HAVEN: liveConfig() };
    configs.HAVEN.classificationBands = [
      { key: 'meets_standard', minScore: 99 },
      { key: 'medium', minScore: 98 },
      { key: 'high', minScore: 97 },
      { key: 'critical', minScore: 0 },
    ];
    const app = await openReworkForm({ draftConfigs: configs });
    const snapshot = formConfigFromSnapshot(app.record.configSnapshot);
    const score = computeWeightedScore(snapshot.rubrics, app.record.content.results).score;
    const expected = label(CLASSIFICATION_LABELS, classifyScore(snapshot.classificationBands, score));
    const live = label(CLASSIFICATION_LABELS, classifyScore(configs.HAVEN.classificationBands, score));
    expect(expected, 'the fixtures tell the two band sets apart').not.toBe(live);

    const shown = norm(scorePanel().querySelector('[data-slot="score-panel-classification"]')?.textContent);
    expect(shown).toContain(expected);
    expect(shown).not.toContain(live);
  });
});

describe('snippet context from the snapshot', () => {
  // @spec UI-SCORE-SNIP-005
  it("renders a rubric snippet with the snapshot's rubric name and the evidence timestamp", async () => {
    const { app } = await open();
    await rate(app.user, 'L3', 1);
    await app.user.type(control('content.results.L3.evidenceTimestamp'), '04:35');
    await settle(10);
    const field = control('content.results.L3.comment');
    expect(field, 'the L3 comment').not.toBeNull();
    await insertFirst(app.user, field);
    expect(field.value).toBe(renderSnippet(SNIPPET.body, { rubricName: SNAPSHOT_L3_NAME, evidenceTimestamp: '04:35' }).text);
    expect(field.value).not.toContain(LIVE_L3_NAME);
  });

  // @spec UI-SCORE-SNIP-005
  it("renders a flag snippet with the snapshot's flag name", async () => {
    const { app } = await open();
    // RF-04 is selected in the working copy, with an empty evidence timestamp.
    const field = control('content.flags.RF-04.comment');
    expect(field, 'the RF-04 comment').not.toBeNull();
    await app.user.clear(field);
    await settle(10);
    await insertFirst(app.user, field);
    expect(field.value).toBe(renderSnippet(FLAG_SNIPPET.body, { flagName: SNAPSHOT_RF04_NAME }).text);
    expect(field.value).not.toContain(LIVE_RF04_NAME);
  });
});

describe('no configuration drift in rework', () => {
  // @spec UI-SCORE-DRIFT-002, MDATA-SNAP-015, EVAL-FORM-002
  it('shows no drift notice and blocks nothing although the live configuration revision differs from the snapshot', async () => {
    const { app } = await open();
    expect(app.record.configSnapshot.configRevision).toBe(SNAPSHOT_CONFIG_REVISION);
    expect(norm(mainRegion().textContent)).not.toMatch(DRIFT_NOTICE);
    expect(screen.queryByRole('checkbox', { name: /I have reviewed these changes/ })).toBeNull();
    expect(buttonDisabled('Save draft')).toBe(false);
    expect(buttonDisabled('Review and submit')).toBe(false);
  });

  // @spec UI-SCORE-DRIFT-002, MDATA-SNAP-015
  it('shows no drift notice and keeps the snapshot rubrics, flags and score after a master-data change ref', async () => {
    const { app, configs } = await open();
    const scoreBefore = scoreText();
    expect(scoreBefore, 'the score part').not.toBe('');

    configs.HAVEN = liveConfig(LATER_REVISION);
    configs.HAVEN.rubrics = configs.HAVEN.rubrics.map((r) => (r.code === 'L1' ? { ...r, weight: 10 } : r.code === 'L4' ? { ...r, weight: 30 } : r));
    await emitChange(app, 'programs', 'HAVEN');
    await emitChange(app, 'rubrics', configs.HAVEN.rubrics[0].rubricId);
    await emitChange(app, 'flags', FLAG_RF09.flagId);

    expect(norm(mainRegion().textContent)).not.toMatch(DRIFT_NOTICE);
    expect(norm(mainRegion().textContent)).not.toContain(RETIRED_TAG);
    expect(ratingGroupCodes()).toEqual(['L1', 'L2', 'L3']);
    expect(flagCheckbox('RF-09')).toBeNull();
    expect(flagCheckbox('RF-07')).not.toBeNull();
    expect(scoreText()).toBe(scoreBefore);
    expect(buttonDisabled('Save draft')).toBe(false);
    expect(buttonDisabled('Review and submit')).toBe(false);
  });

  // @spec UI-SCORE-DRIFT-002
  it('sends no drift-apply save: a clean rework form sends no write after the live configuration changes', async () => {
    const { app, configs } = await open();
    configs.HAVEN = liveConfig(LATER_REVISION);
    await emitChange(app, 'programs', 'HAVEN');
    expect(app.writes()).toEqual([]);
  });
});

