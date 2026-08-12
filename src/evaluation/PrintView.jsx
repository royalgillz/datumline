// The evaluation print view, `#/evaluations/{id}/print` (evaluation-page
// design, Print View): a chrome-less route inside the shell's boot and
// session states that reads one record through the client data layer (the
// expected-user header is the data layer's) and renders, from that one
// response, the eight parts of the printout, each a `data-print-section`
// element: header, score, rubric results, narrative, administration, SLA
// summary, timeline (oldest first) and the footer naming the printing time,
// the reader and the patient identifier line. "Back to {ID}" returns to the
// evaluation page in the same tab; Print calls window.print(). The record
// guard message replaces the view for a reader without `evaluation.read` and
// for a 403 or 404 read; any other failure shows the error with Retry. The
// print CSS is the shared UI-DS block in src/ui/index.css.
import { Fragment, useEffect, useSyncExternalStore } from 'react';
import { SearchX } from 'lucide-react';

import { useSession } from '../app/session.jsx';
import { useShellBoot } from '../shell/NotificationBell.jsx';
import { PlaceholderPage } from '../shell/pages/PlaceholderPage.jsx';
import { ShellMessage } from '../shell/pages/ShellMessage.jsx';
import { Link } from '../shell/router.jsx';
import { routeFor } from '../shell/routes.js';
import { BrandMark } from '../ui/BrandMark.jsx';
import { PRODUCT_NAME } from '../ui/brand.js';
import { Button, buttonLinkProps } from '../ui/Button.jsx';
import { EmptyState } from '../ui/EmptyState.jsx';
import { formatDateTime, formatEncounter, formatUserName } from '../ui/format.js';
import { label, poolLabel, ROLE_LABELS, STAGE_LABELS, STATUS_LABELS, TIMELINE_KIND_LABELS } from '../ui/labels.js';
import { MrnText } from '../ui/MrnText.jsx';
import { useServerNow } from '../work/useServerNow.js';
import {
  attemptCycles,
  breachText,
  ClosureSection,
  CoachingSection,
  CorrectionsSection,
  DecisionsSection,
  evaluationTimeZone,
  recordDate,
  FlagsSection,
  RecordSection,
  recordSectionIds,
  ReworkSection,
  snapshotOf,
  SummarySection,
  userName,
  Verbatim,
  VerificationSection,
} from './RecordColumn.jsx';
import { ClosedAttemptChip } from './Stepper.jsx';
import { shownTimeline } from './Timeline.jsx';
import { cn } from '../ui/cn.js';

const NONE = Object.freeze([]);
const GUARD_CODES = new Set(['FORBIDDEN', 'NOT_FOUND']);
const RECORD_GONE = 'This record is not available to you';
const PREPARING = 'Preparing the print view';
const FULL_POLICY = 'Contains a patient identifier; handle according to policy.';
const MASKED_POLICY = 'Patient identifier masked.';
const noSubscribe = () => () => {};
const CELL = 'px-1 py-1 align-top';
const HEAD = 'px-1 py-1 text-left font-medium';

/** A table cell whose text stays a separate word when the row is read or copied as plain text. */
function Cell({ children, className = CELL }) {
  return (
    <td className={className}>
      {children}{' '}
    </td>
  );
}

/** The record read of this visit, through the client data layer. */
function usePrintRead(boot, id) {
  const key = `/api/evaluations/${encodeURIComponent(id)}`;
  const cache = boot.cache;
  const view = useSyncExternalStore(cache?.subscribe ?? noSubscribe, () => cache?.queryView(key) ?? null);
  useEffect(() => {
    const release = cache.mount(key);
    cache.fetchQuery(key, { fresh: true }).catch(() => {}); // the failure is in the query status
    return release;
  }, [cache, key]);
  const failure = view?.status?.state === 'failed' ? view.status.lastFailure : null;
  const record = view?.status?.state === 'loaded' || (!failure && view?.data) ? (view?.data ?? null) : null;
  return { record, failure, retry: () => cache.fetchQuery(key, { fresh: true }).catch(() => {}) };
}

function Toolbar({ id, ready }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Link to={routeFor({ type: 'evaluation', id })} {...buttonLinkProps({ variant: 'secondary', size: 32, className: 'print:hidden' })}>
        {`Back to ${id}`}
      </Link>
      <Button size={32} disabled={!ready} onClick={() => window.print()}>
        Print
      </Button>
    </div>
  );
}

