// The weekly brief at #/insights/brief (reporting design: Weekly brief,
// Leadership summary strip, View states; decisions G27 and G30): a printable
// summary for leads on the previous_week preset unless the route names
// another. In order: the header (product and organization name, period with
// its zone, programs, asOfIso, storeEpoch and storeRev), the summary strip,
// the Overview chart headlines, the top three breach reasons, recurrence and
// the queue aging buckets. No Care Navigator, MRN or evaluation free text is
// shown. "Copy summary" copies the same content as plain text, record IDs
// and no links, and confirms with a toast; print shows one column with the
// shell chrome, the filters and the button hidden.
// Without a boot (the shell preview) it is the route's placeholder page.
import { METRICS } from '../domain/metrics/catalog.js';
import { chartName } from '../domain/metrics/charts.js';
import { SLA_QUEUE_AGING_BUCKETS } from '../domain/metrics.js';
import { useOptionalToast, useShellBoot } from '../shell/NotificationBell.jsx';
import { PlaceholderPage } from '../shell/pages/PlaceholderPage.jsx';
import { usePausedSuffix } from '../shell/routeRecord.jsx';
import { useRouter } from '../shell/router.jsx';
import { buildQuery } from '../shell/routes.js';
import { Button } from '../ui/Button.jsx';
import { EmptyState } from '../ui/EmptyState.jsx';
import { formatDateTime, formatPeriod } from '../ui/format.js';
import { label, PERIOD_PRESET_LABELS, QUEUE_AGING_BUCKET_LABELS } from '../ui/labels.js';
import { PageHeader } from '../ui/PageHeader.jsx';
import { Skeleton } from '../ui/Skeleton.jsx';
import { figuresAsOfText, InsightsFilterBar, insightsFilterQuery, readInsightsFilter } from './InsightsFilterBar.jsx';
import { useReportQuery } from './reportQuery.js';
import { briefCaseText, SummaryStrip } from './SummaryStrip.jsx';

const NO_PROGRAMS = Object.freeze([]);
const SECTION = 'flex flex-col gap-2 rounded-lg border border-border bg-surface p-5';

/** A figure's display text: its display, its error message, or "No data". */
function displayOf(figure) {
  if (!figure) return 'No data';
  if (figure.error) return figure.error.message ?? 'Not available';
  return figure.display ?? 'No data';
}

const metricName = (key) => METRICS[key]?.label ?? key;

/** "Previous week, Sep 28 to Oct 4, 2026 (Eastern Time)". */
function periodLine(period) {
  if (!period) return '';
  return `${label(PERIOD_PRESET_LABELS, period.preset)}, ${formatPeriod(period)}`;
}

const programsLine = (programs) => (programs?.length ? programs.map((p) => (p.name ? `${p.name} (${p.code})` : p.code)).join(', ') : 'None');
const asOfLine = (header) => formatDateTime(header.asOfIso, { timeZone: header.period?.timezone });
const titleLine = (header) => `${header.productName} weekly brief${header.organizationName ? `, ${header.organizationName}` : ''}`;

/** The comparison note of a strip bullet: its tick label, suppression reason or band note. */
const bulletNotes = (bullet) => [bullet.tick?.label, bullet.tickSuppressedReason, bullet.note].filter(Boolean);

/** The rows of the queue aging section: one per bucket, in bucket order. */
const agingRows = (figure) => SLA_QUEUE_AGING_BUCKETS.map((bucket) => ({ bucket, count: figure?.split?.[bucket] ?? 0 }));

/**
 * The brief as plain text: the same content as the page, record IDs
 * included, links left out.
 * @spec RPT-BRIEF-014, RPT-BRIEF-020
 */
