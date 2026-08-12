// The Insights dashboard at #/insights (reporting design, Insights Pages and
// Work Counts and its page table; Default period and filter bar; View
// states): My performance for QAS and Operational Personnel (insights.own),
// the Overview of each reports.read role. One bundle request per filter,
// refetched by useReportQuery; tiles, charts, the Care Navigator overview,
// the team board, the summary strip and the ground-truth panel in page order
// for the role. Without a boot (the shell preview) it is the route's
// placeholder page.
import { useSession } from '../app/session.jsx';
import { holdsCapability } from '../domain/capabilities.js';
import { useShellBoot } from '../shell/NotificationBell.jsx';
import { PlaceholderPage } from '../shell/pages/PlaceholderPage.jsx';
import { usePausedSuffix } from '../shell/routeRecord.jsx';
import { buildQuery } from '../shell/routes.js';
import { Link, useRouter } from '../shell/router.jsx';
import { EmptyState } from '../ui/EmptyState.jsx';
import { formatDateTime, formatUserName } from '../ui/format.js';
import { PageHeader } from '../ui/PageHeader.jsx';
import { Skeleton } from '../ui/Skeleton.jsx';
import { DataTable, DensityControl, DensityProvider } from '../work/DataTable.jsx';
import { NoProgramState, useNoProgram } from '../work/NoProgramState.jsx';
import { CareNavigatorOverviewTable } from './CareNavigatorOverviewTable.jsx';
import { BreachReasons } from './charts/BreachReasons.jsx';
import { ClassificationMix } from './charts/ClassificationMix.jsx';
import { OpsTeamLoad } from './charts/OpsTeamLoad.jsx';
import { QueueAging } from './charts/QueueAging.jsx';
import { RatingsChanged } from './charts/RatingsChanged.jsx';
import { RecurrenceTiers } from './charts/RecurrenceTiers.jsx';
import { RubricHeatmap } from './charts/RubricHeatmap.jsx';
import { ScoreTrend } from './charts/ScoreTrend.jsx';
import { SlaByStage } from './charts/SlaByStage.jsx';
import { TimeToAudit } from './charts/TimeToAudit.jsx';
import { WhyWorkIsReturned } from './charts/WhyWorkIsReturned.jsx';
import { GroundTruthPanel } from './GroundTruthPanel.jsx';
import { figuresAsOfText, InsightsFilterBar, insightsFilterQuery, readInsightsFilter } from './InsightsFilterBar.jsx';
import { drillCell, drillQuery, figureText } from './overview/chartKit.jsx';
import { MetricTile, tileName } from './overview/MetricTile.jsx';
import { useReportQuery } from './reportQuery.js';
import { SummaryStrip } from './SummaryStrip.jsx';
import { SKELETON_TILE_COUNTS } from './skeletonCounts.js';
import { useRefreshAnnouncement } from './useRefreshAnnouncement.js';

const CHARTS = Object.freeze({
  score_trend: ScoreTrend,
  classification_mix: ClassificationMix,
  rubric_heatmap: RubricHeatmap,
  sla_by_stage: SlaByStage,
  breach_reasons: BreachReasons,
  recurrence_tiers: RecurrenceTiers,
  ops_team_load: OpsTeamLoad,
  queue_aging: QueueAging,
  time_to_audit: TimeToAudit,
  return_reasons: WhyWorkIsReturned,
  ratings_changed: RatingsChanged,
});

/** QA Lead row 1: the work queues by live state. */
const QA_LEAD_QUEUES = Object.freeze(['queue.awaiting_review', 'queue.awaiting_verification', 'queue.critical_open', 'queue.recurrence_active']);
const NONE = Object.freeze([]);
/** The figures of the leadership summary strip, never repeated as a Program Director or Administrator tile (RPT-PAGE-017). */
const STRIP_KEYS = Object.freeze(['quality.avg_score', 'quality.meets_rate', 'sla.finalized_compliance', 'sla.compliance_incl_open', 'queue.critical_open']);
const TILE_GRID = 'grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-4';
// The QA Lead's five quality and review tiles: one row of five from 1024 px, so none is left alone (RPT-PAGE-028).
const FIVE_UP = 'grid grid-cols-[repeat(auto-fit,minmax(180px,1fr))] gap-4 lg:grid-cols-5';

