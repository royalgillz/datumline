// App-level tests for the evaluation page banners, src/evaluation/PageBanners.jsx
// inside src/evaluation/EvaluationPage.jsx (sub-slice 3d, area D6): the
// slice-3 banners (deleted, reopened, rework in progress per decision G51,
// earlier-step notification) in priority order and kept while their condition
// holds; a live record change on a clean page replaced silently, announced
// politely and passed through pageModeFor; and the forced move when the
// record stops being visible while no form is dirty.
//
// Staged under tests/_pending/unit/evaluation/; the 3d pre-flight moves it to
// tests/unit/evaluation/, so the imports below are relative to that final
// place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md
// (Banners: the priority table and texts; "When the record changes and no
// form is dirty ... the page takes the new version silently, re-runs
// pageModeFor, and announces 'EV-1034 updated' politely"), the evaluation
// workflow design (administrativeReopenings, closure, the latest version view
// with `reworkInProgress: true`, EVAL-REOPEN-011), the data-platform design
// (`deleted: { atIso, byUserId, reason }`; change refs, `revoked` with no
// version) and the shell-and-navigation design (Forced navigation: with no
// dirty form the move happens at once with a toast giving the reason; the
// destination shows "This record is not available to you").
//
// The App is the black box (tests/helpers/ui/evaluation-projections.js
// openEvaluationPage). Fake timers at START_ISO (Thursday 2026-10-08 12:00
// EDT). The changed-by-someone-else banner needs a dirty form and ships in
// slice 4; it is not tested here.
//
// DOM contract the tests rely on:
//   - each banner is a Banner primitive in main: role "alert" for the danger
//     variant, role "status" otherwise (bannerContaining() of the helper);
//   - dates read in the "Oct 6, 2026" form; names come from the bootstrap
//     user directory; the reopening destination reads as its STAGE_LABELS
//     label ("QA Lead Review", "QAS Rework");
//   - the earlier-step banner names the status by its STATUS_LABELS label,
//     long or short form;
//   - the polite announcement is text in an element with aria-live="polite"
//     or role="status";
//   - the forced-move toast is an info toast with a "Dismiss notification"
//     button (Toast primitive).
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is
// fictional.

import { render, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { PageBanners } from '../../../src/evaluation/PageBanners.jsx';
import { STAGE_LABELS, STATUS_LABELS, label } from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { advance } from '../../helpers/server/boot-fake-api.js';
import {
  bannerContaining,
  closeEvaluationPage,
  deletedDraft,
  EVAL_ID,
  GUARD_MESSAGE,
  mainRegion,
  openEvaluationPage,
  pageColumns,
  pageH1s,
  PEOPLE,
  politeTexts,
  precedes,
  reopenedAndClosedAgain,
  reopenedRecord,
  reopenedToRework,
  reworkInProgress,
  squash,
  submittedForReview,
  TEXT,
  withOperations,
} from '../../helpers/ui/evaluation-projections.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

// The real pageModeFor, wrapped so a test can see which record versions the page passed to it.
vi.mock('../../../src/evaluation/pageMode.js', async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, pageModeFor: vi.fn(real.pageModeFor) };
});

// TEXT.deleteReason ends in a full stop, so the banner adds none of its own (UI-PAGE-BANNER-003).
const DELETED_TEXT = `Deleted by ${PEOPLE.administrator.name} on Oct 6, 2026: ${TEXT.deleteReason}`;
const REOPENED_TEXT = (destination) =>
  `Reopened by ${PEOPLE.administrator.name} on Oct 7, 2026 to ${label(STAGE_LABELS, destination)}: ${TEXT.reopenReason}`;
const REWORK_TEXT = (n) => `Rework in progress by ${PEOPLE.qas.name}. You are seeing version ${n} as submitted.`;
const EARLIER_STEP_TEXTS = (status) =>
  [STATUS_LABELS[status].long, STATUS_LABELS[status].short].map((s) => `This notification is about an earlier step. ${EVAL_ID} is now ${s}.`);