function HeaderPart({ record, bootstrap, organizationName }) {
  const content = record.content ?? {};
  const program = (bootstrap?.programs ?? NONE).find((p) => (p.code ?? p.id) === record.programCode);
  const rows = [
    ['Status', label(STATUS_LABELS, record.status)],
    ['Program', program?.name ?? record.programCode],
    ['Care Navigator', content.careNavigatorNameSnapshot ?? ''],
    ['QAS', userName(bootstrap, record.assignedQasUserId ?? record.qasUserId)],
    ['Encounter', content.encounterLocal ? formatEncounter(content, { recordKey: record.id }) : ''],
    // MrnText already reads "MRN ...", so the term names the patient (UI-PAGE-PRINT-028).
    ['Patient', <MrnText key="mrn" view={content} />],
  ];
  return (
    <section data-print-section="header" className="flex flex-col gap-3 border-b border-border pb-4">
      <div className="flex items-center gap-2 text-sm">
        <BrandMark size={24} label={PRODUCT_NAME} />
        <span className="font-medium">{organizationName}</span>
      </div>
      <h1 className="font-mono text-2xl leading-8 font-semibold text-text">{record.id}</h1>
      <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[max-content_1fr]">
        {rows.map(([name, value]) => (
          <div key={name} className="contents">
            <dt className="text-muted">{name}</dt>{' '}
            <dd>{value}</dd>{' '}
          </div>
        ))}
      </dl>
    </section>
  );
}

function RubricPart({ record }) {
  const results = record.content?.results ?? {};
  const rubrics = snapshotOf(record)?.rubrics ?? Object.keys(results).map((code) => ({ code, name: '', weight: null }));
  return (
    <section data-print-section="rubric-results" className="flex flex-col gap-2">
      <h2 className="text-lg font-semibold">Rubric results</h2>
      {/* Scrolls on a narrow screen, flows in print (UI-PAGE-PRINT-029). */}
      <div className="overflow-x-auto print:overflow-visible">
      <table className="w-full text-sm">
        <thead>
          <tr>
            <th scope="col" className={HEAD}>
              Rubric
            </th>
            <th scope="col" className={HEAD}>
              Weight
            </th>
            <th scope="col" className={HEAD}>
              Rating
            </th>
            <th scope="col" className={HEAD}>
              Evidence
            </th>
            <th scope="col" className={HEAD}>
              Comment
            </th>
          </tr>
        </thead>
        <tbody>
          {rubrics.map((rubric) => {
            const result = results[rubric.code] ?? {};
            const rating = typeof result.rating === 'number' ? String(result.rating) : result.rating === 'na' ? 'N/A' : 'Not rated';
            return (
              <tr key={rubric.code} className="border-t border-border">
                <Cell>{`${rubric.code} ${rubric.name ?? ''}`.trim()}</Cell>
                <Cell>{rubric.weight !== null && rubric.weight !== undefined ? `${rubric.weight}%` : ''}</Cell>
                <Cell>{rating}</Cell>
                <Cell className={`${CELL} font-mono tabular-nums`}>{result.evidenceTimestamp ?? ''}</Cell>
                <Cell>
                  <Verbatim text={result.rating === 'na' ? result.naJustification : result.comment} as="span" />
                </Cell>
              </tr>
            );
          })}
        </tbody>
      </table>
      </div>
    </section>
  );
}

function ownerOf(attempt, users) {
  const owner = (attempt.ownershipHistory ?? NONE).at(-1);
  if (!owner) return '';
  return owner.ownerKind === 'role_pool' ? poolLabel(owner.ownerRole) : formatUserName(users, owner.ownerUserId, owner.ownerNameSnapshot);
}

const SLA_COLUMNS = ['Stage', 'Attempt', 'Owner', 'Opened', 'Deadline', 'Completed', 'Outcome'];

/**
 * One row per attempt, grouped by cycle under a cycle header row once the record has been reopened, and a breach
 * row under each attempt with breach documentation across the six columns after Stage, as in the Record Column.
 * @spec UI-PAGE-PRINT-016
 */
