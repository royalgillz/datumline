// The live workflow map at #/insights/flow (reporting design: Live Workflow
// Map; Insights Pages and Work Counts; View states). One custom SVG drawing
// of the HLD lifecycle: six status nodes at fixed positions and the fourteen
// lifecycle edges, every edge drawn even at zero. An open node shows its live
// count split by live state as text, a thin split bar with an accessible name
// and its stage median; the Closed node shows the closures in the period and
// drills through its two incoming edges; a Draft node the viewer may not see
// reads "Not visible to your role". Every node, bucket and edge links to its
// drill view, and a toggle lists every figure in a data table.
// Without a boot (the shell preview) it is the route's placeholder page.
import { useId, useState } from 'react';

import { encodeDrillTarget } from '../domain/metrics/drillTarget.js';
import { LIVE_STATE_BUCKETS } from '../domain/metrics.js';
import { useShellBoot } from '../shell/NotificationBell.jsx';
import { PlaceholderPage } from '../shell/pages/PlaceholderPage.jsx';
import { usePausedSuffix } from '../shell/routeRecord.jsx';
import { Link, useRouter } from '../shell/router.jsx';
import { buildQuery } from '../shell/routes.js';
import { Button } from '../ui/Button.jsx';
import { CELL_LINK } from '../ui/layout.js';
import { EmptyState } from '../ui/EmptyState.jsx';
import { FLOW_BUCKET_LABELS, label, STATUS_LABELS } from '../ui/labels.js';
import { PageHeader } from '../ui/PageHeader.jsx';
import { Skeleton } from '../ui/Skeleton.jsx';
import { useReportQuery } from './reportQuery.js';
import { figuresAsOfText, InsightsFilterBar, insightsFilterQuery, readInsightsFilter } from './InsightsFilterBar.jsx';

// The fixed layout, in viewBox units. Columns 330 apart, a 70 unit gap between nodes.
const VIEW_W = 1300;
const VIEW_H = 820;
const NODE_W = 260;
const NODE_H = 260;
const CLOSED_H = 130;
const NODE_ORIGIN = Object.freeze({
  closed: [990, 0],
  draft: [0, 200],
  submitted: [330, 200],
  assigned_ops: [660, 200],
  coaching_delivered: [990, 200],
  returned: [330, 540],
});

// Each lifecycle edge as a fixed path and the centre of its label.
const EDGE_GEOMETRY = Object.freeze({
  'draft:submitted': { d: 'M260 330 H330', at: [295, 330] },
  'submitted:closed': { d: 'M380 200 C380 30 700 30 990 30', at: [576, 51] },
  'submitted:returned': { d: 'M410 460 V540', at: [410, 500] },
  'submitted:assigned_ops': { d: 'M590 290 H660', at: [625, 290] },
  'returned:submitted': { d: 'M510 540 V460', at: [510, 500] },
  'assigned_ops:coaching_delivered': { d: 'M920 290 H990', at: [955, 290] },
  'coaching_delivered:assigned_ops': { d: 'M990 370 H920', at: [955, 370] },
  'coaching_delivered:closed': { d: 'M1120 200 V130', at: [1120, 165] },
  'closed:submitted': { d: 'M990 90 C700 90 450 100 450 200', at: [611, 108] },
  'closed:returned': { d: 'M1250 65 H1270 Q1285 65 1285 80 V665 Q1285 680 1270 680 H590', at: [1010, 680] },
  'assigned_ops:submitted': { d: 'M660 370 H590', at: [625, 370] },
  'assigned_ops:returned': { d: 'M720 460 C720 580 660 600 590 600', at: [681, 575] },
  'coaching_delivered:submitted': { d: 'M1030 200 C1030 150 540 150 540 200', at: [785, 163] },
  'coaching_delivered:returned': { d: 'M1050 460 C1050 640 810 640 590 640', at: [902, 618] },
});

