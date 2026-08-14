// The Care Navigator profile, #/care-navigators/:id (reporting design: Care
// Navigator profile). The profile query fills the header, Overview (score
// trend, rubric ratings beside the program average, Strengths and
// Development focus), Flags and recurrence and Coaching history; the
// Evaluations section is the All Evaluations list read with careNavigatorId
// fixed, so it shows only what the server returns to the reader, and never
// an MRN. The master-data record names the page and its breadcrumb. For
// Operational Personnel the server serves the own-evaluations form: a basis
// line, no program average and no Flags and recurrence section.
import { useEffect, useState } from 'react';

import { comparisonSpanText, formatOneDecimal } from '../domain/format.js';

import { useShellBoot } from '../shell/NotificationBell.jsx';
import { useReloadData } from '../shell/useReloadData.js';
import { PlaceholderPage } from '../shell/pages/PlaceholderPage.jsx';
import { usePausedSuffix, useRouteRecord } from '../shell/routeRecord.jsx';
import { useRouter } from '../shell/router.jsx';
import { buildQuery, routeFor } from '../shell/routes.js';
import { Button } from '../ui/Button.jsx';
import { ClassificationBadge } from '../ui/ClassificationBadge.jsx';
import { EmptyState } from '../ui/EmptyState.jsx';
import { EntityLink } from '../ui/EntityLink.jsx';
import { displayTimeZone, formatDateTime, formatLocalDate, programLabel } from '../ui/format.js';
import { CASE_STATUS_LABELS, label, REQUIRED_ACTION_LABELS } from '../ui/labels.js';
import { PageHeader } from '../ui/PageHeader.jsx';
import { Skeleton } from '../ui/Skeleton.jsx';
import { StatusPill } from '../ui/StatusPill.jsx';
import { DataTable, DensityControl, DensityProvider } from '../work/DataTable.jsx';
import { figuresAsOfText, InsightsFilterBar, insightsFilterQuery, readInsightsFilter } from './InsightsFilterBar.jsx';
import { ScoreTrend } from './charts/ScoreTrend.jsx';
import { suppressedText } from './overview/MetricTile.jsx';
import { useReportQuery } from './reportQuery.js';

const NONE = Object.freeze([]);

/**
 * "+2.4 points vs previous 30 days" for a figure's comparison, the suppression
 * reason ("No comparison: small sample") while it is suppressed, or null when
 * there is no comparison.
 * @spec RPT-PERIOD-032, RPT-VALUE-033, RPT-VALUE-034
 */
function deltaText(figure, period) {
  const comparison = figure?.comparison;
  if (!comparison) return null;
  if (comparison.suppressed) return suppressedText(comparison.suppressed);
  if (typeof comparison.delta !== 'number') return null;
  const sign = comparison.delta > 0 ? '+' : comparison.delta < 0 ? '−' : '';
  return `${sign}${formatOneDecimal(Math.abs(comparison.delta))} points vs ${comparisonSpanText(period?.preset, comparison)}`;
}

function roundOutcomeText(outcome) {
  if (outcome === 'accepted') return 'Accepted';
  if (outcome === 'returned') return 'Returned';
  return 'Submitted';
}

function Section({ id, title, children }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <h2 id={id} className="text-h2">
        {title}
      </h2>
      {children}
    </section>
  );
}

function Fact({ term, children }) {
  return (
    <div className="flex flex-col">
      <dt className="text-small text-muted">{term}</dt>
      <dd className="tabular-nums">{children}</dd>
    </div>
  );
}

/** GET a record or list once per path; `{ state, body, error, reload }`. */
function useGet(boot, path) {
  const [result, setResult] = useState({ state: 'loading', body: null, error: null });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setResult((held) => ({ ...held, state: 'loading' }));
    boot.get(path).then(
      (body) => current && setResult({ state: 'loaded', body, error: null }),
      (error) => current && setResult({ state: 'failed', body: null, error }),
    );
    return () => {
      current = false;
    };
  }, [boot, path, attempt]);
  useReloadData(() => setAttempt((n) => n + 1));
  return { ...result, reload: () => setAttempt((n) => n + 1) };
}

