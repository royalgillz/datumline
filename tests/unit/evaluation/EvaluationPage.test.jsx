// App-level tests for the evaluation page, src/evaluation/EvaluationPage.jsx
// registered for #/evaluations/:id (sub-slice 3d, area D6): one page for
// every role, the read layout (record left, timeline right) that every mode
// renders until its panel ships (decision G11), the page order header,
// banner area, stepper, columns, the header (breadcrumb, h1 with copy link,
// StatusPill, Care Navigator link or text and the "recorded as" name,
// program, QAS, encounter, MRN, classification, severity and flags, stage
// owner and SlaChip from `activeAttempt`, the closed line, no primary action
// and no More actions menu while no entry is hosted: decision G5; the Print
// button is in print-header-button.test.jsx, G52), the whole projection shown for every reader, the record guard on 404
// and 403, and record read failures (error.code branching, error.message as
// written, requestId copy).
//
// Staged under tests/_pending/unit/evaluation/; the 3d pre-flight moves it to
// tests/unit/evaluation/, so the imports below are relative to that final
// place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Page
// Modes, Layout, Header, Record Column section IDs, Results, Errors, and
// Conflicts: "The page branches on error.code only; error.message is shown as
// written and details.requestId is offered for copy", the 403 and 404 row),
// the shell-and-navigation design (Breadcrumb "Evaluations / EV-1034", the
// record guard message and its link back), the design-system design (one h1
// per page; StatusPill, ClassificationBadge "Not classified", SeverityBadge,
// FlagTag; formatEncounter, formatMrn, formatScore), the evaluation workflow
// design (the open-attempt shape; the QA Lead draft summary; the evaluation
// page shows the whole projection) and the master-data design (current Care
// Navigator name with "recorded as {snapshot name}").
//
// The App is the black box (tests/helpers/ui/evaluation-projections.js
// openEvaluationPage): GET /api/evaluations/:id answers the projections that
// helper builds, the live stream is the fake EventSource, fake timers at
// START_ISO (Thursday 2026-10-08 12:00 EDT).
//
// DOM contract the tests rely on:
//   - the page is in main#main-content; the record column holds the record
//     sections as regions with the stable IDs of the Record Column table
//     (`summary`, `decision`, `rework-reason`, `coaching`, `verification`,
//     `reopening`, `sla`) and the right column holds the timeline section
//     `timeline`; the two columns are the children of the lowest common
//     ancestor of #summary and #timeline;
//   - the stage stepper is an ordered list of five items starting "QAS
//     scoring" (UI-PAGE-STEP-044);
//   - the header is the part of main around the h1 before the banners,
//     stepper and columns (pageHeader() of the helper); the SlaChip carries
//     data-slot="sla-chip";
//   - the copy-link button's accessible name contains "Copy link"; the
//     request ID copy button is "Copy request ID" (EmptyState);
//   - a closed record's line reads "Closed {date} ({closure kind label})"
//     with the date in the "Oct 6, 2026" form and the label from
//     CLOSURE_KIND_LABELS; "Unassigned" is followed by the
//     MISSING_OWNER_REASON_LABELS label of `missingOwnerReason`.
//
// Not covered here: banners and live replacement (PageBanners.test.jsx); the
// stepper (Stepper.test.jsx); the record sections' contents, timeline and
// deep links (RecordColumn.test.jsx, Timeline.test.jsx, deep-links.test.jsx);
// column widths, sticky offset and the narrow layout, which need real layout
// (tests/e2e/evaluation-page.spec.js).
//
// Vitest project 'ui' (jsdom). Test data only: every name, MRN and ID is
// fictional.

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { pageModeFor } from '../../../src/evaluation/pageMode.js';
import { routeFor } from '../../../src/shell/routes.js';
import { formatEncounter, formatMrn, formatScore } from '../../../src/ui/format.js';
import {
  ACTION_LABELS,
  CLASSIFICATION_LABELS,
  CLOSURE_KIND_LABELS,
  FLAG_KIND_LABELS,
  MISSING_OWNER_REASON_LABELS,
  STATUS_LABELS,
  label,
} from '../../../src/ui/labels.js';
import { SlaChip } from '../../../src/ui/SlaChip.jsx';
import { TooltipProvider } from '../../../src/ui/Tooltip.jsx';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { advance, deferred, networkError, reply, replyError } from '../../helpers/server/boot-fake-api.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import {
  activeAttemptOf,
  bannerContaining,
  careNavigatorRecord,
  closeEvaluationPage,
  closedRecord,
  CN_ID,
  deletedDraft,
  draftSummary,
  EVAL_ID,
  fullClosedRecord,
  GUARD_MESSAGE,
  mainRegion,
  openEvaluationPage,
  ownDraft,
  pageColumns,
  pageH1s,
  pageHeader,
  PEOPLE,
  precedes,
  reopenedRecord,
  reworkInProgress,
  ROLE_KEYS,
  squash,
  stageStepper,
  START_ISO,
  STORE_EPOCH,
  storedAttempt,
  stubClipboard,
  submittedForReview,
  TEXT,
  withOperations,
} from '../../helpers/ui/evaluation-projections.js';
import { DIRECTORY_USERS } from '../../helpers/ui/work-item-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

// buildStageSteps passes through unchanged unless a test sets stepError (UI-PAGE-STEP-043).
const stepError = vi.hoisted(() => ({ value: null }));
vi.mock('../../../src/evaluation/stageSteps.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    buildStageSteps: (...args) => {
      const out = actual.buildStageSteps(...args);
      return stepError.value ? { ...out, error: stepError.value } : out;
    },
  };
});

const REVIEW_ACTIONS = ['closeNotEscalated', 'returnForRework', 'assignToOperations'];
const RECORD_SECTION_IDS = ['summary', 'decision', 'rework-reason', 'coaching', 'verification', 'reopening', 'sla'];
const MRN = 'TST-0042-7781';

let page;
let errorSpy;

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  stepError.value = null;
  closeEvaluationPage();
  errorSpy?.mockRestore();
  errorSpy = undefined;
  page = undefined;
});

async function open(options) {
  page = await openEvaluationPage(options);
  return page;
}