/** The dashboard of the viewer: the Overview for reports.read, else My performance. */
function pageOf(capabilities) {
  return holdsCapability(capabilities, 'reports.read') ? 'overview' : 'me';
}

/** The layout group of an Overview role. */
function groupOf(role) {
  if (role === 'qa_lead' || role === 'ops_lead') return role;
  return 'director';
}

/**
 * @spec UI-NAV-MENU-011, RPT-PAGE-002, RPT-PAGE-003, RPT-PAGE-004, RPT-PAGE-005, RPT-PAGE-006, RPT-PAGE-007, RPT-PAGE-008, RPT-PAGE-009, RPT-PAGE-010
 * @spec RPT-PAGE-011, RPT-PAGE-012, RPT-PAGE-013, RPT-PAGE-014, RPT-PAGE-015, RPT-PAGE-016, RPT-PAGE-017, RPT-PAGE-018, RPT-PAGE-019, RPT-PAGE-020, RPT-PAGE-021, RPT-PAGE-022, RPT-PAGE-026, RPT-PAGE-027
 * @spec RPT-PAGE-024, UI-WORK-TABLE-045
 */
export function InsightsPage(props) {
  const { boot } = useShellBoot();
  const { capabilities } = useSession();
  const noProgram = useNoProgram();
  const page = pageOf(capabilities);
  const title = page === 'overview' ? 'Overview' : 'My performance';
  if (!boot) return <PlaceholderPage {...props} />;
  if (noProgram) {
    return (
      <div className="flex flex-col gap-4">
        <PageHeader title={title} />
        <NoProgramState />
      </div>
    );
  }
  return (
    <DensityProvider>
      <InsightsScreen page={page} title={title} query={props.query} />
    </DensityProvider>
  );
}

/**
 * The page's view states: skeletons on the first load, "Updating" while a
 * refresh runs, a page-level error in place of every figure when the request
 * fails, and the "Figures as of" suffix for the shell's paused banner.
 * @spec RPT-VIEW-001, RPT-VIEW-002, RPT-VIEW-003, RPT-VIEW-005, RPT-VIEW-006, RPT-VIEW-007, RPT-CALC-008, RPT-CALC-009, RPT-CALC-010
 */
function InsightsScreen({ page, title, query }) {
  const { snapshot } = useShellBoot();
  const { user } = useSession();
  const { navigate } = useRouter();
  const filter = readInsightsFilter(query);
  const { data, meta, status, error, refreshing, refetch } = useReportQuery('insights', { page, ...filter });
  const failed = status.state === 'failed';
  const timeZone = data?.period?.timezone;
  const shown = failed ? null : data;
  usePausedSuffix(shown ? figuresAsOfText(shown.asOfIso, timeZone) : null);
  const announcement = useRefreshAnnouncement(data, data ? `Figures updated as of ${formatDateTime(data.asOfIso, { timeZone, variant: 'time' })}.` : '');

  const programs = (snapshot?.bootstrap?.programs ?? NONE).map((p) => ({ code: p.code ?? p.id, name: p.name }));
  const onFilterChange = (next) => navigate(`#/insights${buildQuery(insightsFilterQuery(next))}`, { replace: true });
  const isAdministrator = user?.role === 'administrator';

  let body;
  if (failed) {
    const failure = error ?? status.lastFailure;
    body = <EmptyState variant="error" error={{ message: failure?.message, details: { requestId: failure?.requestId ?? failure?.details?.requestId } }} onRetry={refetch} />;
  } else if (!data) {
    body = <LoadingFigures page={page} group={groupOf(user?.role)} role={user?.role} />;
  } else {
    // A My performance figure drills with its page, so the drill reproduces the page population (RPT-DRILL-029).
    const scope = { programCodes: filter.programCodes, storeEpoch: meta?.storeEpoch, page: page === 'me' ? page : undefined };
    const context = { data, scope, timeZone, refetch };
    if (page === 'me') body = <MyPerformance {...context} />;
    else body = <Overview group={groupOf(user?.role)} {...context} />;
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={title}
        actions={
          <>
            {refreshing && !failed ? <span className="text-small text-muted">Updating</span> : null}
            {page === 'overview' && isAdministrator ? (
              <>
                <Link to="#/admin/health" className="text-small text-brand underline-offset-4 hover:underline">
                  System health
                </Link>
                <Link to="#/governance" className="text-small text-brand underline-offset-4 hover:underline">
                  Governance approvals
                </Link>
              </>
            ) : null}
          </>
        }
      />
      <InsightsFilterBar
        filter={filter}
        programs={programs}
        period={shown?.period ?? null}
        onChange={onFilterChange}
        actions={shown?.careNavigatorOverview || shown?.teamBoard ? <DensityControl /> : null}
      />
      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>
      {body}
    </div>
  );
}

