// App-level tests for the live workflow map, src/insights/WorkflowMapPage.jsx
// registered for #/insights/flow in src/shell/RoutedPage.jsx (sub-slice 3e,
// area E7): six status nodes in fixed positions, the fourteen lifecycle edges
// labelled with their counts, live-state splits and stage medians on the open
// nodes, the Closed node's closures, the Draft node for viewers who cannot
// see drafts, capped edge widths, the headline above the map, drill-down from
// every node, bucket and edge, and the data-table toggle.
//
// Staged under tests/_pending/unit/insights/; the 3e pre-flight moves it to
// tests/unit/insights/, so the imports below are relative to that final place.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Live Workflow Map; Drill-target encoding) and decision G24 (last_30_days by
// default, filters in the route query) of docs/research/slice3/decisions-3.md.
//
// The App is the black box, as in tests/unit/insights/InsightsPage.test.jsx:
// fake timers at START_ISO (Thursday 2026-10-08 12:00 EDT), the fake API, the
// fake EventSource. POST /api/reports/queries/insights answers the flow
// bundle built below (flowData); its contract is the one
// tests/api/reports/flow-and-brief.test.js fixes: `data.nodes` (six
// `{ status, visible, statusNow, medianDuration, closures }`), `data.edges`
// (fourteen `{ from, to, figure }`), `data.headline` (`{ text,
// slowestStageType, returnsForRework }`).
//
// DOM contract the tests rely on:
//   - the page is in main#main-content; its h1 reads "Workflow map";
//   - the headline is in [data-section="flow-headline"], the map in
//     [data-section="workflow-map"] (an SVG drawing);
//   - each node is [data-flow-node="<status>"], positioned by its own
//     `transform` (or `x` and `y`) attribute; each live-state bucket on a node
//     is [data-flow-bucket="<bucket>"]; the thin stacked bar is
//     [data-slot="flow-split-bar"] with an accessible name;
//   - each edge is [data-flow-edge="<from>:<to>"], drawn by a path or line
//     with a `stroke-width` attribute or style, its label in
//     [data-slot="flow-edge-label"];
//   - a node, bucket or edge drills down through a link (an SVG or HTML `a`)
//     to #/insights/drill?<encodeDrillTarget(...)>, on or inside its element;
//   - the data-table toggle is a button whose name contains "table".
//
// Not covered here: the bundle (tests/api/reports/flow-and-brief.test.js),
// painted positions and the drill landing (tests/e2e/workflow-map-and-brief.spec.js).
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { act, fireEvent } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { decodeDrillTarget } from '../../../src/domain/metrics.js';
import { installResizeObserverStub } from '../helpers/primitives-part2.jsx';
import { createFakeApi, reply, useBootClock } from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow, settle } from '../../helpers/server/signin-app-harness.js';
import { createFakeEventSources, eventSourceTarget, heartbeatEvent, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import { authMeFor, bootstrapWithDirectory, MY_WORK_PATH, myWorkBody, START_ISO, STORE_EPOCH, textOf } from '../../helpers/ui/work-item-fixtures.js';

const INSIGHTS_PATH = '/api/reports/queries/insights';
const PERIOD = Object.freeze({ preset: 'last_30_days', fromDate: '2026-09-09', toDate: '2026-10-08', timezone: 'America/New_York' });
const OPEN_STATUSES = ['draft', 'submitted', 'returned', 'assigned_ops', 'coaching_delivered'];
const NODE_ORDER = [...OPEN_STATUSES, 'closed'];
const NODE_NAMES = Object.freeze({
  draft: 'Draft',
  submitted: 'Submitted',
  returned: 'Returned for rework',
  assigned_ops: 'Assigned to Operations',
  coaching_delivered: 'Coaching delivered',
  closed: 'Closed',
});
const STAGE_OF_NODE = Object.freeze({
  draft: 'qas_submission',
  submitted: 'qa_lead_review',
  returned: 'qas_rework',
  assigned_ops: 'ops_coaching',
  coaching_delivered: 'qa_lead_verification',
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
const DEFAULT_EDGE_COUNTS = Object.freeze([31, 6, 4, 18, 4, 15, 2, 12, 0, 0, 1, 0, 0, 1]);
const FINGERPRINT = '0123456789abcdef';

beforeAll(async () => {
  installResizeObserverStub();
  // The first App import transforms the whole module graph, Recharts included,
  // which takes longer than one test's 5 s under load; it is paid once here.
  await import('../../../src/app/App.jsx');
}, 60000);

// ---------------------------------------------------------------------------
// Bundle fixtures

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

const STATUS_SPLITS = Object.freeze({
  draft: { on_track: 30, due_soon: 1, overdue: 0, overdue_follow_up: 0, not_timed: 6 },
  submitted: { on_track: 2, due_soon: 2, overdue: 1, overdue_follow_up: 0 },
  returned: { on_track: 0, due_soon: 0, overdue: 0, overdue_follow_up: 2 },
  assigned_ops: { on_track: 0, due_soon: 0, overdue: 0, overdue_follow_up: 3 },
  coaching_delivered: { on_track: 0, due_soon: 0, overdue: 0, overdue_follow_up: 2 },
});
const MEDIANS = Object.freeze({
  draft: [6.5, 22, '6.5h (n = 22)'],
  submitted: [4.2, 18, '4.2h (n = 18)'],
  returned: [9.1, 4, '9.1h (n = 4)'],
  assigned_ops: [11.3, 15, '11.3h (n = 15)'],
  coaching_delivered: [2.8, 12, '2.8h (n = 12)'],
});

/** The flow bundle `data`. */
function flowData({ draftVisible = true, edgeCounts = DEFAULT_EDGE_COUNTS, headlineText = 'Ops Coaching was the slowest stage (median 11.3 business hours); 4 evaluations were returned for rework.' } = {}) {
  const edges = LIFECYCLE_EDGES.map(([from, to], i) => ({ from, to, figure: mv('flow.transitions', { params: { from, to }, value: edgeCounts[i] }) }));
  const closures = edges.filter((e) => e.to === 'closed').reduce((total, e) => total + e.figure.value, 0);
  const nodes = NODE_ORDER.map((status) => {
    if (status === 'closed') return { status, visible: true, statusNow: null, medianDuration: null, closures };
    const visible = status !== 'draft' || draftVisible;
    const split = STATUS_SPLITS[status];
    const total = Object.values(split).reduce((a, b) => a + b, 0);
    const [median, n, display] = MEDIANS[status];
    return {
      status,
      visible,
      statusNow: visible ? mv('flow.status_now', { params: { status }, value: total, split, asOf: true }) : null,
      medianDuration: mv('sla.median_duration', { params: { stageType: STAGE_OF_NODE[status] }, unit: 'hours', value: median, n, display }),
    };
  });
  return {
    page: 'flow',
    asOfIso: START_ISO,
    period: { ...PERIOD },
    nodes,
    edges,
    headline: { text: headlineText, slowestStageType: 'ops_coaching', returnsForRework: edgeCounts[2] },
  };
}

// ---------------------------------------------------------------------------
// The App at #/insights/flow

let current = null;

/** Render the App signed in as `role` at `hash`; the insights route answers `data(body)`. */
async function openFlow({ role = 'qa_lead', hash = '#/insights/flow', data = () => flowData() } = {}) {
  useBootClock();
  const authMe = authMeFor(role);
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
  fake.on('POST', INSIGHTS_PATH, (request) => reply(200, { data: data(request.body ?? {}), meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } }));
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
  return { view, fake, insightsRequests: () => fake.requestsTo('POST', INSIGHTS_PATH) };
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

// ---------------------------------------------------------------------------
// Reading the page

const main = () => document.getElementById('main-content');
const section = (name) => main()?.querySelector(`[data-section="${name}"]`) ?? null;
const node = (status) => {
  const el = main()?.querySelector(`[data-flow-node="${status}"]`) ?? null;
  expect(el, `node ${status}`).not.toBeNull();
  return el;
};
const edge = (from, to) => {
  const el = main()?.querySelector(`[data-flow-edge="${from}:${to}"]`) ?? null;
  expect(el, `edge ${from} to ${to}`).not.toBeNull();
  return el;
};
const before = (a, b) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
const squash = (text) => String(text ?? '').replace(/\s+/g, '');

/** A node's position: the transform or x and y of the node element. */
function positionOf(el) {
  return ['transform', 'x', 'y', 'cx', 'cy'].map((attr) => el.getAttribute(attr)).join('|');
}

/** The edge's stroke width as a number. */
function strokeWidthOf(edgeEl) {
  const line = edgeEl.querySelector('path, line, polyline');
  expect(line, 'the edge is drawn by a path or line').not.toBeNull();
  const raw = line.getAttribute('stroke-width') ?? line.style.strokeWidth;
  const width = Number.parseFloat(raw);
  expect(Number.isFinite(width), `stroke width "${raw}"`).toBe(true);
  return width;
}

/** The decoded drill target of the drill link on or inside `el`. */
function drillTargetOf(el) {
  const hrefOf = (a) => a.getAttribute('href') ?? a.getAttribute('xlink:href') ?? a.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
  const isDrill = (a) => (hrefOf(a) ?? '').startsWith('#/insights/drill?');
  const link = [el.closest('a'), ...el.querySelectorAll('a')].find((a) => a && isDrill(a));
  expect(link, 'a drill link').toBeTruthy();
  const { target, errors } = decodeDrillTarget(hrefOf(link).slice('#/insights/drill?'.length));
  expect(errors).toEqual({});
  return target;
}

async function click(el) {
  await act(async () => {
    fireEvent.click(el);
  });
  await settle(10);
}

// ---------------------------------------------------------------------------

describe('the map', () => {
  // @spec RPT-FLOW-008
  it('draws six named status nodes and the fourteen lifecycle edges, each labelled with its count, zeros included', async () => {
    const app = await openFlow();
    expect(app.insightsRequests()[0].body).toMatchObject({ page: 'flow', preset: 'last_30_days' });
    expect(textOf(main().querySelector('h1'))).toMatch(/^Workflow map/);
    const map = section('workflow-map');
    expect(map).not.toBeNull();
    expect(map.querySelectorAll('[data-flow-node]')).toHaveLength(6);
    for (const status of NODE_ORDER) expect(textOf(node(status)).toLowerCase()).toContain(NODE_NAMES[status].toLowerCase());
    expect(map.querySelectorAll('[data-flow-edge]')).toHaveLength(14);
    LIFECYCLE_EDGES.forEach(([from, to], i) => {
      const label = edge(from, to).querySelector('[data-slot="flow-edge-label"]');
      expect(label, `${from} to ${to} label`).not.toBeNull();
      expect(squash(textOf(label)), `${from} to ${to}`).toBe(String(DEFAULT_EDGE_COUNTS[i]));
    });
  });

  // @spec RPT-FLOW-008
  it('keeps every node in the same place whatever the counts', async () => {
    let app = await openFlow();
    const first = Object.fromEntries(NODE_ORDER.map((status) => [status, positionOf(node(status))]));
    closeFlow(app);
    app = await openFlow({ data: () => flowData({ edgeCounts: [900, 0, 0, 0, 0, 0, 0, 0, 7, 7, 7, 7, 7, 7] }) });
    for (const status of NODE_ORDER) expect(positionOf(node(status)), status).toBe(first[status]);
    expect(new Set(Object.values(first)).size, 'six distinct positions').toBe(6);
  });

  // @spec RPT-FLOW-009
  it('shows on each open node its live count split by live state as text, with an accessible split bar, and its stage median', async () => {
    await openFlow();
    const data = flowData();
    for (const status of OPEN_STATUSES) {
      const el = node(status);
      const { statusNow, medianDuration } = data.nodes.find((n) => n.status === status);
      expect(squash(textOf(el)), `${status} total`).toContain(squash(statusNow.display));
      for (const [bucket, count] of Object.entries(statusNow.split).filter(([, c]) => c > 0)) {
        const bucketEl = el.querySelector(`[data-flow-bucket="${bucket}"]`);
        expect(bucketEl, `${status} ${bucket}`).not.toBeNull();
        expect(squash(textOf(bucketEl)), `${status} ${bucket}`).toContain(String(count));
      }
      const bar = el.querySelector('[data-slot="flow-split-bar"]');
      expect(bar, `${status} split bar`).not.toBeNull();
      const name = bar.getAttribute('aria-label') ?? textOf(bar);
      for (const count of Object.values(statusNow.split).filter((c) => c > 0)) expect(name, `${status} bar name`).toContain(String(count));
      expect(squash(textOf(el)), `${status} median`).toContain(squash(medianDuration.display));
    }
  });

  // @spec RPT-FLOW-010
  it('shows on the Closed node the closures in the period, the sum of its incoming edges', async () => {
    await openFlow();
    const closures = flowData().nodes.find((n) => n.status === 'closed').closures;
    expect(closures).toBe(6 + 12);
    const closedText = squash(textOf(node('closed')));
    expect(closedText).toContain(String(closures));
    expect(node('closed').querySelectorAll('[data-flow-bucket]')).toHaveLength(0);
  });

  // @spec RPT-FLOW-011
  it('reads "Not visible to your role" on the Draft node of a viewer who cannot see drafts, with no count', async () => {
    for (const role of ['ops_lead', 'program_director']) {
      const app = await openFlow({ role, data: () => flowData({ draftVisible: false }) });
      const draft = node('draft');
      expect(textOf(draft), role).toContain('Not visible to your role');
      expect(draft.querySelectorAll('[data-flow-bucket]'), role).toHaveLength(0);
      expect(textOf(draft), role).not.toContain('37');
      closeFlow(app);
    }
  });

  // @spec RPT-FLOW-012
  it('widens an edge with its count up to a fixed cap, the label carrying the number', async () => {
    const counts = [0, 1, 2, 5, 10, 20, 50, 100, 1000, 10000, 100000, 3, 4, 7];
    await openFlow({ data: () => flowData({ edgeCounts: counts }) });
    const measured = LIFECYCLE_EDGES.map(([from, to], i) => ({ count: counts[i], width: strokeWidthOf(edge(from, to)), label: squash(textOf(edge(from, to).querySelector('[data-slot="flow-edge-label"]'))) }));
    const sorted = [...measured].sort((a, b) => a.count - b.count);
    for (let i = 1; i < sorted.length; i += 1) {
      expect(sorted[i].width, `${sorted[i].count} is no thinner than ${sorted[i - 1].count}`).toBeGreaterThanOrEqual(sorted[i - 1].width);
    }
    const widthOf = (count) => measured.find((m) => m.count === count).width;
    expect(widthOf(20)).toBeGreaterThan(widthOf(1));
    expect(widthOf(100000), 'the width is capped').toBe(widthOf(10000));
    for (const m of measured) expect(m.label).toBe(String(m.count));
  });

  // @spec RPT-FLOW-013
  it('shows the headline sentence above the map', async () => {
    await openFlow();
    const headline = section('flow-headline');
    expect(headline).not.toBeNull();
    expect(textOf(headline)).toBe(flowData().headline.text);
    expect(before(headline, section('workflow-map'))).toBe(true);
  });

  // @spec RPT-FLOW-013
  it('shows the no-stage sentence when no stage has enough completed attempts', async () => {
    const text = 'No stage has enough completed attempts this period to name the slowest; 0 evaluations were returned for rework.';
    await openFlow({ data: () => flowData({ headlineText: text }) });
    expect(textOf(section('flow-headline'))).toBe(text);
  });
});

describe('drilling down', () => {
  // @spec RPT-FLOW-014
  it('drills from a node to its live evaluations, from a bucket to that bucket, and from an edge to its transitions', async () => {
    await openFlow();
    const nodeTarget = drillTargetOf(node('submitted'));
    expect(nodeTarget).toMatchObject({ key: 'flow.status_now', params: { status: 'submitted' }, part: 'population' });
    expect(nodeTarget.group ?? null).toBeNull();

    const bucketTarget = drillTargetOf(node('submitted').querySelector('[data-flow-bucket="overdue"]'));
    expect(bucketTarget).toMatchObject({ key: 'flow.status_now', params: { status: 'submitted' }, group: 'overdue' });

    const edgeTarget = drillTargetOf(edge('submitted', 'returned'));
    expect(edgeTarget).toMatchObject({ key: 'flow.transitions', params: { from: 'submitted', to: 'returned' }, part: 'population', fromDate: PERIOD.fromDate, toDate: PERIOD.toDate });

    const closedTarget = drillTargetOf(node('closed'));
    expect(closedTarget.key).toBe('flow.transitions');
    expect(['submitted', 'coaching_delivered']).toContain(closedTarget.params.from);
    expect(closedTarget.params.to).toBe('closed');
  });

  // @spec RPT-FLOW-016
  it('drills from the Closed node through one link per incoming edge, each carrying its edge count', async () => {
    await openFlow();
    const hrefOf = (a) => a.getAttribute('href') ?? a.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ?? '';
    const links = [...node('closed').querySelectorAll('a')].filter((a) => hrefOf(a).startsWith('#/insights/drill?'));
    const incoming = flowData().edges.filter((e) => e.to === 'closed');
    expect(links).toHaveLength(incoming.length);
    for (const e of incoming) {
      const link = links.find((a) => {
        const { target } = decodeDrillTarget(hrefOf(a).slice('#/insights/drill?'.length));
        return target.key === 'flow.transitions' && target.params.from === e.from && target.params.to === 'closed';
      });
      expect(link, `edge ${e.from} to closed`).toBeTruthy();
      expect(squash(textOf(link))).toContain(squash(e.figure.display));
    }
  });

  // @spec RPT-FLOW-014
  it('offers a data-table toggle listing every node and edge figure', async () => {
    await openFlow();
    expect(main().querySelector('table')).toBeNull();
    const toggle = [...main().querySelectorAll('button')].find((b) => /table/i.test(b.getAttribute('aria-label') ?? textOf(b)));
    expect(toggle, 'the data-table toggle').toBeTruthy();
    await click(toggle);
    const table = main().querySelector('table');
    expect(table).not.toBeNull();
    const rows = [...table.querySelectorAll('tbody tr')].map((tr) => squash(textOf(tr)).toLowerCase());
    expect(rows.length).toBeGreaterThanOrEqual(6 + 14);
    const data = flowData();
    for (const n of data.nodes) {
      const name = squash(NODE_NAMES[n.status]).toLowerCase();
      const value = n.status === 'closed' ? String(n.closures) : squash(n.statusNow.display);
      expect(rows.some((row) => row.includes(name) && row.includes(value)), `node ${n.status}`).toBe(true);
    }
    for (const e of data.edges) {
      const from = squash(NODE_NAMES[e.from]).toLowerCase();
      const to = squash(NODE_NAMES[e.to]).toLowerCase();
      expect(rows.some((row) => row.includes(from) && row.includes(to) && row.includes(e.figure.display)), `edge ${e.from} to ${e.to}`).toBe(true);
    }
  });
});

// Showcase WCAG review A8 (SC 2.5.8) and A15 (SC 2.4.3): the table is the full-size equivalent of
// the map's small edge labels, and the edge links follow the source nodes' reading order.
describe('workflow map table links and edge order', () => {
  const hrefOf = (a) => a.getAttribute('href') ?? a.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ?? '';

  // @spec RPT-FLOW-018
  it('links each Count cell with a drill to the same drill as its node or edge on the map', async () => {
    await openFlow();
    const toggle = [...main().querySelectorAll('button')].find((b) => /table/i.test(b.getAttribute('aria-label') ?? textOf(b)));
    await click(toggle);
    const table = main().querySelector('table');
    // squash drops every space: "Submitted for QA Lead Review to Returned for Rework" reads "submittedforqaleadreviewtoreturnedforrework".
    const edgeRow = [...table.querySelectorAll('tbody tr')].find((tr) => /^submitted.*toreturned/.test(squash(textOf(tr.querySelector('th'))).toLowerCase()));
    expect(edgeRow, 'the Submitted to Returned row').toBeTruthy();
    const link = edgeRow.querySelector('td a');
    expect(link, 'the Count cell link').not.toBeNull();
    const mapLink = [edge('submitted', 'returned').closest('a'), ...edge('submitted', 'returned').querySelectorAll('a')].find(Boolean);
    expect(hrefOf(link)).toBe(hrefOf(mapLink));
    const nodeLinks = [...table.querySelectorAll('tbody tr')].filter((tr) => tr.querySelector('td a')).length;
    expect(nodeLinks).toBeGreaterThanOrEqual(flowData().edges.length);
  });

  // @spec RPT-FLOW-019
  it('writes the edges in reading order of their source node, so Tab moves node by node', async () => {
    await openFlow();
    const order = [...main().querySelectorAll('[data-flow-edge]')].map((g) => g.getAttribute('data-flow-edge').split(':')[0]);
    // Each source node's edges sit together, and sources follow the map's reading order.
    const sources = order.filter((from, i) => i === 0 || order[i - 1] !== from);
    expect(new Set(sources).size, 'one run per source node').toBe(sources.length);
    // Left to right by node origin, then top to bottom: Draft, Submitted, Returned, Assigned, Closed, Coaching delivered.
    expect(sources).toEqual(['draft', 'submitted', 'returned', 'assigned_ops', 'closed', 'coaching_delivered']);
  });
});