const STROKE_CAP = 8;
const BUCKET_ORDER = Object.freeze([...LIVE_STATE_BUCKETS, 'not_timed']);
const BUCKET_FILLS = Object.freeze({
  on_track: 'fill-muted',
  due_soon: 'fill-status-warning-fg',
  overdue: 'fill-status-danger-fg',
  overdue_follow_up: 'fill-status-danger-fg',
  no_open_attempt: 'fill-status-high-fg',
  multiple_open_attempts: 'fill-status-high-fg',
  not_timed: 'fill-border',
});
const NO_PROGRAMS = Object.freeze([]);

/** Stroke width grows with the count up to a fixed cap; the label, not the width, carries the number. */
const strokeWidthFor = (count) => Math.min(1 + Math.sqrt(Math.max(0, Number(count) || 0)), STROKE_CAP);

const nameOf = (status) => label(STATUS_LABELS, status);

/** A figure's display text: its display, its error message, or "No data". */
function displayOf(figure) {
  if (!figure) return 'No data';
  if (figure.error) return figure.error.message ?? 'Not available';
  return figure.display ?? 'No data';
}

/** A live-state bucket's name. */
function bucketName(bucket) {
  return label(FLOW_BUCKET_LABELS, bucket);
}

/** The non-empty buckets of a status_now split, in bucket order. */
function bucketsOf(figure) {
  const split = figure?.split ?? {};
  return BUCKET_ORDER.filter((bucket) => (split[bucket] ?? 0) > 0).map((bucket) => ({ bucket, count: split[bucket] }));
}

/** The drill route of a figure (population part), or null when the figure cannot drill. */
function drillHref(figure, extra, ctx) {
  const parts = figure?.drill?.parts ?? [];
  const part = parts.includes('population') ? 'population' : parts[0];
  const fp = part ? figure.drill.fingerprints?.[part] : undefined;
  if (!figure || figure.error || !fp || !ctx.storeEpoch) return null;
  const target = { key: figure.key, params: figure.params ?? {}, part, ...extra, programCodes: ctx.programCodes, asOfIso: figure.asOfIso, storeEpoch: ctx.storeEpoch, fp };
  return `#/insights/drill?${encodeDrillTarget(target)}`;
}

/** An edge figure's drill: its transitions over the page's resolved period. */
const edgeHref = (edge, ctx) => drillHref(edge.figure, { fromDate: ctx.period?.fromDate, toDate: ctx.period?.toDate }, ctx);

/** A link when there is a drill route, otherwise a plain group. */
function DrillLink({ to, children, ...rest }) {
  if (!to) return <g {...rest}>{children}</g>;
  return (
    <Link to={to} {...rest}>
      {children}
    </Link>
  );
}

/** The thin stacked bar of a node's live-state split; its accessible name carries the counts. */
function SplitBar({ buckets, y }) {
  const total = buckets.reduce((sum, b) => sum + b.count, 0);
  const width = NODE_W - 32;
  const name = total > 0 ? `By live state: ${buckets.map((b) => `${bucketName(b.bucket)} ${b.count}`).join(', ')}` : 'By live state: none open';
  let x = 16;
  return (
    <g data-slot="flow-split-bar" role="img" aria-label={name}>
      <rect x={16} y={y} width={width} height={6} rx={3} className="fill-(--viz-grid)" />
      {buckets.map(({ bucket, count }) => {
        const w = (count / total) * width;
        const segment = <rect key={bucket} x={x} y={y} width={w} height={6} className={BUCKET_FILLS[bucket]} />;
        x += w;
        return segment;
      })}
    </g>
  );
}

function MedianLine({ figure }) {
  return (
    <text x={16} y={NODE_H - 18} className="fill-muted text-caption">
      Median {displayOf(figure)}
    </text>
  );
}