const tileSkeletons = (count, className = TILE_GRID) => (
  <div className={className}>
    {Array.from({ length: count }, (_, i) => (
      <Skeleton key={i} className="h-28 w-full rounded-lg" />
    ))}
  </div>
);
const chartSkeleton = (className) => <Skeleton className={`h-72 w-full rounded-lg ${className ?? ''}`} />;

/**
 * First load: skeletons in the page's own layout (the role's rows of tiles,
 * charts, the summary strip and the team board), and no numbers.
 * @spec RPT-VIEW-001
 */
function LoadingFigures({ page, group, role }) {
  const counts = SKELETON_TILE_COUNTS;
  let rows;
  if (page === 'me') rows = [tileSkeletons(role === 'ops_personnel' ? counts.me.ops_personnel : counts.me.qas)];
  else if (group === 'qa_lead')
    rows = [
      tileSkeletons(counts.qa_lead.queues),
      <div key="charts" className="grid gap-4 lg:grid-cols-2">
        {chartSkeleton()}
        {chartSkeleton()}
      </div>,
      tileSkeletons(counts.qa_lead.quality, FIVE_UP),
    ];
  else if (group === 'ops_lead')
    rows = [
      <Skeleton key="board" className="h-48 w-full rounded-lg" />,
      <div key="load" className="grid gap-4 lg:grid-cols-3">
        {chartSkeleton('lg:col-span-2')}
        <div className="grid content-start gap-4">
          {Array.from({ length: counts.ops_lead.beside }, (_, i) => (
            <Skeleton key={i} className="h-28 w-full rounded-lg" />
          ))}
        </div>
      </div>,
    ];
  else
    rows = [
      <div key="strip" className="grid gap-4 lg:grid-cols-4">
        <Skeleton className="h-44 w-full rounded-lg lg:col-span-3" />
        {tileSkeletons(counts.director.rowOne, 'grid content-start gap-4')}
      </div>,
      <div key="charts" className="grid gap-4 lg:grid-cols-3">
        {chartSkeleton('lg:col-span-2')}
        {chartSkeleton()}
      </div>,
    ];
  return (
    <div className="flex flex-col gap-6" aria-busy="true">
      {rows.map((row, i) => (
        <div key={i}>{row}</div>
      ))}
    </div>
  );
}

function Tiles({ figures, scope, timeZone, period, refetch, className = TILE_GRID, row }) {
  if (figures.length === 0) return null;
  return (
    <div className={className} data-tile-row={row}>
      {figures.map((figure, i) => (
        <MetricTile key={`${figure.key}-${JSON.stringify(figure.params ?? {})}-${i}`} figure={figure} scope={scope} timeZone={timeZone} period={period} onRetry={refetch} />
      ))}
    </div>
  );
}