/**
 * @spec RPT-PROFILE-001, RPT-PROFILE-002, RPT-PROFILE-003, RPT-PROFILE-004, RPT-PROFILE-005, RPT-PROFILE-006, RPT-PROFILE-007, RPT-PROFILE-008, RPT-PROFILE-009, RPT-VIEW-001, RPT-VIEW-005, RPT-VIEW-006
 * @spec RPT-PROFILE-013, RPT-PROFILE-014, RPT-PROFILE-015, RPT-PROFILE-017, RECUR-UI-022, MDATA-READ-028, UI-WORK-TABLE-036, UI-DS-FMT-037
 * @spec UI-NAV-ROUTE-012, UI-NAV-MENU-025, UI-NAV-DEV-014, UI-WORK-TABLE-045
 */
export function CareNavigatorProfilePage(props) {
  const { boot } = useShellBoot();
  if (!boot) return <PlaceholderPage {...props} />;
  return (
    <DensityProvider>
      <ProfileScreen boot={boot} id={props.params?.id} query={props.query} />
    </DensityProvider>
  );
}

function ProfileScreen({ boot, id, query }) {
  const { snapshot } = useShellBoot();
  const { navigate } = useRouter();
  const filter = readInsightsFilter(query);
  const profile = useReportQuery('careNavigatorProfile', { careNavigatorId: id, ...filter });
  const record = useGet(boot, `/api/care-navigators/${encodeURIComponent(id)}`);
  const [evaluationRows, setEvaluationRows] = useState({ rows: NONE, nextCursor: null, more: false });
  const evaluations = useGet(boot, `/api/evaluations${buildQuery({ careNavigatorId: id, limit: 50 })}`);
  useEffect(() => {
    if (evaluations.state === 'loaded') setEvaluationRows({ rows: evaluations.body?.data ?? NONE, nextCursor: evaluations.body?.meta?.nextCursor ?? null, more: false });
  }, [evaluations.state, evaluations.body]);

  // The shell titles the page and the breadcrumb from the master-data record (current name, MDATA-READ-028).
  useRouteRecord(record.state === 'loaded' ? (record.body?.data ?? null) : null);
  const timeZone = displayTimeZone({}, snapshot?.bootstrap) ?? undefined;
  // A failed read shows its error in place of every figure, a refresh after data included (RPT-VIEW-005, RPT-VIEW-006).
  const failed = profile.status.state === 'failed';
  const data = failed ? null : profile.data;
  usePausedSuffix(data ? figuresAsOfText(data.asOfIso, timeZone) : null);

  function loadMoreEvaluations() {
    setEvaluationRows((held) => ({ ...held, more: true }));
    boot.get(`/api/evaluations${buildQuery({ careNavigatorId: id, limit: 50, cursor: evaluationRows.nextCursor })}`).then(
      (body) => setEvaluationRows((held) => ({ rows: [...held.rows, ...(body?.data ?? [])], nextCursor: body?.meta?.nextCursor ?? null, more: false })),
      () => setEvaluationRows((held) => ({ ...held, more: false })),
    );
  }

  const programs = (snapshot?.bootstrap?.programs ?? NONE).map((p) => ({ code: p.code ?? p.id, name: p.name }));
  const onFilterChange = (next) => navigate(`${routeFor({ type: 'care_navigator', id })}${buildQuery(insightsFilterQuery(next))}`, { replace: true });
  const name = data?.header?.name ?? record.body?.data?.name ?? id;
  // A first load is pending: no figures yet and no failure.
  const profileLoading = !data && !failed;
  const ownBasis = data?.basis === 'own_evaluations';
  const basisCount = data?.basisEvaluationCount ?? evaluationRows.rows.length;

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-4">
        <PageHeader
          title={name}
          description={
            ownBasis ? `Based on ${basisCount} evaluation${basisCount === 1 ? '' : 's'}: assigned to you now or closed with your accepted coaching` : undefined
          }
        />
        <InsightsFilterBar filter={filter} programs={programs} period={data?.period ?? null} onChange={onFilterChange} actions={<DensityControl />} />
      </div>

      {profileLoading ? <ProfileSkeleton /> : null}
      {failed ? (
        <EmptyState
          variant="error"
          title="This profile could not be loaded"
          error={{ message: profile.status.lastFailure?.message, details: { requestId: profile.status.lastFailure?.requestId ?? undefined } }}
          onRetry={profile.refetch}
        />
      ) : null}
      {data ? (
        <>
          <ProfileHeader header={data.header} programs={programs} period={data.period} />
          <Overview data={data} />
        </>
      ) : null}

      <Section id="cn-evaluations" title="Evaluations">
        <DataTable
          label={`Evaluations of ${name}`}
          columns={evaluationColumns(programs)}
          rows={evaluationRows.rows}
          rowKey={(row) => row.id}
          renderCard={(row) => (
            <div className="flex flex-col gap-1">
              {evaluationColumns(programs).map((column) => (
                <div key={column.key}>{column.cell(row)}</div>
              ))}
            </div>
          )}
          loading={evaluations.state === 'loading' && evaluationRows.rows.length === 0}
          error={evaluations.state === 'failed' ? { message: evaluations.error?.message, requestId: evaluations.error?.requestId } : null}
          onRetry={evaluations.reload}
          empty={<EmptyState variant="no-results" title="No evaluations" description="No evaluation of this Care Navigator is visible to you." />}
        />
        {evaluationRows.nextCursor ? (
          <Button variant="secondary" className="self-start" loading={evaluationRows.more} onClick={loadMoreEvaluations}>
            Load more
          </Button>
        ) : null}
      </Section>

      {data?.flagsAndRecurrence ? <FlagsAndRecurrence flags={data.flagsAndRecurrence} /> : null}
      {data ? <CoachingHistory coaching={data.coaching} timeZone={timeZone} /> : null}
    </div>
  );
}

