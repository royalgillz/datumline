// The paused banner on the report page (sub-slice 11b, area B1, decision
// G282): while liveStatus.stale is true, the one shell banner "Live updates
// paused. Data on screen may be out of date since {time}." is followed by the
// report page's "Figures as of {time}" suffix, which the page supplies
// through usePausedSuffix from its run result's `asOfIso`, as the Insights
// routes do; with no figures on screen the page supplies none.
//
// Expected behavior comes from:
//   - docs/intent/workspace-ui/shell-and-navigation/shell-and-navigation-specs.md
//     UI-NAV-LIVE-004 (worded by G282 "on Insights and report routes") and
//     UI-NAV-SHELL-017 (the paused banner is the only one on any route);
//   - docs/intent/reporting/reporting-design.md (Report result: `asOfIso`,
//     `filtersApplied.period.timezone`; API Summary: `POST
//     /api/reports/queries/run`, `GET /api/report-definitions/:id`; Report
//     definition record);
//   - decisions G277, G279 and G282 in docs/research/slice11/decisions-11.md.
//
// The App is the black box, as in tests/unit/insights/InsightsPage.test.jsx:
// fake timers at START_ISO (Thursday 2026-10-08 12:00 EDT), the fake API, the
// fake EventSource. The run answers a result computed at AS_OF_ISO, five
// minutes before the clock (11:55 AM EDT), so the suffix's time can only come
// from the result, never from the banner's own "since" time.
//
// Roles: the Administrator and the three audience roles. Vitest project 'ui'
// (jsdom). Test data only: every name and ID is fictional.
import { act } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { installResizeObserverStub } from '../helpers/primitives-part2.jsx';
import { advance, createFakeApi, hang, reply, useBootClock } from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow, settle } from '../../helpers/server/signin-app-harness.js';
import { createFakeEventSources, eventSourceTarget, heartbeatEvent, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import { authMeFor, bootstrapWithDirectory, MY_WORK_PATH, myWorkBody, START_ISO, STORE_EPOCH, textOf, ulidId } from '../../helpers/ui/work-item-fixtures.js';

vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  installResizeObserverStub();
  await import('../../../src/app/App.jsx');
}, 120000);

const SECOND = 1000;
const RUN_PATH = '/api/reports/queries/run';
const RPD_ID = ulidId('RPD', 51);
const REPORT_HASH = `#/reports/${RPD_ID}`;
const AS_OF_ISO = '2026-10-08T15:55:00.000Z';
const ZONE = 'America/New_York';
const PAUSED = /Live updates paused/;
const AUDIENCE_OF = { qa_lead: 'qa_lead', ops_lead: 'ops_lead', program_director: 'program_director', administrator: 'qa_lead' };

function workingDraft(audience) {
  return {
    name: 'Fixture quality by program',
    description: '',
    audience,
    filters: { programCodes: [], statuses: [], classifications: [], encounterTypeIds: [], period: { kind: 'relative', preset: 'last_30_days' } },
    groupBy: 'program',
    metrics: [{ key: 'quality.evaluations', params: {} }],
    chartType: 'table',
  };
}

/** The definition as `role` reads it: the Administrator's carries the working draft. */
function definitionFor(role) {
  const content = workingDraft(AUDIENCE_OF[role]);
  const record = {
    id: RPD_ID,
    version: 3,
    createdAtIso: '2026-10-01T14:00:00.000Z',
    createdByUserId: ulidId('USR', 8),
    updatedAtIso: '2026-10-01T15:00:00.000Z',
    updatedByUserId: ulidId('USR', 8),
    deleted: false,
    status: 'published',
    publishedVersions: [
      {
        id: ulidId('RPV', 51),
        publishedVersion: 1,
        content,
        catalogVersion: 1,
        metricDefinitionVersions: { 'quality.evaluations': 1 },
        publishedAtIso: '2026-10-01T15:00:00.000Z',
        publishedByUserId: ulidId('USR', 8),
      },
    ],
    latestPublishedVersion: 1,
    hasUnpublishedChanges: false,
  };
  if (role === 'administrator') record.workingDraft = content;
  return record;
}

function count(value) {
  const key = 'quality.evaluations';
  return {
    key,
    params: {},
    unit: 'count',
    value,
    n: value,
    display: String(value),
    smallSample: false,
    excluded: {},
    comparison: null,
    basis: { population: 'evaluations', periodBasis: 'encounter_date', fromDate: '2026-09-09', toDate: '2026-10-08', programCodes: ['HAVEN'], timezoneRule: 'program' },
    timeDependent: false,
    asOfIso: AS_OF_ISO,
    definitionVersion: 1,
    drill: { key, params: {}, parts: ['population'], fingerprints: { population: '0123456789abcdef' } },
  };
}

