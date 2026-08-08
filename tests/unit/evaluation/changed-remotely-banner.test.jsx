// App-level tests for a live update of an evaluation that a form on the
// evaluation page is editing (sub-slice 4c, area C3): src/evaluation/PageBanners.jsx
// inside src/evaluation/EvaluationPage.jsx, src/scoring/ConflictMerge.jsx in
// score mode, and the changedRemotely hold of the client cache
// (src/data/cache.js). Covered here: a dirty scoring form keeps its base
// version and the record is marked changed remotely; the warning banner
// "{actor} changed this evaluation at {time}." with Review changes, in its
// place in the banner order; Review changes in score mode refetches the
// record and opens the UI-SCORE merge without sending a write; Review changes
// for a dirty More actions dialog opens the conflict view without any
// request; a clean scoring form takes the newer copy, re-runs pageModeFor and
// announces "{ID} updated".
//
// Staged under tests/_pending/unit/evaluation/; the 4c pre-flight moves it
// unchanged to tests/unit/evaluation/, so the imports below are relative to
// that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md
// (Banners: the priority table and the changed-remotely row; "Only a dirty
// form freezes its record"; the `409 STALE_VERSION` conflict dialog: who,
// when, status before and after, timeline entries after the version the user
// started from), docs/intent/workspace-ui/scoring-form/scoring-form-design.md
// (Conflict Merge: "Only a dirty form freezes its record"; theirs is the
// refetched record when the user opens Review changes), the data-platform
// design (Live Updates: a dirty editing form's record is held and marked
// `changedRemotely`; otherwise a newer copy replaces the cached one) and
// docs/research/slice4/decisions-4.md G88 (Review changes opens the UI-SCORE
// merge in score mode and the ERR-016 conflict view for a dirty dialog) and
// G67 (the cache's holdRecord, releaseRecord and changedRemotely mark).
//
// The App is the black box: tests/unit/helpers/scoring-fixtures.js
// openScoringForm for the QAS on an own draft in score mode, and
// tests/helpers/ui/evaluation-projections.js openEvaluationPage for the
// Administrator with the Delete draft dialog. Both send a DATA `change` ref
// for the record on the open stream (`replaceRecord`). Fake timers at
// START_ISO (Thursday 2026-10-08 12:00 EDT). The real pageModeFor and
// threeWayMerge are wrapped in spies.
//
// DOM contract the tests rely on:
//   - each banner is a Banner primitive in main (bannerContaining() of the
//     projections helper); the changed-remotely banner holds a "Review
//     changes" button;
//   - the UI-SCORE merge view is a dialog or region whose accessible name
//     contains "Review changes", with an "Apply" button;
//   - the conflict view of a dialog is a dialog whose text holds "{ID}
//     changed while you were working" (the UI-PAGE-ERR-016 title);
//   - More actions is a header button opening a menu whose items carry the
//     ACTION_LABELS label; the Delete draft dialog's reason is the textbox
//     named "Reason";
//   - the polite announcement is text in an element with aria-live="polite"
//     or role="status".
//
// Vitest project 'ui' (jsdom). Test data only: every name, ID and MRN is
// fictional.

import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { pageModeFor } from '../../../src/evaluation/pageMode.js';
import { threeWayMerge } from '../../../src/scoring/merge.js';
import { ACTION_LABELS, label, STATUS_LABELS, TIMELINE_KIND_LABELS } from '../../../src/ui/labels.js';
import {
  bannerContaining,
  closeEvaluationPage,
  EVAL_ID,
  mainRegion,
  openEvaluationPage,
  ownDraft,
  PEOPLE,
  politeTexts,
  precedes,
  squash,
} from '../../helpers/ui/evaluation-projections.js';
import { closeScoringForm, fieldControl, neverSubmittedDraft, openScoringForm, scorePanel, scoringFormRoot, settle } from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

vi.mock('../../../src/evaluation/pageMode.js', async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, pageModeFor: vi.fn(real.pageModeFor) };
});
vi.mock('../../../src/scoring/merge.js', async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, threeWayMerge: vi.fn(real.threeWayMerge) };
});

let harness = null;

afterEach(() => {
  vi.mocked(pageModeFor).mockClear();
  vi.mocked(threeWayMerge).mockClear();
  if (harness === 'page') closeEvaluationPage();
  else closeScoringForm();
  harness = null;
});