function SlaPart({ record, users, timeZone, now }) {
  const when = (iso, zone) => (iso ? formatDateTime(iso, { timeZone: zone, variant: 'datetime', recordKey: record.id }) : '');
  const reopenings = record.administrativeReopenings ?? NONE;
  const groups = attemptCycles(record.slaAttempts ?? NONE, reopenings);
  return (
    <section data-print-section="sla" className="flex flex-col gap-2">
      <h2 className="text-lg font-semibold">SLA attempts</h2>
      {/* Scrolls on a narrow screen, flows in print (UI-PAGE-PRINT-029). */}
      <div className="overflow-x-auto print:overflow-visible">
      <table className="w-full text-sm">
        <thead>
          <tr>
            {SLA_COLUMNS.map((name) => (
              <th key={name} scope="col" className={HEAD}>
                {name}
              </th>
            ))}
          </tr>
        </thead>
        {groups.map((group) =>
          group.attempts.length === 0 ? null : (
            <tbody key={group.number}>
              {reopenings.length > 0 ? (
                <tr data-print-cycle={group.number} className="border-t border-border">
                  <th scope="colgroup" colSpan={SLA_COLUMNS.length} className={HEAD}>
                    {group.cut ? `Cycle ${group.number} (before the reopening on ${recordDate(group.cut, timeZone)})` : `Cycle ${group.number} (current)`}
                  </th>
                </tr>
              ) : null}
              {group.attempts.map((attempt) => {
                const zone = attempt.calendarSnapshot?.timezone;
                const breach = breachText(attempt);
                return (
                  <Fragment key={attempt.id}>
                    <tr data-print-attempt={attempt.id} className="border-t border-border">
                      <Cell>{label(STAGE_LABELS, attempt.stageType)}</Cell>
                      <Cell>{attempt.attemptNumber ?? ''}</Cell>
                      <Cell>{ownerOf(attempt, users)}</Cell>
                      <Cell>{when(attempt.startedAtIso, zone)}</Cell>
                      <Cell>{when(attempt.deadlineIso, zone)}</Cell>
                      <Cell>{attempt.closedAtIso ? `${attempt.closureKind === 'withdrawn' ? 'Withdrawn ' : ''}${when(attempt.closedAtIso, zone)}` : 'Open'}</Cell>
                      <Cell>{attempt.closedAtIso && attempt.outcome ? <ClosedAttemptChip attempt={attempt} attempts={record.slaAttempts ?? NONE} now={now} /> : ''}</Cell>
                    </tr>
                    {breach ? (
                      <tr data-print-breach={attempt.id}>
                        <td className={CELL} />
                        <td colSpan={SLA_COLUMNS.length - 1} className={CELL}>
                          {breach}{' '}
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })}
            </tbody>
          ),
        )}
      </table>
      </div>
    </section>
  );
}

/** The timeline oldest first in two columns, time then event, each entry with its reason (an Administrator reopening's included). */
// @spec UI-PAGE-PRINT-017, UI-PAGE-PRINT-030, EVAL-REOPEN-013
function TimelinePart({ record, users, timeZone }) {
  const entries = shownTimeline(record);
  return (
    <section data-print-section="timeline" className="flex flex-col gap-2">
      <h2 className="text-lg font-semibold">Timeline</h2>
      {entries.length === 0 ? (
        <p className="text-sm text-muted">No timeline entries yet</p>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr>
              <th scope="col" className={cn(HEAD, 'w-48')}>
                Time
              </th>
              <th scope="col" className={HEAD}>
                Event
              </th>
            </tr>
          </thead>
          <tbody>
            {entries.map((entry) => (
              <tr key={entry.key} data-print-entry={entry.key} className="border-t border-border break-inside-avoid">
                <td className={cn(CELL, 'whitespace-nowrap tabular-nums')}>{formatDateTime(entry.atIso, { timeZone, variant: 'datetime', recordKey: record.id })}</td>
                <td className={CELL}>
                  <p>
                    <span className="font-medium">{label(TIMELINE_KIND_LABELS, entry.kind)}</span>
                    {` ${entry.actorRole ? `${formatUserName(users, entry.actorUserId, entry.actorNameSnapshot)} (${label(ROLE_LABELS, entry.actorRole)})` : 'System'}`}
                  </p>
                  {entry.stageType ? <p>{label(STAGE_LABELS, entry.stageType)}</p> : null}
                  {entry.reason ? <Verbatim text={entry.reason} /> : null}
                  {entry.versionNumber !== null && entry.versionNumber !== undefined ? <p className="text-muted">{`Version ${entry.versionNumber}`}</p> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

/**
 * @spec UI-PAGE-PRINT-002, UI-PAGE-PRINT-008, UI-PAGE-PRINT-009, UI-PAGE-PRINT-010, UI-PAGE-PRINT-011, UI-PAGE-PRINT-012, UI-PAGE-PRINT-013, UI-PAGE-PRINT-014
 * @spec UI-PAGE-PRINT-015, UI-PAGE-PRINT-016, UI-PAGE-PRINT-017, UI-PAGE-PRINT-018, UI-PAGE-PRINT-019, UI-PAGE-PRINT-020, UI-PAGE-PRINT-025, UI-PAGE-PRINT-027
 * @spec UI-PAGE-PRINT-028, UI-PAGE-PRINT-029
 */
function PrintContent({ record, bootstrap, branding, user }) {
  const timeZone = evaluationTimeZone(record, bootstrap);
  const users = bootstrap?.users ?? NONE;
  const ids = recordSectionIds(record);
  const shared = { evaluation: record, bootstrap, timeZone };
  const nowIso = useServerNow();
  const full = typeof record.content?.mrn === 'string' && record.content.mrn !== '';
  const organizationName = branding?.organizationName ?? bootstrap?.settings?.organization?.name ?? '';
  return (
    <>
      <HeaderPart record={record} bootstrap={bootstrap} organizationName={organizationName} />
      <div data-print-section="score" className="flex flex-col gap-4">
        <SummarySection {...shared} />
        <FlagsSection evaluation={record} />
      </div>
      <RubricPart record={record} />
      <div data-print-section="narrative" className="flex flex-col gap-4">
        <RecordSection id="overall-comment" title="Overall comment">
          {record.content?.overallComment ? (
            <Verbatim text={record.content.overallComment} className="text-sm" />
          ) : (
            <p className="text-sm text-muted">No overall comment</p>
          )}
        </RecordSection>
        {ids.has('decision') ? <DecisionsSection {...shared} /> : null}
        {ids.has('rework-reason') ? <ReworkSection {...shared} /> : null}
        {ids.has('coaching') ? <CoachingSection {...shared} expanded /> : null}
        {ids.has('verification') ? <VerificationSection {...shared} /> : null}
        {record.closure ? <ClosureSection {...shared} /> : null}
      </div>
      <div data-print-section="administration">
        {ids.has('reopening') ? (
          <CorrectionsSection {...shared} />
        ) : (
          <RecordSection id="reopening" title="Corrections and reopenings">
            <p className="text-sm text-muted">No corrections or reopenings</p>
          </RecordSection>
        )}
      </div>
      <SlaPart record={record} users={users} timeZone={timeZone} now={nowIso} />
      <TimelinePart record={record} users={users} timeZone={timeZone} />
      <footer data-print-section="footer" className="flex flex-col gap-1 border-t border-border bg-bg pt-2 text-xs text-muted">
        <p>{`Printed ${formatDateTime(nowIso, { timeZone, variant: 'datetime' })} by ${user?.name ?? ''}.`}</p>{' '}
        <p>{full ? FULL_POLICY : MASKED_POLICY}</p>
      </footer>
    </>
  );
}

function PrintScreen({ boot, id }) {
  const { user, branding } = useSession();
  const { snapshot } = useShellBoot();
  const { record, failure, retry } = usePrintRead(boot, id);
  if (failure && GUARD_CODES.has(failure.code)) return <ShellMessage icon={SearchX} title={RECORD_GONE} linkLabel="Go back" />;
  return (
    <div data-print-view className="mx-auto flex w-full max-w-4xl flex-col gap-6">
      <Toolbar id={id} ready={Boolean(record)} />
      {record ? (
        <PrintContent record={record} bootstrap={snapshot?.bootstrap ?? null} branding={branding} user={user} />
      ) : (
        <>
          <h1 className="font-mono text-2xl leading-8 font-semibold text-text">{id}</h1>
          {failure ? (
            <EmptyState variant="error" error={{ message: failure.message, details: { requestId: failure.requestId } }} onRetry={retry} />
          ) : (
            <p aria-busy="true" className="text-sm text-muted">
              {PREPARING}
            </p>
          )}
        </>
      )}
    </div>
  );
}

/**
 * @spec UI-PAGE-PRINT-001, UI-PAGE-PRINT-004, UI-PAGE-PRINT-006, UI-PAGE-PRINT-007, IAM-CLIENT-009, IAM-CLIENT-010
 * @param {{ params?: { id?: string }, match?: { params?: { id?: string } } }} props
 */
export function PrintView(props) {
  const { boot } = useShellBoot();
  const { capabilities } = useSession();
  if (!boot) return <PlaceholderPage {...props} />;
  const id = props.params?.id ?? props.match?.params?.id;
  // A reader without the capability reads nothing and meets the record guard, as for a 403 or 404 read.
  if (!(capabilities ?? NONE).includes('evaluation.read')) return <ShellMessage icon={SearchX} title={RECORD_GONE} linkLabel="Go back" />;
  return <PrintScreen key={id} boot={boot} id={id} />;
}

