// The rubric-by-Care-Navigator heatmap, "Where coaching can help" (reporting
// design, Charts: the chart table row "Rubric by Care Navigator"): custom
// SVG, Care Navigators as rows in name order, rubric codes as columns, each
// cell the average rating written in the cell over a fill that deepens as the
// rating falls, cells with n under 3 marked by a corner triangle in the
// --viz-small-n token, row and column averages in the margins. Every cell
// drills to its ratings.
import { useSession } from '../../app/session.jsx';
import { holdsCapability } from '../../domain/capabilities.js';
import { Link, useRouter } from '../../shell/router.jsx';
import { routeFor } from '../../shell/routes.js';
import { ChartFrame } from '../../ui/charts/ChartFrame.jsx';
import { CELL_LINK } from '../../ui/layout.js';
import { ChartError, DrillMark, drillCell, drillQuery, figureText, nameOf, smallSampleText, useDrill } from '../overview/chartKit.jsx';

const NAME_WIDTH = 168;
const CELL_WIDTH = 72;
const ROW_HEIGHT = 32;
const HEADER_HEIGHT = 28;
const SMALL_N = 3;
/** The small-sample corner triangle's side, in px. */
const MARKER = 10;

const hasValue = (v) => typeof v === 'number' && Number.isFinite(v);
/** "4.3 (n = 5)" without its n, for the cell text. */
const valueText = (display) => String(display ?? '').replace(/ \(n = [\d,]+\)$/, '');

/** Fill opacity of a rating, 0.15 at 5 to 0.75 at 1; the text, not the fill, carries the value. */
const strength = (rating) => 0.15 + ((5 - Math.min(5, Math.max(1, rating))) / 4) * 0.6;

/**
 * A Care Navigator's name: a link to the profile for a viewer who may open
 * it, plain text otherwise. In the SVG the name is a click target with no tab
 * stop; the data table holds the same link for keyboard users. A linked
 * name keeps the link colour; a plain name is axis text, muted.
 * @spec RPT-PROFILE-018, UI-DS-VIZ-009
 */
/**
 * A figure with no data, drawn in its cell: "No data" and, on a second line,
 * its reason ("no records"), squeezed to the cell when longer (RPT-VIEW-009).
 */
function NoDataText({ figure, x, y }) {
  const reason = /^No data \((.+)\)$/.exec(figureText(figure))?.[1] ?? null;
  if (!reason) {
    return (
      <text x={x} y={y} textAnchor="middle" dominantBaseline="central" fontSize={12} fill="var(--text-muted)">
        No data
      </text>
    );
  }
  const room = CELL_WIDTH - 8;
  return (
    <text x={x} y={y - 7} textAnchor="middle" dominantBaseline="central" fill="var(--text-muted)" data-slot="no-data">
      <tspan x={x} fontSize={12}>
        No data
      </tspan>
      <tspan x={x} dy={14} fontSize={10} {...(reason.length * 5.5 > room ? { textLength: room, lengthAdjust: 'spacingAndGlyphs' } : {})}>
        {reason}
      </tspan>
    </text>
  );
}

function NavigatorName({ row, mayOpen, svg = null }) {
  const href = routeFor({ type: 'care_navigator', id: row.careNavigatorId });
  const { navigate } = useRouter();
  if (svg) {
    const text = (
      <text x={0} y={svg.y} dominantBaseline="central" fontSize={12} fill={mayOpen ? 'var(--brand)' : 'var(--text-muted)'}>
        {row.name}
      </text>
    );
    if (!mayOpen) return text;
    return (
      <g data-profile-link={href} onClick={() => navigate(href)} style={{ cursor: 'pointer' }}>
        <title>{`Open the profile of ${row.name}`}</title>
        {text}
      </g>
    );
  }
  if (!mayOpen) return row.name;
  return (
    <Link to={href} className={CELL_LINK}>
      {row.name}
    </Link>
  );
}

