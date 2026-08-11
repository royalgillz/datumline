// The `reopening` focus in score mode (sub-slice 10b, area Z; G251): when an
// Administrator reopening to QAS Rework opened the current round, the scoring
// form's rework banner names that reopening and its reason, so the
// `evaluation_reopened` notification (focus `reopening`) lands on the banner
// instead of opening at summary with the earlier-step note.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Record
// Column: focus keys in `score` mode, and the Decisions row "The reopening
// focus in score mode").
//
// Vitest project 'ui'. Test data only.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { mainRegion } from '../../helpers/ui/evaluation-projections.js';
import { openReworkForm, returnedEvaluation, reworkBanner } from '../helpers/rework-fixtures.js';
import { closeScoringForm, scoringFormRoot, settle } from '../helpers/scoring-fixtures.js';
import { advance } from '../../helpers/server/boot-fake-api.js';

vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

afterEach(() => {
  vi.restoreAllMocks();
  closeScoringForm();
});

describe('the reopening focus in score mode', () => {
  // @spec UI-PAGE-RECORD-045
  it('lands focus=reopening on the rework banner of a round an Administrator reopening opened, without the earlier-step note', async () => {
    const record = returnedEvaluation({ origin: 'administrator_reopening' });
    await openReworkForm({ record, hash: `#/evaluations/${record.id}?focus=reopening` });
    await advance(10);
    await settle(10);

    const banner = reworkBanner();
    expect(banner, 'the rework banner #rework-reason').not.toBeNull();
    expect(scoringFormRoot(), 'the scoring form hosts the returned record').not.toBeNull();
    expect(banner.hasAttribute('data-highlighted'), '#rework-reason is highlighted').toBe(true);
    expect(banner.contains(document.activeElement), 'keyboard focus is in the banner').toBe(true);
    expect(mainRegion().textContent).not.toMatch(/This notification is about an earlier step/);
    expect(mainRegion().textContent).not.toContain('The link pointed to a section that does not exist.');
  });
});