/** An open-status node: live count, buckets, split bar and stage median. */
function OpenNode({ node, ctx }) {
  const name = nameOf(node.status);
  const figure = node.statusNow;
  const total = displayOf(figure);
  const buckets = bucketsOf(figure);
  return (
    <>
      <DrillLink to={drillHref(figure, {}, ctx)} aria-label={`${name}: ${total} open now`}>
        <text x={16} y={28} className="fill-text text-body-strong">
          {name}
        </text>
        <text x={16} y={50} className="fill-text text-small tabular-nums">
          {total} open now
        </text>
      </DrillLink>
      {buckets.map(({ bucket, count }, i) => (
        <DrillLink
          key={bucket}
          data-flow-bucket={bucket}
          to={drillHref(figure, { group: bucket }, ctx)}
          aria-label={`${name}, ${bucketName(bucket)}: ${count}`}
        >
          <text x={16} y={80 + i * 18} className="fill-text text-caption">
            {bucketName(bucket)}
          </text>
          <text x={NODE_W - 16} y={80 + i * 18} textAnchor="end" className="fill-text text-caption tabular-nums">
            {count}
          </text>
        </DrillLink>
      ))}
      <SplitBar buckets={buckets} y={NODE_H - 50} />
      <MedianLine figure={node.medianDuration} />
    </>
  );
}

/** The Draft node of a viewer who may not see drafts: no count, no buckets. */
function HiddenNode({ node }) {
  return (
    <>
      <text x={16} y={28} className="fill-text text-body-strong">
        {nameOf(node.status)}
      </text>
      <text x={16} y={50} className="fill-muted text-small">
        Not visible to your role
      </text>
      <MedianLine figure={node.medianDuration} />
    </>
  );
}

/** The Closed node: closures in the period, drilling through each incoming edge. */
// @spec RPT-FLOW-010, RPT-FLOW-016
function ClosedNode({ node, edges, ctx }) {
  const incoming = edges.filter((edge) => edge.to === 'closed');
  return (
    <>
      <text x={16} y={28} className="fill-text text-body-strong">
        {nameOf('closed')}
      </text>
      <text x={16} y={50} className="fill-text text-small tabular-nums">
        {node.closures ?? 0} closed in period
      </text>
      {incoming.map((edge, i) => {
        const from = label(STATUS_LABELS, edge.from, { short: true });
        return (
          <DrillLink key={edge.from} to={edgeHref(edge, ctx)} aria-label={`Closed from ${from}: ${displayOf(edge.figure)}`}>
            <text x={16} y={80 + i * 20} className="fill-text text-caption">
              From {from}
            </text>
            <text x={NODE_W - 16} y={80 + i * 20} textAnchor="end" className="fill-text text-caption tabular-nums">
              {displayOf(edge.figure)}
            </text>
          </DrillLink>
        );
      })}
    </>
  );
}

function FlowNode({ node, edges, ctx }) {
  const [x, y] = NODE_ORIGIN[node.status];
  const closed = node.status === 'closed';
  let body;
  if (closed) body = <ClosedNode node={node} edges={edges} ctx={ctx} />;
  else if (node.visible === false) body = <HiddenNode node={node} />;
  else body = <OpenNode node={node} ctx={ctx} />;
  return (
    <g data-flow-node={node.status} transform={`translate(${x} ${y})`}>
      <rect width={NODE_W} height={closed ? CLOSED_H : NODE_H} rx={8} strokeWidth={1} className="fill-surface stroke-border" />
      {body}
    </g>
  );
}

function FlowEdge({ edge, markerId, ctx }) {
  const geometry = EDGE_GEOMETRY[`${edge.from}:${edge.to}`];
  if (!geometry) return null;
  const text = displayOf(edge.figure);
  const [cx, cy] = geometry.at;
  const w = 12 + text.length * 7.5;
  return (
    <g data-flow-edge={`${edge.from}:${edge.to}`}>
      <DrillLink to={edgeHref(edge, ctx)} aria-label={`${nameOf(edge.from)} to ${nameOf(edge.to)}: ${text} in period`}>
        <path
          d={geometry.d}
          fill="none"
          strokeWidth={strokeWidthFor(edge.figure?.value)}
          strokeLinecap="round"
          markerEnd={`url(#${markerId})`}
          className="stroke-muted"
        />
        <g data-slot="flow-edge-label">
          <rect x={cx - w / 2} y={cy - 10} width={w} height={20} rx={10} strokeWidth={1} className="fill-surface stroke-border" />
          <text x={cx} y={cy + 4} textAnchor="middle" className="fill-text text-caption tabular-nums">
            {text}
          </text>
        </g>
      </DrillLink>
    </g>
  );
}