/** The evaluations table's columns; a program reads by its name (UI-DS-FMT-037). */
// @spec RPT-PROFILE-025
const evaluationColumns = (programs) => [
  { key: 'id', header: 'Evaluation', cell: (row) => <EntityLink type="evaluation" id={row.id} /> },
  { key: 'encounter', header: 'Encounter', cell: (row) => (row.encounterLocal ? formatLocalDate(row.encounterLocal.slice(0, 10)) : '') },
  { key: 'program', header: 'Program', cell: (row) => (row.programCode ? programLabel(row.programCode, programs) : '') },
  { key: 'status', header: 'Status', cell: (row) => (row.status ? <StatusPill status={row.status} short /> : '') },
  {
    key: 'score',
    // The column holds the classification badge, so it is headed by it (RPT-PROFILE-025).
    header: 'Classification',
    cell: (row) => (row.scoreClassification ? <ClassificationBadge classification={row.scoreClassification} score={row.score ?? null} /> : ''),
  },
];

/**
 * The first load: a skeleton per header fact in the header's own grid, then the score trend
 * and the rubric table at their drawn sizes (RPT-VIEW-001).
 * @spec RPT-VIEW-001
 */
function ProfileSkeleton() {
  return (
    <div className="flex flex-col gap-8" aria-busy="true">
      <div className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3 lg:grid-cols-4">
        {Array.from({ length: 8 }, (_, i) => (
          <Skeleton key={i} data-skeleton="fact" className="h-11 w-full" />
        ))}
      </div>
      <Skeleton data-skeleton="trend" className="h-72 w-full rounded-lg" />
      <Skeleton data-skeleton="rubrics" className="h-48 w-full max-w-3xl rounded-lg" />
    </div>
  );
}

