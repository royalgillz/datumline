// The Care Navigator overview table (reporting design: Care Navigator
// overview). Rows arrive in the server's "Needs support first" order and the
// viewer may re-sort any column on screen. No rank column, no highlight, no
// top list (RECUR-UI-022): every row is styled alike.
import { useMemo, useState } from 'react';
import { useSession } from '../app/session.jsx';
import { holdsCapability } from '../domain/capabilities.js';
import { Link } from '../shell/router.jsx';
import { routeFor } from '../shell/routes.js';
import { Button } from '../ui/Button.jsx';
import { Sparkline } from '../ui/charts/Sparkline.jsx';
import { formatLocalDate } from '../ui/format.js';
import { CELL_LINK } from '../ui/layout.js';
import { figureText, trendEmptyText } from './overview/figureText.js';
import { DataTable } from '../work/DataTable.jsx';

const DEFAULT_ORDER = 'Needs support first';

function directionText(direction) {
  if (direction === 'up') return 'Up';
  if (direction === 'down') return 'Down';
  if (direction === 'steady') return 'Steady';
  // Either half of the trend window has n below 3 (RPT-CNAV-009).
  return 'Too few weeks';
}

/** "None" when both flag counts are 0, else both counts (RPT-CNAV-012). */
function flagsText(row) {
  if (valueOf(row.redFlagOccurrences) === 0 && valueOf(row.criticalFailureOccurrences) === 0) return 'None';
  return `Red Flags ${figureText(row.redFlagOccurrences)}, Critical Failures ${figureText(row.criticalFailureOccurrences)}`;
}

const valueOf = (figure) => (figure && typeof figure.value === 'number' ? figure.value : null);
const SORT_VALUES = Object.freeze({
  name: (row) => row.name ?? '',
  evaluations: (row) => valueOf(row.evaluations),
  avgScore: (row) => valueOf(row.avgScore),
  direction: (row) => ({ down: 0, steady: 1, up: 2 })[row.direction] ?? null,
  flags: (row) => (valueOf(row.redFlagOccurrences) ?? 0) + (valueOf(row.criticalFailureOccurrences) ?? 0),
  activeCases: (row) => valueOf(row.activeCases),
  lastEvaluated: (row) => row.lastEvaluated ?? null,
});

/** Rows sorted by `sort` ('key' ascending, '-key' descending); missing values last either way. */
function sortRows(rows, sort) {
  if (!sort) return rows;
  const desc = sort.startsWith('-');
  const read = SORT_VALUES[sort.replace(/^-/, '')];
  return [...rows].sort((a, b) => {
    const x = read(a);
    const y = read(b);
    if (x === null || y === null) return x === null ? (y === null ? 0 : 1) : -1;
    const order = typeof x === 'string' ? x.localeCompare(y) : x - y;
    return desc ? -order : order;
  });
}

/** One shared y domain for every trend in the table, so the sparklines compare. */
function sharedDomain(rows) {
  const values = rows.flatMap((r) => (r.trend ?? []).map(valueOf)).filter((v) => v !== null);
  return values.length ? [Math.min(...values), Math.max(...values)] : undefined;
}

/** A row's sparkline points, keyed by week. */
const pointsOf = (row) => (row.trend ?? []).map((p, i) => ({ key: p.basis?.fromDate ?? String(i), value: valueOf(p), smallSample: Boolean(p.smallSample) }));

/** True when the row's drawn sparkline has a hollow (small-sample) point: any but the latest, which is always filled. */
function drawsHollow(row) {
  const points = pointsOf(row);
  if (trendEmptyText(points)) return false;
  const latest = points.findLastIndex((p) => p.value !== null);
  return points.some((p, i) => p.smallSample && p.value !== null && i !== latest);
}

/** The one small-sample statement above the table, naming only the marks shown (RPT-CNAV-023), or null. */
function smallSampleNote(rows) {
  const parts = [];
  if (rows.some((row) => row.avgScore?.smallSample)) parts.push('* Small sample: fewer than 3 evaluations.');
  if (rows.some(drawsHollow)) parts.push('Hollow trend points are weeks with fewer than 3.');
  return parts.length ? parts.join(' ') : null;
}

function trendLabel(row, toWeek) {
  const values = (row.trend ?? []).map(valueOf).filter((v) => v !== null);
  if (!values.length) return `Average score, 8 weeks to the week of ${toWeek}: no data`;
  return `Average score, 8 weeks to the week of ${toWeek}: first ${values[0].toFixed(1)}, latest ${values.at(-1).toFixed(1)}, ${values.length} of 8 weeks with data`;
}