/**
 * The edges in reading order of their source node (left to right, then top to bottom, then by label
 * position), so Tab moves through the edge links node by node.
 */
// @spec RPT-FLOW-019
function inReadingOrder(edges) {
  const key = (edge) => [...(NODE_ORIGIN[edge.from] ?? [Infinity, Infinity]), ...[...(EDGE_GEOMETRY[`${edge.from}:${edge.to}`]?.at ?? [Infinity, Infinity])].reverse()];
  return [...edges].sort((a, b) => {
    const [ka, kb] = [key(a), key(b)];
    const i = ka.findIndex((v, n) => v !== kb[n]);
    return i === -1 ? 0 : ka[i] - kb[i];
  });
}

/** The SVG drawing: edges first, nodes above them. */
// @spec RPT-FLOW-008, RPT-FLOW-009, RPT-FLOW-010, RPT-FLOW-011, RPT-FLOW-012, RPT-FLOW-014, RPT-FLOW-019
// The map scrolls sideways below 880 px inside a focusable, named region (RPT-FLOW-017).
function FlowDrawing({ data, ctx }) {
  const markerId = `flow-arrow-${useId().replace(/:/g, '')}`;
  const edges = data.edges ?? [];
  return (
    <div data-section="workflow-map" role="region" aria-label="Workflow map, scrolls sideways" tabIndex={0} className="overflow-x-auto rounded-lg border border-border bg-surface p-4">
      <svg viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} role="group" aria-label="Workflow statuses and transitions" className="block h-auto w-full min-w-[880px]">
        <defs>
          <marker id={markerId} viewBox="0 0 10 10" refX={9} refY={5} markerWidth={10} markerHeight={10} markerUnits="userSpaceOnUse" orient="auto-start-reverse">
            <path d="M0 0 L10 5 L0 10 z" className="fill-muted" />
          </marker>
        </defs>
        {inReadingOrder(edges).map((edge) => (
          <FlowEdge key={`${edge.from}:${edge.to}`} edge={edge} markerId={markerId} ctx={ctx} />
        ))}
        {(data.nodes ?? []).map((node) => (
          <FlowNode key={node.status} node={node} edges={edges} ctx={ctx} />
        ))}
      </svg>
    </div>
  );
}

/**
 * The data table of every node and edge figure; each Count with a drill links to the same drill as its
 * node or edge on the map, the full-size equivalent of the map's small edge labels (WCAG 2.2 SC 2.5.8).
 */
