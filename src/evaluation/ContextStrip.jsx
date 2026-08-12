// The Care Navigator context strip (evaluation-page design, Care Navigator
// context strip; recurrence design, Care Navigator context strip; decision
// G131): a read-only strip the evaluation page mounts directly above the
// review and coaching panels, never inside the shared action panel. The
// score trend and earlier coaching rows read RPT's careNavigatorContext query
// through useReportQuery (refetched on `evaluations` change refs); the open
// recurrence cases row reads RECUR's case list (re-run on `recurrenceCases`
// change refs) and is left out for readers without recurrence visibility.
// Each row loads, fails and retries on its own; the strip never blocks the
// panel. No MRN, no rank, no comparison with anyone else.
import { useEffect, useState } from 'react';

import { useSession } from '../app/session.jsx';
import { tierRank } from '../domain/recurrence.js';
import { useReportQuery } from '../insights/reportQuery.js';
import { useShellBoot } from '../shell/NotificationBell.jsx';
import { Link } from '../shell/router.jsx';
import { buildQuery, resolveEntityHref } from '../shell/routes.js';
import { Button } from '../ui/Button.jsx';
import { Sparkline } from '../ui/charts/Sparkline.jsx';
import { EntityLink } from '../ui/EntityLink.jsx';
import { formatLocalDate, formatScore } from '../ui/format.js';
import { CASE_STATUS_LABELS, EARLIER_COACHING_OUTCOME_LABELS, label, REQUIRED_ACTION_LABELS } from '../ui/labels.js';
import { Skeleton } from '../ui/Skeleton.jsx';
import { readStored, writeStored } from '../ui/storage.js';
import { evaluationTimeZone, recordDate } from './RecordColumn.jsx';

export const CONTEXT_STRIP_KEY = 'groundline:cnContext';
const TREND_WEEKS = 8;
const EARLIER_SHOWN = 5;
const NONE = Object.freeze([]);
const OWN_BASIS_NOTE = 'Based on evaluations assigned to you now or closed with your accepted coaching.';
// Readers who see recurrence cases; every other reader has no row (RECUR Roles). Leadership readers see only routed cases.
const CASE_READERS = new Set(['qa_lead', 'administrator', 'ops_lead', 'program_director']);
const ROUTED_READERS = new Set(['ops_lead', 'program_director']);
const casesEmptyText = (role) => (ROUTED_READERS.has(role) ? 'No open recurrence cases routed to leadership' : 'No open recurrence cases');

/** "Oct 5" for a YYYY-MM-DD key (the strip's window and marker dates). */
const monthDay = (dateKey) => formatLocalDate(dateKey).replace(/, \d{4}$/, '');
const isValue = (v) => typeof v === 'number' && Number.isFinite(v);

/** Whether the current record rates any rubric 1 or 2 (RPT-CONTEXT-007). */
function ratesLow(evaluation) {
  return Object.values(evaluation?.content?.results ?? {}).some((r) => r?.rating === 1 || r?.rating === 2);
}

/** The case list read for the strip's row: `{ state, rows, error, retry }`, re-run on a recurrenceCases change ref. */
function useActiveCases(boot, path) {
  const [result, setResult] = useState({ state: 'loading', rows: null, error: null });
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (!path || !boot) return undefined;
    let current = true;
    setResult((held) => ({ ...held, state: 'loading' }));
    boot.get(path).then(
      (body) => current && setResult({ state: 'loaded', rows: Array.isArray(body?.data) ? body.data : NONE, error: null }),
      // A failed read drops the earlier entries: never cached rows in place of an error (RECUR-UI-031).
      (error) => current && setResult({ state: 'failed', rows: null, error }),
    );
    return () => {
      current = false;
    };
  }, [boot, path, round]);
  useEffect(() => {
    if (!path || !boot?.onLiveEvent) return undefined;
    return boot.onLiveEvent((type, payload) => {
      if (type === 'resync' || (type === 'change' && (payload?.changes ?? NONE).some((ref) => ref?.collection === 'recurrenceCases'))) setRound((n) => n + 1);
    });
  }, [boot, path]);
  return { ...result, retry: () => setRound((n) => n + 1) };
}

function Row({ id, title, children }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <h3 id={id} className="text-sm font-semibold text-text">
        {title}
      </h3>
      {children}
    </section>
  );
}

// Shown only for a row's first load (UI-DS-FEED-011): never in place of an error or earlier data.
function RowLoading({ pending }) {
  return (
    <div className="flex flex-col gap-2">
      {pending ? <Skeleton className="w-2/3" /> : null}
      {pending ? <Skeleton className="w-1/2" /> : null}
    </div>
  );
}

function RowError({ failure, onRetry }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
      <span className="text-status-danger-fg">{failure?.message ?? 'This could not be loaded.'}</span>
      <Button variant="secondary" size={32} onClick={onRetry}>
        Retry
      </Button>
    </div>
  );
}