/** Close the current page and render the next one in the same test. */
async function reopenAs(options) {
  closeEvaluationPage();
  cleanup();
  resetBrowserState();
  setViewportWidth(1280);
  return open(options);
}

function headerText() {
  const header = pageHeader();
  expect(header, 'the evaluation page header').not.toBeNull();
  return squash(header.textContent);
}

function expectHeaderHas(...parts) {
  const text = headerText();
  for (const part of parts) expect(text, `header holds "${part}"`).toContain(squash(part));
}

function sectionIds(column) {
  return RECORD_SECTION_IDS.filter((id) => column?.querySelector(`#${id}`));
}

// The layout places these by mode (the Timeline and Versions tabs in panel modes, the right column and the
// `versions` section in read mode), so they are not part of the record content MODE-016 compares.
const LAYOUT_PLACED = new Set(['timeline', 'versions']);

/** Every record section the column renders, in document order. */
function allSectionIds(column) {
  return [...(column?.querySelectorAll('section[id]') ?? [])].map((s) => s.id).filter((id) => !LAYOUT_PLACED.has(id));
}

function slaChipText(attempt, now = START_ISO) {
  const { container, unmount } = render(
    <TooltipProvider>
      <SlaChip attempt={attempt} now={now} />
    </TooltipProvider>,
  );
  const text = squash(container.querySelector('[data-slot="sla-chip"]')?.textContent);
  unmount();
  return text;
}

function statusTexts(status) {
  const entry = STATUS_LABELS[status];
  return [entry.long, entry.short];
}

/** A projection that suits each reader's role. */
function projectionFor(role) {
  switch (role) {
    case 'qas':
      return submittedForReview();
    case 'qa_lead':
      return submittedForReview({ allowedActions: REVIEW_ACTIONS });
    case 'ops_personnel':
      return withOperations({ allowedActions: ['saveCoachingDraft', 'submitCoaching'] });
    case 'ops_lead':
      return withOperations();
    case 'program_director':
      return closedRecord();
    default:
      return closedRecord({ allowedActions: ['adminReopen', 'correctEncounter', 'correctCareNavigator'] });
  }
}

// ---------------------------------------------------------------------------

describe('one page for every evaluation and role', () => {
  // @spec UI-PAGE-MODE-001
  it.each(ROLE_KEYS)('renders the evaluation at #/evaluations/{id} for the %s role', async (role) => {
    const record = projectionFor(role);
    await open({ role, records: [record] });
    expect(window.location.hash).toBe(`#/evaluations/${EVAL_ID}`);
    const h1s = pageH1s();
    expect(h1s).toHaveLength(1);
    expect(squash(h1s[0].textContent)).toBe(EVAL_ID);
    expect(mainRegion().querySelector('#summary'), 'the record column').not.toBeNull();
  });

  // @spec UI-PAGE-MODE-014
  it('in read mode renders the record in the left column and the timeline in the right column', async () => {
    const record = closedRecord({ kind: 'coaching_accepted', coachingResponse: fullClosedRecord().coachingResponse });
    expect(pageModeFor(record)).toBe('read');
    await open({ role: 'ops_personnel', records: [record] });

    const { record: left, side, parent } = pageColumns();
    expect(parent, 'the two columns share a parent').not.toBeNull();
    expect(left).not.toBeNull();
    expect(side).not.toBeNull();
    expect(left).not.toBe(side);
    expect(precedes(left, side), 'the record column comes first').toBe(true);
    expect(left.querySelector('#timeline')).toBeNull();
    expect(side.querySelector('#summary')).toBeNull();
    expect(within(mainRegion()).queryAllByRole('textbox')).toHaveLength(0);
  });

  // @spec UI-PAGE-MODE-016
  it('renders every record section of the projection, whatever the reader role and mode, so only the action panel can differ', async () => {
    const duplicateAcknowledgements = [
      { id: 'HIS-01JA4M3Z8K0000000000000151', matchedEvaluationIds: ['EV-1029'], reason: 'Different encounter on the same day.', actorUserId: PEOPLE.qas.id, atIso: '2026-10-02T15:12:00.000Z', versionNumber: 1 },
    ];
    const reviewable = fullClosedRecord({ status: 'submitted', closure: null, closedAtIso: null, duplicateAcknowledgements, allowedActions: REVIEW_ACTIONS });
    expect(pageModeFor(reviewable)).toBe('review');
    await open({ role: 'qa_lead', records: [reviewable] });
    // Review mode hosts its panel (slice 5): the record sections sit in the Record tab beside the review panel.
    const activeTab = () =>
      within(mainRegion())
        .getAllByRole('tabpanel')
        .find((p) => !p.hidden && p.getAttribute('data-state') !== 'inactive');
    const recordTab = activeTab();
    const leadSections = sectionIds(recordTab);
    expect(leadSections).toEqual(expect.arrayContaining(['summary', 'decision', 'rework-reason', 'coaching', 'sla']));
    // Every section the record tab renders, not only the named ones: flags, rubric results, overall comment, duplicates.
    const leadAll = allSectionIds(recordTab);
    expect(leadAll).toEqual(expect.arrayContaining(['summary', 'flags', 'rubric-results', 'overall-comment', 'decision', 'rework-reason', 'coaching', 'duplicates', 'sla']));

    const readOnly = { ...reviewable, allowedActions: [] };
    expect(pageModeFor(readOnly)).toBe('read');
    await reopenAs({ role: 'program_director', records: [readOnly] });
    expect(sectionIds(pageColumns().record)).toEqual(leadSections);
    expect(allSectionIds(pageColumns().record), 'read').toEqual(leadAll);

    // Verify and coach modes host their panels (slice 6, UI-PAGE-MODE-012, 013): the Record tab holds the same section set.
    for (const [mode, role, actions] of [
      ['verify', 'qa_lead', ['acceptCoaching']],
      ['coach', 'ops_personnel', ['submitCoaching']],
    ]) {
      const other = { ...reviewable, allowedActions: actions };
      expect(pageModeFor(other)).toBe(mode);
      await reopenAs({ role, records: [other] });
      expect(sectionIds(activeTab()), mode).toEqual(leadSections);
      expect(allSectionIds(activeTab()), mode).toEqual(leadAll);
    }
  });

  // @spec UI-PAGE-MODE-009, UI-DS-LABEL-016
  it('falls back to the read layout for a status key with no label, whatever allowedActions holds', async () => {
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const record = submittedForReview({ status: 'archived', allowedActions: ['update', 'submit', ...REVIEW_ACTIONS] });
    await open({ role: 'qas', records: [record] });

    const { record: left, side } = pageColumns();
    expect(left?.querySelector('#summary')).not.toBeNull();
    expect(side?.querySelector('#timeline')).not.toBeNull();
    expect(within(mainRegion()).queryAllByRole('textbox'), 'no scoring workspace').toHaveLength(0);
    for (const action of ['update', 'submit', ...REVIEW_ACTIONS]) {
      expect(within(mainRegion()).queryByRole('button', { name: label(ACTION_LABELS, action) }), action).toBeNull();
    }
  });

  // @spec UI-PAGE-MODE-023
  it('renders the read layout with no placeholder panel for a mode whose panel the page does not host', async () => {
    // Every action panel mode is hosted from slice 6; the scoring form is hosted only for a draft or returned record
    // (isScoreHosted), so a `score` mode on any other status is the one mode left without its panel.
    const record = submittedForReview({ allowedActions: ['update'] });
    expect(pageModeFor(record)).toBe('score');
    await open({ role: 'qas', records: [record] });

    expect(mainRegion().querySelector('[data-page-mode]')?.getAttribute('data-page-mode'), 'pageModeFor still decides the mode').toBe('score');
    const { record: left, side } = pageColumns();
    expect(left?.querySelector('#summary'), 'the record in the left column').not.toBeNull();
    expect(side?.querySelector('#timeline'), 'the timeline in the right column').not.toBeNull();
    expect(mainRegion().querySelector('#action-panel'), 'no placeholder panel').toBeNull();
    expect(within(mainRegion()).queryByRole('tablist'), 'no action-panel tabs').toBeNull();
    expect(within(mainRegion()).queryAllByRole('textbox'), 'no scoring workspace').toHaveLength(0);
  });

  // @spec UI-PAGE-LAYOUT-007
  it('orders the header, the banner area, the stage stepper and then the two columns', async () => {
    await open({ role: 'administrator', records: [deletedDraft()] });
    const h1 = mainRegion().querySelector('h1');
    const banner = bannerContaining('Deleted by');
    const stepper = stageStepper();
    const { parent } = pageColumns();
    expect(banner, 'the deleted banner').not.toBeNull();
    expect(stepper, 'the stage stepper').not.toBeNull();
    expect(parent, 'the columns').not.toBeNull();
    expect(precedes(h1, banner)).toBe(true);
    expect(precedes(banner, stepper)).toBe(true);
    expect(precedes(stepper, parent)).toBe(true);
    expect(parent.contains(stepper)).toBe(false);
    expect(parent.contains(banner)).toBe(false);
  });
});

