// The report page, #/reports/:id with the `version` query (reporting design,
// Report screens: Report page). It reads the definition (its name titles the
// page and the crumb), runs the published version the route names or the
// latest one visible to the reader through the report query, and renders the
// run by its chart type, with the version selector, the version and warning
// banners, the view states of every reporting view, and Export CSV for the
// four export roles. Without a boot (the shell preview) it is the route's
// placeholder page.
import { useEffect, useMemo, useState } from 'react';
import { SearchX } from 'lucide-react';

import { useShellBoot } from '../shell/NotificationBell.jsx';
import { useReloadData } from '../shell/useReloadData.js';
import { PlaceholderPage } from '../shell/pages/PlaceholderPage.jsx';
import { ShellMessage } from '../shell/pages/ShellMessage.jsx';
import { usePausedSuffix, useRouteRecord } from '../shell/routeRecord.jsx';
import { linkBackHash, useRouter } from '../shell/router.jsx';
import { buildQuery, routeFor } from '../shell/routes.js';
import { Banner } from '../ui/Banner.jsx';
import { EmptyState, RequestId } from '../ui/EmptyState.jsx';
import { Field } from '../ui/Field.jsx';
import { formatDateTime } from '../ui/format.js';
import { PageHeader } from '../ui/PageHeader.jsx';
import { Select } from '../ui/Select.jsx';
import { DensityControl, DensityProvider } from '../work/DataTable.jsx';
import { ExportCsvButton } from '../work/ExportCsv.jsx';
import { figuresAsOfText } from './InsightsFilterBar.jsx';
import { useReportQuery } from './reportQuery.js';
import { definitionName, definitionPath } from './reportDefinitions.js';
import { periodWords, ReportFigures, ReportSkeleton, resultPeriod } from './reportView.jsx';
import { useRefreshAnnouncement } from './useRefreshAnnouncement.js';

const CURRENT_DATA = 'Figures are computed from current data, not from the data at the time of the original export.';
const NONE = Object.freeze([]);
const RECORD_GONE = 'This record is not available to you';
const GUARD_CODES = new Set(['FORBIDDEN', 'NOT_FOUND']);

/** A `version` query that names a published version, as a number, else undefined. */
function versionOf(query) {
  const raw = query?.version;
  return typeof raw === 'string' && /^[1-9]\d*$/.test(raw) ? Number(raw) : undefined;
}

/**
 * @spec RPT-SCREEN-010, RPT-SCREEN-011, RPT-SCREEN-012, RPT-RUN-013, RPT-VIEW-008, UI-NAV-LIVE-004, UI-NAV-DEV-014, UI-WORK-TABLE-045, RPT-SCREEN-029
 */
export function ReportPage(props) {
  const { boot } = useShellBoot();
  if (!boot) return <PlaceholderPage {...props} />;
  return (
    <DensityProvider>
      <ReportScreen key={props.params?.id} boot={boot} id={props.params?.id} version={versionOf(props.query)} />
    </DensityProvider>
  );
}

// @spec UI-NAV-GUARD-005
function RecordGuard({ requestId }) {
  const back = linkBackHash(useRouter());
  return <ShellMessage icon={SearchX} title={RECORD_GONE} to={back} linkLabel="Go back" details={requestId ? <RequestId requestId={requestId} /> : null} />;
}

/**
 * The page's view states: a skeleton by chart type on the first load,
 * "Updating" while a refresh runs, one polite announcement per arrived
 * refresh, the page-level error in place of every figure when a run fails,
 * and the "Figures as of" suffix for the shell's paused banner.
 * @spec RPT-VIEW-001, RPT-VIEW-002, RPT-VIEW-003, RPT-VIEW-005, RPT-VIEW-006, RPT-VIEW-009, RPT-CALC-008, RPT-CALC-010, RPT-PERIOD-017, RPT-DRILL-024
 */
