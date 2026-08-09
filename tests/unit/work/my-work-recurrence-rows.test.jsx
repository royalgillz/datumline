// App-level tests of the recurrence case rows of My Work (build slice 8,
// sub-slice 8, area A8; decisions G180 and G194): the three recurrence case
// items UI-WORK defines (a QA Lead's "Act on case", an Operational Lead's
// "Log completion evidence", a Program Director's "Review routed case") render
// as UI-WORK defines them, titled by the case label, and each opens the
// recurrence case page, where the case action panel offers the action the
// item promised (the Program Director's attention-only item opens the page
// with no panel).
//
// Staged under tests/_pending/slice8/unit/work/; the sub-slice 8 pre-flight
// moves it to tests/unit/work/, so the relative imports below are written for
// that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Sources per
// role: UI-WORK-SOURCE-006, 013, 016; every item that is not waiting offers
// an action the server allows the caller now, except the Program Director's
// escalation and routed-case items), docs/intent/recurrence/recurrence-specs.md
// RECUR-UI-021 (the client half: case items only as UI-WORK defines them; the
// server half is cited by tests/server/work/my-work-sources.test.js),
// decision G194 (this test closes RECUR-UI-021 and cites UI-WORK-SOURCE-021
// for its recurrence half only; that spec is [x] with slice 10's client
// actions for Finish setup and Check system health), decision G180
// (a case item's title is the case label "{Care Navigator} · {flag code}";
// the row's EntityLink reads the label first, any ID after it in monospace), and
// decisions G181 and G184 (the case page panel: section `case-actions`, one
// radio per offer named by its label; `logAction` reads "Log action" for a QA
// Lead on an open case and "Log completion evidence" for an Operational Lead).
//
// The App is the black box: tests/helpers/ui/work-item-fixtures.js openMyWork
// serves the My Work items; the case read and the reads the case page makes
// are scripted on the same fake API (the shapes of
// tests/helpers/ui/recurrence-case-fixtures.js) before the row is opened.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { act, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { routeFor } from '../../../src/shell/routes.js';
import { WORK_VERB_LABELS } from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { reply } from '../../helpers/server/boot-fake-api.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import { DIRECTORY } from '../../helpers/ui/evaluation-projections.js';
import {
  CASE_ID,
  CN_ID,
  CN_NAME,
  EVALUATIONS,
  FLAG,
  LOG,
  caseRecord,
  caseSection,
  careNavigator,
} from '../../helpers/ui/recurrence-case-fixtures.js';
import { closeMyWork, mainRegion, openMyWork, rowFor, STORE_EPOCH, textOf, workItem } from '../../helpers/ui/work-item-fixtures.js';

vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

/** The case label of the fixture case for a one-program reader (G180). */
const CASE_LABEL = `${CN_NAME} · ${FLAG.code}`;

/** One row per role: the verb key, the label UI-WORK gives it, the case the page reads and the offer the panel shows. */
const ROWS = Object.freeze([
  { role: 'qa_lead', verb: 'act_on_case', verbLabel: 'Act on case', record: () => caseRecord('open', { allowedActions: [LOG] }), offer: 'Log action' },
  { role: 'ops_lead', verb: 'log_completion_evidence', verbLabel: 'Log completion evidence', record: () => caseRecord('routed', { allowedActions: [LOG] }), offer: 'Log completion evidence' },
  { role: 'program_director', verb: 'review_routed_case', verbLabel: 'Review routed case', record: () => caseRecord('routed', { allowedActions: [] }), offer: null },
]);

const meta = (extra = {}) => ({ storeEpoch: STORE_EPOCH, storeRev: 42, ...extra });

/** Scripts the reads of the case page on the My Work fake API. */
function scriptCaseReads(fake, record) {
  fake.on('GET', `/api/recurrence-cases/${CASE_ID}`, () => reply(200, { data: record, meta: meta() }));
  fake.on('GET', `/api/care-navigators/${CN_ID}`, () => reply(200, { data: careNavigator(), meta: meta() }));
  fake.on('GET', '/api/recurrence-policies', () => reply(200, { data: [], meta: meta({ nextCursor: null }) }));
  fake.on('GET', '/api/evaluations', (request) => {
    const ids = (new URLSearchParams(request.query ?? '').get('ids') ?? '').split(',').filter(Boolean);
    const data = EVALUATIONS.filter((e) => ids.includes(e.id));
    return reply(200, { data, meta: meta({ nextCursor: null, missing: ids.filter((id) => !data.some((e) => e.id === id)) }) });
  });
}

