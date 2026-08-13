// The workflow map headline names the slowest stage in words (RPT-FLOW-013).
//
// tests/unit/insights/WorkflowMapPage.test.jsx shows that the page renders the
// bundle's headline text above the map, and tests/domain/metrics-summary-brief.test.js
// that flowHeadline picks the slowest stage among stages with n of at least 3;
// neither checks that the sentence names that stage. This file does, for each
// of the five SLA stages: once on flowHeadline through the reporting module's
// only import path, and once on the page, which shows the headline the server
// built with flowHeadline.
//
// Stage names in the sentence are the lowercase stage phrases of the reporting
// design (Headline templates; Live Workflow Map example "Coaching verification
// was the slowest stage (median 6.5 business hours); 14 evaluations were
// returned for rework."), the same names tests/api/reports/flow-and-brief.test.js
// checks on the seeded bundle.
//
// // The App harness follows tests/unit/insights/WorkflowMapPage.test.jsx.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { act } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { flowHeadline } from '../../../src/domain/metrics.js';
import { installResizeObserverStub } from '../helpers/primitives-part2.jsx';
import { createFakeApi, reply, useBootClock } from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow, settle } from '../../helpers/server/signin-app-harness.js';
import { createFakeEventSources, eventSourceTarget, heartbeatEvent, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import { authMeFor, bootstrapWithDirectory, MY_WORK_PATH, myWorkBody, START_ISO, STORE_EPOCH, textOf } from '../../helpers/ui/work-item-fixtures.js';

const INSIGHTS_PATH = '/api/reports/queries/insights';
const PERIOD = Object.freeze({ preset: 'last_30_days', fromDate: '2026-09-09', toDate: '2026-10-08', timezone: 'America/New_York' });
const FINGERPRINT = '0123456789abcdef';

/** The open status node of each SLA stage, in SLA stage order. */
const NODE_OF_STAGE = Object.freeze({
  qas_submission: 'draft',
  qa_lead_review: 'submitted',
  qas_rework: 'returned',
  ops_coaching: 'assigned_ops',
  qa_lead_verification: 'coaching_delivered',
});
const STAGES = Object.keys(NODE_OF_STAGE);
/** The stage named in words, as the reporting design's headline templates write it. */
const STAGE_NAMES = Object.freeze({
  qas_submission: 'QAS Submission',
  qa_lead_review: 'QA Lead Review',
  qas_rework: 'QAS Rework',
  ops_coaching: 'Ops Coaching',
  qa_lead_verification: 'QA Lead Verification',
});
const LIFECYCLE_EDGES = Object.freeze([
  ['draft', 'submitted'],
  ['submitted', 'closed'],
  ['submitted', 'returned'],
  ['submitted', 'assigned_ops'],
  ['returned', 'submitted'],
  ['assigned_ops', 'coaching_delivered'],
  ['coaching_delivered', 'assigned_ops'],
  ['coaching_delivered', 'closed'],
  ['closed', 'submitted'],
  ['closed', 'returned'],
  ['assigned_ops', 'submitted'],
  ['assigned_ops', 'returned'],
  ['coaching_delivered', 'submitted'],
  ['coaching_delivered', 'returned'],
]);
const RETURNS_FOR_REWORK = 7;

beforeAll(async () => {
  installResizeObserverStub();
  // The first App import transforms the whole module graph; it is paid once here.
  await import('../../../src/app/App.jsx');
}, 60000);

// ---------------------------------------------------------------------------
// Fixtures

/** A MetricValue of the reporting contract (count or hours). */
function mv(key, { params = {}, value, unit = 'count', n, display, split, asOf = false } = {}) {
  const figure = {
    key,
    params,
    unit,
    value,
    n: n ?? value,
    display: display ?? String(value),
    smallSample: false,
    excluded: {},
    comparison: null,
    basis: {
      population: unit === 'hours' ? 'sla_attempts' : 'evaluations',
      periodBasis: asOf ? null : 'transition_instant',
      fromDate: asOf ? null : PERIOD.fromDate,
      toDate: asOf ? null : PERIOD.toDate,
      programCodes: ['HAVEN'],
      timezoneRule: 'program',
    },
    timeDependent: asOf,
    asOfIso: START_ISO,
    definitionVersion: 1,
    drill: { key, params, parts: ['population'], fingerprints: { population: FINGERPRINT } },
  };
  if (split) figure.split = split;
  return figure;
}

/**
 * Stage medians where `slowest` has the longest median with n of at least 3,
 * the stage after it a longer median on only 2 attempts (passed over), and the
 * rest shorter medians.
 */
function mediansWithSlowest(slowest) {
  const passedOver = STAGES[(STAGES.indexOf(slowest) + 1) % STAGES.length];
  return Object.fromEntries(
    STAGES.map((stage, i) => {
      if (stage === slowest) return [stage, { value: 14.5, n: 6 }];
      if (stage === passedOver) return [stage, { value: 40, n: 2 }];
      return [stage, { value: 1 + i, n: 9 }];
    }),
  );
}

/** The flow bundle `data`, its headline built by the reporting module as the server builds it. */
function flowData(slowest) {
  const medians = mediansWithSlowest(slowest);
  const edges = LIFECYCLE_EDGES.map(([from, to], i) => {
    const value = from === 'submitted' && to === 'returned' ? RETURNS_FOR_REWORK : i % 3;
    return { from, to, figure: mv('flow.transitions', { params: { from, to }, value }) };
  });
  const closures = edges.filter((e) => e.to === 'closed').reduce((total, e) => total + e.figure.value, 0);
  const nodes = STAGES.map((stageType) => {
    const status = NODE_OF_STAGE[stageType];
    const split = { on_track: 2, due_soon: 1, overdue: 0, overdue_follow_up: 0 };
    const { value, n } = medians[stageType];
    return {
      status,
      visible: true,
      statusNow: mv('flow.status_now', { params: { status }, value: 3, split, asOf: true }),
      medianDuration: mv('sla.median_duration', { params: { stageType }, unit: 'hours', value, n, display: `${value} business hours (n = ${n})` }),
    };
  });
  nodes.push({ status: 'closed', visible: true, statusNow: null, medianDuration: null, closures });
  return { page: 'flow', asOfIso: START_ISO, period: { ...PERIOD }, nodes, edges, headline: flowHeadline(nodes, edges) };
}

/** True when `text` names `stage` in words (any case: a sentence may start with it). */
const names = (text, stage) => text.toLowerCase().includes(STAGE_NAMES[stage].toLowerCase());

// ---------------------------------------------------------------------------
// The App at #/insights/flow (harness of tests/unit/insights/WorkflowMapPage.test.jsx)

let current = null;

async function openFlow(data) {
  useBootClock();
  const authMe = authMeFor('qa_lead');
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrapWithDirectory(authMe)) });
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
  fake.on('POST', INSIGHTS_PATH, () => reply(200, { data, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } }));
  scriptLiveRoutes(fake);
  const live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  current = { live };
  const view = await renderApp({ fake, hash: '#/insights/flow' });
  await settle(40);
  const source = live.sources.live().find((s) => eventSourceTarget(s).path === '/api/events') ?? null;
  if (source) {
    await act(async () => {
      source.open();
      source.emit('heartbeat', heartbeatEvent(new Date().toISOString()));
    });
    await settle(20);
  }
  return { view };
}

