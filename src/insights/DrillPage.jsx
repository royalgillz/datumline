// The figure drill-down page, #/insights/drill (reporting design: Drill-down
// and Reproducibility, Drill-target encoding, Drill rows). The route query is
// the drill target exactly; the page posts it to the drill-down query, pages
// the rows with Load more, says when the records changed since the figure,
// and links each record ID the viewer may open to its route (any other ID is
// plain text), and explains a link it cannot use in plain words. A figure
// whose asOfIso the server refuses (more than 24 hours old) is refreshed
// through the metrics query (the insights query for a My performance figure)
// and the page drills the refreshed figure instead. A work count adds "Open in
// {sidebar label}" as a separate, approximate link.
import { Fragment, useEffect, useRef, useState } from 'react';

import { useSession } from '../app/session.jsx';
import { holdsCapability } from '../domain/capabilities.js';
import { EVALUATION_STATUSES } from '../domain/constants.js';
import { encodeEvaluationFilter } from '../domain/evaluationFilter.js';
import { METRICS } from '../domain/metrics/catalog.js';
import { decodeDrillTarget, encodeDrillTarget } from '../domain/metrics/drillTarget.js';
import { navItemByKey, navItemLabel } from '../shell/nav.js';
import { useShellBoot } from '../shell/NotificationBell.jsx';
import { useReloadData } from '../shell/useReloadData.js';
import { PlaceholderPage } from '../shell/pages/PlaceholderPage.jsx';
import { usePausedSuffix } from '../shell/routeRecord.jsx';
import { Link, useRouter } from '../shell/router.jsx';
import { buildQuery, canOpenRoute, routeById, routeFor } from '../shell/routes.js';
import { Banner } from '../ui/Banner.jsx';
import { Button, buttonLinkProps } from '../ui/Button.jsx';
import { ClassificationBadge } from '../ui/ClassificationBadge.jsx';
import { Score } from '../ui/Score.jsx';
import { EmptyState } from '../ui/EmptyState.jsx';
import { EntityLink } from '../ui/EntityLink.jsx';
import { displayTimeZone, formatDateTime, formatLocalDate, programLabel } from '../ui/format.js';
import {
  CASE_STATUS_LABELS,
  CLOSURE_KIND_LABELS,
  label,
  LIVE_STATE_BUCKET_LABELS,
  LIVE_STATE_LABELS,
  FLOW_BUCKET_LABELS,
  METRIC_SPLIT_LABELS,
  OUTCOME_LABELS,
  QUEUE_AGING_BUCKET_LABELS,
  REQUIRED_ACTION_LABELS,
  STAGE_LABELS,
  STATUS_LABELS,
} from '../ui/labels.js';
import { PageHeader } from '../ui/PageHeader.jsx';
import { SlaChip } from '../ui/SlaChip.jsx';
import { StatusPill } from '../ui/StatusPill.jsx';
import { CELL_LINK } from '../ui/layout.js';
import { DataTable, DensityControl, DensityProvider } from '../work/DataTable.jsx';
import { ExportCsvButton } from '../work/ExportCsv.jsx';
import { figuresAsOfText } from './InsightsFilterBar.jsx';
import { useRefreshAnnouncement } from './useRefreshAnnouncement.js';

const DRILL_PATH = '/api/reports/queries/drilldown';
const METRICS_PATH = '/api/reports/queries/metrics';
const INSIGHTS_PATH = '/api/reports/queries/insights';
const CHANGED_TEXT = 'Data changed since this figure was shown. Refresh to reconcile.';
const FIGURE_INPUTS = Object.freeze(['preset', 'fromDate', 'toDate', 'programCodes', 'filter']);
/** The inputs of the insights query a My performance figure is recomputed with. */
const PAGE_INPUTS = Object.freeze(['preset', 'fromDate', 'toDate', 'programCodes']);
const LINK_HELP = 'Open the figure again and select it to see its records.';
/**
 * What each drill-target parameter means to a reader, [subject, plural], so
 * the invalid-link message names no parameter (reporting design, Invalid drill links).
 */
