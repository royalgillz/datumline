// The AI agreement page at #/insights/ai-agreement (AI scoring design, AI
// Agreement Page): AI ratings compared with QA Lead validated ratings on
// closed evaluations, by encounter date. The Insights filter bar, a scope
// line naming the scorer in neutral words, four headline figures, the
// per-rubric table and the largest disagreements linking to each evaluation.
import { useSession } from '../app/session.jsx';
import { holdsCapability } from '../domain/capabilities.js';
import { useShellBoot } from '../shell/NotificationBell.jsx';
import { PlaceholderPage } from '../shell/pages/PlaceholderPage.jsx';
import { usePausedSuffix } from '../shell/routeRecord.jsx';
import { buildQuery, routeFor } from '../shell/routes.js';
import { Link, useRouter } from '../shell/router.jsx';
import { MetricCard } from '../ui/charts/MetricCard.jsx';
import { EmptyState } from '../ui/EmptyState.jsx';
import { formatLocalDate, programLabel } from '../ui/format.js';
import { label, SCORER_LABELS } from '../ui/labels.js';
import { CELL_LINK } from '../ui/layout.js';
import { PageHeader } from '../ui/PageHeader.jsx';
import { Skeleton } from '../ui/Skeleton.jsx';
import { DataTable, DensityProvider } from '../work/DataTable.jsx';
import { figuresAsOfText, InsightsFilterBar, insightsFilterQuery, readInsightsFilter } from './InsightsFilterBar.jsx';
import { useReportQuery } from './reportQuery.js';

const NONE = Object.freeze([]);

/** @spec AI-UI-001, AI-UI-002, AI-UI-003, AI-UI-004, AI-UI-005, AI-UI-006, AI-UI-007 */
/** The first-load placeholder: four figure cards and the rubric table. */
function LoadingAgreement() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true">
      <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-4">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-28 w-full rounded-lg" />
        ))}
      </div>
      <Skeleton className="h-72 w-full rounded-lg" />
    </div>
  );
}

export function AiAgreementPage(props) {
  const { boot } = useShellBoot();
  const { capabilities } = useSession();
  if (!boot || !holdsCapability(capabilities, 'ai.agreement.read')) return <PlaceholderPage {...props} />;
  return (
    <DensityProvider>
      <AgreementScreen query={props.query} />
    </DensityProvider>
  );
}

const card = (row, columns) => (
  <div className="flex flex-col gap-1">
    {columns.map((column) => (
      <div key={column.key}>
        <span className="text-small text-muted">{column.header}: </span>
        {column.cell(row)}
      </div>
    ))}
  </div>
);

function AgreementScreen({ query }) {
  const { snapshot } = useShellBoot();
  const { navigate } = useRouter();
  const filter = readInsightsFilter(query);
  const { data, status, error, refreshing, refetch } = useReportQuery('aiAgreement', filter);
  const failed = status.state === 'failed';
  const shown = failed ? null : data;
  usePausedSuffix(shown ? figuresAsOfText(shown.asOfIso, shown.period?.timezone) : null);
  const programs = (snapshot?.bootstrap?.programs ?? NONE).map((p) => ({ code: p.code ?? p.id, name: p.name }));
  const apply = (next) => navigate(`#/insights/ai-agreement${buildQuery(insightsFilterQuery(next))}`, { replace: true });

  let content;
  if (failed) {
    const failure = error ?? status.lastFailure;
    content = <EmptyState variant="error" error={{ message: failure?.message, details: { requestId: failure?.requestId ?? failure?.details?.requestId } }} onRetry={refetch} />;
  } else if (!data) {
    content = <LoadingAgreement />;
  } else if (data.evaluations === 0) {
    content = <EmptyState variant="no-results" title="No closed evaluations to compare" description="Choose a longer period or other programs." />;
  } else {
    content = <Figures data={data} programs={programs} />;
  }

  const failedCount = shown?.excluded?.scorer_failed ?? 0;
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="AI agreement" actions={refreshing && !failed ? <span className="text-small text-muted">Updating</span> : null} />
      <InsightsFilterBar filter={filter} programs={programs} period={shown?.period ?? null} onChange={apply} />
      {shown ? (
        <p data-section="scope" className="text-body text-muted">
          {`${label(SCORER_LABELS, shown.scorer)} ratings compared with QA Lead validated ratings on closed evaluations, by encounter date.`}
          {failedCount > 0 ? ` ${failedCount} evaluations could not be scored.` : null}
        </p>
      ) : null}
      {content}
    </div>
  );
}

function Figures({ data, programs }) {
  const rubricColumns = [
    { key: 'rubric', header: 'Rubric', cell: (row) => `${row.code} ${row.name}` },
    { key: 'pairs', header: 'Pairs', cell: (row) => row.pairs },
    { key: 'exact', header: 'Exact agreement', cell: (row) => row.exact.display },
    { key: 'withinOne', header: 'Within one point', cell: (row) => row.withinOne.display },
    { key: 'mad', header: 'Mean absolute difference', cell: (row) => row.meanAbsoluteDifference.display },
  ];
  const disagreementColumns = [
    {
      key: 'evaluation',
      header: 'Evaluation',
      cell: (row) => (
        <Link to={routeFor({ type: 'evaluation', id: row.evaluationId })} className={CELL_LINK}>
          {row.evaluationId}
        </Link>
      ),
    },
    { key: 'program', header: 'Program', cell: (row) => programLabel(row.programCode, programs) },
    { key: 'encounter', header: 'Encounter date', cell: (row) => formatLocalDate(row.encounterDate) },
    { key: 'total', header: 'Total difference', cell: (row) => row.totalDifference },
    { key: 'differences', header: 'Rubrics that differ', cell: (row) => row.differences.map((d) => `${d.code} manual ${d.manual}, AI ${d.ai}`).join('; ') },
  ];
  return (
    <>
      <div data-section="headline" className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-4">
        <MetricCard name="Exact agreement" metric={data.exact} />
        <MetricCard name="Within one point" metric={data.withinOne} />
        <MetricCard name="Mean absolute difference" metric={data.meanAbsoluteDifference} />
        <MetricCard name="Evaluations compared" metric={{ display: String(data.evaluations) }} />
      </div>
      <section data-section="rubrics" className="flex flex-col gap-3">
        <h2 className="text-h2">Agreement by rubric</h2>
        <DataTable label="Agreement by rubric" columns={rubricColumns} rows={data.rubrics} rowKey={(row) => row.code} renderCard={(row) => card(row, rubricColumns)} />
      </section>
      <section data-section="disagreements" className="flex flex-col gap-3">
        <h2 className="text-h2">Largest disagreements</h2>
        <DataTable
          label="Largest disagreements"
          columns={disagreementColumns}
          rows={data.disagreements}
          rowKey={(row) => row.evaluationId}
          renderCard={(row) => card(row, disagreementColumns)}
          empty={<EmptyState variant="no-results" title="No disagreements" description="Every compared rating agrees." />}
        />
      </section>
    </>
  );
}
