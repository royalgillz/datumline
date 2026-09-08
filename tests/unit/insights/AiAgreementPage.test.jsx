// App-level tests for the AI agreement page, src/insights/AiAgreementPage.jsx
// registered for #/insights/ai-agreement (docs/intent/ai-scoring/
// ai-scoring-design.md: AI Agreement Page): the request body from the route
// filter, the scorer named in neutral words, the headline figures, the two
// tables with evaluation links, and the empty and error states.
//
// The App is the black box, as in tests/unit/insights/WeeklyBriefPage.test.jsx:
// fake timers at START_ISO, the fake API, the fake EventSource.
// POST /api/reports/queries/aiAgreement answers the result built below.
//
// Vitest project 'ui' (jsdom). Test data only: every ID is fictional.
import { act } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { installResizeObserverStub } from '../helpers/primitives-part2.jsx';
import { createFakeApi, reply, useBootClock } from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow, settle } from '../../helpers/server/signin-app-harness.js';
import { createFakeEventSources, eventSourceTarget, heartbeatEvent, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import { authMeFor, bootstrapWithDirectory, MY_WORK_PATH, myWorkBody, START_ISO, STORE_EPOCH, textOf } from '../../helpers/ui/work-item-fixtures.js';

const QUERY_PATH = '/api/reports/queries/aiAgreement';
const PERIOD = Object.freeze({ preset: 'last_30_days', fromDate: '2026-09-09', toDate: '2026-10-08', timezone: 'America/New_York' });

let current = null;

beforeAll(async () => {
  installResizeObserverStub();
  await import('../../../src/app/App.jsx');
}, 60000);

const rate = (numerator, denominator) => ({
  value: denominator ? numerator / denominator : null,
  numerator,
  denominator,
  n: denominator,
  display: denominator ? `${Math.round((numerator / denominator) * 1000) / 10}% (${numerator} of ${denominator})` : 'No data',
});

function agreement({ scorer = 'built_in', evaluations = 12, failed = 0 } = {}) {
  const none = evaluations === 0;
  return {
    asOfIso: START_ISO,
    period: PERIOD,
    scorer,
    evaluations,
    excluded: { scorer_failed: failed },
    exact: none ? rate(0, 0) : rate(77, 120),
    withinOne: none ? rate(0, 0) : rate(112, 120),
    meanAbsoluteDifference: none ? { value: null, n: 0, display: 'No data' } : { value: 0.48, n: 120, display: '0.48' },
    rubrics: none
      ? []
      : [
          { code: 'L2', name: 'Active Listening and Empathy', pairs: 12, exact: rate(8, 12), withinOne: rate(11, 12), meanAbsoluteDifference: { value: 0.42, n: 12, display: '0.42' } },
          { code: 'L10', name: 'Follow-Up Planning and Care Coordination', pairs: 12, exact: rate(6, 12), withinOne: rate(12, 12), meanAbsoluteDifference: { value: 0.5, n: 12, display: '0.50' } },
        ],
    disagreements: none
      ? []
      : [
          {
            evaluationId: 'EV-1201',
            programCode: 'HAVEN',
            encounterDate: '2026-09-21',
            pairs: 10,
            totalDifference: 5,
            differences: [
              { code: 'L3', manual: 4, ai: 2 },
              { code: 'L7', manual: 2, ai: 3 },
            ],
          },
        ],
  };
}

async function openPage({ role = 'qa_lead', hash = '#/insights/ai-agreement', answer = () => reply(200, { data: agreement(), meta: { storeEpoch: STORE_EPOCH, storeRev: 7, nextChangeAtIso: null } }) } = {}) {
  useBootClock();
  const authMe = authMeFor(role);
  const bootstrap = bootstrapWithDirectory(authMe);
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrap) });
  fake.on('POST', MY_WORK_PATH, reply(200, myWorkBody([])));
  fake.on(
    'POST',
    '/api/notifications/queries/summary',
    reply(200, { data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42 } }),
  );
  const emptyList = reply(200, { data: [], meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null } });
  fake.on('GET', '/api/notifications', emptyList);
  fake.on('GET', '/api/evaluations', emptyList);
  fake.on('GET', '/api/users', emptyList);
  fake.on('POST', QUERY_PATH, (request) => answer(request));
  scriptLiveRoutes(fake);
  const live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  current = { live };
  const view = await renderApp({ fake, hash });
  await settle(40);
  const source = live.sources.live().find((s) => eventSourceTarget(s).path === '/api/events') ?? null;
  if (source) {
    await act(async () => {
      source.open();
      source.emit('heartbeat', heartbeatEvent(new Date().toISOString()));
    });
    await settle(20);
  }
  return { view, requests: () => fake.requestsTo('POST', QUERY_PATH) };
}