const EV_HASH = `#/evaluations/${EVAL_ID}`;
const RECORD_PATH = `/api/evaluations/${EVAL_ID}`;
/** 11:55 AM EDT on Thursday 2026-10-08, five minutes before START_ISO. */
const CHANGED_AT = '2026-10-08T15:55:00.000Z';
const CHANGED_TEXT = `${PEOPLE.qa_lead.name} changed this evaluation at 11:55`;
const CHANGED_SENTENCE = new RegExp(`${PEOPLE.qa_lead.name} changed this evaluation at 11:55\\s*AM[^.]*\\.`);
const EARLIER_STEP = 'This notification is about an earlier step.';
const MINE_OVERALL = 'Polite call; the closing summary covered the next steps.';
const THEIRS_MRN = 'TST-0042-7790';
const THEIRS_SOURCE = 'CALL-REF-0099';

// ---------------------------------------------------------------------------
// Records

function baseDraft(overrides = {}) {
  return neverSubmittedDraft({ version: 7, ...overrides });
}

/** The draft as the QA Lead's change left it at `version`, with `edit(content)` applied. */
function remoteDraft(version, edit = () => {}, overrides = {}) {
  const content = structuredClone(baseDraft().content);
  edit(content);
  return neverSubmittedDraft({ version, content, updatedByUserId: PEOPLE.qa_lead.id, updatedAtIso: CHANGED_AT, ...overrides });
}

function timelineEntry(kind, atIso, actor, extra = {}) {
  return {
    key: `${kind}:${atIso}`,
    atIso,
    kind,
    actorUserId: actor.id,
    actorNameSnapshot: actor.name,
    actorRole: actor.role,
    reason: null,
    stageType: null,
    attemptId: null,
    outcome: null,
    breachCategoryLabelSnapshot: null,
    versionNumber: null,
    statusAfter: null,
    ...extra,
  };
}

const CREATED_ENTRY = timelineEntry('created', '2026-10-01T17:00:00.000Z', PEOPLE.qas);
const REASSIGNED_ENTRY = timelineEntry('sla_reassigned', CHANGED_AT, PEOPLE.qa_lead, { reason: 'Covering for planned leave.', stageType: 'qas_submission' });

// ---------------------------------------------------------------------------
// DOM and actions

function accessibleName(el) {
  const labelled = (el.getAttribute('aria-labelledby') ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');
  return `${el.getAttribute('aria-label') ?? ''} ${labelled}`;
}

/** The UI-SCORE merge view, or null. */
function mergeView() {
  return (
    [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="region"], section[aria-label], section[aria-labelledby]')].find((el) =>
      /review changes/i.test(accessibleName(el)),
    ) ?? null
  );
}

/** The innermost dialog whose text holds the ERR-016 conflict title, or null. */
function conflictView() {
  const title = squash(`${EVAL_ID} changed while you were working`);
  const hits = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].filter((el) => squash(el.textContent).includes(title));
  return hits.find((el) => !hits.some((other) => other !== el && el.contains(other))) ?? null;
}

const changedBanner = () => bannerContaining(CHANGED_TEXT);
const overallComment = () => screen.getByLabelText(/^Overall comment/);
const mrnField = () => fieldControl('MRN');
const writes = (fake) => fake.requests.filter((r) => r.method === 'POST' && /^\/api\/evaluations(\/|$)/.test(r.path));

async function type(control, value) {
  expect(control).toBeTruthy();
  await act(async () => {
    fireEvent.change(control, { target: { value } });
  });
  await settle(10);
}

async function click(user, element) {
  expect(element).toBeTruthy();
  await user.click(element);
  await settle(40);
}

/** The QAS's own draft in score mode; `dirty` types an overall comment first. */
async function openDraft({ dirty, hash = EV_HASH, record = baseDraft() } = {}) {
  harness = 'score';
  const app = await openScoringForm({ hash, records: [record] });
  if (dirty) await type(overallComment(), MINE_OVERALL);
  return app;
}

// ---------------------------------------------------------------------------