const Muted = ({ children }) => <p className="text-sm text-muted">{children}</p>;

function TrendRow({ id, name, query }) {
  const { data, status } = query;
  let body;
  if (status.state === 'failed') body = <RowError failure={status.lastFailure} onRetry={query.refetch} />;
  else if (data === undefined) body = <RowLoading pending />;
  else {
    const trend = data.trend ?? {};
    const points = (trend.points ?? NONE).map((p) => ({ key: p.basis?.fromDate, value: p.value, smallSample: Boolean(p.smallSample) }));
    const present = points.filter((p) => isValue(p.value));
    if (present.length === 0) body = <Muted>{`No counted evaluations for ${name} in these ${TREND_WEEKS} weeks.`}</Muted>;
    else {
      const window = `${TREND_WEEKS} weeks to the week of ${monthDay(trend.window?.toWeek)}`;
      const accepted = (trend.coachingMarkers ?? NONE).map((m) => monthDay(m.dateKey));
      // One marker per week, naming each accepted date: two coachings in one week share a point (and a key).
      const byWeek = new Map();
      for (const m of trend.coachingMarkers ?? NONE) byWeek.set(m.weekKey, [...(byWeek.get(m.weekKey) ?? NONE), monthDay(m.dateKey)]);
      const markers = [...byWeek].map(([key, dates]) => ({ key, label: `Coaching accepted ${dates.join(', ')}` }));
      const latest = present.at(-1).value;
      const sparkLabel = `Weekly average score, ${window}: ${formatScore(present[0].value)} to ${formatScore(latest)}.${accepted.length ? ` Coaching accepted ${accepted.join(', ')}.` : ''}`;
      body = (
        <div className="flex flex-wrap items-center gap-3 text-sm text-muted">
          <Sparkline points={points} markers={markers} label={sparkLabel} className="h-8 w-32" />
          <span>{window}</span>
          <span className="text-text tabular-nums">{`Latest ${formatScore(latest)}`}</span>
        </div>
      );
    }
  }
  return (
    <Row id={`${id}-trend`} title="Score trend">
      {body}
    </Row>
  );
}

function CasesRow({ id, role, boot, evaluation }) {
  const cnId = evaluation.content?.careNavigatorId ?? null;
  const path = cnId ? `/api/recurrence-cases${buildQuery({ careNavigatorId: cnId, programCode: evaluation.programCode, active: 'true' })}` : null;
  const cases = useActiveCases(boot, path);
  const capabilities = useSession()?.capabilities;
  let body;
  if (cases.state === 'failed') {
    const failure = cases.error;
    body = <RowError failure={{ message: failure?.message }} onRetry={cases.retry} />;
  } else if (cases.rows === null) body = <RowLoading pending />;
  else if (cases.rows.length === 0) body = <Muted>{casesEmptyText(role)}</Muted>;
  else {
    // Highest required tier first, then flag code (RECUR Row content).
    const ordered = [...cases.rows].sort((a, b) => tierRank(b.requiredActionKey) - tierRank(a.requiredActionKey) || String(a.flagCode).localeCompare(String(b.flagCode)));
    body = (
      <ul className="flex flex-col gap-2 text-sm">
        {ordered.map((c) => {
          const href = resolveEntityHref({ type: 'recurrence_case', id: c.id }, capabilities);
          const flag = (
            <>
              <span className="font-mono">{c.flagCode}</span> {c.flagNameSnapshot}
            </>
          );
          const held = tierRank(c.requiredActionKey) > tierRank(c.computedActionKey);
          return (
            <li key={c.id} className="flex flex-col gap-1">
              {href ? (
                <Link to={href} className="text-brand underline underline-offset-2 hover:no-underline">
                  {flag}
                </Link>
              ) : (
                <span>{flag}</span>
              )}
              <span className="text-muted">
                {`${label(REQUIRED_ACTION_LABELS, c.requiredActionKey)}${held ? ' (held)' : ''} · ${label(CASE_STATUS_LABELS, c.status)} · ${c.count} occurrence${c.count === 1 ? '' : 's'}`}
              </span>
            </li>
          );
        })}
      </ul>
    );
  }
  return (
    <Row id={`${id}-cases`} title="Open recurrence cases">
      {body}
    </Row>
  );
}