// ---------------------------------------------------------------------------

describe('header', () => {
  // @spec UI-PAGE-HEADER-001, UI-PAGE-HEADER-002, UI-NAV-SHELL-009, UI-DS-PAGE-001, UI-DS-PAGE-003
  it('shows the breadcrumb "Evaluations / {id}", the ID as the one h1, and no other page title in the top bar', async () => {
    await open({ role: 'qa_lead', records: [submittedForReview()] });

    const h1s = pageH1s();
    expect(h1s).toHaveLength(1);
    expect(squash(h1s[0].textContent)).toBe(EVAL_ID);
    expect(mainRegion().contains(h1s[0])).toBe(true);

    const crumbs = document.querySelector('nav[aria-label="Breadcrumb"]');
    expect(crumbs, 'the breadcrumb trail').not.toBeNull();
    expect(squash(crumbs.textContent)).toBe(squash(`Evaluations / ${EVAL_ID}`));

    const topBar = document.querySelector('header');
    const outsideCrumbs = topBar.cloneNode(true);
    outsideCrumbs.querySelector('nav[aria-label="Breadcrumb"]')?.remove();
    expect(squash(outsideCrumbs.textContent)).not.toContain(EVAL_ID);
    expect(document.title.startsWith(EVAL_ID)).toBe(true);
  });

  // @spec UI-PAGE-HEADER-003
  it('copies the canonical URL without query parameters from the copy-link button beside the h1', async () => {
    const clipboard = stubClipboard();
    try {
      await open({ role: 'qa_lead', records: [submittedForReview()], hash: `#/evaluations/${EVAL_ID}?tab=timeline&focus=summary` });
      const copy = within(pageHeader()).getByRole('button', { name: /copy link/i });
      await act(async () => {
        fireEvent.click(copy);
      });
      await settle(10);
      expect(clipboard.writeText).toHaveBeenCalledTimes(1);
      const copied = clipboard.writeText.mock.calls[0][0];
      const canonical = routeFor({ type: 'evaluation', id: EVAL_ID });
      expect(copied.endsWith(canonical)).toBe(true);
      expect(copied.slice(copied.indexOf('#'))).toBe(canonical);
      expect(copied).not.toMatch(/[?&](tab|focus)=/);
    } finally {
      clipboard.restore();
    }
  });

  // @spec UI-PAGE-HEADER-004
  it('shows the status as a StatusPill', async () => {
    await open({ role: 'ops_lead', records: [withOperations()] });
    const text = headerText();
    expect(statusTexts('assigned_ops').some((t) => text.includes(squash(t)))).toBe(true);
  });

  // @spec UI-PAGE-HEADER-005
  it('links the Care Navigator name to the profile for a reader who may open it', async () => {
    await open({ role: 'qa_lead', records: [submittedForReview()] });
    const link = within(pageHeader()).getByRole('link', { name: 'Test Navigator One' });
    expect(link).toHaveAttribute('href', routeFor({ type: 'care_navigator', id: CN_ID }));
  });

  // @spec UI-PAGE-HEADER-006
  it('shows the Care Navigator name without a link for a reader who may not open the profile', async () => {
    await open({ role: 'qas', records: [submittedForReview()] });
    expectHeaderHas('Test Navigator One');
    expect(within(pageHeader()).queryByRole('link', { name: /Test Navigator One/ })).toBeNull();
  });

  // @spec UI-PAGE-HEADER-007
  it('shows the program, the QAS and the encounter through formatEncounter', async () => {
    const record = submittedForReview();
    await open({ role: 'qa_lead', records: [record] });
    expect(headerText()).toMatch(/haven/i);
    expectHeaderHas(PEOPLE.qas.name, formatEncounter(record.content));
  });

  // @spec UI-PAGE-HEADER-008
  it('shows the full MRN when the response includes mrn', async () => {
    const record = submittedForReview();
    expect(record.content.mrn).toBe(MRN);
    await open({ role: 'qa_lead', records: [record] });
    expectHeaderHas(MRN);
  });

  // @spec UI-PAGE-HEADER-009
  it('shows formatMrn of mrnMasked when the response does not include mrn', async () => {
    const record = submittedForReview();
    const { mrn: _withheld, ...content } = record.content;
    const masked = { ...record, content };
    expect(content.mrnMasked).toBeTruthy();
    await open({ role: 'program_director', records: [masked] });
    expectHeaderHas(formatMrn({ mrnMasked: content.mrnMasked }));
    expect(headerText()).not.toContain(squash(MRN));
  });

  // @spec UI-PAGE-HEADER-010
  it('shows a ClassificationBadge with the score, a SeverityBadge and a FlagTag for each flag', async () => {
    const record = submittedForReview();
    await open({ role: 'qa_lead', records: [record] });
    expectHeaderHas(
      label(CLASSIFICATION_LABELS, 'medium'),
      formatScore(76),
      `Severity: ${label(CLASSIFICATION_LABELS, 'high')}`,
      'RF-04',
      label(FLAG_KIND_LABELS, record.content.flags['RF-04'].kind),
    );
  });

  // @spec UI-PAGE-HEADER-024
  it('shows no SeverityBadge or severity line when the effective severity equals the classification, and keeps both when they differ', async () => {
    await open({ role: 'qa_lead', records: [submittedForReview({ effectiveSeverity: 'medium' })] });
    expect(headerText()).toContain(squash(label(CLASSIFICATION_LABELS, 'medium')));
    expect(headerText()).not.toContain('Severity:');
    const summary = mainRegion().querySelector('#summary');
    expect(squash(summary.textContent)).not.toContain('Severity:');
    expect(squash(summary.textContent)).not.toContain('the score classification');
    // Fewer than three mentions of the class in the card: the classification badge, plus the band diagram's name only.
    expect(within(summary).getAllByText(label(CLASSIFICATION_LABELS, 'medium')).filter((el) => !el.closest('[role="img"]'))).toHaveLength(1);

    cleanup();
    await open({ role: 'qa_lead', records: [submittedForReview()] });
    expect(headerText()).toContain(squash(`Severity: ${label(CLASSIFICATION_LABELS, 'high')}`));
    expect(squash(mainRegion().querySelector('#summary').textContent)).toContain(squash(`Severity: ${label(CLASSIFICATION_LABELS, 'high')}`));
  });

  // @spec UI-PAGE-HEADER-011, UI-PAGE-HEADER-012, EVAL-PAGE-003
  it('takes the stage owner and SlaChip from activeAttempt.currentOwner, never from a stored name field', async () => {
    const record = withOperations({ assignedOpsUserId: PEOPLE.ops_lead.id, assignedOpsNameSnapshot: 'Old Ops Name' });
    expect(record.activeAttempt.currentOwner.ownerUserId).toBe(PEOPLE.ops_personnel.id);
    await open({ role: 'ops_lead', records: [record] });

    expectHeaderHas(PEOPLE.ops_personnel.name);
    expect(headerText()).not.toContain(squash('Old Ops Name'));
    const chip = pageHeader().querySelector('[data-slot="sla-chip"]');
    expect(chip, 'the header SlaChip').not.toBeNull();
    const shown = squash(chip.textContent);
    expect(shown).toBe(slaChipText(record.activeAttempt));
  });

  // @spec UI-PAGE-HEADER-012
  it('shows "QA Lead pool" for an attempt owned by the QA Lead pool', async () => {
    const record = submittedForReview();
    expect(record.activeAttempt.currentOwner.ownerKind).toBe('role_pool');
    await open({ role: 'qas', records: [record] });
    expectHeaderHas('QA Lead pool');
  });

  // @spec UI-PAGE-HEADER-012
  it('shows "Unassigned" with the server-computed missingOwnerReason', async () => {
    const former = DIRECTORY_USERS.inactiveQas;
    const stored = storedAttempt({ n: 3, stageType: 'ops_coaching', owner: { id: former.id, name: former.name, role: former.role } });
    const record = withOperations({ slaAttempts: [stored], activeAttempt: activeAttemptOf(stored, { missingOwnerReason: 'user_inactive' }) });
    await open({ role: 'qa_lead', records: [record] });
    expectHeaderHas('Unassigned', label(MISSING_OWNER_REASON_LABELS, 'user_inactive'));
    expect(pageHeader().querySelector('[data-slot="sla-chip"]')).not.toBeNull();
  });

  // @spec UI-PAGE-HEADER-013
  it('shows "Closed {date} ({closure kind short label})" in place of the stage owner and SlaChip on a closed record', async () => {
    for (const [role, kind] of [
      ['program_director', 'not_escalated'],
      ['ops_personnel', 'coaching_accepted'],
    ]) {
      if (role === 'program_director') await open({ role, records: [closedRecord({ kind })] });
      else await reopenAs({ role, records: [closedRecord({ kind })] });
      expectHeaderHas(`Closed Oct 6, 2026 (${label(CLOSURE_KIND_LABELS, kind, { short: true })})`);
      expect(pageHeader().querySelector('[data-slot="sla-chip"]'), kind).toBeNull();
      expect(headerText()).not.toContain(squash('QA Lead pool'));
    }
  });

  // @spec UI-PAGE-HEADER-014, UI-PAGE-HEADER-023
  it('does not duplicate the mode primary action in the header', async () => {
    const record = submittedForReview({ allowedActions: REVIEW_ACTIONS });
    expect(pageModeFor(record)).toBe('review');
    await open({ role: 'qa_lead', records: [record] });
    const header = within(pageHeader());
    for (const action of REVIEW_ACTIONS) {
      const name = label(ACTION_LABELS, action, { role: 'qa_lead' });
      expect(header.queryByRole('button', { name }), action).toBeNull();
      expect(header.queryByRole('link', { name }), action).toBeNull();
    }
    // This record offers no More actions entry (decision G5); Print is the header's own control, never a
    // decision (UI-PAGE-HEADER-015, print-header-button.test.jsx).
    expect(header.queryByRole('button', { name: /more actions/i })).toBeNull();
  });

  // @spec UI-PAGE-HEADER-022
  it('recomputes the header SlaChip every 60 seconds and at the Due Soon point without reading the record again', async () => {
    const record = withOperations();
    const p = await open({ role: 'ops_lead', records: [record] });
    const chipText = () => squash(pageHeader()?.querySelector('[data-slot="sla-chip"]')?.textContent);
    const later = (ms) => new Date(Date.parse(START_ISO) + ms).toISOString();
    expect(chipText()).toBe(slaChipText(record.activeAttempt));
    const reads = p.recordRequests().length;

    await advance(60_000);
    expect(chipText(), 'one minute later').toBe(slaChipText(record.activeAttempt, later(60_000)));

    const dueSoonMs = Date.parse(record.activeAttempt.dueSoonAtIso) - Date.parse(START_ISO);
    await advance(dueSoonMs - 60_000);
    expect(chipText(), 'at the Due Soon point').toBe(slaChipText(record.activeAttempt, later(dueSoonMs)));
    expect(chipText()).not.toBe(slaChipText(record.activeAttempt));
    expect(p.recordRequests().length, 'no refetch').toBe(reads);
  });

  // @spec UI-PAGE-HEADER-022
  it('recomputes the header SlaChip at a Due Soon point between two 60-second ticks, without reading the record again', async () => {
    const later = (ms) => new Date(Date.parse(START_ISO) + ms).toISOString();
    const coaching = storedAttempt({ n: 3, stageType: 'ops_coaching', owner: PEOPLE.ops_personnel, dueSoonAtIso: later(90_500), deadlineIso: later(2 * 3_600_000), followUpAtIso: later(26 * 3_600_000) });
    const base = withOperations();
    const record = withOperations({ slaAttempts: [...base.slaAttempts.slice(0, -1), coaching], activeAttempt: activeAttemptOf(coaching) });
    const p = await open({ role: 'ops_lead', records: [record] });
    const chipText = () => squash(pageHeader()?.querySelector('[data-slot="sla-chip"]')?.textContent);
    const reads = p.recordRequests().length;
    const beforeDueSoon = slaChipText(record.activeAttempt, later(60_000));
    const atDueSoon = slaChipText(record.activeAttempt, later(90_600));
    expect(atDueSoon, 'the Due Soon point changes the chip').not.toBe(beforeDueSoon);

    await advance(60_000);
    expect(chipText(), 'at the first tick').toBe(beforeDueSoon);
    // 90.6 s: past the Due Soon point, before the next tick at 120 s.
    await advance(30_600);
    expect(chipText(), 'at the Due Soon point').toBe(atDueSoon);
    expect(p.recordRequests().length, 'no refetch').toBe(reads);
  });

  // @spec UI-PAGE-HEADER-022
  it('judges the header SlaChip at browser time plus the server time offset', async () => {
    const record = withOperations();
    const p = await open({ role: 'ops_lead', records: [record] });
    const chipText = () => squash(pageHeader()?.querySelector('[data-slot="sla-chip"]')?.textContent);
    const offset = 2 * 3_600_000;
    const shifted = slaChipText(record.activeAttempt, new Date(Date.parse(START_ISO) + offset).toISOString());
    expect(shifted, 'two hours later the chip differs').not.toBe(slaChipText(record.activeAttempt));

    await p.emitHeartbeat(offset);
    expect(chipText()).toBe(shifted);
  });

  // @spec UI-PAGE-HEADER-020
  it('shows the stage owner and SlaChip of the QA Lead draft summary projection', async () => {
    const record = draftSummary();
    expect(record.content).toBeUndefined();
    await open({ role: 'qa_lead', records: [record] });
    expect(squash(pageH1s()[0]?.textContent)).toBe(EVAL_ID);
    expect(statusTexts('draft').some((t) => headerText().includes(squash(t)))).toBe(true);
    expectHeaderHas(PEOPLE.qas.name);
    const chip = pageHeader().querySelector('[data-slot="sla-chip"]');
    expect(chip, 'the header SlaChip').not.toBeNull();
    expect(squash(chip.textContent)).toBe(slaChipText(record.activeAttempt));
  });

  // @spec UI-PAGE-HEADER-021
  it('shows ClassificationBadge "Not classified" with no score for a draft not yet scored', async () => {
    const record = ownDraft();
    expect(record.score).toBeNull();
    await open({ role: 'qas', records: [record] });
    expectHeaderHas('Not classified');
    expect(headerText()).not.toMatch(/\d+\.\d%/);
    expect(headerText()).not.toContain(squash('Not scored'));
  });

  // @spec MDATA-READ-029
  it('shows the current Care Navigator name with "recorded as {snapshot name}" when the names differ', async () => {
    await open({ role: 'qa_lead', records: [submittedForReview()], careNavigators: [careNavigatorRecord('Test Navigator Renamed')] });
    const main = squash(mainRegion().textContent);
    expect(main).toContain(squash('Test Navigator Renamed'));
    expect(main).toContain(squash('recorded as Test Navigator One'));

    await reopenAs({ role: 'qa_lead', records: [submittedForReview()], careNavigators: [careNavigatorRecord('Test Navigator One')] });
    expect(squash(mainRegion().textContent)).toContain(squash('Test Navigator One'));
    expect(squash(mainRegion().textContent)).not.toContain(squash('recorded as'));
  });
});