function briefText(data, names = {}) {
  const { header, summaryStrip: strip = {} } = data;
  const needs = strip.needsAttention ?? {};
  const lines = [
    titleLine(header),
    `Period: ${periodLine(header.period)}`,
    `Programs: ${programsLine(header.programs)}`,
    `Figures as of ${asOfLine(header)}. Store epoch ${header.storeEpoch}, revision ${header.storeRev}.`,
    '',
    strip.bottomLine ?? '',
    '',
    'Key figures',
    ...(strip.bullets ?? []).map((b) => `- ${metricName(b.metricKey)}: ${b.display}${bulletNotes(b).map((n) => ` (${n})`).join('')}`),
    '',
    'Needs attention now',
  ];
  if (needs.errors?.length) {
    for (const { error } of needs.errors) lines.push(`- ${error?.message}${error?.details?.requestId ? ` (request ID ${error.details.requestId})` : ''}`);
  } else if (!needs.items?.length) {
    lines.push('- Nothing needs attention now');
  } else {
    // A case keeps its ID here, beside the words the page shows (RPT-BRIEF-013).
    // A case's words already say it was routed, so no reason follows them (RPT-BRIEF-020).
    for (const item of needs.items) {
      if (item.entityType === 'recurrenceCase' && item.flagCode) lines.push(`- ${briefCaseText(item, names)} (${item.id})`);
      else lines.push(`- ${item.id}: ${item.reason}`);
    }
    if (needs.more > 0) lines.push(`- and ${needs.more} more`);
  }
  lines.push('', 'Chart headlines', ...(data.chartHeadlines ?? []).map((c) => `- ${chartName(c.chartKey)}: ${c.headline}`));
  lines.push('', 'Top breach reasons');
  if (data.breachReasons?.length) lines.push(...data.breachReasons.map((r) => `- ${r.label}: ${displayOf(r.figure)}`));
  else lines.push('- No closed breaches in this period');
  lines.push('', 'Recurrence', `- ${metricName('recur.opened')}: ${displayOf(data.recurrence?.opened)}`, `- ${metricName('recur.resolved')}: ${displayOf(data.recurrence?.resolved)}`);
  lines.push('', `Queue aging: ${displayOf(data.queueAging)} open attempts`);
  if (!data.queueAging?.error) lines.push(...agingRows(data.queueAging).map(({ bucket, count }) => `- ${label(QUEUE_AGING_BUCKET_LABELS, bucket)}: ${count}`));
  return lines.join('\n');
}

/** The header: product and organization, period and zone, programs, asOfIso, then storeEpoch and storeRev in a closed disclosure. */
// @spec RPT-BRIEF-017
function BriefHeader({ header }) {
  const rows = [
    ['Period', periodLine(header.period)],
    ['Programs', programsLine(header.programs)],
    ['Figures as of', asOfLine(header)],
  ];
  return (
    <section data-section="brief-header" className={SECTION}>
      <h2 className="text-h2">{titleLine(header)}</h2>
      <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1 text-sm">
        {rows.map(([term, value]) => (
          <div key={term} className="contents">
            <dt className="font-medium text-muted">{term}</dt>
            <dd className="min-w-0 break-words">{value}</dd>
          </div>
        ))}
      </dl>
      <details className="text-caption text-muted">
        <summary className="cursor-pointer">Data version</summary>
        Store epoch <span className="font-mono">{header.storeEpoch}</span>, revision <span className="tabular-nums">{header.storeRev}</span>
      </details>
    </section>
  );
}

function ListSection({ name, title, children }) {
  return (
    <section data-section={name} className={SECTION}>
      <h2 className="text-h3">{title}</h2>
      {children}
    </section>
  );
}