const LINK_PARTS = Object.freeze({
  key: ['The figure', false],
  params: ["The figure's settings", true],
  part: ['The records to list', true],
  group: ['The group', false],
  fromDate: ['The start of the period', false],
  toDate: ['The end of the period', false],
  preset: ['The period', false],
  programCodes: ['The programs', true],
  filter: ['The filters', true],
  page: ['Where the figure came from', false],
  asOfIso: ['The time of the figure', false],
  storeEpoch: ['The check that ties the link to its figure', false],
  fp: ['The check that ties the link to its figure', false],
});
const PART_TEXT = Object.freeze({
  numerator: 'The records counted in the numerator.',
  denominator: 'The records counted in the denominator.',
  population: 'Every record behind the figure.',
  excluded: 'The records left out of the figure.',
});

const isAsOfRefusal = (error) => error?.code === 'VALIDATION_FAILED' && Object.hasOwn(error.fields ?? {}, 'asOfIso');
/** A drill-down refusal of the link itself: a 422 on a target field, not on the figure's instant or the paging. */
const isLinkRefusal = (error) =>
  error?.code === 'VALIDATION_FAILED' && Object.keys(error.fields ?? {}).length > 0 && !Object.hasOwn(error.fields, 'asOfIso') && !Object.hasOwn(error.fields, 'cursor');
const sameParams = (a = {}, b = {}) => Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((name) => a[name] === b[name]);

/**
 * The invalid-link message: one plain sentence per problem (missing, or not
 * valid, by whether the link carries the parameter), then what to do.
 * @spec RPT-DRILL-033
 */
function invalidLinkText(errors, given) {
  const sentences = [];
  let extra = false;
  for (const field of Object.keys(errors ?? {})) {
    const name = field.split('.')[0];
    if (!Object.hasOwn(LINK_PARTS, name)) {
      extra = true;
      continue;
    }
    const [subject, plural] = LINK_PARTS[name];
    const sentence = `${subject} ${plural ? 'are' : 'is'} ${given.has(name) ? 'not valid' : 'missing'}.`;
    if (!sentences.includes(sentence)) sentences.push(sentence);
  }
  if (extra) sentences.push('The link has extra parts a drill link does not use.');
  return [...sentences, LINK_HELP].join(' ');
}
const isBucket = (key) => typeof key === 'string' && Object.hasOwn(LIVE_STATE_BUCKET_LABELS, key);

/**
 * The figure the target names, recomputed now: one metrics request with the
 * figure's period, program and filter inputs, or for a My performance figure
 * (`page` `me`) the insights query for that page, whose figure of the same key
 * and params it takes; returns the drill target of the refreshed figure (its
 * asOfIso, store epoch and the part's fingerprint).
 * @spec RPT-DRILL-007, RPT-DRILL-032
 */
async function refreshFigure(boot, target) {
  let response;
  let value;
  if (target.page === 'me') {
    const body = { page: 'me' };
    for (const name of PAGE_INPUTS) if (target[name] !== undefined) body[name] = target[name];
    response = await boot.post(INSIGHTS_PATH, body);
    value = response?.data?.metrics?.find((figure) => figure?.key === target.key && sameParams(figure.params, target.params));
  } else {
    const body = { metrics: [{ key: target.key, params: target.params ?? {} }] };
    for (const name of FIGURE_INPUTS) if (target[name] !== undefined) body[name] = target[name];
    response = await boot.post(METRICS_PATH, body);
    value = response?.data?.values?.[0];
  }
  const fp = value?.drill?.fingerprints?.[target.part];
  if (!value || value.error || !fp) throw value?.error ?? new Error('The figure could not be refreshed. Try again.');
  return { ...target, asOfIso: value.asOfIso, storeEpoch: response?.meta?.storeEpoch, fp };
}

/** The closest All Evaluations list URL for a work count (approximate: a list filter has no ownership round or fixed instant). */
function closestListHref(target) {
  const definition = METRICS[target.key]?.numerator ?? {};
  const filter = {};
  if (definition.status) filter.status = [].concat(definition.status);
  if (definition.statusNot) filter.status = EVALUATION_STATUSES.filter((s) => !definition.statusNot.includes(s));
  if (definition.assignedQasUserId === 'actor') filter.assignedQasUserId = ['me'];
  if (definition.assignedOpsUserId === 'actor') filter.opsAssigneeUserId = ['me'];
  if (definition.effectiveSeverity) filter.effectiveSeverity = [].concat(definition.effectiveSeverity);
  const states = isBucket(target.group) ? [target.group] : definition.openAttemptLiveState;
  if (states) filter.slaLiveState = [...states];
  if (target.programCodes?.length) filter.programCode = target.programCodes;
  return `#/evaluations${buildQuery(encodeEvaluationFilter(filter))}`;
}