function ChartSlot({ chartKey, data, refetch, className }) {
  const chart = data.charts?.[chartKey];
  const Chart = CHARTS[chartKey];
  if (!chart || !Chart) return null;
  return (
    // A chart fills the height of its grid row, so cards in one row end together (RPT-PAGE-031).
    <div data-chart-key={chartKey} className={className ? `*:h-full ${className}` : '*:h-full'}>
      <Chart chart={chart} onRetry={refetch} />
    </div>
  );
}

function MyPerformance({ data, scope, timeZone, refetch }) {
  return <Tiles figures={data.metrics ?? NONE} scope={scope} timeZone={timeZone} period={data.period} refetch={refetch} />;
}

function CareNavigators({ overview }) {
  if (!overview) return null;
  return (
    <section data-section="care-navigator-overview" className="flex flex-col gap-3">
      <h2 className="text-h2">Care Navigators</h2>
      <CareNavigatorOverviewTable rows={overview.rows ?? NONE} trendWindow={overview.trendWindow} />
    </section>
  );
}

/**
 * The Operational Lead's team board: one row per Operational Personnel user,
 * in name order, each named through the client directory by user ID ("Name
 * (inactive)" for an inactive user still holding work); a cell with no data
 * states its reason.
 * @spec IAM-DIR-005, IAM-DIR-006, RPT-VIEW-009
 */
// @spec RPT-PAGE-030, RPT-PAGE-032
export function TeamBoard({ board, scope }) {
  const { snapshot } = useShellBoot();
  if (!board) return null;
  const users = snapshot?.bootstrap?.users;
  const rows = board.rows ?? NONE;
  const figureColumns = (rows[0]?.metrics ?? NONE).map((figure, i) => ({
    key: `figure-${i}`,
    header: tileName(figure),
    cell: (row) => {
      const cell = row.metrics?.[i];
      if (!cell) return '';
      if (cell.error) return <span className="text-status-danger-fg">{cell.error.message}</span>;
      return drillCell(figureText(cell), drillQuery(cell, scope));
    },
  }));
  const columns = [{ key: 'name', header: 'Operational Personnel', cell: (row) => (users ? formatUserName(users, row.userId, row.name) : row.name) }, ...figureColumns];
  return (
    <section data-section="team-board" className="flex flex-col gap-3">
      <h2 className="text-h2">Team board</h2>
      <DataTable
        label="Team board"
        columns={columns}
        rows={rows}
        rowKey={(row) => row.userId}
        // Below 768 px, one card per person: the name, then each figure with its name.
        renderCard={(row) => (
          <div className="flex flex-col gap-1">
            <div className="font-medium">{columns[0].cell(row)}</div>
            {/* Each name on its own line above its value, so a long name never squeezes the value (RPT-PAGE-032). */}
            <dl className="flex flex-col gap-2 text-small">
              {columns.slice(1).map((column) => (
                <div key={column.key}>
                  <dt className="text-muted">{column.header}</dt>
                  <dd className="min-w-0">{column.cell(row)}</dd>
                </div>
              ))}
            </dl>
          </div>
        )}
      />
    </section>
  );
}

/**
 * The review row (QA Lead row 6, Program Director and Administrator row 5):
 * Why work is returned and Ratings changed in review side by side, then Time
 * to audit beside the review.return_rate tile. Absent charts leave no gap.
 * @spec RPT-PAGE-024, RPT-PAGE-026
 */
function ReviewRow({ data, returnRate, chart, tiles }) {
  const hasReviewCharts = Boolean(data.charts?.return_reasons || data.charts?.ratings_changed);
  return (
    <>
      {hasReviewCharts ? (
        <div className="grid gap-4 lg:grid-cols-2">
          {chart('return_reasons')}
          {chart('ratings_changed')}
        </div>
      ) : null}
      {data.charts?.time_to_audit || returnRate.length > 0 ? (
        <div className="grid gap-4 lg:grid-cols-3">
          {chart('time_to_audit', 'lg:col-span-2')}
          <Tiles figures={returnRate} {...tiles} className="grid gap-4" />
        </div>
      ) : null}
    </>
  );
}