function earlierStepBanner(status) {
  for (const text of EARLIER_STEP_TEXTS(status)) {
    const banner = bannerContaining(text);
    if (banner) return banner;
  }
  return null;
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeEvaluationPage();
});

// ---------------------------------------------------------------------------

describe('banner content', () => {
  // @spec UI-PAGE-BANNER-003
  it('shows the danger banner "Deleted by {name} on {date}: {reason}." on a soft-deleted draft', async () => {
    await openEvaluationPage({ role: 'administrator', records: [deletedDraft()] });
    const banner = bannerContaining(DELETED_TEXT);
    expect(banner, DELETED_TEXT).not.toBeNull();
    expect(banner).toHaveAttribute('role', 'alert');
  });

  // @spec UI-PAGE-BANNER-003
  it('adds no closing period after a deletion reason that already ends in one', async () => {
    await openEvaluationPage({ role: 'administrator', records: [deletedDraft()] });
    expect(squash(bannerContaining('Deleted by').textContent).replace(/Restore$/, '')).toBe(squash(DELETED_TEXT));
  });

  // @spec UI-PAGE-BANNER-003
  it('adds one closing period after a deletion reason that has none', async () => {
    const title = () => squash(bannerContaining('Deleted by').textContent).replace(/Restore$/, '');
    const bare = 'Opened twice for the same call';
    await openEvaluationPage({
      role: 'administrator',
      records: [deletedDraft({ deleted: { atIso: '2026-10-06T17:00:00.000Z', byUserId: PEOPLE.administrator.id, reason: bare } })],
    });
    expect(title()).toBe(squash(`Deleted by ${PEOPLE.administrator.name} on Oct 6, 2026: ${bare}.`));
  });

  // EVAL stores the fixed text when the assigned QAS deletes without a reason; quoting it would repeat "Deleted by".
  // @spec UI-PAGE-BANNER-014
  it('leaves the fixed reason of a QAS own delete out of the banner', async () => {
    await openEvaluationPage({
      role: 'administrator',
      records: [deletedDraft({ deleted: { atIso: '2026-10-06T17:00:00.000Z', byUserId: PEOPLE.qas.id, reason: 'Deleted by the assigned QAS.' } })],
    });
    const title = squash(bannerContaining('Deleted by').textContent).replace(/Restore$/, '');
    expect(title).toBe(squash(`Deleted by ${PEOPLE.qas.name} on Oct 6, 2026.`));
  });

  // @spec UI-PAGE-BANNER-005, EVAL-REOPEN-011
  it('shows the info banner with the reopening reason while the reopened cycle is open', async () => {
    await openEvaluationPage({ role: 'qa_lead', records: [reopenedRecord()] });
    const banner = bannerContaining(REOPENED_TEXT('qa_lead_review'));
    expect(banner, REOPENED_TEXT('qa_lead_review')).not.toBeNull();
    expect(banner).toHaveAttribute('role', 'status');
  });

  // @spec UI-PAGE-BANNER-005, EVAL-REOPEN-011
  it('shows no reopened banner once a closure follows the latest reopening', async () => {
    await openEvaluationPage({ role: 'program_director', records: [reopenedAndClosedAgain()] });
    expect(squash(mainRegion().textContent)).toContain(EVAL_ID);
    expect(bannerContaining('Reopened by')).toBeNull();
  });

  // @spec UI-PAGE-BANNER-006
  it('shows the info banner "Rework in progress by {assigned QAS}. You are seeing version {n} as submitted."', async () => {
    const record = reworkInProgress();
    expect(record.currentVersionNumber).toBe(2);
    await openEvaluationPage({ role: 'qa_lead', records: [record] });
    const banner = bannerContaining(REWORK_TEXT(2));
    expect(banner, REWORK_TEXT(2)).not.toBeNull();
    expect(banner).not.toHaveAttribute('role', 'alert');
  });

  // @spec UI-PAGE-BANNER-006
  it('shows no rework banner when the projection does not carry reworkInProgress', async () => {
    const { reworkInProgress: _absent, ...workingCopy } = reworkInProgress();
    await openEvaluationPage({ role: 'qas', records: [workingCopy] });
    expect(bannerContaining('Rework in progress')).toBeNull();
  });

  // @spec UI-PAGE-BANNER-009
  it('shows the earlier-step info banner when the focus region does not exist in the current record', async () => {
    await openEvaluationPage({ role: 'qa_lead', records: [submittedForReview()], hash: `#/evaluations/${EVAL_ID}?focus=coaching` });
    const banner = earlierStepBanner('submitted');
    expect(banner, EARLIER_STEP_TEXTS('submitted').join(' or ')).not.toBeNull();
    expect(banner).toHaveAttribute('role', 'status');
  });

  // @spec UI-PAGE-BANNER-009
  it('shows no earlier-step banner when the focus region exists', async () => {
    await openEvaluationPage({ role: 'qa_lead', records: [submittedForReview()], hash: `#/evaluations/${EVAL_ID}?focus=summary` });
    expect(bannerContaining('This notification is about an earlier step')).toBeNull();
  });
});

