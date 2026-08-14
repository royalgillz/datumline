// The leadership summary strip (reporting design: Leadership summary strip):
// the bottom-line sentence as the bundle gives it, the three bullet-graph KPIs,
// the Critical open count and "Needs attention now". Shared by the Program Director and
// Administrator Overview and the weekly brief.
import { METRICS } from '../domain/metrics/catalog.js';
import { periodBasisLabel } from '../domain/metrics/periods.js';
import { useShellBoot } from '../shell/NotificationBell.jsx';
import { BulletGraph } from '../ui/charts/BulletGraph.jsx';
import { RequestId } from '../ui/EmptyState.jsx';
import { EntityLink } from '../ui/EntityLink.jsx';
import { displayTimeZone, formatDateTime, programLabel } from '../ui/format.js';
import { Link } from '../shell/router.jsx';

/** The plain name of a strip KPI. */
const nameOf = (metricKey) => METRICS[metricKey]?.label ?? metricKey;

/**
 * A weekly brief case item in words, "{flag code} case, {program name}, routed {date}",
 * with no Care Navigator and no raw case ID (the copied text keeps the ID). The routed
 * date reads in the case's program zone, as every program-scoped instant does.
 * @spec RPT-BRIEF-013, UI-DS-TZ-006
 */
export function briefCaseText(item, { programs, bootstrap }) {
  const timeZone = displayTimeZone({ programCode: item.programCode }, bootstrap);
  const routed = formatDateTime(item.routedAtIso ?? item.deadlineIso, { timeZone, variant: 'date', recordKey: `recurrenceCase:${item.id}` });
  return `${item.flagCode} case, ${programLabel(item.programCode, programs)}${routed ? `, routed ${routed}` : ''}`;
}

/** A weekly brief case item: a case with no label, worded by its flag code and program (`briefCaseText`). */
export const isBriefCase = (item) => item.entityType === 'recurrenceCase' && !item.label && Boolean(item.flagCode);

/**
 * Needs attention now: linked records with their reasons, or each failed source, or the all-clear line.
 * A case item with a `label` (the Overview) is named by it through EntityLink; a brief case item
 * (no label, its flag code and program given) reads "{flag code} case, {program name}, routed {date}".
 * @spec RPT-DRILL-037, RPT-BRIEF-013, RPT-BRIEF-020
 */
function NeedsAttention({ needsAttention, Heading }) {
  const { snapshot } = useShellBoot();
  const bootstrap = snapshot?.bootstrap;
  const programs = bootstrap?.programs ?? [];
  const { items = [], more = 0, moreHref = null, errors = [] } = needsAttention ?? {};
  let body;
  if (errors.length > 0) {
    body = (
      <ul className="flex flex-col gap-2">
        {errors.map(({ source, error }) => (
          <li key={source} className="flex flex-col gap-1">
            <span className="text-small text-status-danger-fg">{error?.message}</span>
            {error?.details?.requestId ? <RequestId requestId={error.details.requestId} className="justify-start" /> : null}
          </li>
        ))}
      </ul>
    );
  } else if (items.length === 0) {
    body = <p className="text-small text-muted">Nothing needs attention now</p>;
  } else {
    body = (
      <ul className="flex flex-col gap-1">
        {items.map((item) => (
          <li key={`${item.entityType}-${item.id}`} className="text-small">
            {item.entityType === 'recurrenceCase' && item.label ? (
              <EntityLink type="recurrence_case" id={item.id} label={item.label} className="underline-offset-4" />
            ) : item.entityType === 'recurrenceCase' && item.flagCode ? (
              <Link to={item.href} className="text-brand underline-offset-4 hover:underline">
                {briefCaseText(item, { programs, bootstrap })}
              </Link>
            ) : (
              <Link to={item.href} className="font-mono text-brand underline-offset-4 hover:underline">
                {item.id}
              </Link>
            )}
            {/* A brief case item's words already say it was routed, so no reason follows them (RPT-BRIEF-020). */}
            {isBriefCase(item) ? null : <span className="text-muted">: {item.reason}</span>}
          </li>
        ))}
        {more > 0 && moreHref ? (
          <li className="text-small">
            <Link to={moreHref} className="text-brand underline-offset-4 hover:underline">
              and {more} more
            </Link>
          </li>
        ) : null}
      </ul>
    );
  }
  return (
    <div data-section="needs-attention" className="flex flex-col gap-2">
      <Heading className="text-h3">Needs attention now</Heading>
      {body}
    </div>
  );
}

/**
 * `strip` is the bundle's `summaryStrip`: `{ bottomLine, bullets, needsAttention }`.
 * @spec RPT-BRIEF-002, RPT-BRIEF-003, RPT-BRIEF-004, RPT-BRIEF-016, RPT-BRIEF-005, RPT-BRIEF-006, RPT-BRIEF-007, RPT-BRIEF-008, RPT-BRIEF-009, RPT-BRIEF-010, RPT-PERIOD-002, RPT-VALUE-020
 */
export function SummaryStrip({ strip, headingLevel = 2 }) {
  const Heading = headingLevel === 3 ? 'h3' : 'h2';
  const Sub = headingLevel === 3 ? 'h4' : 'h3';
  return (
    <section data-section="summary-strip" className="flex flex-col gap-4 rounded-lg border border-border bg-surface p-5">
      <Heading className="sr-only">Summary</Heading>
      <p data-slot="bottom-line" className="text-body-strong text-text">
        {strip?.bottomLine}
      </p>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-4">
        {(strip?.bullets ?? []).map((bullet) => (
          <div key={bullet.metricKey} data-metric-key={bullet.metricKey} className="flex min-w-0 flex-col gap-1">
            <Sub className="text-small text-muted">{nameOf(bullet.metricKey)}</Sub>
            {bullet.ranges ? (
              <BulletGraph
                value={bullet.value}
                display={bullet.display}
                ranges={bullet.ranges}
                tick={bullet.tick}
                tickSuppressedReason={bullet.tickSuppressedReason}
                unit="%"
              />
            ) : (
              // A count (Critical open) carries no ranges and shows its display only.
              <span className={bullet.value === null ? 'text-body-strong tabular-nums text-muted' : 'text-body-strong tabular-nums text-text'}>{bullet.display}</span>
            )}
            {bullet.basis || bullet.smallSample ? (
              <p className="text-caption text-muted">{[bullet.smallSample ? 'Small sample' : null, bullet.basis ? periodBasisLabel(bullet.basis) : null].filter(Boolean).join(' · ')}</p>
            ) : null}
            {bullet.note ? <p className="text-caption text-muted">{bullet.note}</p> : null}
          </div>
        ))}
      </div>
      <NeedsAttention needsAttention={strip?.needsAttention} Heading={Sub} />
    </section>
  );
}