function ProfileHeader({ header, programs, period }) {
  if (!header) return null;
  const delta = deltaText(header.avgScore, period);
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3 lg:grid-cols-4">
      <Fact term="Programs">{(header.programCodes ?? NONE).map((code) => programLabel(code, programs)).join(', ') || 'None'}</Fact>
      <Fact term="Status">{header.status === 'inactive' ? 'Inactive' : 'Active'}</Fact>
      <Fact term="Evaluations">
        {header.evaluations?.display}
        <span className="block text-small text-muted">{header.evaluationsAllTime?.display} all time</span>
      </Fact>
      <Fact term="Average score">
        {header.avgScore?.display}
        {delta ? <span className="block text-small text-muted">{delta}</span> : null}
      </Fact>
      <Fact term="Red Flags">{header.redFlagOccurrences?.display}</Fact>
      <Fact term="Critical Failures">{header.criticalFailureOccurrences?.display}</Fact>
      {header.activeCases ? <Fact term="Recurrence cases">{header.activeCases.display}</Fact> : null}
      <Fact term="Last evaluated">{header.lastEvaluated ? formatLocalDate(header.lastEvaluated) : 'Never'}</Fact>
    </dl>
  );
}

/**
 * A table in a focusable named region that scrolls sideways, so a narrow screen with text spacing scrolls the table,
 * never the page.
 * @spec RPT-PROFILE-026
 */
function TableRegion({ label: name, children }) {
  return (
    <div role="region" aria-label={`${name}, scrolls sideways`} tabIndex={0} className="max-w-3xl overflow-x-auto rounded-sm focus-visible:ring-2 focus-visible:ring-(--focus-ring) focus-visible:outline-none">
      {children}
    </div>
  );
}

/**
 * The profile overview: the Overview's score trend chart over the profile's period (its empty state below 3 weeks,
 * RPT-CHART-012), rubric ratings with the below-average marker, and focus lists.
 * @spec RPT-CHART-012, RPT-PROFILE-021, RPT-PROFILE-022
 */