// @spec RPT-QUAL-014, RPT-PAGE-028, RPT-PAGE-029, RPT-PAGE-031
export function Overview({ group, data, scope, timeZone, refetch }) {
  const metrics = data.metrics ?? NONE;
  const tiles = { scope, timeZone, period: data.period, refetch };
  const chart = (chartKey, className) => <ChartSlot chartKey={chartKey} data={data} refetch={refetch} className={className} />;
  const returnRate = metrics.filter((m) => m.key === 'review.return_rate');

  if (group === 'qa_lead') {
    return (
      <div className="flex flex-col gap-6">
        <Tiles figures={metrics.filter((m) => QA_LEAD_QUEUES.includes(m.key))} {...tiles} />
        <div className="grid gap-4 lg:grid-cols-2">
          {chart('queue_aging')}
          {chart('sla_by_stage')}
        </div>
        <Tiles figures={metrics.filter((m) => !QA_LEAD_QUEUES.includes(m.key) && m.key !== 'review.return_rate')} {...tiles} className={FIVE_UP} row="quality" />
        <div className="grid gap-4 lg:grid-cols-3">
          {chart('score_trend', 'lg:col-span-2')}
          {chart('recurrence_tiers')}
        </div>
        <CareNavigators overview={data.careNavigatorOverview} />
        <ReviewRow data={data} returnRate={returnRate} chart={chart} tiles={tiles} />
      </div>
    );
  }

  // Time to audit (ops_coaching only, narrowed on the server) at full width after the team load row, no tile beside it.
  // @spec RPT-PAGE-025
  if (group === 'ops_lead') {
    return (
      <div className="flex flex-col gap-6">
        <TeamBoard board={data.teamBoard} scope={scope} />
        <div className="grid gap-4 lg:grid-cols-3">
          {chart('ops_team_load', 'lg:col-span-2')}
          <Tiles figures={metrics} {...tiles} className="grid gap-4" />
        </div>
        {data.charts?.time_to_audit ? <div className="grid gap-4">{chart('time_to_audit')}</div> : null}
      </div>
    );
  }

  // Row 1 keeps only the figures the summary strip does not carry; row 5 places the return rate beside Time to audit.
  const routed = metrics.filter((m) => m.key === 'queue.recurrence_routed');
  const rowOne = metrics.filter((m) => !STRIP_KEYS.includes(m.key) && m.key !== 'queue.recurrence_routed' && m.key !== 'review.return_rate');
  return (
    <div className="flex flex-col gap-6">
      {/* Row 1's tiles stand in a column beside the strip from 1024 px, so no tile sits alone on a row (RPT-PAGE-029). */}
      <div data-row="strip" className="grid gap-4 lg:grid-cols-4">
        {data.summaryStrip ? (
          <div className={rowOne.length > 0 ? 'min-w-0 lg:col-span-3' : 'min-w-0 lg:col-span-4'}>
            <SummaryStrip strip={data.summaryStrip} />
          </div>
        ) : null}
        <Tiles figures={rowOne} {...tiles} className="grid gap-4" row="one" />
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        {chart('score_trend', 'lg:col-span-2')}
        {chart('classification_mix')}
      </div>
      {chart('rubric_heatmap')}
      <CareNavigators overview={data.careNavigatorOverview} />
      <div className="grid gap-4 lg:grid-cols-3">
        {chart('recurrence_tiers', 'lg:col-span-2')}
        <Tiles figures={routed} {...tiles} className="grid gap-4" />
      </div>
      {data.groundTruth ? <GroundTruthPanel panel={data.groundTruth} storeEpoch={scope.storeEpoch} onRetry={refetch} /> : null}
      <ReviewRow data={data} returnRate={returnRate} chart={chart} tiles={tiles} />
    </div>
  );
}