function ReportScreen({ boot, id, version }) {
  const { snapshot } = useShellBoot();
  const { navigate } = useRouter();
  const [read, setRead] = useState({ definition: null, error: null });
  const [attempt, setAttempt] = useState(0);
  // The definition is read outside the cache; the run reloads through useReportQuery.
  useReloadData(() => setAttempt((n) => n + 1));

  useEffect(() => {
    let live = true;
    boot.get(definitionPath(id)).then(
      (body) => live && setRead({ definition: body?.data ?? null, error: null }),
      (error) => live && setRead({ definition: null, error }),
    );
    return () => {
      live = false;
    };
  }, [boot, id, attempt]);


  const body = version ? { definitionId: id, publishedVersion: version } : { definitionId: id };
  const { data, meta, status, error, refreshing, refetch } = useReportQuery('run', body);

  // A live change to this definition (a new published version, an archive) reads it again and runs it again, so the
  // page shows the newer version, laid out by the version that produced its figures.
  // @spec RPT-SCREEN-022
  useEffect(() => {
    if (!boot?.onLiveEvent) return undefined;
    return boot.onLiveEvent((type, payload) => {
      if (type === 'change' && (payload?.changes ?? []).some((ref) => ref?.collection === 'reportDefinitions' && ref.id === id)) {
        setAttempt((n) => n + 1);
        refetch();
      }
    });
  }, [boot, id, refetch]);
  const failed = status.state === 'failed';
  const shown = failed ? null : data;
  const period = resultPeriod(shown);
  usePausedSuffix(shown ? figuresAsOfText(shown.asOfIso, period?.timezone) : null);
  const announcement = useRefreshAnnouncement(data, data ? `Figures updated as of ${formatDateTime(data.asOfIso, { timeZone: resultPeriod(data)?.timezone, variant: 'time' })}.` : '');

  const definition = read.definition;
  const versions = definition?.publishedVersions ?? NONE;
  const shownVersion = shown?.publishedVersion ?? version ?? definition?.latestPublishedVersion ?? null;
  const content = versions.find((v) => v.publishedVersion === shownVersion)?.content ?? versions.at(-1)?.content ?? definition?.workingDraft ?? null;
  const name = content?.name ?? definitionName(definition);
  const record = useMemo(() => (definition ? { ...definition, name } : null), [definition, name]);
  useRouteRecord(record);

  const programs = snapshot?.bootstrap?.programs ?? NONE;
  const latest = definition?.latestPublishedVersion ?? versions.at(-1)?.publishedVersion ?? null;
  const archived = shown?.definitionStatus === 'archived';
  const earlier = shown && (shown.isLatestPublishedVersion === false || archived);

  let figures;
  if (read.error && !definition) {
    figures = <EmptyState variant="error" error={{ message: read.error.message, details: { requestId: read.error.requestId ?? read.error.details?.requestId } }} onRetry={() => setAttempt((n) => n + 1)} />;
  } else if (failed) {
    const failure = error ?? status.lastFailure;
    figures = <EmptyState variant="error" error={{ message: failure?.message, details: { requestId: failure?.requestId ?? failure?.details?.requestId } }} onRetry={refetch} />;
  } else if (!data || !content) {
    // The run waits for the definition too: its chart type decides how the figures render.
    figures = <ReportSkeleton content={content} />;
  } else {
    figures = (
      <ReportFigures
        result={data}
        metrics={content?.metrics}
        chartType={content?.chartType ?? 'table'}
        run={{ definitionId: data.definitionId ?? id, publishedVersion: data.publishedVersion, storeEpoch: meta?.storeEpoch }}
        programs={programs}
        label={name}
      />
    );
  }

  // A definition the reader cannot see (its read or, before it answers, its run refused) is the record guard.
  const refused = definition ? null : [read.error, failed ? (error ?? status.lastFailure) : null].find((f) => f && GUARD_CODES.has(f.code));
  if (refused) return <RecordGuard requestId={refused.requestId ?? refused.details?.requestId} />;

  // The latest reads "Latest (version n)", so the reader tells it from an earlier one without opening the list (RPT-SCREEN-029).
  const versionOptions = [...versions]
    .sort((a, b) => b.publishedVersion - a.publishedVersion)
    .map((v, i) => ({ value: String(v.publishedVersion), label: i === 0 ? `Latest (version ${v.publishedVersion})` : `Version ${v.publishedVersion}` }));

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={name || 'Report'}
        description={period ? <span>{periodWords(period)}</span> : null}
        actions={
          // Bottom-aligned, so the buttons line up with the Version select.
          <div className="flex flex-wrap items-end gap-2">
            {refreshing && !failed ? <span className="text-small text-muted">Updating</span> : null}
            {versionOptions.length > 0 ? (
              // Named "Version" for assistive technology only: a visible label over "Version 1" said it twice.
              <Field label={<span className="sr-only">Version</span>} className="w-44">
                <Select
                  options={versionOptions}
                  value={shownVersion ? String(shownVersion) : undefined}
                  onValueChange={(next) => navigate(`${routeFor({ type: 'report_definition', id })}${buildQuery({ version: next })}`)}
                />
              </Field>
            ) : null}
            {shown && content?.chartType === 'table' ? <DensityControl /> : null}
            {shown ? <ExportCsvButton kind="report" body={{ definitionId: shown.definitionId ?? id, publishedVersion: shown.publishedVersion }} rowSetLabel={name} /> : null}
          </div>
        }
      />
      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>
      {earlier ? (
        <Banner variant="info">{`Version ${shown.publishedVersion} of ${latest ?? shown.publishedVersion}${archived ? ' (archived)' : ''}. ${CURRENT_DATA}`}</Banner>
      ) : null}
      {shown?.warnings?.length ? (
        <Banner variant="warning" title="Review this report">
          <ul className="flex list-disc flex-col gap-1 pl-5">
            {shown.warnings.map((warning, i) => (
              <li key={`${warning.code}-${i}`}>{warning.message}</li>
            ))}
          </ul>
        </Banner>
      ) : null}
      {figures}
    </div>
  );
}
