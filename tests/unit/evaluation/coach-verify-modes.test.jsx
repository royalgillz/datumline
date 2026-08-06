// App-level tests for the evaluation page in `coach` and `verify` mode (build
// slice 6, sub-slice 6a, area A2): src/evaluation/EvaluationPage.jsx adds
// `coach` and `verify` to `HOSTED_PANEL_MODES`, mounting the coaching panel
// (src/evaluation/panels/CoachingPanel.jsx) and the verification panel
// (src/evaluation/panels/VerificationPanel.jsx) in the right column. Covered
// here: the record left and the panel right in each mode, each panel's
// heading, and the record sections staying the projection's in both modes.
//
// Staged under tests/_pending/slice6/unit/evaluation/; the 6a pre-flight
// moves it to tests/unit/evaluation/ by removing the `_pending/slice6/`
// segment (G147), so the imports below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Page
// Modes table rows 3 and 4: `verify` puts the record left and the
// verification panel right, `coach` the record left and the coaching panel
// right; Action Panels item 1: the headings "Coaching for {Care Navigator
// name}" and "Verify coaching"; Record Column) and decisions G134 and G139
// in docs/research/slice6/decisions-6.md.
//
// DOM contract (design-fixed): each panel root carries `data-shortcut-region`
// and holds its h2; record regions keep their element IDs (`summary`,
// `decision`, `rework-reason`, `coaching`, `verification`, `reopening`,
// `sla`), as the slice-5 review-mode tests read them.
//
// Partial in 6a: UI-PAGE-PANEL-002 (the pipeline side panel's verification
// heading, 6c); UI-PAGE-MODE-016 is [x] (with 5c's review side-panel half and
// the 5b review-mode test).
//
// The App is the black box (tests/unit/helpers/scoring-fixtures.js
// openScoringForm), fake timers at START_ISO (Thursday 2026-10-08 12:00
// EDT). The Care Navigator of every record is "Test Navigator One", both in
// `content.careNavigatorNameSnapshot` and in the bootstrap's MDATA record.
// Records come from tests/helpers/ui/coaching-projections.js.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { pageModeFor } from '../../../src/evaluation/pageMode.js';
import { SHORTCUT_REGION_ATTR } from '../../../src/shell/shortcuts.js';
import { coachEntries, coachingDelivered, coachingRevision, submittedResponse, verifyEntries } from '../../helpers/ui/coaching-projections.js';
import { mainRegion, squash } from '../../helpers/ui/evaluation-projections.js';
import { closeScoringForm, EVAL_ID, openScoringForm, settle } from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const HASH = `#/evaluations/${EVAL_ID}`;
const CN_NAME = 'Test Navigator One';
const COACHING_HEADING = `Coaching for ${CN_NAME}`;
const VERIFY_HEADING = 'Verify coaching';
const RECORD_SECTION_IDS = ['summary', 'decision', 'rework-reason', 'coaching', 'verification', 'reopening', 'sla'];

afterEach(() => {
  closeScoringForm();
});

async function open(record, role) {
  const page = await openScoringForm({ role, hash: HASH, records: [record] });
  await settle(40);
  return page;
}

/** The panel root: the `data-shortcut-region` element holding the h2 named `name`. */
function panelNamed(name) {
  const heading = within(mainRegion()).queryByRole('heading', { level: 2, name });
  return heading?.closest(`[${SHORTCUT_REGION_ATTR}]`) ?? null;
}

function lowestCommonAncestor(a, b) {
  let node = a?.parentElement ?? null;
  while (node && !node.contains(b)) node = node.parentElement;
  return node;
}

/** The record is left of the panel: two different children of their common ancestor, the record's first. */
function expectRecordLeftPanelRight(panel) {
  const summary = mainRegion().querySelector('#summary');
  expect(summary, 'the record').not.toBeNull();
  const parent = lowestCommonAncestor(summary, panel);
  const recordColumn = [...parent.children].find((child) => child.contains(summary));
  const panelColumn = [...parent.children].find((child) => child.contains(panel));
  expect(recordColumn).toBeDefined();
  expect(panelColumn).toBeDefined();
  expect(recordColumn).not.toBe(panelColumn);
  expect(Boolean(recordColumn.compareDocumentPosition(panelColumn) & Node.DOCUMENT_POSITION_FOLLOWING), 'the record column comes first').toBe(true);
  expect(recordColumn.contains(panel)).toBe(false);
  expect(panel.querySelector('#summary'), 'the record is outside the panel').toBeNull();
}