function groupText(group) {
  if (!group) return null;
  if (isBucket(group)) return `Live state: ${label(LIVE_STATE_BUCKET_LABELS, group)}.`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(group)) return `Period starting ${formatLocalDate(group)}.`;
  const named = [FLOW_BUCKET_LABELS, QUEUE_AGING_BUCKET_LABELS, METRIC_SPLIT_LABELS].find((map) => Object.hasOwn(map, group));
  return `Group: ${named ? label(named, group) : group}.`;
}

function liveStateText(state) {
  if (!state) return '';
  return isBucket(state) ? label(LIVE_STATE_BUCKET_LABELS, state) : label(LIVE_STATE_LABELS, state);
}

const mono = (text) => <span className="font-mono text-muted">{text}</span>;

/** The columns of one drill row type; `asOfIso` is the figure's instant, the `now` of every SLA chip. */
// @spec RPT-PROFILE-018
function columnsFor(rowType, { timeZone, canOpenProfile, asOfIso, programs }) {
  const when = (iso) => (iso ? formatDateTime(iso, { timeZone }) : '');
  const evaluationRef = (row) => (row.evaluationId ? <EntityLink type="evaluation" id={row.evaluationId} /> : null);
  switch (rowType) {
    case 'evaluation':
      return [
        {
          key: 'id',
          header: 'Evaluation',
          cell: (row) => (
            <span className="flex flex-col">
              <EntityLink type="evaluation" id={row.id} />
              {row.countedVersionNumber ? <span className="text-small text-muted">Version {row.countedVersionNumber}</span> : null}
            </span>
          ),
        },
        {
          key: 'careNavigator',
          header: 'Care Navigator',
          cell: (row) => (
            <span className="flex flex-col">
              {row.careNavigatorId && canOpenProfile ? (
                <Link to={routeFor({ type: 'care_navigator', id: row.careNavigatorId })} className={CELL_LINK}>
                  {row.careNavigatorName ?? row.careNavigatorId}
                </Link>
              ) : (
                <span>{row.careNavigatorName ?? row.careNavigatorId ?? ''}</span>
              )}
              {row.careNavigatorRecordedAs ? <span className="text-small text-muted">recorded as {row.careNavigatorRecordedAs}</span> : null}
            </span>
          ),
        },
        { key: 'program', header: 'Program', cell: (row) => (row.programCode ? programLabel(row.programCode, programs) : '') },
        { key: 'encounter', header: 'Encounter', cell: (row) => (row.encounterDate ? formatLocalDate(row.encounterDate) : '') },
        // Score and classification in their own columns, as the evaluations list shows them.
        // @spec RPT-DRILL-039
        { key: 'score', header: 'Score', cell: (row) => <Score value={row.score ?? null} /> },
        {
          key: 'classification',
          header: 'Classification',
          cell: (row) => (row.scoreClassification ? <ClassificationBadge classification={row.scoreClassification} score={row.score ?? null} /> : ''),
        },
        // An empty set reads "None", as the evaluations list writes it (UI-DS-PAGE-023).
        // @spec UI-DS-PAGE-023
        { key: 'flags', header: 'Flags', cell: (row) => (row.flags?.length ? row.flags.join(', ') : <span className="text-muted">None</span>) },
        { key: 'status', header: 'Status', cell: (row) => (row.status ? <StatusPill status={row.status} short /> : '') },
        // The open attempt as the row was counted, not a live countdown; the Data issue buckets keep their words.
        // @spec RPT-DRILL-036
        { key: 'sla', header: 'SLA', cell: (row) => (row.sla ? <SlaChip attempt={row.sla} now={asOfIso} compact /> : liveStateText(row.slaLiveState)) },
      ];
    case 'attempt':
      return [
        {
          key: 'id',
          header: 'Attempt',
          cell: (row) => (
            <span className="flex flex-col items-start gap-1">
              {/* The attempt route opens the evaluation page, so it links only when the reader may open the evaluation. */}
              {row.evaluationVisible ? <EntityLink type="sla_attempt" id={row.id} extra={{ evaluationId: row.evaluationId }} /> : mono(row.id)}
              {row.deletedDraft ? <span className="rounded-sm border border-border px-2 text-small text-muted">Deleted draft</span> : null}
            </span>
          ),
        },
        { key: 'evaluation', header: 'Evaluation', cell: (row) => (row.evaluationVisible ? evaluationRef(row) : mono(row.evaluationId)) },
        { key: 'stage', header: 'Stage', cell: (row) => (row.stageType ? label(STAGE_LABELS, row.stageType) : '') },
        { key: 'number', header: 'Attempt number', cell: (row) => row.attemptNumber ?? '' },
        { key: 'started', header: 'Started', cell: (row) => when(row.startedAtIso) },
        { key: 'deadline', header: 'Deadline', cell: (row) => when(row.deadlineIso) },
        { key: 'completed', header: 'Completed', cell: (row) => (row.closedAtIso ? when(row.closedAtIso) : 'Open') },
        { key: 'outcome', header: 'Outcome', cell: (row) => (row.outcome ? label(OUTCOME_LABELS, row.outcome) : '') },
        {
          key: 'breach',
          header: 'Breach',
          cell: (row) =>
            row.breachCategoryLabel ? (
              <span className="flex flex-col">
                <span>{row.breachCategoryLabel}</span>
                {row.breachCategoryAlsoRecordedAs?.length ? (
                  <span className="text-small text-muted">also recorded as {row.breachCategoryAlsoRecordedAs.join(', ')}</span>
                ) : null}
                {row.breachExplanation ? <span className="text-small">{row.breachExplanation}</span> : null}
              </span>
            ) : (
              ''
            ),
        },
      ];
    case 'measured_attempt':
      // Workers appear only when the row names them (the active-time rule); no row carries per-worker minutes.
      // @spec RPT-DRILL-025, RPT-EFFORT-008
      return [
        { key: 'id', header: 'Attempt', cell: (row) => (row.evaluationVisible ? <EntityLink type="sla_attempt" id={row.id} extra={{ evaluationId: row.evaluationId }} /> : mono(row.id)) },
        { key: 'evaluation', header: 'Evaluation', cell: (row) => (row.evaluationVisible ? evaluationRef(row) : mono(row.evaluationId)) },
        { key: 'stage', header: 'Stage', cell: (row) => (row.stageType ? label(STAGE_LABELS, row.stageType) : '') },
        { key: 'completed', header: 'Completed', cell: (row) => when(row.closedAtIso) },
        { key: 'minutes', header: 'Active minutes', cell: (row) => (Number.isFinite(row.activeMinutes) ? <span className="tabular-nums">{row.activeMinutes.toFixed(1)}</span> : '') },
        { key: 'reports', header: 'Time reports', cell: (row) => row.reportCount ?? '' },
        { key: 'workers', header: 'Worked by', cell: (row) => (row.workers ?? []).map((w) => w.name).join(', ') },
      ];
    case 'case':
      // @spec RPT-DRILL-037
      return [
        { key: 'id', header: 'Case', cell: (row) => <EntityLink type="recurrence_case" id={row.id} label={row.label} /> },
        { key: 'program', header: 'Program', cell: (row) => (row.programCode ? programLabel(row.programCode, programs) : '') },
        { key: 'flag', header: 'Flag', cell: (row) => row.flagCode ?? '' },
        { key: 'action', header: 'Required action', cell: (row) => (row.requiredActionKey ? label(REQUIRED_ACTION_LABELS, row.requiredActionKey) : '') },
        { key: 'status', header: 'Status', cell: (row) => (row.status ? label(CASE_STATUS_LABELS, row.status) : '') },
      ];
    default:
      // Decision, closure, coaching return, occurrence, transition and rubric result rows: the evaluation and what happened.
      return [
        { key: 'evaluation', header: 'Evaluation', cell: evaluationRef },
        { key: 'detail', header: 'Detail', cell: (row) => detailOf(row) },
        { key: 'at', header: 'When', cell: (row) => when(row.decidedAtIso ?? row.atIso ?? row.endedAtIso) },
      ];
  }
}