function CoachingRow({ id, evaluation, query, profileHref, timeZone }) {
  const { data, status } = query;
  let body;
  if (status.state === 'failed') body = <RowError failure={status.lastFailure} onRetry={query.refetch} />;
  else if (data === undefined) body = <RowLoading pending />;
  else {
    const entries = [...(data.earlierCoaching ?? NONE)].sort((a, b) => String(b.lastAtIso).localeCompare(String(a.lastAtIso))).slice(0, EARLIER_SHOWN);
    if (entries.length === 0) body = <Muted>{ratesLow(evaluation) ? 'No earlier coaching on these rubrics.' : 'No low-rated rubrics on this evaluation'}</Muted>;
    else {
      body = (
        <>
          <ul className="flex flex-col gap-1 text-sm">
            {entries.map((e) => (
              <li key={e.evaluationId} className="flex flex-wrap items-baseline gap-x-2">
                <EntityLink type="evaluation" id={e.evaluationId} />
                <span className="text-muted">{recordDate(e.lastAtIso, timeZone)}</span>
                <span className="font-mono">{(e.rubricCodes ?? NONE).join(', ')}</span>
                <span>{label(EARLIER_COACHING_OUTCOME_LABELS, e.outcome)}</span>
              </li>
            ))}
          </ul>
          {profileHref && Number(data.totalEarlierCoaching) > entries.length ? (
            <Link to={profileHref} className="self-start text-sm text-brand underline underline-offset-2 hover:no-underline">
              View all on the profile
            </Link>
          ) : null}
        </>
      );
    }
  }
  return (
    <Row id={`${id}-coaching`} title="Earlier coaching on these rubrics">
      {body}
    </Row>
  );
}

/** One Care Navigator's strip; keyed by that Care Navigator, so a correction reads afresh at once. */
function Strip({ evaluation, role, careNavigatorId }) {
  const { boot, snapshot } = useShellBoot();
  const capabilities = useSession()?.capabilities;
  const bootstrap = snapshot?.bootstrap ?? null;
  const [shown, setShown] = useState(() => readStored(CONTEXT_STRIP_KEY) !== 'hidden');
  // @spec RPT-CONTEXT-009
  const context = useReportQuery('careNavigatorContext', { evaluationId: evaluation.id });

  const content = evaluation.content ?? {};
  const name = (bootstrap?.careNavigators ?? NONE).find((cn) => cn.id === careNavigatorId)?.name ?? content.careNavigatorNameSnapshot ?? careNavigatorId ?? '';
  const profileHref = careNavigatorId ? resolveEntityHref({ type: 'care_navigator', id: careNavigatorId }, capabilities) : null;
  const id = `cn-context-${evaluation.id}`;
  const withCases = CASE_READERS.has(role);
  const toggle = () => {
    writeStored(CONTEXT_STRIP_KEY, shown ? 'hidden' : 'shown');
    setShown(!shown);
  };

  return (
    <section aria-labelledby={`${id}-heading`} data-slot="context-strip" className="flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={`${id}-heading`} className="text-base leading-6 font-semibold text-text">
          {profileHref ? (
            <Link to={profileHref} className="text-brand underline underline-offset-2 hover:no-underline">
              {name}
            </Link>
          ) : (
            name
          )}
          : recent context
        </h2>
        <Button variant="ghost" size={32} aria-expanded={shown} aria-controls={`${id}-rows`} onClick={toggle}>
          {shown ? 'Hide context' : 'Show context'}
        </Button>
      </div>
      {shown ? (
        <div id={`${id}-rows`} className="flex flex-col gap-4">
          {context.data?.basis === 'own_evaluations' ? <Muted>{OWN_BASIS_NOTE}</Muted> : null}
          <TrendRow id={id} name={name} query={context} />
          {withCases ? <CasesRow id={id} role={role} boot={boot} evaluation={evaluation} /> : null}
          <CoachingRow id={id} evaluation={evaluation} query={context} profileHref={profileHref} timeZone={evaluationTimeZone(evaluation, bootstrap)} />
        </div>
      ) : null}
    </section>
  );
}

/**
 * @spec UI-PAGE-CONTEXT-003, UI-PAGE-CONTEXT-004, UI-PAGE-CONTEXT-005, UI-PAGE-CONTEXT-006, UI-PAGE-CONTEXT-007, UI-PAGE-CONTEXT-008
 * @spec UI-PAGE-CONTEXT-009, UI-PAGE-CONTEXT-010, UI-PAGE-CONTEXT-011, UI-PAGE-CONTEXT-012, UI-PAGE-CONTEXT-013, UI-PAGE-CONTEXT-014
 * @spec UI-PAGE-CONTEXT-015, UI-PAGE-CONTEXT-016, UI-PAGE-CONTEXT-017, RPT-CONTEXT-007, RPT-CONTEXT-009, RECUR-UI-022, RECUR-UI-026, RECUR-UI-027, RPT-PERIOD-035
 * @spec RECUR-UI-028, RECUR-UI-029, RECUR-UI-030, RECUR-UI-031, DATA-BUILD-023, DATA-BUILD-024
 * @param {{ evaluation: object, role: string | null }} props `role` the reader's role key
 */
export function ContextStrip({ evaluation, role }) {
  const careNavigatorId = evaluation?.content?.careNavigatorId ?? null;
  if (!evaluation) return null;
  return <Strip key={careNavigatorId ?? ''} evaluation={evaluation} role={role} careNavigatorId={careNavigatorId} />;
}