// Testing Library's async wrapper advances timers through a `jest` global; under
// Vitest fake timers it is given vi's clock, as tests/unit/work/MyWork.test.jsx does.
function clicker() {
  vi.stubGlobal('jest', { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) });
  return userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeMyWork();
  resetBrowserState();
});

describe('My Work recurrence case rows', () => {
  for (const row of ROWS) {
    // @spec RECUR-UI-021, UI-WORK-API-011
    it(`renders the ${row.role} item as "${row.verbLabel}" titled by the case label, linking to the case page`, async () => {
      const item = workItem(row.verb, { id: CASE_ID, title: CASE_LABEL, context: { careNavigatorId: CN_ID, programCode: 'HAVEN' } });
      await openMyWork({ role: row.role, items: [item], directory: DIRECTORY });

      expect(WORK_VERB_LABELS[row.verb]).toBe(row.verbLabel);
      const el = rowFor(CASE_LABEL);
      expect(el, `a row titled ${CASE_LABEL}`).not.toBeNull();
      expect(textOf(el)).toContain(row.verbLabel);
      const links = [...el.querySelectorAll('a[href]')];
      expect(links).toHaveLength(1);
      // The label leads the link; the case ID, where the row still shows it, is in the monospace stack.
      expect(textOf(links[0]).startsWith(CASE_LABEL), textOf(links[0])).toBe(true);
      if (textOf(el).includes(CASE_ID)) expect([...links[0].querySelectorAll('.font-mono')].map(textOf)).toContain(CASE_ID);
      expect(links[0].getAttribute('href')).toBe(routeFor(item.entity));
      expect(links[0].getAttribute('href')).toBe(`#/recurrence/${CASE_ID}`);
    });
  }

  // @spec UI-WORK-ROW-019
  it('names the Care Navigator once on a case row: in the case label, with only the program in the context', async () => {
    const item = workItem('review_routed_case', {
      id: CASE_ID,
      title: CASE_LABEL,
      context: { careNavigatorId: CN_ID, careNavigatorNameSnapshot: CN_NAME, programCode: 'HAVEN' },
    });
    await openMyWork({ role: 'program_director', items: [item], directory: DIRECTORY });

    const el = rowFor(CASE_LABEL);
    expect(el, `a row titled ${CASE_LABEL}`).not.toBeNull();
    const text = textOf(el);
    expect(text.split(CN_NAME).length - 1, text).toBe(1);
    // The program by its name (UI-WORK-TABLE-044): HAVEN reads "Haven".
    expect(text).toContain('Haven');
    expect(text).not.toContain('Care Navigator not');
  });

  for (const row of ROWS) {
    // @spec RECUR-UI-021, UI-WORK-SOURCE-021, UI-WORK-SOURCE-023
    it(`opens the ${row.role} item on the case page, which ${row.offer ? `offers "${row.offer}"` : 'offers no case action'}`, async () => {
      const user = clicker();
      const item = workItem(row.verb, { id: CASE_ID, title: CASE_LABEL, context: { careNavigatorId: CN_ID, programCode: 'HAVEN' } });
      const app = await openMyWork({ role: row.role, items: [item], directory: DIRECTORY });
      scriptCaseReads(app.fake, row.record());

      const oldURL = window.location.href;
      await user.click(rowFor(CASE_LABEL).querySelector('a[href]'));
      // jsdom queues the fragment navigation's hashchange as a task the fake timers hold; deliver it as the browser does.
      await act(async () => {
        window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL: window.location.href }));
      });
      await settle(60);

      expect(window.location.hash).toBe(`#/recurrence/${CASE_ID}`);
      expect(app.fake.requestsTo('GET', `/api/recurrence-cases/${CASE_ID}`).length).toBeGreaterThan(0);
      const panel = caseSection('case-actions');
      if (row.offer) {
        expect(panel, 'the case action panel').not.toBeNull();
        const radios = within(panel).queryAllByRole('radio');
        expect(radios).toHaveLength(1);
        expect(radios[0]).toBe(within(panel).getByRole('radio', { name: row.offer }));
      } else {
        // The Program Director's attention-only item: the page opens read-only.
        expect(panel).toBeNull();
        expect(within(mainRegion()).queryAllByRole('radio')).toHaveLength(0);
      }
    });
  }
});