const presentSections = () => RECORD_SECTION_IDS.filter((id) => mainRegion().querySelector(`#${id}`));

// ---------------------------------------------------------------------------

describe('coach mode', () => {
  // @spec UI-PAGE-MODE-013
  it('renders the record in the left column and the coaching panel in the right column', async () => {
    const record = coachingRevision({ allowedActions: coachEntries() });
    expect(pageModeFor(record)).toBe('coach');
    await open(record, 'ops_personnel');
    const panel = panelNamed(COACHING_HEADING);
    expect(panel, 'the coaching panel').not.toBeNull();
    expectRecordLeftPanelRight(panel);
    expect(panelNamed(VERIFY_HEADING), 'no verification panel').toBeNull();
  });

  // @spec UI-PAGE-PANEL-002
  it('starts the coaching panel with the heading "Coaching for {Care Navigator name}"', async () => {
    await open(coachingRevision({ allowedActions: coachEntries() }), 'ops_personnel');
    const panel = panelNamed(COACHING_HEADING);
    expect(panel, 'the coaching panel').not.toBeNull();
    const [first] = within(panel).getAllByRole('heading');
    expect(first.tagName).toBe('H2');
    expect(squash(first.textContent)).toBe(squash(COACHING_HEADING));
  });

  // @spec UI-PAGE-MODE-016
  it('renders every record section of the projection in coach mode, the same sections a read-mode reader sees', async () => {
    const coachable = coachingRevision({ allowedActions: coachEntries() });
    await open(coachable, 'ops_personnel');
    expect(panelNamed(COACHING_HEADING), 'the coaching panel').not.toBeNull();
    const coachSections = presentSections();
    expect(coachSections).toEqual(expect.arrayContaining(['summary', 'decision', 'coaching', 'sla']));

    closeScoringForm();
    const readOnly = { ...coachable, allowedActions: [] };
    expect(pageModeFor(readOnly)).toBe('read');
    await open(readOnly, 'program_director');
    expect(panelNamed(COACHING_HEADING)).toBeNull();
    expect(presentSections()).toEqual(coachSections);
  });
});

describe('verify mode', () => {
  // @spec UI-PAGE-MODE-012
  it('renders the record in the left column and the verification panel in the right column', async () => {
    const record = coachingDelivered({ allowedActions: verifyEntries() });
    expect(pageModeFor(record)).toBe('verify');
    await open(record, 'qa_lead');
    const panel = panelNamed(VERIFY_HEADING);
    expect(panel, 'the verification panel').not.toBeNull();
    expectRecordLeftPanelRight(panel);
    expect(panelNamed(COACHING_HEADING), 'no coaching panel').toBeNull();
  });

  // @spec UI-PAGE-PANEL-002
  it('starts the verification panel with the heading "Verify coaching"', async () => {
    await open(coachingDelivered({ allowedActions: verifyEntries() }), 'qa_lead');
    const panel = panelNamed(VERIFY_HEADING);
    expect(panel, 'the verification panel').not.toBeNull();
    const [first] = within(panel).getAllByRole('heading');
    expect(first.tagName).toBe('H2');
    expect(squash(first.textContent)).toBe(squash(VERIFY_HEADING));
  });

  // @spec UI-PAGE-MODE-016
  it('renders every record section of the projection in verify mode, the same sections a read-mode reader sees', async () => {
    // A second attempt under verification, with the first returned: decisions, coaching history and SLA attempts.
    const earlier = coachingRevision().coachingHistory;
    const verifiable = coachingDelivered({ allowedActions: verifyEntries(), coachingHistory: earlier, coachingResponse: submittedResponse(2) });
    await open(verifiable, 'qa_lead');
    expect(panelNamed(VERIFY_HEADING), 'the verification panel').not.toBeNull();
    const leadSections = presentSections();
    expect(leadSections).toEqual(expect.arrayContaining(['summary', 'decision', 'coaching', 'sla']));

    closeScoringForm();
    const readOnly = { ...verifiable, allowedActions: [] };
    expect(pageModeFor(readOnly)).toBe('read');
    await open(readOnly, 'program_director');
    expect(panelNamed(VERIFY_HEADING)).toBeNull();
    expect(presentSections()).toEqual(leadSections);
  });
});