function Overview({ data }) {
  const rubrics = data.rubrics ?? NONE;
  const withProgramAverage = rubrics.some((r) => r.programAverage);
  const rubricName = (code) => {
    const rubric = rubrics.find((r) => r.rubricCode === code);
    return rubric ? `${rubric.rubricCode} ${rubric.label}` : code;
  };
  const focusList = (title, codes) =>
    codes?.length ? (
      <div className="flex flex-col gap-1">
        <h3 className="text-h3">{title}</h3>
        <ul className="list-disc pl-5 text-sm">
          {codes.map((code) => (
            <li key={code}>{rubricName(code)}</li>
          ))}
        </ul>
      </div>
    ) : null;

  return (
    <Section id="cn-overview" title="Overview">
      {data.trendChart ? <ScoreTrend chart={data.trendChart} headingLevel={3} /> : null}
      {rubrics.length ? (
        <TableRegion label="Rubric ratings">
        <table aria-label="Rubric ratings" className="w-full border-collapse text-sm">
          <thead>
            <tr className="text-left text-overline text-muted uppercase">
              <th scope="col" className="px-3 py-2">
                Rubric
              </th>
              <th scope="col" className="px-3 py-2">
                Average rating
              </th>
              {withProgramAverage ? (
                <th scope="col" className="px-3 py-2">
                  Program average
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {rubrics.map((rubric) => (
              <tr key={rubric.rubricCode} className="border-t border-border">
                <th scope="row" className="px-3 py-2 text-left font-normal">
                  {rubric.rubricCode} {rubric.label}
                </th>
                <td className="px-3 py-2 tabular-nums">
                  {rubric.careNavigator?.display}
                  {rubric.belowProgramAverage ? <span className="block text-caption text-muted">Below program average</span> : null}
                </td>
                {withProgramAverage ? <td className="px-3 py-2 tabular-nums">{rubric.programAverage?.display ?? ''}</td> : null}
              </tr>
            ))}
          </tbody>
        </table>
        </TableRegion>
      ) : null}
      {data.strengths?.length || data.developmentFocus?.length ? (
        <div className="grid gap-4 sm:grid-cols-2">
          {focusList('Strengths', data.strengths)}
          {focusList('Development focus', data.developmentFocus)}
        </div>
      ) : null}
    </Section>
  );
}

function FlagsAndRecurrence({ flags }) {
  // One line per flag code: its name, how many calls carried it and those evaluations.
  const byFlag = new Map();
  for (const occurrence of flags.occurrences ?? NONE) {
    const entry = byFlag.get(occurrence.flagCode) ?? { name: occurrence.flagNameSnapshot, evaluationIds: [] };
    entry.evaluationIds.push(...(occurrence.evaluationIds ?? NONE));
    entry.count = (entry.count ?? 0) + 1;
    byFlag.set(occurrence.flagCode, entry);
  }
  return (
    <Section id="cn-flags" title="Flags and recurrence">
      {byFlag.size === 0 ? <p className="text-sm text-muted">No flag occurrences in this period.</p> : null}
      <ul className="flex flex-col gap-2 text-sm">
        {[...byFlag].map(([code, entry]) => (
          <li key={code} className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-mono">{code}</span>
            <span>{entry.name}</span>
            <span className="text-muted">
              {entry.count} occurrence{entry.count === 1 ? '' : 's'}:
            </span>
            {entry.evaluationIds.map((evaluationId) => (
              <EntityLink key={evaluationId} type="evaluation" id={evaluationId} />
            ))}
          </li>
        ))}
      </ul>
      {(flags.cases ?? NONE).length ? (
        <TableRegion label="Recurrence cases">
        <table aria-label="Recurrence cases" className="w-full border-collapse text-sm">
          <thead>
            <tr className="text-left text-overline text-muted uppercase">
              <th scope="col" className="px-3 py-2">
                Case
              </th>
              <th scope="col" className="px-3 py-2">
                Flag
              </th>
              <th scope="col" className="px-3 py-2">
                Required action
              </th>
              <th scope="col" className="px-3 py-2">
                Status
              </th>
            </tr>
          </thead>
          <tbody>
            {flags.cases.map((item) => (
              <tr key={item.id} className="border-t border-border">
                <td className="px-3 py-2">
                  {/* @spec RPT-PROFILE-020 */}
                  <EntityLink type="recurrence_case" id={item.id} label={item.label} />
                </td>
                <td className="px-3 py-2">
                  <span className="font-mono">{item.flagCode}</span> {item.flagNameSnapshot ?? ''}
                </td>
                <td className="px-3 py-2">{item.requiredActionKey ? label(REQUIRED_ACTION_LABELS, item.requiredActionKey) : ''}</td>
                <td className="px-3 py-2">{item.status ? label(CASE_STATUS_LABELS, item.status) : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </TableRegion>
      ) : null}
    </Section>
  );
}

// @spec RPT-PROFILE-024
function CoachingHistory({ coaching, timeZone }) {
  const rounds = coaching?.rounds ?? NONE;
  return (
    <Section id="cn-coaching" title="Coaching history">
      {rounds.length === 0 ? <p className="text-sm text-muted">No coaching rounds yet.</p> : null}
      <ul className="flex flex-col gap-3 text-sm">
        {rounds.map((round, i) => (
          <li key={`${round.evaluationId}-${round.attemptNumber ?? i}`} className="flex flex-col gap-1 rounded-md border border-border p-3">
            <span className="flex flex-wrap items-baseline gap-x-2">
              <EntityLink type="evaluation" id={round.evaluationId} />
              <span className="font-semibold">{roundOutcomeText(round.outcome)}</span>
              {round.submittedAtIso ? <span className="text-muted">{formatDateTime(round.submittedAtIso, { timeZone })}</span> : null}
            </span>
            {round.focus ? <span>Focus: {round.focus}</span> : null}
            {round.correctiveAction ? <span>Corrective action: {round.correctiveAction}</span> : null}
          </li>
        ))}
      </ul>
      {/* A figure with no value would read "No data" as a stray last line (RPT-PROFILE-024). */}
      {typeof coaching?.scoreChangeAfter?.value === 'number' ? <p className="text-sm">Score change after coaching: {coaching.scoreChangeAfter.display}</p> : null}
    </Section>
  );
}