afterEach(() => {
  current?.live.restore();
  current = null;
  resetAppGlobals();
  vi.useRealTimers();
});

const main = () => document.getElementById('main-content');
const mainText = () => textOf(main());
const section = (name) => {
  const el = main()?.querySelector(`[data-section="${name}"]`) ?? null;
  expect(el, `section ${name}`).not.toBeNull();
  return el;
};

describe('the request', () => {
  // @spec AI-UI-002
  it('asks for last_30_days by default and passes the route filter through', async () => {
    const first = await openPage();
    expect(first.requests().at(-1).body).toEqual({ preset: 'last_30_days' });
    resetAppGlobals();
    current.live.restore();
    const second = await openPage({ hash: '#/insights/ai-agreement?preset=custom&fromDate=2026-08-01&toDate=2026-08-31&programCodes=HAVEN' });
    expect(second.requests().at(-1).body).toEqual({ preset: 'custom', fromDate: '2026-08-01', toDate: '2026-08-31', programCodes: ['HAVEN'] });
    expect(main().querySelector('h1')?.textContent).toBe('AI agreement');
  });
});

describe('the content', () => {
  // @spec AI-UI-003
  it.each([
    ['built_in', 'Built-in scorer'],
    ['hosted', 'Hosted scorer'],
  ])('names the %s scorer in neutral words', async (scorer, words) => {
    await openPage({ answer: () => reply(200, { data: agreement({ scorer }), meta: { storeEpoch: STORE_EPOCH, storeRev: 7, nextChangeAtIso: null } }) });
    expect(textOf(section('scope'))).toBe(`${words} ratings compared with QA Lead validated ratings on closed evaluations, by encounter date.`);
    expect(mainText()).not.toMatch(/built_in|hosted /);
  });

  // @spec AI-UI-003
  it('says how many evaluations could not be scored', async () => {
    await openPage({ answer: () => reply(200, { data: agreement({ failed: 3 }), meta: { storeEpoch: STORE_EPOCH, storeRev: 7, nextChangeAtIso: null } }) });
    expect(textOf(section('scope'))).toContain('3 evaluations could not be scored.');
  });

  // @spec AI-UI-004
  it('shows the four headline figures', async () => {
    await openPage();
    const text = textOf(section('headline'));
    for (const fragment of ['Exact agreement', '64.2% (77 of 120)', 'Within one point', '93.3% (112 of 120)', 'Mean absolute difference', '0.48', 'Evaluations compared', '12']) {
      expect(text).toContain(fragment);
    }
  });

  // @spec AI-UI-005
  it('shows the rubric table and the disagreement list linking to the evaluation', async () => {
    await openPage();
    const rubrics = textOf(section('rubrics'));
    expect(rubrics).toContain('Agreement by rubric');
    expect(rubrics).toContain('L2 Active Listening and Empathy');
    expect(rubrics).toContain('66.7% (8 of 12)');
    expect(rubrics.indexOf('L2 ')).toBeLessThan(rubrics.indexOf('L10 '));
    const list = section('disagreements');
    expect(textOf(list)).toContain('Largest disagreements');
    expect(textOf(list)).toContain('L3 manual 4, AI 2; L7 manual 2, AI 3');
    const link = [...list.querySelectorAll('a')].find((a) => textOf(a) === 'EV-1201');
    expect(link?.getAttribute('href')).toBe('#/evaluations/EV-1201');
  });

  // @spec AI-UI-006
  it('shows the empty state with no evaluation compared', async () => {
    await openPage({ answer: () => reply(200, { data: agreement({ evaluations: 0 }), meta: { storeEpoch: STORE_EPOCH, storeRev: 7, nextChangeAtIso: null } }) });
    expect(mainText()).toContain('No closed evaluations to compare');
    expect(main().querySelector('[data-section="headline"]')).toBeNull();
  });

  // @spec AI-UI-007
  it('shows the error state with the request ID and Retry, and no figures', async () => {
    await openPage({ answer: () => reply(500, { error: { code: 'INTERNAL', message: 'The figures could not be computed.', fields: {}, details: { requestId: 'req-ai-1' } } }) });
    expect(mainText()).toContain('The figures could not be computed.');
    expect(mainText()).toContain('req-ai-1');
    expect([...main().querySelectorAll('button')].some((b) => textOf(b) === 'Retry')).toBe(true);
    expect(main().querySelector('[data-section="headline"]')).toBeNull();
  });
});

describe('the route guard', () => {
  // @spec AI-UI-001
  it('shows the not-permitted page to the Operational Lead without a query', async () => {
    const { requests } = await openPage({ role: 'ops_lead' });
    expect(mainText()).toContain('This page is not available for your role');
    expect(requests()).toHaveLength(0);
  });
});