// @spec RPT-FLOW-014, RPT-FLOW-018
function FlowTable({ data, id, ctx }) {
  const linked = (to, text) => (to ? <Link to={to} className={CELL_LINK}>{text}</Link> : text);
  const nodeValue = (node) => {
    if (node.status === 'closed') return `${node.closures ?? 0} closed in period`;
    if (node.visible === false) return 'Not visible to your role';
    return `${displayOf(node.statusNow)} open now`;
  };
  return (
    <table id={id} className="w-full border-collapse text-sm">
      <caption className="pb-2 text-left text-h3">Workflow map figures</caption>
      <thead>
        <tr className="border-b border-border text-left text-muted">
          <th scope="col" className="py-2 pr-4 font-medium">
            Status or transition
          </th>
          <th scope="col" className="py-2 pr-4 font-medium">
            Count
          </th>
          <th scope="col" className="py-2 font-medium">
            Median stage duration
          </th>
        </tr>
      </thead>
      <tbody>
        {(data.nodes ?? []).map((node) => (
          <tr key={node.status} className="border-b border-border">
            <th scope="row" className="py-2 pr-4 text-left font-medium">
              {nameOf(node.status)}
            </th>
            <td className="py-2 pr-4 tabular-nums">{node.status === 'closed' || node.visible === false ? nodeValue(node) : linked(drillHref(node.statusNow, {}, ctx), nodeValue(node))}</td>
            <td className="py-2 tabular-nums">{node.medianDuration ? displayOf(node.medianDuration) : ''}</td>
          </tr>
        ))}
        {(data.edges ?? []).map((edge) => (
          <tr key={`${edge.from}:${edge.to}`} className="border-b border-border">
            <th scope="row" className="py-2 pr-4 text-left font-medium">
              {nameOf(edge.from)} to {nameOf(edge.to)}
            </th>
            <td className="py-2 pr-4 tabular-nums">{linked(edgeHref(edge, ctx), displayOf(edge.figure))}</td>
            <td className="py-2" />
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * The page: filter bar, headline above the map, the map and its data table,
 * with the Insights view states.
 * @spec RPT-FLOW-008, RPT-FLOW-013, RPT-FLOW-014, RPT-VIEW-007, DATA-BUILD-021
 * @spec RPT-VIEW-005, RPT-VIEW-006, RPT-FLOW-017
 */
function WorkflowMap({ match }) {
  const { navigate, location } = useRouter();
  const { snapshot } = useShellBoot();
  const [showTable, setShowTable] = useState(false);
  const tableId = useId();
  const filter = readInsightsFilter(match?.query ?? {});
  const { data: loaded, meta, error, status, refreshing, refetch } = useReportQuery('insights', { page: 'flow', ...filter });
  const failed = status?.state === 'failed';
  // No stale map beside a failure (RPT-VIEW-006).
  const data = failed ? null : loaded;
  usePausedSuffix(data ? figuresAsOfText(data.asOfIso, data.period?.timezone) : null);

  const programs = (snapshot?.bootstrap?.programs ?? NO_PROGRAMS).map((p) => ({ code: p.code ?? p.id, name: p.name }));
  const onFilterChange = (next) => navigate(`${location.path}${buildQuery(insightsFilterQuery(next))}`, { replace: true });
  const ctx = { storeEpoch: meta?.storeEpoch, programCodes: filter.programCodes, period: data?.period };

  let body;
  if (failed) {
    const failure = error ?? status.lastFailure;
    body = (
      <div className="rounded-lg border border-border bg-surface">
        <EmptyState variant="error" error={{ message: failure?.message, details: { requestId: failure?.requestId ?? failure?.details?.requestId } }} onRetry={refetch} />
      </div>
    );
  } else if (!data) {
    body = <Skeleton className="aspect-[1300/860] w-full" />;
  } else {
    body = (
      <>
        <p data-section="flow-headline" className="text-h3 text-text">
          {data.headline?.text}
        </p>
        {/* Below 1280 px the content column can be narrower than the map. */}
        <p className="text-small text-muted xl:hidden print:hidden">Scroll sideways to see the whole map, or show the data table.</p>
        <FlowDrawing data={data} ctx={ctx} />
        <div className="flex flex-col gap-3 print:hidden">
          <Button variant="secondary" className="self-start" aria-expanded={showTable} aria-controls={showTable ? tableId : undefined} onClick={() => setShowTable((v) => !v)}>
            {showTable ? 'Hide data table' : 'Show data table'}
          </Button>
        </div>
        {showTable ? <FlowTable data={data} id={tableId} ctx={ctx} /> : null}
      </>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Workflow map" />
      <div className="print:hidden">
        <InsightsFilterBar filter={filter} programs={programs} period={data?.period ?? null} onChange={onFilterChange} />
      </div>
      <p aria-live="polite" className="text-small text-muted">
        {refreshing && !failed ? 'Updating' : ''}
      </p>
      {body}
    </div>
  );
}

// @spec RPT-FLOW-008, UI-NAV-DEV-014
export function WorkflowMapPage(props) {
  const { boot } = useShellBoot();
  if (!boot) return <PlaceholderPage {...props} />;
  return <WorkflowMap {...props} />;
}
