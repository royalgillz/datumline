// App-level test for the Rubric results section of a draft's read view
// (sub-slice 10b, decision G252): a never-submitted or deleted draft has no
// version snapshot, so src/evaluation/RecordColumn.jsx names each rubric
// from the bootstrap rubric library and weighs it from the program's current
// draft configuration (the bootstrap program's `rubrics[]`), under the note
// "Current configuration", with the code alone for a rubric the library no
// longer holds.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Record
// Column, Rubric results row; Decisions "Rubric names in a draft's read
// view").
//
// The bootstrap fixture holds no rubric and no program weights, so
// bootstrapWithDirectory is wrapped to add them.
//
// Vitest project 'ui' (jsdom), fake timers at START_ISO. Test data only:
// every name and ID is fictional.

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { result, validContent } from '../../helpers/server/eval-domain-fixtures.js';
import { closeEvaluationPage, deletedDraft, mainRegion, openEvaluationPage, squash } from '../../helpers/ui/evaluation-projections.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';

vi.mock('../../helpers/ui/work-item-fixtures.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    bootstrapWithDirectory: (...args) => {
      const body = actual.bootstrapWithDirectory(...args);
      body.data.rubrics = [
        { id: 'RUB-01TESTRUBRIC0000000000001', code: 'L1', name: 'Library greeting', status: 'active', deleted: null },
        { id: 'RUB-01TESTRUBRIC0000000000002', code: 'L2', name: 'Library needs', status: 'active', deleted: null },
      ];
      body.data.programs = body.data.programs.map((p) => ({
        ...p,
        rubrics: [
          { rubricCode: 'L1', weight: 60 },
          { rubricCode: 'L2', weight: 40 },
        ],
      }));
      return body;
    },
  };
});

vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeEvaluationPage();
});

describe('a draft read view without a version snapshot', () => {
  // @spec UI-PAGE-RECORD-044
  it('names rubrics from the bootstrap library, weighs them from the program configuration under "Current configuration", and shows the code alone for a rubric no longer in the library', async () => {
    const content = validContent({ results: { L1: result(4), L2: result(2), L7: result(3) }, flags: {}, overallComment: null });
    await openEvaluationPage({ role: 'administrator', records: [deletedDraft({ content })] });

    const section = mainRegion().querySelector('#rubric-results');
    expect(section, 'the Rubric results section').not.toBeNull();
    const text = squash(section.textContent);
    expect(text).toContain(squash('Current configuration'));
    const rows = [...section.querySelectorAll('li')].map((li) => squash(li.textContent));
    expect(rows.find((r) => r.includes('L1'))).toContain(squash('L1 Library greeting'));
    expect(rows.find((r) => r.includes('L1'))).toContain(squash('Weight 60%'));
    expect(rows.find((r) => r.includes('L2'))).toContain(squash('L2 Library needs'));
    expect(rows.find((r) => r.includes('L2'))).toContain(squash('Weight 40%'));
    const removed = rows.find((r) => r.includes('L7'));
    expect(removed, 'the rubric the library no longer holds').toBeDefined();
    expect(removed).not.toContain('Weight');
    expect(removed.startsWith(squash('L7'))).toBe(true);
  });
});