// ---------------------------------------------------------------------------

describe('the whole projection', () => {
  // @spec EVAL-PAGE-001
  it('shows the header, scoring, flags, comment, decisions with instructions, rework rounds, coaching attempts, closure, corrections and SLA attempts', async () => {
    const record = fullClosedRecord();
    await open({ role: 'program_director', records: [record] });
    expect(pageHeader()).not.toBeNull();
    const left = pageColumns().record;
    expect(left, 'the record column').not.toBeNull();
    const text = squash(left.textContent);
    for (const part of [
      'RF-04',
      TEXT.l2Comment,
      TEXT.overallComment,
      TEXT.instructions,
      TEXT.firstReturnReason,
      TEXT.coachingNotes,
      TEXT.coachingCorrective,
      TEXT.priorCoachingNotes,
      TEXT.priorCoachingReturnReason,
      TEXT.closureComment,
      TEXT.encounterCorrectionReason,
    ]) {
      expect(text, part).toContain(squash(part));
    }
    for (const id of ['summary', 'decision', 'rework-reason', 'coaching', 'reopening', 'sla']) {
      expect(left.querySelector(`#${id}`), id).not.toBeNull();
    }
  });

  // @spec EVAL-PAGE-001
  it('shows every rework round with its reason and one SLA attempts row per attempt', async () => {
    const base = fullClosedRecord();
    const [returned, resubmitted] = base.reworkHistory;
    const record = fullClosedRecord({
      versionCount: 3,
      reworkHistory: [
        returned,
        resubmitted,
        { ...returned, id: returned.id.replace(/0$/, '2'), round: 2, returnReason: TEXT.secondReturnReason, returnedAtIso: '2026-10-05T15:00:00.000Z', returnedVersionNumber: 2 },
        { ...resubmitted, id: resubmitted.id.replace(/1$/, '3'), round: 2, resubmittedAtIso: '2026-10-05T16:00:00.000Z', resubmittedVersionNumber: 3 },
      ],
    });
    await open({ role: 'program_director', records: [record] });
    const rounds = pageColumns().record.querySelector('#rework-reason');
    for (const reason of [TEXT.firstReturnReason, TEXT.secondReturnReason]) expect(squash(rounds.textContent), reason).toContain(squash(reason));
    const sla = pageColumns().record.querySelector('#sla');
    const rows = [...sla.querySelectorAll('tbody tr')].filter((tr) => !tr.querySelector('th[scope="colgroup"]'));
    expect(rows).toHaveLength(record.slaAttempts.length);
  });

  // @spec EVAL-PAGE-001
  it('shows reopenings with their reason', async () => {
    await open({ role: 'qa_lead', records: [reopenedRecord()] });
    const section = pageColumns().record?.querySelector('#reopening');
    expect(section, 'the corrections and reopenings section').not.toBeNull();
    expect(squash(section.textContent)).toContain(squash(TEXT.reopenReason));
  });

  // @spec EVAL-PAGE-002
  it('applies no field-level restriction: every reader of the same projection sees the same record', async () => {
    const record = fullClosedRecord();
    const texts = [];
    for (const [i, role] of ['qa_lead', 'ops_personnel', 'program_director', 'administrator'].entries()) {
      if (i === 0) await open({ role, records: [record] });
      else await reopenAs({ role, records: [record] });
      const left = pageColumns().record;
      expect(left, role).not.toBeNull();
      texts.push([role, squash(left.textContent)]);
      expect(headerText(), `${role} sees the MRN the server sent`).toContain(squash(MRN));
    }
    for (const [role, text] of texts.slice(1)) expect(text, role).toBe(texts[0][1]);
  });
});