/** The brief's content in order. */
// @spec RPT-BRIEF-012, RPT-BRIEF-013
function BriefContent({ data }) {
  const headlines = data.chartHeadlines ?? [];
  const reasons = data.breachReasons ?? [];
  return (
    <>
      <BriefHeader header={data.header} />
      <SummaryStrip strip={data.summaryStrip} />
      <ListSection name="chart-headlines" title="Chart headlines">
        {headlines.length ? (
          <ul className="flex flex-col gap-1 text-sm">
            {headlines.map((c) => (
              <li key={c.chartKey}>
                <span className="font-medium">{chartName(c.chartKey)}:</span> {c.headline}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">No chart has a headline for this period</p>
        )}
      </ListSection>
      <ListSection name="breach-reasons" title="Top breach reasons">
        {reasons.length ? (
          <ul className="flex flex-col gap-1 text-sm">
            {reasons.map((r) => (
              <li key={r.label}>
                {r.label}: <span className="tabular-nums">{displayOf(r.figure)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">No closed breaches in this period</p>
        )}
      </ListSection>
      <ListSection name="recurrence" title="Recurrence">
        <ul className="flex flex-col gap-1 text-sm">
          {['recur.opened', 'recur.resolved'].map((key) => (
            <li key={key}>
              {metricName(key)}: <span className="tabular-nums">{displayOf(data.recurrence?.[key === 'recur.opened' ? 'opened' : 'resolved'])}</span>
            </li>
          ))}
        </ul>
      </ListSection>
      <ListSection name="queue-aging" title="Queue aging">
        <p className="text-sm tabular-nums">{displayOf(data.queueAging)} open attempts</p>
        {data.queueAging?.error ? null : (
          <ul className="flex flex-col gap-1 text-sm">
            {agingRows(data.queueAging).map(({ bucket, count }) => (
              <li key={bucket}>
                {label(QUEUE_AGING_BUCKET_LABELS, bucket)}: <span className="tabular-nums">{count}</span>
              </li>
            ))}
          </ul>
        )}
      </ListSection>
    </>
  );
}

/** The brief's sections in order, each at its drawn height, for the first load. */
const SECTION_SKELETONS = Object.freeze([
  ['brief-header', 'h-40'],
  ['summary-strip', 'h-56'],
  ['chart-headlines', 'h-32'],
  ['breach-reasons', 'h-24'],
  ['recurrence', 'h-20'],
  ['queue-aging', 'h-28'],
]);

// @spec RPT-VIEW-001
function BriefSkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true">
      {SECTION_SKELETONS.map(([name, height]) => (
        <Skeleton key={name} data-slot="brief-skeleton" data-section-skeleton={name} className={`${height} w-full rounded-lg`} />
      ))}
    </div>
  );
}

/**
 * The page: previous_week unless the route names a preset, the filter bar,
 * Copy summary, and the view states: a skeleton per section on the first
 * load, and a page-level error in place of every figure whenever the request
 * has failed, a refresh after earlier figures included.
 * @spec RPT-BRIEF-011, RPT-BRIEF-014, RPT-BRIEF-018, RPT-VIEW-007, UI-NAV-SHELL-031, DATA-BUILD-021
 * @spec RPT-VIEW-001, RPT-VIEW-005, RPT-VIEW-006
 */
function WeeklyBrief({ match }) {
  const { navigate, location } = useRouter();
  const { snapshot } = useShellBoot();
  const toast = useOptionalToast();
  const filter = readInsightsFilter(match?.query ?? {}, { defaultPreset: 'previous_week' });
  const { data: loaded, error, status, refreshing, refetch } = useReportQuery('insights', { page: 'brief', ...filter });
  const failed = status?.state === 'failed';
  // No stale figures beside a failure (RPT-VIEW-006).
  const data = failed ? null : loaded;
  usePausedSuffix(data ? figuresAsOfText(data.asOfIso, data.period?.timezone) : null);

  const programs = (snapshot?.bootstrap?.programs ?? NO_PROGRAMS).map((p) => ({ code: p.code ?? p.id, name: p.name }));
  const onFilterChange = (next) => navigate(`${location.path}${buildQuery(insightsFilterQuery(next))}`, { replace: true });
  const copy = async () => {
    try {
      await globalThis.navigator.clipboard.writeText(briefText(data, { programs: snapshot?.bootstrap?.programs ?? [], bootstrap: snapshot?.bootstrap }));
      toast?.({ variant: 'success', title: 'Summary copied' });
    } catch {
      toast?.({ variant: 'error', title: 'The summary could not be copied', description: 'Select the brief and copy it yourself.' });
    }
  };

  let body;
  if (failed) {
    const failure = error ?? status.lastFailure;
    body = (
      <div className="rounded-lg border border-border bg-surface">
        <EmptyState variant="error" error={{ message: failure?.message, details: { requestId: failure?.requestId ?? failure?.details?.requestId } }} onRetry={refetch} />
      </div>
    );
  } else if (!data) {
    body = <BriefSkeleton />;
  } else {
    body = <BriefContent data={data} />;
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Weekly brief"
        actions={
          data ? (
            <Button variant="secondary" className="print:hidden" onClick={copy}>
              Copy summary
            </Button>
          ) : null
        }
      />
      <div className="print:hidden">
        <InsightsFilterBar filter={filter} programs={programs} period={data?.period ?? null} onChange={onFilterChange} />
      </div>
      <p aria-live="polite" className="text-small text-muted print:hidden">
        {refreshing && !failed ? 'Updating' : ''}
      </p>
      {body}
    </div>
  );
}

// @spec RPT-BRIEF-011, UI-NAV-DEV-014
export function WeeklyBriefPage(props) {
  const { boot } = useShellBoot();
  if (!boot) return <PlaceholderPage {...props} />;
  return <WeeklyBrief {...props} />;
}