describe('a live update while the scoring form is dirty', () => {
  // @spec UI-SCORE-MERGE-015
  it('keeps the form on its base version and the typed input, and the next save still names the base version', async () => {
    const app = await openDraft({ dirty: true });
    const baseMrn = mrnField().value;

    await app.replaceRecord(remoteDraft(8, (c) => (c.mrn = THEIRS_MRN)));

    expect(mrnField().value).toBe(baseMrn);
    expect(overallComment().value).toBe(MINE_OVERALL);
    expect(changedBanner()).not.toBeNull();

    await click(app.user, within(scorePanel()).getByRole('button', { name: 'Save draft' }));
    const [save] = app.actions(EVAL_ID, 'update');
    expect(save.body.baseVersion).toBe(7);
  });

  // @spec UI-PAGE-BANNER-007, UI-SCORE-MERGE-018
  it('shows the warning "{actor} changed this evaluation at {time}." with Review changes', async () => {
    const app = await openDraft({ dirty: true });
    expect(changedBanner()).toBeNull();

    await app.replaceRecord(remoteDraft(8, (c) => (c.mrn = THEIRS_MRN)));

    const banner = changedBanner();
    expect(banner).not.toBeNull();
    expect(banner.textContent).toMatch(CHANGED_SENTENCE);
    expect(within(banner).getByRole('button', { name: 'Review changes' })).toBeTruthy();
  });

  // @spec UI-SCORE-MERGE-002, UI-SCORE-MERGE-018, UI-PAGE-BANNER-008
  it('on Review changes refetches the record and merges with theirs the refetched content, sending no write', async () => {
    const app = await openDraft({ dirty: true });
    await app.replaceRecord(remoteDraft(8, (c) => (c.mrn = THEIRS_MRN)));
    // The record moved again on the server without a change ref reaching this tab yet.
    app.server.records.set(EVAL_ID, remoteDraft(9, (c) => {
      c.mrn = THEIRS_MRN;
      c.sourceReference = THEIRS_SOURCE;
    }));
    const readsBefore = app.fake.requestsTo('GET', RECORD_PATH).length;
    const writesBefore = writes(app.fake).length;

    await click(app.user, within(changedBanner()).getByRole('button', { name: 'Review changes' }));

    expect(app.fake.requestsTo('GET', RECORD_PATH).length).toBeGreaterThan(readsBefore);
    expect(writes(app.fake)).toHaveLength(writesBefore);
    expect(mergeView()).not.toBeNull();
    expect(threeWayMerge).toHaveBeenCalled();
    const { base, mine, theirs } = vi.mocked(threeWayMerge).mock.calls.at(-1)[0];
    expect(base).toMatchObject({ mrn: baseDraft().content.mrn, overallComment: null });
    expect(mine).toMatchObject({ overallComment: MINE_OVERALL });
    expect(theirs).toMatchObject({ mrn: THEIRS_MRN, sourceReference: THEIRS_SOURCE });
  });

  // @spec UI-PAGE-BANNER-007
  it('removes the banner once the merge is applied, and the next save names the refetched version', async () => {
    const app = await openDraft({ dirty: true });
    await app.replaceRecord(remoteDraft(8, (c) => (c.mrn = THEIRS_MRN)));

    await click(app.user, within(changedBanner()).getByRole('button', { name: 'Review changes' }));
    await click(app.user, within(mergeView()).getByRole('button', { name: 'Apply' }));

    expect(changedBanner()).toBeNull();
    expect(overallComment().value).toBe(MINE_OVERALL);
    expect(mrnField().value).toBe(THEIRS_MRN);
    await click(app.user, within(scorePanel()).getByRole('button', { name: 'Save draft' }));
    expect(app.actions(EVAL_ID, 'update').at(-1).body.baseVersion).toBe(8);
  });

  // @spec UI-PAGE-BANNER-001
  it('places the changed-remotely banner before the earlier-step banner', async () => {
    const app = await openDraft({ dirty: true, hash: `${EV_HASH}?focus=rework_reason` });
    await app.replaceRecord(remoteDraft(8, (c) => (c.mrn = THEIRS_MRN)));

    const changed = changedBanner();
    const earlier = bannerContaining(EARLIER_STEP);
    expect(changed).not.toBeNull();
    expect(earlier).not.toBeNull();
    expect(precedes(changed, earlier)).toBe(true);
  });
});

describe('a live update while the scoring form is clean', () => {
  // @spec UI-SCORE-MERGE-016, UI-SCORE-MERGE-017, DATA-LIVE-036
  it('takes the newer copy as the form content and confirmed state, without the banner, and announces "{ID} updated" politely', async () => {
    const app = await openDraft();
    expect(politeTexts().some((t) => squash(t).includes(squash(`${EVAL_ID} updated`)))).toBe(false);

    await app.replaceRecord(remoteDraft(8, (c) => (c.mrn = THEIRS_MRN)));

    expect(mrnField().value).toBe(THEIRS_MRN);
    expect(changedBanner()).toBeNull();
    expect(politeTexts().some((t) => squash(t).includes(squash(`${EVAL_ID} updated`)))).toBe(true);

    await type(overallComment(), MINE_OVERALL);
    await click(app.user, within(scorePanel()).getByRole('button', { name: 'Save draft' }));
    const [save] = app.actions(EVAL_ID, 'update');
    expect(save.body.baseVersion).toBe(8);
    expect(save.body.content).toEqual({ overallComment: MINE_OVERALL });
  });

  // @spec UI-SCORE-MERGE-016, DATA-LIVE-036
  it('re-runs pageModeFor for the newer version, so a draft submitted elsewhere leaves score mode', async () => {
    const app = await openDraft();
    expect(scoringFormRoot()).not.toBeNull();
    vi.mocked(pageModeFor).mockClear();

    await app.replaceRecord(remoteDraft(8, () => {}, { status: 'submitted', allowedActions: [], updatedByUserId: PEOPLE.qas.id }));

    expect(vi.mocked(pageModeFor).mock.calls.some(([record]) => record?.id === EVAL_ID && record?.version === 8)).toBe(true);
    expect(scoringFormRoot()).toBeNull();
    expect(changedBanner()).toBeNull();
  });
});