// ---------------------------------------------------------------------------

describe('the stage stepper on the page', () => {
  /** outerHTML with React's generated IDs removed, which differ between two renders. */
  const stable = (el) => (el?.outerHTML ?? '').replace(/«[^»]*»|:r[0-9a-z]+:|_r_[0-9a-z]+_/g, '');

  // @spec UI-PAGE-STEP-043
  it('replaces only the stepper on a stage data error: header, record column and timeline render as they would without it', async () => {
    const record = withOperations();
    await open({ role: 'ops_lead', records: [record] });
    const healthy = { header: stable(pageHeader()), record: stable(pageColumns().record), side: stable(pageColumns().side) };
    expect(stageStepper()).not.toBeNull();

    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    stepError.value = { kind: 'multiple_open_attempts', attemptIds: [record.activeAttempt.attemptId ?? record.activeAttempt.id] };
    await reopenAs({ role: 'ops_lead', records: [record] });
    expect(stable(pageHeader())).toBe(healthy.header);
    expect(stable(pageColumns().record)).toBe(healthy.record);
    expect(stable(pageColumns().side)).toBe(healthy.side);
    expect(squash(mainRegion().textContent)).toContain(squash(`Stage timing for ${EVAL_ID} is inconsistent. Report it to an Administrator.`));
    expect(mainRegion().querySelector('ol[aria-label="Stages"]')).toBeNull();
  });

  // @spec UI-PAGE-STEP-050
  it('shows the allowance meter once, on the current stepper step, and never on the header SlaChip', async () => {
    await open({ role: 'ops_lead', records: [withOperations()] });
    const meters = mainRegion().querySelectorAll('[data-slot="sla-meter"]');
    expect(meters).toHaveLength(1);
    expect(meters[0].closest('li[aria-current="step"]')).not.toBeNull();
    const headerChip = pageHeader().querySelector('[data-slot="sla-chip"]');
    expect(headerChip, 'the header SlaChip').not.toBeNull();
    expect(headerChip.querySelector('[data-slot="sla-meter"]')).toBeNull();
  });
});