/**
 * `rows` are the careNavigatorOverview rows in the server's default order;
 * `trendWindow` is `{ fromWeek, toWeek }`.
 * @spec RPT-CNAV-001, RPT-CNAV-004, RPT-CNAV-005, RPT-CNAV-006, RPT-CNAV-007, RPT-CNAV-008, RPT-CNAV-009, RPT-CNAV-010, RPT-CNAV-011
 * @spec RPT-CNAV-012, RPT-CNAV-013, RPT-CNAV-014, RPT-CNAV-015, RPT-CNAV-016, RPT-CNAV-017, RPT-PROFILE-018, RECUR-UI-022, RPT-VIEW-009, RPT-CHART-012, RPT-PERIOD-035
 * @spec RPT-CNAV-019, RPT-CNAV-020, RPT-CNAV-021, RPT-CNAV-023
 */
export function CareNavigatorOverviewTable({ rows = [], trendWindow }) {
  const { capabilities } = useSession();
  const [sort, setSort] = useState(null);
  const mayOpenProfile = holdsCapability(capabilities, 'careNavigator.profile.read');
  const toWeek = trendWindow?.toWeek ?? '';
  const domain = useMemo(() => sharedDomain(rows), [rows]);
  const shown = useMemo(() => sortRows(rows, sort), [rows, sort]);
  const anyDirection = rows.some((row) => ['up', 'steady', 'down'].includes(row.direction));
  const note = useMemo(() => smallSampleNote(rows), [rows]);

  const columns = [
    {
      key: 'name',
      header: 'Care Navigator',
      sortKey: 'name',
      // Names never wrap (RPT-CNAV-020).
      cell: (row) => (
        <span className="whitespace-nowrap">
          {mayOpenProfile ? (
            <Link to={routeFor({ type: 'care_navigator', id: row.careNavigatorId })} className={CELL_LINK}>
              {row.name}
            </Link>
          ) : (
            row.name
          )}
        </span>
      ),
    },
    { key: 'evaluations', header: 'Evaluations', sortKey: 'evaluations', cell: (row) => <span className="tabular-nums">{figureText(row.evaluations)}</span> },
    {
      key: 'avgScore',
      header: 'Average score',
      sortKey: 'avgScore',
      cell: (row) => (
        <span className="tabular-nums">
          {figureText(row.avgScore)}
          {/* The small-sample marker; the statement above the table names it once (RPT-CNAV-023). */}
          {row.avgScore?.smallSample ? '*' : null}
        </span>
      ),
    },
    {
      key: 'trend',
      header: `8 weeks to the week of ${formatLocalDate(toWeek)}`,
      // A trend with fewer than 3 filled weeks shows the empty-state count (RPT-CHART-012).
      cell: (row) => {
        const points = pointsOf(row);
        const empty = trendEmptyText(points);
        return empty ? <span className="text-small text-muted">{empty}</span> : <Sparkline points={points} label={trendLabel(row, toWeek)} domain={domain} />;
      },
    },
    // Left out while no row has a direction (RPT-CNAV-019).
    anyDirection ? { key: 'direction', header: 'Direction', sortKey: 'direction', cell: (row) => <span className="whitespace-nowrap">{directionText(row.direction)}</span> } : null,
    {
      key: 'flags',
      header: 'Flags',
      sortKey: 'flags',
      cell: (row) => <span className="tabular-nums">{flagsText(row)}</span>,
    },
    { key: 'activeCases', header: 'Active cases', sortKey: 'activeCases', cell: (row) => <span className="tabular-nums">{figureText(row.activeCases)}</span> },
    {
      key: 'lastEvaluated',
      header: 'Last evaluated',
      sortKey: 'lastEvaluated',
      cell: (row) => (row.lastEvaluated ? formatLocalDate(row.lastEvaluated) : 'None'),
    },
  ].filter(Boolean);
  // Below 768 px, one card per Care Navigator: the name, then each figure with its column name (RPT-CNAV-021).
  const renderCard = (row) => (
    <div className="flex flex-col gap-1">
      <div className="font-medium">{columns[0].cell(row)}</div>
      <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1 text-small">
        {columns.slice(1).map((column) => (
          <div key={column.key} className="contents">
            <dt className="text-muted">{column.key === 'trend' ? 'Trend' : column.header}</dt>
            <dd className="min-w-0">{column.cell(row)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2 text-small text-muted">
        {sort ? (
          <Button variant="ghost" size={32} onClick={() => setSort(null)}>
            Back to {DEFAULT_ORDER}
          </Button>
        ) : (
          <span>Order: {DEFAULT_ORDER}</span>
        )}
        {note ? <p data-slot="small-sample-note">{note}</p> : null}
      </div>
      <DataTable label="Care Navigators" columns={columns} rows={shown} rowKey={(row) => row.careNavigatorId} sort={sort} onSortChange={setSort} renderCard={renderCard} />
    </div>
  );
}