describe('a live update while a More actions dialog is dirty', () => {
  const deleteLabel = label(ACTION_LABELS, 'deleteDraft');

  /** The Administrator on the QAS's draft with the Delete draft dialog open; `reason` is typed when given. */
  async function openDeleteDialog({ reason } = {}) {
    harness = 'page';
    const page = await openEvaluationPage({
      role: 'administrator',
      records: [ownDraft({ version: 7, allowedActions: ['deleteDraft'], timeline: [CREATED_ENTRY] })],
    });
    const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
    // Testing Library's async wrapper advances fake timers only through a `jest` global (as openScoringForm installs it).
    vi.stubGlobal('jest', { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) });
    await click(user, within(mainRegion()).getByRole('button', { name: /More actions/ }));
    await click(user, screen.getByRole('menuitem', { name: deleteLabel }));
    // Delete draft is a confirmation dialog (role alertdialog; evaluation-page design, Confirmation policy).
    const dialog = [...screen.queryAllByRole('dialog'), ...screen.queryAllByRole('alertdialog')].find((d) => squash(d.textContent).includes(squash(deleteLabel)));
    expect(dialog).toBeTruthy();
    if (reason) await type(within(dialog).getByRole('textbox', { name: /Reason/ }), reason);
    return { page, user };
  }

  const reassignedDraft = () =>
    ownDraft({
      version: 8,
      allowedActions: ['deleteDraft'],
      updatedByUserId: PEOPLE.qa_lead.id,
      updatedAtIso: CHANGED_AT,
      timeline: [CREATED_ENTRY, REASSIGNED_ENTRY],
    });

  // @spec UI-PAGE-BANNER-007
  it('shows no changed-remotely banner while the open dialog holds no typed input', async () => {
    const { page } = await openDeleteDialog();
    await page.replaceRecord(reassignedDraft());
    expect(changedBanner()).toBeNull();
  });

  // @spec UI-PAGE-BANNER-007
  it('shows the changed-remotely banner with Review changes while the dialog holds typed input', async () => {
    const { page } = await openDeleteDialog({ reason: 'Created twice for the same call by mistake.' });
    await page.replaceRecord(reassignedDraft());
    const banner = changedBanner();
    expect(banner).not.toBeNull();
    expect(banner.textContent).toMatch(CHANGED_SENTENCE);
    expect(within(banner).getByRole('button', { name: 'Review changes' })).toBeTruthy();
    // The open More actions dialog shows the same warning with its own Review changes.
    const open = [...screen.queryAllByRole('dialog'), ...screen.queryAllByRole('alertdialog')].find((d) => squash(d.textContent).includes(squash(deleteLabel)));
    expect(open, 'the Delete draft dialog is still open').toBeTruthy();
    expect(open.textContent).toMatch(CHANGED_SENTENCE);
    expect(within(open).getByRole('button', { name: 'Review changes' })).toBeTruthy();
  });

  // @spec UI-PAGE-BANNER-008
  it('on Review changes opens the conflict view with who, when, the status before and after and the timeline since the base version, sending no request', async () => {
    const { page, user } = await openDeleteDialog({ reason: 'Created twice for the same call by mistake.' });
    await page.replaceRecord(reassignedDraft());
    const sent = page.fake.requests.length;

    // The Delete draft dialog is modal (UI-DS-OVERLAY-001), so the page banner behind it is inert; the open dialog
    // repeats the warning with its own Review changes.
    expect(changedBanner()).not.toBeNull();
    const open = [...screen.queryAllByRole('dialog'), ...screen.queryAllByRole('alertdialog')].find((d) => squash(d.textContent).includes(squash(CHANGED_TEXT)));
    expect(open, 'the dialog repeats the changed-remotely warning').toBeTruthy();
    await click(user, within(open).getByRole('button', { name: 'Review changes' }));

    expect(page.fake.requests.slice(sent).filter((r) => r.path.startsWith('/api/evaluations'))).toEqual([]);
    const view = conflictView();
    expect(view).not.toBeNull();
    const text = squash(view.textContent);
    expect(text).toContain(squash(PEOPLE.qa_lead.name));
    expect(view.textContent).toMatch(/11:55\s*AM/);
    expect(text).toContain(squash(label(STATUS_LABELS, 'draft')));
    expect(text).toContain(squash(TIMELINE_KIND_LABELS.sla_reassigned));
    // The entry from before the version the Administrator started from is not part of the change.
    expect(text).not.toContain(squash(TIMELINE_KIND_LABELS.created));
  });
});