describe('record guard and read failures', () => {
  function guardLinks() {
    return within(mainRegion())
      .queryAllByRole('link')
      .map((a) => a.getAttribute('href'));
  }

  // @spec UI-NAV-GUARD-005, UI-NAV-ROUTE-038
  it('shows the record guard with a link to My Work when the read returns 404 NOT_FOUND on a first page', async () => {
    await open({ role: 'qa_lead', responders: { 'EV-4040': replyError(404, 'NOT_FOUND', 'Evaluation not found.') } });
    expect(squash(mainRegion().textContent)).toContain(squash(GUARD_MESSAGE));
    expect(guardLinks()).toContain('#/work');
    expect(pageH1s().some((h) => squash(h.textContent) === 'EV-4040')).toBe(false);
  });

  // @spec UI-NAV-GUARD-005, UI-NAV-ROUTE-038
  it('links back to the route the user came from in this tab', async () => {
    const p = await open({ role: 'qa_lead', hash: '#/evaluations', responders: { 'EV-4040': replyError(404, 'NOT_FOUND', 'Evaluation not found.') } });
    await p.navigateTo('#/evaluations/EV-4040');
    expect(squash(mainRegion().textContent)).toContain(squash(GUARD_MESSAGE));
    expect(guardLinks()).toContain('#/evaluations');
  });

  // @spec UI-NAV-GUARD-006
  it('shows the record guard when the read returns 403 FORBIDDEN, with the link back or to My Work', async () => {
    const forbidden = () => replyError(403, 'FORBIDDEN', 'You cannot read this evaluation.');
    await open({ role: 'ops_personnel', responders: { 'EV-4030': [forbidden(), forbidden(), forbidden()] } });
    expect(squash(mainRegion().textContent)).toContain(squash(GUARD_MESSAGE));
    expect(squash(mainRegion().textContent)).not.toContain(squash('You cannot read this evaluation.'));
    expect(guardLinks()).toContain('#/work');

    const p = await reopenAs({ role: 'ops_personnel', hash: '#/evaluations', responders: { 'EV-4030': [forbidden(), forbidden(), forbidden()] } });
    await p.navigateTo('#/evaluations/EV-4030');
    expect(squash(mainRegion().textContent)).toContain(squash(GUARD_MESSAGE));
    expect(guardLinks()).toContain('#/evaluations');
  });

  // @spec UI-PAGE-LOAD-001
  it('shows only skeleton blocks while the first read of the record is in flight', async () => {
    const record = submittedForReview();
    const pending = deferred();
    await open({ role: 'qa_lead', records: [record], responders: { [EVAL_ID]: pending } });
    const main = mainRegion();
    expect(main.querySelector('[data-slot="skeleton"]'), 'skeleton blocks').not.toBeNull();
    expect(main.querySelector('#summary')).toBeNull();
    expect(main.querySelector('#timeline')).toBeNull();
    expect(within(main).queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(squash(main.textContent)).not.toContain(squash(GUARD_MESSAGE));

    await act(async () => {
      pending.release(reply(200, { data: record, meta: { storeEpoch: STORE_EPOCH, storeRev: 42 } }));
    });
    await settle(40);
    expect(mainRegion().querySelector('#summary'), 'the record after the read').not.toBeNull();
    expect(mainRegion().querySelector('[data-slot="skeleton"]')).toBeNull();
  });

  // @spec UI-PAGE-LOAD-002, UI-PAGE-LOAD-003
  it('shows an error with Retry when the first read fails, and Retry reads the record again and renders it', async () => {
    const message = 'The evaluation could not be read. Nothing was changed.';
    const failure = () => replyError(500, 'INTERNAL_ERROR', message);
    const record = submittedForReview();
    const p = await open({ role: 'qa_lead', records: [record], responders: { [EVAL_ID]: [failure(), failure(), failure()] } });
    expect(within(mainRegion()).getByText(message, { exact: true })).toBeInTheDocument();
    expect(within(mainRegion()).getByRole('button', { name: 'Copy request ID' })).toBeInTheDocument();
    expect(mainRegion().querySelector('#summary')).toBeNull();
    expect(mainRegion().querySelector('[data-slot="skeleton"]'), 'a load error shows no skeleton').toBeNull();

    const reads = p.recordRequests().length;
    p.server.queues.set(EVAL_ID, []);
    await act(async () => {
      fireEvent.click(within(mainRegion()).getByRole('button', { name: 'Retry' }));
    });
    await settle(40);
    expect(p.recordRequests().length).toBeGreaterThan(reads);
    expect(mainRegion().querySelector('#summary'), 'the record after Retry').not.toBeNull();
    expect(within(mainRegion()).queryByText(message, { exact: true })).toBeNull();
  });

  // @spec UI-PAGE-LOAD-002
  it('shows the read error with Retry, not the record guard, when the first read fails at the network level', async () => {
    await open({ role: 'program_director', responders: { 'EV-5001': [networkError(), networkError(), networkError()] } });
    expect(within(mainRegion()).getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(squash(mainRegion().textContent)).not.toContain(squash(GUARD_MESSAGE));
    expect(mainRegion().querySelector('#summary')).toBeNull();
  });

  // @spec UI-PAGE-LOAD-004
  it('keeps the record with a StaleMarker and Retry when a background refetch fails, and shows no skeleton', async () => {
    const record = withOperations();
    const p = await open({ role: 'qa_lead', records: [record] });
    expect(mainRegion().querySelector('#summary')).not.toBeNull();

    const failure = () => replyError(500, 'INTERNAL_ERROR', 'The evaluation could not be read.');
    p.server.queues.set(EVAL_ID, [failure(), failure(), failure()]);
    await p.replaceRecord({ ...record, version: record.version + 1, updatedAtIso: '2026-10-08T16:05:00.000Z' });
    await settle(40);

    expect(mainRegion().querySelector('#summary'), 'the record stays').not.toBeNull();
    expect(squash(mainRegion().textContent)).toContain(squash('Not up to date since'));
    expect(within(mainRegion()).getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(mainRegion().querySelector('[data-slot="skeleton"]')).toBeNull();
    const marker = [...within(mainRegion()).getAllByRole('status')].find((el) => squash(el.textContent).includes(squash('Not up to date since')));
    expect(marker, 'the StaleMarker').toBeTruthy();
    const { parent } = pageColumns();
    expect(precedes(marker, parent), 'above the columns').toBe(true);
    expect(parent.contains(marker)).toBe(false);
  });

  // @spec UI-NAV-FORCED-002, UI-NAV-FORCED-004
  it('moves through the forced navigation with the reason toast when a background re-read finds the open evaluation gone and no form is dirty', async () => {
    const record = withOperations();
    const p = await open({ role: 'qa_lead', records: [record] });
    expect(mainRegion().querySelector('#summary')).not.toBeNull();
    const hash = window.location.hash;

    const gone = () => replyError(404, 'NOT_FOUND', 'Evaluation not found.');
    p.server.queues.set(EVAL_ID, [gone(), gone(), gone()]);
    await p.replaceRecord({ ...record, version: record.version + 1, updatedAtIso: '2026-10-08T16:05:00.000Z' });
    await settle(40);

    expect(squash(mainRegion().textContent)).toContain(squash(GUARD_MESSAGE));
    expect(mainRegion().querySelector('#summary')).toBeNull();
    expect(window.location.hash).toBe(hash);
    const toast = screen
      .queryAllByText(GUARD_MESSAGE, { exact: false })
      .find((el) => el.closest('[role="status"], [role="alert"]') && !mainRegion().contains(el));
    expect(toast, 'the reason toast').toBeDefined();
  });

  // @spec UI-PAGE-ERR-001
  it('branches on error.code only, not on the HTTP status or the message', async () => {
    await open({ role: 'qa_lead', responders: { 'EV-4031': [replyError(403, 'NOT_FOUND', 'Gone.'), replyError(403, 'NOT_FOUND', 'Gone.')] } });
    expect(squash(mainRegion().textContent)).toContain(squash(GUARD_MESSAGE));

    const failure = () => replyError(404, 'INTERNAL_ERROR', 'The evaluation could not be read. Nothing was changed.');
    await reopenAs({ role: 'qa_lead', responders: { 'EV-4041': [failure(), failure(), failure()] } });
    expect(squash(mainRegion().textContent)).toContain(squash('The evaluation could not be read. Nothing was changed.'));
    expect(squash(mainRegion().textContent)).not.toContain(squash(GUARD_MESSAGE));
  });

  // @spec UI-PAGE-ERR-002, UI-PAGE-ERR-003
  it('shows a failed read error.message as written and offers details.requestId for copy', async () => {
    const message = 'The evaluation could not be read. Try again in a moment.';
    const failure = () => replyError(500, 'INTERNAL_ERROR', message);
    const clipboard = stubClipboard();
    try {
      await open({ role: 'program_director', responders: { 'EV-5000': [failure(), failure(), failure()] } });
      expect(within(mainRegion()).getByText(message, { exact: true })).toBeInTheDocument();
      const copy = within(mainRegion()).getByRole('button', { name: 'Copy request ID' });
      expect(squash(mainRegion().textContent)).toContain('req-internal-error');
      await act(async () => {
        fireEvent.click(copy);
      });
      await settle(10);
      expect(clipboard.writeText).toHaveBeenCalledWith('req-internal-error');
    } finally {
      clipboard.restore();
    }
  });
});

// ---------------------------------------------------------------------------
// Sub-slice 3e residuals. EVAL-COACH-006, the oversight half (evaluation-page
// design, Header: "Draft in progress" beside the StatusPill while the
// coachingResponse is a saved draft), and the request ID on every read failure
// (Loading and Read Failures; Decisions row "Request ID on every read
// failure"; UI-PAGE-ERR-003).

describe('a saved coaching draft in the header', () => {
  const draft = (savedAtIso) => ({
    id: 'HIS-01JA4M3Z8K0000000000000041',
    attemptNumber: 1,
    status: 'draft',
    notes: savedAtIso ? 'Listened to the call together.' : null,
    correctiveAction: null,
    expectedImprovement: null,
    coachingDeliveredDate: null,
    supportingNotes: null,
    careNavigatorResponse: null,
    savedAtIso,
    submittedAtIso: null,
    submittedByUserId: null,
  });

  // @spec EVAL-COACH-006
  it('shows "Draft in progress" beside the status for a lead while the coaching draft is saved, never "Returned"', async () => {
    await open({ role: 'ops_lead', records: [withOperations({ coachingResponse: draft('2026-10-05T15:30:00.000Z') })] });
    expectHeaderHas('Draft in progress');
    expect(headerText()).not.toMatch(/Returned/);
  });

  // @spec EVAL-COACH-006
  it('shows no label while the coaching response has never been saved', async () => {
    await open({ role: 'qa_lead', records: [withOperations({ coachingResponse: draft(null) })] });
    expect(headerText()).not.toContain('Draft in progress');
  });
});

describe('request ID on every read failure', () => {
  // @spec UI-PAGE-LOAD-005, UI-PAGE-ERR-003
  it('offers the failed read\'s request ID with Copy request ID on the record guard for 404 and 403', async () => {
    const clipboard = stubClipboard();
    try {
      await open({ role: 'qa_lead', responders: { 'EV-4040': replyError(404, 'NOT_FOUND', 'Evaluation not found.') } });
      expect(squash(mainRegion().textContent)).toContain(squash(GUARD_MESSAGE));
      expect(squash(mainRegion().textContent)).toContain(squash('Request ID req-not-found'));
      await act(async () => {
        fireEvent.click(within(mainRegion()).getByRole('button', { name: 'Copy request ID' }));
      });
      expect(clipboard.writeText).toHaveBeenCalledWith('req-not-found');

      const forbidden = () => replyError(403, 'FORBIDDEN', 'You cannot read this evaluation.');
      await reopenAs({ role: 'ops_personnel', responders: { 'EV-4030': [forbidden(), forbidden(), forbidden()] } });
      expect(squash(mainRegion().textContent)).toContain(squash('Request ID req-forbidden'));
    } finally {
      clipboard.restore();
    }
  });

  // @spec UI-PAGE-LOAD-006, UI-PAGE-ERR-003
  it('offers the failed refetch\'s request ID with Copy request ID on the StaleMarker', async () => {
    const record = withOperations();
    const p = await open({ role: 'qa_lead', records: [record] });
    const failure = () => replyError(500, 'INTERNAL_ERROR', 'The evaluation could not be read.');
    p.server.queues.set(EVAL_ID, [failure(), failure(), failure()]);
    await p.replaceRecord({ ...record, version: record.version + 1, updatedAtIso: '2026-10-08T16:05:00.000Z' });
    await settle(40);
    const marker = [...within(mainRegion()).getAllByRole('status')].find((el) => squash(el.textContent).includes(squash('Not up to date since')));
    expect(marker, 'the StaleMarker').toBeTruthy();
    expect(squash(marker.textContent)).toContain(squash('Request ID req-internal-error'));
    expect(within(marker).getByRole('button', { name: 'Copy request ID' })).toBeInTheDocument();
  });
});