function closeFlow(app) {
  app?.view.unmount();
  current?.live.restore();
  current = null;
  resetAppGlobals();
  vi.useRealTimers();
}

afterEach(() => {
  closeFlow();
});

const section = (name) => document.getElementById('main-content')?.querySelector(`[data-section="${name}"]`) ?? null;
const before = (a, b) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

// ---------------------------------------------------------------------------

describe('the workflow map headline names the slowest stage', () => {
  // @spec RPT-FLOW-013
  it('names each SLA stage in words when it is the slowest by median among stages with n of at least 3', () => {
    for (const stage of STAGES) {
      const { headline } = flowData(stage);
      expect(headline.slowestStageType, stage).toBe(stage);
      expect(names(headline.text, stage), `"${headline.text}" names ${STAGE_NAMES[stage]}`).toBe(true);
      for (const other of STAGES.filter((s) => s !== stage)) {
        expect(names(headline.text, other), `"${headline.text}" does not name ${STAGE_NAMES[other]}`).toBe(false);
      }
      expect(headline.text, 'no raw stage key').not.toMatch(/\b[a-z]+_[a-z_]+\b/);
      expect(headline.text, 'a sentence').toMatch(/^[A-Z]/);
      expect(headline.text).toMatch(/was the slowest stage/);
      expect(headline.text).toContain(`${RETURNS_FOR_REWORK} evaluations were returned for rework`);
      expect(headline.returnsForRework).toBe(RETURNS_FOR_REWORK);
    }
  });

  // @spec RPT-FLOW-013
  it('names no stage when none has 3 completed attempts', () => {
    const data = flowData('qa_lead_review');
    for (const node of data.nodes) if (node.medianDuration) node.medianDuration = { ...node.medianDuration, n: 2 };
    const headline = flowHeadline(data.nodes, data.edges);
    expect(headline.slowestStageType).toBeNull();
    expect(headline.text).toMatch(/no stage has enough completed attempts/i);
    for (const stage of STAGES) expect(names(headline.text, stage), stage).toBe(false);
    expect(headline.text).toContain(`${RETURNS_FOR_REWORK} evaluations were returned for rework`);
  });

  // @spec RPT-FLOW-013
  it('shows the stage-naming headline above the map on #/insights/flow', async () => {
    for (const stage of STAGES) {
      const data = flowData(stage);
      const app = await openFlow(data);
      const headline = section('flow-headline');
      expect(headline, stage).not.toBeNull();
      const shown = textOf(headline);
      expect(shown, stage).toBe(data.headline.text);
      expect(names(shown, stage), `"${shown}" names ${STAGE_NAMES[stage]}`).toBe(true);
      expect(shown, 'no raw stage key').not.toContain(stage);
      expect(before(headline, section('workflow-map')), 'above the map').toBe(true);
      closeFlow(app);
    }
    // Five signed-in Apps open in turn.
  }, 60000);
});