// ---------------------------------------------------------------------------

describe('banner order and persistence', () => {
  // @spec UI-PAGE-BANNER-001
  it('orders reopened before rework in progress before the earlier-step banner', async () => {
    await openEvaluationPage({ role: 'qa_lead', records: [reopenedToRework()], hash: `#/evaluations/${EVAL_ID}?focus=coaching` });
    const reopened = bannerContaining(REOPENED_TEXT('qas_rework'));
    const rework = bannerContaining(REWORK_TEXT(2));
    const earlier = earlierStepBanner('returned');
    expect(reopened, 'reopened').not.toBeNull();
    expect(rework, 'rework in progress').not.toBeNull();
    expect(earlier, 'earlier step').not.toBeNull();
    expect(precedes(reopened, rework)).toBe(true);
    expect(precedes(rework, earlier)).toBe(true);
  });

  // @spec UI-PAGE-BANNER-001
  it('orders the deleted banner before the earlier-step banner', async () => {
    await openEvaluationPage({ role: 'administrator', records: [deletedDraft()], hash: `#/evaluations/${EVAL_ID}?focus=decision` });
    const deleted = bannerContaining(DELETED_TEXT);
    const earlier = earlierStepBanner('draft');
    expect(deleted, 'deleted').not.toBeNull();
    expect(earlier, 'earlier step').not.toBeNull();
    expect(precedes(deleted, earlier)).toBe(true);
  });

  // @spec UI-PAGE-BANNER-001
  it('orders all five banners: deleted, reopened, rework in progress, changed remotely, earlier step', () => {
    const evaluation = { ...reopenedToRework(), deleted: { atIso: '2026-10-06T17:00:00.000Z', byUserId: PEOPLE.administrator.id, reason: TEXT.deleteReason } };
    render(
      <main id="main-content">
        <PageBanners
          evaluation={evaluation}
          focusFallback="earlier"
          changedRemotely={{ actorUserId: PEOPLE.qa_lead.id, atIso: '2026-10-08T15:30:00.000Z' }}
          onReviewChanges={() => {}}
        />
      </main>,
    );
    const banners = [
      bannerContaining('Deleted by'),
      bannerContaining('Reopened by'),
      bannerContaining('Rework in progress by'),
      bannerContaining('changed this evaluation at'),
      bannerContaining('This notification is about an earlier step.'),
    ];
    banners.forEach((banner, i) => expect(banner, `banner ${i + 1} of 5`).not.toBeNull());
    for (let i = 0; i < banners.length - 1; i += 1) expect(precedes(banners[i], banners[i + 1]), `banner ${i + 1} before banner ${i + 2}`).toBe(true);
  });

  // @spec UI-PAGE-BANNER-002
  it('keeps a banner while its condition holds and removes it when the condition ends', async () => {
    const first = reworkInProgress({ version: 7 });
    const page = await openEvaluationPage({ role: 'qa_lead', records: [first] });
    expect(bannerContaining(REWORK_TEXT(2))).not.toBeNull();

    await advance(10 * 60_000);
    expect(bannerContaining(REWORK_TEXT(2)), 'no timeout').not.toBeNull();

    await page.replaceRecord(reworkInProgress({ version: 8, updatedAtIso: '2026-10-08T16:05:00.000Z' }));
    expect(bannerContaining(REWORK_TEXT(2)), 'still in rework at version 8').not.toBeNull();

    const resubmitted = submittedForReview({ version: 9, versionCount: 3, reworkHistory: first.reworkHistory });
    await page.replaceRecord(resubmitted);
    expect(bannerContaining('Rework in progress')).toBeNull();
  });
});