function reportResult() {
  return {
    definitionId: RPD_ID,
    publishedVersion: 1,
    isLatestPublishedVersion: true,
    definitionStatus: 'published',
    asOfIso: AS_OF_ISO,
    nextChangeAtIso: null,
    catalogVersion: 1,
    scope: { programCodes: ['HAVEN'] },
    filtersApplied: {
      programCodes: [],
      statuses: [],
      classifications: [],
      encounterTypeIds: [],
      period: { kind: 'relative', preset: 'last_30_days', fromDate: '2026-09-09', toDate: '2026-10-08', resolvedFromDate: '2026-09-09', resolvedToDate: '2026-10-08', timezone: ZONE },
    },
    groupBy: 'program',
    rows: [{ groupKey: 'HAVEN', groupLabel: 'Haven', metrics: [count(12)] }],
    totals: [count(12)],
    excluded: {},
    warnings: [],
  };
}

let current = null;

/** Render the App signed in as `role` on the report page; `run` answers the run query. */
async function openReport({ role, run = reply(200, { data: reportResult(), meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } }) }) {
  useBootClock();
  const authMe = authMeFor(role);
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrapWithDirectory(authMe)) });
  const meta = { storeEpoch: STORE_EPOCH, storeRev: 42 };
  const emptyList = reply(200, { data: [], meta: { ...meta, nextCursor: null } });
  fake.on('POST', MY_WORK_PATH, reply(200, myWorkBody([])));
  fake.on('POST', '/api/notifications/queries/summary', reply(200, { data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta }));
  fake.on('GET', '/api/notifications', emptyList);
  fake.on('GET', '/api/evaluations', emptyList);
  fake.on('GET', '/api/users', emptyList);
  fake.on('GET', '/api/report-definitions', emptyList);
  fake.on('GET', `/api/report-definitions/${RPD_ID}`, reply(200, { data: definitionFor(role), meta }));
  fake.on('POST', RUN_PATH, run);
  scriptLiveRoutes(fake);
  const live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  current = { live };
  const view = await renderApp({ fake, hash: REPORT_HASH });
  current.view = view;
  await settle(40);

  const source = live.sources.live().find((s) => eventSourceTarget(s).path === '/api/events') ?? null;
  if (source) {
    await act(async () => {
      source.open();
      source.emit('heartbeat', heartbeatEvent(new Date().toISOString()));
    });
    await settle(20);
  }
  return { fake, view };
}

function closeReport() {
  current?.view?.unmount();
  current?.live.restore();
  current = null;
  resetAppGlobals();
  vi.useRealTimers();
}

afterEach(() => {
  closeReport();
});

const main = () => document.getElementById('main-content');

/** Every paused banner on screen. */
function pausedBanners() {
  return [...document.querySelectorAll('[role="status"], [role="alert"]')].filter((el) => PAUSED.test(el.textContent ?? ''));
}

/** Let 122 s pass with no event or poll, so liveStatus.stale turns true. */
async function goStale() {
  await advance(122 * SECOND);
  await settle(10);
}

describe('the paused banner on a report page', () => {
  // @spec UI-NAV-LIVE-004, UI-NAV-SHELL-017
  it.each(['administrator', 'qa_lead', 'ops_lead', 'program_director'])(
    'for %s, follows the one shell banner with "Figures as of" and the run result\'s asOfIso time and zone, never inside the page',
    async (role) => {
      const { fake } = await openReport({ role });
      expect(fake.requestsTo('POST', RUN_PATH).length, 'the report page ran its definition').toBeGreaterThan(0);
      expect(pausedBanners()).toHaveLength(0);

      await goStale();

      const banners = pausedBanners();
      expect(banners).toHaveLength(1);
      expect(main().contains(banners[0])).toBe(false);
      expect(textOf(banners[0])).toMatch(/out of date since [^.]*\d{1,2}:\d{2}[^.]*\.\s*Figures as of 11:55( AM)? EDT/);
      expect(textOf(main())).not.toMatch(/Live updates paused|Figures as of/);
    },
  );

  // @spec UI-NAV-LIVE-004
  it('carries no figures-as-of suffix while the run has not answered and no figures show', async () => {
    const { fake } = await openReport({ role: 'qa_lead', run: hang() });
    expect(fake.requestsTo('POST', RUN_PATH).length).toBeGreaterThan(0);

    await goStale();

    const banners = pausedBanners();
    expect(banners).toHaveLength(1);
    expect(textOf(banners[0])).not.toMatch(/Figures as of/);
  });
});