function detailOf(row) {
  switch (row.rowType) {
    case 'transition':
      return `${label(STATUS_LABELS, row.from)} to ${label(STATUS_LABELS, row.to)}`;
    case 'closure':
      return row.kind ? label(CLOSURE_KIND_LABELS, row.kind) : '';
    case 'occurrence':
      return [row.flagCode, row.flagNameSnapshot].filter(Boolean).join(' ');
    case 'rubric_result':
      return [row.rubricCode, row.nameSnapshot, row.rating == null ? null : `rated ${row.rating}`].filter(Boolean).join(' ');
    case 'decision':
      return row.round ? `Review round ${row.round}` : 'Review decision';
    case 'coaching_return':
      return 'Coaching returned';
    default:
      return '';
  }
}

/** Below 768 px each row is a card listing the same fields. */
function cardOf(columns) {
  return (row) => (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
      {columns.map((column) => (
        <Fragment key={column.key}>
          <dt className="text-muted">{column.header}</dt>
          <dd>{column.cell(row)}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

/**
 * @spec RPT-DRILL-007, RPT-DRILL-011, RPT-DRILL-012, RPT-DRILL-016, RPT-DRILL-017, RPT-DRILL-020, RPT-DRILL-021, RPT-DRILL-032, RPT-DRILL-033, RPT-DRILL-034
 * @spec RPT-WORK-024, RPT-WORK-028, RPT-WORK-031, RPT-VIEW-007, UI-NAV-DEV-014, RPT-DRILL-018, RPT-VIEW-002, RPT-VIEW-003, RPT-VIEW-005, RPT-VIEW-006
 */
export function DrillPage(props) {
  const { boot } = useShellBoot();
  if (!boot) return <PlaceholderPage {...props} />;
  return (
    <DensityProvider>
      <DrillScreen boot={boot} query={props.query} />
    </DensityProvider>
  );
}

function DrillScreen({ boot, query }) {
  const { snapshot } = useShellBoot();
  const { capabilities } = useSession();
  const { navigate } = useRouter();
  const queryText = new URLSearchParams(query ?? {}).toString();
  const [view, setView] = useState({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useReloadData(() => setAttempt((n) => n + 1));
  // One automatic figure refresh per refused asOfIso; a refused refreshed figure shows the error.
  const refreshed = useRef(false);

  useEffect(() => {
    const { target, errors } = decodeDrillTarget(queryText);
    if (Object.keys(errors).length > 0) {
      setView({ state: 'invalid', errors });
      return undefined;
    }
    let current = true;
    // A refreshed figure keeps the rows on screen, marked "Updating", until its own rows arrive.
    setView((held) => (held.refreshing ? { ...held, target } : { state: 'loading', target }));
    boot.post(DRILL_PATH, target).then(
      (body) => {
        if (!current) return;
        refreshed.current = false;
        setView({
          state: 'loaded',
          target,
          rows: body?.data ?? [],
          total: body?.meta?.total ?? null,
          nextCursor: body?.meta?.nextCursor ?? null,
          changed: Boolean(body?.meta?.changedSinceFigure),
          asOfIso: body?.meta?.asOfIso ?? target.asOfIso,
          more: false,
          load: {},
        });
      },
      async (error) => {
        if (!current) return;
        let failure = error;
        if (isAsOfRefusal(error) && !refreshed.current) {
          refreshed.current = true;
          try {
            const next = await refreshFigure(boot, target);
            // The URL names the refreshed figure, so the effect drills it and a reload reproduces it.
            if (current) navigate(`#/insights/drill?${encodeDrillTarget(next)}`, { replace: true });
            return;
          } catch (refreshError) {
            failure = refreshError;
          }
        }
        if (!current) return;
        if (isLinkRefusal(failure)) setView({ state: 'invalid', errors: failure.fields, requestId: failure.requestId ?? failure.details?.requestId });
        else setView({ state: 'error', target, error: failure });
      },
    );
    return () => {
      current = false;
    };
  }, [boot, queryText, attempt, navigate]);

  const timeZone = displayTimeZone({}, snapshot?.bootstrap) ?? undefined;
  usePausedSuffix(view.state === 'loaded' ? figuresAsOfText(view.asOfIso, timeZone) : null);
  const announcement = useRefreshAnnouncement(view.state === 'loaded' ? view.load : undefined, view.state === 'loaded' ? `Records updated as of ${formatDateTime(view.asOfIso, { timeZone, variant: 'time' })}.` : '');

  function loadMore() {
    const { target, nextCursor } = view;
    setView((held) => ({ ...held, more: true }));
    boot.post(DRILL_PATH, { ...target, cursor: nextCursor }).then(
      (body) =>
        setView((held) => ({
          ...held,
          rows: [...held.rows, ...(body?.data ?? [])],
          nextCursor: body?.meta?.nextCursor ?? null,
          changed: held.changed || Boolean(body?.meta?.changedSinceFigure),
          more: false,
          moreError: null,
        })),
      (error) => setView((held) => ({ ...held, more: false, moreError: error })),
    );
  }

  async function reconcile() {
    setView((held) => ({ ...held, refreshing: true }));
    try {
      const next = await refreshFigure(boot, view.target);
      navigate(`#/insights/drill?${encodeDrillTarget(next)}`, { replace: true });
      setAttempt((n) => n + 1);
    } catch (error) {
      setView((held) => ({ ...held, state: 'error', error, refreshing: false }));
    }
  }

  if (view.state === 'invalid') {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Figure drill-down" />
        <EmptyState
          variant="error"
          title="This drill link is not valid"
          error={{ message: invalidLinkText(view.errors, new URLSearchParams(queryText)), details: { requestId: view.requestId } }}
          actions={
            <Link to="#/insights" {...buttonLinkProps({ variant: 'secondary' })}>
              {`Back to ${navItemLabel(navItemByKey('insights'), capabilities)}`}
            </Link>
          }
        />
      </div>
    );
  }

  // Before the first effect runs the view holds no target yet; the route query names it.
  const target = view.target ?? decodeDrillTarget(queryText).target;
  const metric = METRICS[target.key];
  const rowType = view.rows?.[0]?.rowType ?? metric?.drill?.rowType ?? 'evaluation';
  const columns = columnsFor(rowType, {
    timeZone,
    canOpenProfile: holdsCapability(capabilities, 'careNavigator.profile.read'),
    asOfIso: view.asOfIso ?? target.asOfIso,
    programs: snapshot?.bootstrap?.programs ?? [],
  });
  const workCount = metric?.population === 'live_evaluations';
  const quality = metric?.population === 'counted_evaluations';
  const listAllowed = canOpenRoute(routeById('evaluations'), capabilities);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={metric?.label ?? 'Figure drill-down'}
        count={view.state === 'loaded' && view.total != null ? view.total : undefined}
        actions={
          view.state === 'loaded' ? (
            <>
              {view.refreshing ? <span className="text-small text-muted">Updating</span> : null}
              {/* The page's one density control (UI-WORK-TABLE-045). */}
              <DensityControl />
              {/* The whole drill list as the figure's drill-down request names it, never the pages loaded so far. */}
              <ExportCsvButton kind="drilldown" body={view.target} rowSetLabel={`Records behind ${metric?.label ?? 'the figure'}`} />
            </>
          ) : null
        }
        description={
          <span className="flex flex-col gap-1">
            <span>
              {PART_TEXT[target.part]} As of {formatDateTime(view.asOfIso ?? target.asOfIso, { timeZone })}.
            </span>
            {target.group ? <span>{groupText(target.group)}</span> : null}
            {quality ? <span>Rows as validated: each row shows the counted version.</span> : null}
          </span>
        }
      />
      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>
      {workCount && listAllowed ? (
        // The note on its own muted line, so the link's words and the note never run on as one sentence (RPT-WORK-031).
        <div className="flex flex-col gap-1 text-sm">
          <p>
            <Link to={closestListHref(target)} aria-describedby="drill-list-approximate" className="text-brand underline underline-offset-2 hover:no-underline">
              {`Open in ${navItemLabel(navItemByKey('evaluations'), capabilities)}`}
            </Link>
          </p>
          <p id="drill-list-approximate" className="text-muted">
            Approximate: the list shows current records, so its count can differ from this figure.
          </p>
        </div>
      ) : null}
      {view.state === 'loaded' && view.changed ? (
        <Banner
          variant="warning"
          actions={
            <Button variant="secondary" size={32} onClick={reconcile}>
              Refresh figure
            </Button>
          }
        >
          <p>{CHANGED_TEXT}</p>
        </Banner>
      ) : null}
      {view.state === 'error' ? (
        <EmptyState
          variant="error"
          title="The records could not be loaded"
          error={{ message: view.error?.message, details: { requestId: view.error?.requestId ?? view.error?.details?.requestId } }}
          onRetry={() => setAttempt((n) => n + 1)}
        />
      ) : (
        <DataTable
          label={`Records behind ${metric?.label ?? 'the figure'}`}
          columns={columns}
          rows={view.rows ?? []}
          rowKey={(row) => row.id}
          renderCard={cardOf(columns)}
          loading={view.state === 'loading'}
          empty={<EmptyState variant="no-results" title="No records" description="No record is behind this figure." />}
        />
      )}
      {view.state === 'loaded' && view.nextCursor ? (
        <div className="flex flex-col items-start gap-2">
          <Button variant="secondary" loading={view.more} onClick={loadMore}>
            Load more
          </Button>
          {view.moreError ? <p className="text-sm text-status-danger-fg">{view.moreError.message}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