// ---------------------------------------------------------------------------

describe('a live change while no form is dirty', () => {
  // @spec UI-PAGE-BANNER-011
  it('replaces the displayed record with the new version without a banner', async () => {
    const page = await openEvaluationPage({ role: 'ops_lead', records: [submittedForReview({ version: 7 })] });
    expect(squash(pageColumns().record?.textContent)).not.toContain(squash(TEXT.instructions));
    const before = page.recordRequests().length;

    await page.replaceRecord(withOperations({ version: 8 }));
    expect(page.recordRequests().length).toBeGreaterThan(before);
    expect(squash(pageColumns().record?.textContent)).toContain(squash(TEXT.instructions));
    const text = squash(mainRegion().textContent);
    expect([STATUS_LABELS.assigned_ops.long, STATUS_LABELS.assigned_ops.short].some((s) => text.includes(squash(s)))).toBe(true);
    expect(text).not.toContain(squash('changed this evaluation'));
    expect(within(mainRegion()).queryByRole('button', { name: /review changes/i })).toBeNull();
  });

  // @spec UI-PAGE-BANNER-012
  it('announces "{evaluation ID} updated" through a polite live region', async () => {
    const page = await openEvaluationPage({ role: 'qa_lead', records: [submittedForReview({ version: 7 })] });
    expect(politeTexts().some((t) => squash(t).includes(squash(`${EVAL_ID} updated`)))).toBe(false);

    await page.replaceRecord(withOperations({ version: 8 }));
    expect(politeTexts().some((t) => squash(t).includes(squash(`${EVAL_ID} updated`)))).toBe(true);
  });

  // @spec UI-PAGE-BANNER-013
  it('applies pageModeFor to the new version', async () => {
    const page = await openEvaluationPage({ role: 'qa_lead', records: [submittedForReview({ version: 7, allowedActions: ['closeNotEscalated'] })] });
    const { pageModeFor } = await import('../../../src/evaluation/pageMode.js');
    expect(vi.isMockFunction(pageModeFor)).toBe(true);
    expect(pageModeFor.mock.calls.some(([r]) => r?.id === EVAL_ID && r?.version === 7)).toBe(true);
    expect(pageModeFor.mock.calls.some(([r]) => r?.version === 8)).toBe(false);

    await page.replaceRecord(withOperations({ version: 8, allowedActions: [] }));
    const call = pageModeFor.mock.calls.find(([r]) => r?.id === EVAL_ID && r?.version === 8);
    expect(call, 'pageModeFor received version 8').toBeDefined();
    expect(call[0].status).toBe('assigned_ops');
  });

  // @spec UI-PAGE-KEEP-010, DATA-LIVE-024
  it('moves the user through the forced navigation when the record is revoked', async () => {
    const page = await openEvaluationPage({ role: 'ops_personnel', records: [withOperations()] });
    expect(squash(pageH1s()[0]?.textContent)).toBe(EVAL_ID);

    await page.revoke(EVAL_ID);
    expect(squash(mainRegion().textContent)).toContain(squash(GUARD_MESSAGE));
    expect(pageH1s().some((h) => squash(h.textContent) === EVAL_ID)).toBe(false);
    // No form is dirty: the move happens at once with a toast giving the reason, and no dialog.
    expect(document.querySelectorAll('[role="dialog"], [role="alertdialog"]')).toHaveLength(0);
    expect(within(document.body).getAllByRole('button', { name: 'Dismiss notification' }).length).toBeGreaterThan(0);
  });
});