/**
 * `chart` is the rubric_heatmap object of chartFor (or a MetricError entry).
 * @spec RPT-VIEW-009, UI-DS-CHART-033, RPT-CHART-002, RPT-CHART-003, RPT-CHART-004, RPT-CHART-005, RPT-CHART-006, RPT-CHART-007, RPT-CHART-008, RPT-CHART-011, RPT-CHART-018, RPT-CHART-019, RPT-CHART-020, RPT-CHART-067
 */
export function RubricHeatmap({ chart, onRetry, headingLevel = 2 }) {
  const onDrill = useDrill();
  const { capabilities } = useSession();
  const mayOpen = holdsCapability(capabilities, 'careNavigator.profile.read');
  const name = nameOf(chart, 'Where coaching can help');
  if (chart?.error) return <ChartError name={name} error={chart.error} onRetry={onRetry} />;

  const rows = chart?.rows ?? [];
  const columns = chart?.columns ?? [];
  const scope = chart?.drillScope ?? {};
  const width = NAME_WIDTH + (columns.length + 1) * CELL_WIDTH;
  const height = HEADER_HEIGHT + (rows.length + 1) * ROW_HEIGHT;
  const cellX = (c) => NAME_WIDTH + c * CELL_WIDTH;
  const rowY = (r) => HEADER_HEIGHT + r * ROW_HEIGHT;

  const table = {
    caption: `${name}: average rating by Care Navigator and rubric`,
    columns: [
      { key: 'name', label: 'Care Navigator' },
      ...columns.map((column) => ({ key: `rubric-${column.rubricCode}`, label: column.rubricCode })),
      { key: 'average', label: 'Average' },
    ],
    rows: [
      ...rows.map((row) => ({
        name: <NavigatorName row={row} mayOpen={mayOpen} />,
        ...Object.fromEntries(columns.map((column) => [`rubric-${column.rubricCode}`, drillCell(figureText(row.cells?.[column.rubricCode]), drillQuery(row.cells?.[column.rubricCode], scope))])),
        average: figureText(row.average),
      })),
      {
        name: 'Average',
        ...Object.fromEntries(columns.map((column) => [`rubric-${column.rubricCode}`, drillCell(figureText(column.average), drillQuery(column.average, scope))])),
        average: '',
      },
    ],
  };

  // The small-sample marker is stated once, above the plot (RPT-CHART-050).
  const smallCount = rows.reduce((sum, row) => sum + columns.filter((column) => !row.cells?.[column.rubricCode] || row.cells[column.rubricCode].n < SMALL_N).length, 0);
  const smallNote = smallSampleText({ small: smallCount, total: rows.length * columns.length, noun: 'cells', marked: 'Cells marked in the corner', how: 'marked in the corner', threshold: `${SMALL_N} ratings` });

  // A focusable, named scroll box: keyboard users can scroll a heatmap wider than its card (axe scrollable-region-focusable).
  const renderChart = () => (
    <div className="flex flex-col gap-2">
    {smallNote ? (
      <p data-slot="small-sample-note" className="flex items-center gap-1 text-caption text-muted">
        <svg width={MARKER} height={MARKER} aria-hidden="true" className="shrink-0">
          <polygon points={`0,0 ${MARKER},0 ${MARKER},${MARKER}`} fill="var(--viz-small-n)" />
        </svg>
        {smallNote}
      </p>
    ) : null}
    <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={`${name}: scroll the heatmap`}>
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="block" aria-hidden="true">
        {columns.map((column, c) => (
          <text key={column.rubricCode} x={cellX(c) + CELL_WIDTH / 2} y={HEADER_HEIGHT - 10} textAnchor="middle" fontSize={12} fill="var(--text-muted)">
            <title>{column.label}</title>
            {column.rubricCode}
          </text>
        ))}
        <text x={cellX(columns.length) + CELL_WIDTH / 2} y={HEADER_HEIGHT - 10} textAnchor="middle" fontSize={12} fill="var(--text-muted)">
          Average
        </text>
        {rows.map((row, r) => (
          <g key={row.careNavigatorId}>
            <NavigatorName row={row} mayOpen={mayOpen} svg={{ y: rowY(r) + ROW_HEIGHT / 2 }} />
            {columns.map((column, c) => {
              const cell = row.cells?.[column.rubricCode];
              const filled = hasValue(cell?.value);
              const small = !cell || cell.n < SMALL_N;
              const x = cellX(c) + 1;
              const y = rowY(r) + 1;
              return (
                <DrillMark key={column.rubricCode} query={drillQuery(cell, scope)} onDrill={onDrill} title={`${row.name}, ${column.rubricCode}: ${figureText(cell)}`}>
                  <rect x={x} y={y} width={CELL_WIDTH - 2} height={ROW_HEIGHT - 2} fill={filled ? 'var(--viz-cat-2)' : 'none'} fillOpacity={filled ? strength(cell.value) : undefined} stroke="var(--viz-grid)" />
                  {small ? <polygon data-slot="small-n-marker" points={`${x + CELL_WIDTH - 2 - MARKER},${y} ${x + CELL_WIDTH - 2},${y} ${x + CELL_WIDTH - 2},${y + MARKER}`} fill="var(--viz-small-n)" /> : null}
                  {filled ? (
                    <text x={x + (CELL_WIDTH - 2) / 2} y={y + (ROW_HEIGHT - 2) / 2} textAnchor="middle" dominantBaseline="central" fontSize={12} fill="var(--text)" className="tabular-nums">
                      {valueText(cell.display)}
                    </text>
                  ) : (
                    <NoDataText figure={cell} x={x + (CELL_WIDTH - 2) / 2} y={y + (ROW_HEIGHT - 2) / 2} />
                  )}
                </DrillMark>
              );
            })}
            {hasValue(row.average?.value) ? (
              <text x={cellX(columns.length) + CELL_WIDTH / 2} y={rowY(r) + ROW_HEIGHT / 2} textAnchor="middle" dominantBaseline="central" fontSize={12} fill="var(--text-muted)" className="tabular-nums">
                {row.average.display}
              </text>
            ) : (
              <NoDataText figure={row.average} x={cellX(columns.length) + CELL_WIDTH / 2} y={rowY(r) + ROW_HEIGHT / 2} />
            )}
          </g>
        ))}
        <text x={0} y={rowY(rows.length) + ROW_HEIGHT / 2} dominantBaseline="central" fontSize={12} fill="var(--text-muted)">
          Average
        </text>
        {columns.map((column, c) => (
          <DrillMark key={column.rubricCode} query={drillQuery(column.average, scope)} onDrill={onDrill} title={`${column.rubricCode} average: ${figureText(column.average)}`}>
            {hasValue(column.average?.value) ? (
              <text x={cellX(c) + CELL_WIDTH / 2} y={rowY(rows.length) + ROW_HEIGHT / 2} textAnchor="middle" dominantBaseline="central" fontSize={12} fill="var(--text-muted)" className="tabular-nums">
                {valueText(column.average.display)}
              </text>
            ) : (
              <NoDataText figure={column.average} x={cellX(c) + CELL_WIDTH / 2} y={rowY(rows.length) + ROW_HEIGHT / 2} />
            )}
          </DrillMark>
        ))}
      </svg>
    </div>
    {/* The rubric key: every code with its rubric name, so "L5" is never a riddle (RPT-CHART-067). */}
    {columns.some((column) => column.label && column.label !== column.rubricCode) ? (
      <p data-slot="rubric-key" className="text-caption text-muted">
        {columns.map((column, c) => (
          <span key={column.rubricCode}>
            {c > 0 ? ' · ' : null}
            <span className="text-text">{column.rubricCode}</span> {column.label ?? column.rubricCode}
          </span>
        ))}
      </p>
    ) : null}
    </div>
  );

  return (
    <ChartFrame
      name={name}
      headline={chart?.headline ?? null}
      subtitle={chart?.subtitle}
      series={[{ key: 'ratings', label: name }]}
      renderChart={renderChart}
      table={table}
      pointCount={rows.length}
      minPoints={1}
      emptyText="No rated evaluations in this period"
      headingLevel={headingLevel}
    />
  );
}
