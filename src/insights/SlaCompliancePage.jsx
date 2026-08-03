// The SLA compliance view at #/sla/compliance (reporting design, SLA
// Compliance Reporting; SLA design, SLA Attempt Model and UI States): the
// headline (both compliance rates side by side, the breach count, the median
// duration), the SLA by stage and breach reasons charts, the filters in the
// route query (period on the attempt date basis, program, stage, outcome,
// live state), the outcome tiles that apply an outcome filter, and the
// attempt table in deadline order with each attempt's detail in a sheet.
// Times show in the attempt's calendar zone with the zone named; owners are
// named from the user directory by user ID. No export in slice 3.
import { useState } from "react";

import { useSession } from "../app/session.jsx";
import { holdsCapability } from "../domain/capabilities.js";
import {
  SLA_LIVE_STATES,
  SLA_OUTCOMES,
  SLA_STAGE_TYPES,
} from "../domain/constants.js";
import { useShellBoot } from "../shell/NotificationBell.jsx";
import { PlaceholderPage } from "../shell/pages/PlaceholderPage.jsx";
import { usePausedSuffix } from "../shell/routeRecord.jsx";
import { buildQuery, routeFor } from "../shell/routes.js";
import { Link, useRouter } from "../shell/router.jsx";
import { Button } from "../ui/Button.jsx";
import { EmptyState } from "../ui/EmptyState.jsx";
import { Field } from "../ui/Field.jsx";
import {
  formatBusinessDuration,
  formatDateTime,
  formatUserName,
  formatZoneName,
} from "../ui/format.js";
import {
  BREACH_DOCUMENTATION_STATUS_LABELS,
  CLASSIFICATION_LABELS,
  label,
  LIVE_STATE_LABELS,
  OUTCOME_LABELS,
  poolLabel,
  SLA_CLOSURE_KIND_LABELS,
  SLA_CLOSURE_REASON_LABELS,
  SLA_START_BASIS_LABELS,
  STAGE_LABELS,
} from "../ui/labels.js";
import { PageHeader } from "../ui/PageHeader.jsx";
import { Select } from "../ui/Select.jsx";
import { SlaChip } from "../ui/SlaChip.jsx";
import { Sheet } from "../ui/Sheet.jsx";
import { Skeleton } from "../ui/Skeleton.jsx";
import { DataTable, DensityControl, DensityProvider } from "../work/DataTable.jsx";
import { BreachReasons } from "./charts/BreachReasons.jsx";
import { SlaByStage } from "./charts/SlaByStage.jsx";
import {
  figuresAsOfText,
  InsightsFilterBar,
  insightsFilterQuery,
  readInsightsFilter,
} from "./InsightsFilterBar.jsx";
import { MetricTile } from "./overview/MetricTile.jsx";
import { useReportQuery } from "./reportQuery.js";
import { ExportCsvButton } from "../work/ExportCsv.jsx";
import { CELL_LINK } from '../ui/layout.js';

const ALL = "__all";
const PAGE_SIZE = 50;
const NONE = Object.freeze([]);
const LIST_FILTERS = Object.freeze([
  Object.freeze({
    name: "stageTypes",
    label: "Stage",
    all: "All stages",
    keys: SLA_STAGE_TYPES,
    labels: STAGE_LABELS,
  }),
  Object.freeze({
    name: "outcomes",
    label: "Outcome",
    all: "All outcomes",
    keys: SLA_OUTCOMES,
    labels: OUTCOME_LABELS,
  }),
  Object.freeze({
    name: "liveStates",
    label: "Live state",
    all: "All live states",
    keys: SLA_LIVE_STATES,
    labels: LIVE_STATE_LABELS,
  }),
]);

/** The view's filter from the route query: the Insights period and programs, plus the three lists. */
function readComplianceFilter(query) {
  const filter = readInsightsFilter(query);
  for (const { name, keys } of LIST_FILTERS) {
    const values = String(query?.[name] ?? "")
      .split(",")
      .map((v) => v.trim())
      .filter((v) => keys.includes(v));
    if (values.length > 0) filter[name] = values;
  }
  return filter;
}

function filterQuery(filter) {
  const out = insightsFilterQuery(filter);
  for (const { name } of LIST_FILTERS)
    out[name] = filter[name]?.length ? filter[name].join(",") : undefined;
  return out;
}

/** An instant in the attempt's calendar zone, the zone named ("Oct 5, 2026, 4:40 PM CDT"). */
function attemptTime(iso, attempt) {
  return iso
    ? formatDateTime(iso, {
        timeZone: attempt?.calendarSnapshot?.timezone,
        recordKey: attempt?.id,
      })
    : "";
}

function ownerName(entry, users) {
  if (!entry) return "Unassigned";
  if (entry.ownerKind === "role_pool") return poolLabel(entry.ownerRole);
  return formatUserName(users, entry.ownerUserId, entry.ownerNameSnapshot);
}

/** The owner now (open attempt) or at completion (closed attempt). */
function currentOwner(attempt) {
  const history = attempt?.ownershipHistory ?? NONE;
  return (
    history.find((entry) => !entry.releasedAtIso) ?? history.at(-1) ?? null
  );
}

const byDeadlineThenId = (a, b) => {
  const da = a.attempt?.deadlineIso ?? "";
  const db = b.attempt?.deadlineIso ?? "";
  if (da !== db) return da < db ? -1 : 1;
  return a.attemptId < b.attemptId ? -1 : a.attemptId > b.attemptId ? 1 : 0;
};

/**
 * @spec RPT-COMPLY-001, RPT-COMPLY-002, RPT-COMPLY-003, RPT-COMPLY-004, RPT-COMPLY-005, RPT-COMPLY-006, RPT-COMPLY-007, RPT-COMPLY-008
 * @spec RPT-SLA-014, SLA-RATE-003, SLA-RATE-004
 * @spec RPT-COMPLY-009, RPT-COMPLY-010, RPT-COMPLY-011, RPT-COMPLY-012, RPT-VIEW-001, RPT-VIEW-002, RPT-VIEW-005, RPT-VIEW-006, RPT-VIEW-007
 */
export function SlaCompliancePage(props) {
  const { boot } = useShellBoot();
  const { capabilities } = useSession();
  if (!boot || !holdsCapability(capabilities, "reports.read"))
    return <PlaceholderPage {...props} />;
  return (
    <DensityProvider>
      <ComplianceScreen query={props.query} />
    </DensityProvider>
  );
}

function ComplianceScreen({ query }) {
  const { snapshot } = useShellBoot();
  const { user } = useSession();
  const { navigate } = useRouter();
  const filter = readComplianceFilter(query);
  const filterKey = JSON.stringify(filter);
  const [paging, setPaging] = useState({ filterKey, cursors: [] });
  const cursors = paging.filterKey === filterKey ? paging.cursors : NONE;
  const cursor = cursors.at(-1);
  const body = { ...filter, limit: PAGE_SIZE, ...(cursor ? { cursor } : {}) };
  const { data, meta, status, error, refreshing, refetch } = useReportQuery(
    "slaAttempts",
    body,
  );
  const failed = status.state === "failed";
  const shown = failed ? null : data;
  usePausedSuffix(
    shown ? figuresAsOfText(shown.asOfIso, shown.period?.timezone) : null,
  );
  const [openRow, setOpenRow] = useState(null);

  const users = snapshot?.bootstrap?.users ?? NONE;
  const programs = (snapshot?.bootstrap?.programs ?? NONE).map((p) => ({
    code: p.code ?? p.id,
    name: p.name,
  }));
  const stageKeys =
    shown?.stageTypes ??
    (user?.role === "ops_lead" ? ["ops_coaching"] : SLA_STAGE_TYPES);
  const apply = (next) =>
    navigate(`#/sla/compliance${buildQuery(filterQuery(next))}`, {
      replace: true,
    });
  const setList = (name, value) =>
    apply({ ...filter, [name]: value === ALL ? undefined : [value] });

  let content;
  if (failed) {
    const failure = error ?? status.lastFailure;
    content = (
      <EmptyState
        variant="error"
        error={{
          message: failure?.message,
          details: {
            requestId: failure?.requestId ?? failure?.details?.requestId,
          },
        }}
        onRetry={refetch}
      />
    );
  } else if (!data) {
    const firstLoad = true;
    content = (
      <div className="flex flex-col gap-6" aria-busy="true">
        <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-4">
          {[0, 1, 2, 3].map((i) => (
            firstLoad && <Skeleton key={i} className="h-28 w-full rounded-lg" />
          ))}
        </div>
        {firstLoad && <Skeleton className="h-72 w-full rounded-lg" />}
      </div>
    );
  } else {
    const scope = {
      programCodes: filter.programCodes,
      storeEpoch: meta?.storeEpoch,
    };
    const [finalized, includingOpen, breaches, median] = data.headline ?? NONE;
    const rows = [...(data.rows ?? NONE)].sort(byDeadlineThenId);
    const total = meta?.total ?? rows.length;
    const first = cursors.length * PAGE_SIZE + (rows.length > 0 ? 1 : 0);
    content = (
      <div className="flex flex-col gap-6">
        <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-4">
          {finalized ? (
            <MetricTile figure={finalized} scope={scope} period={data.period} onRetry={refetch} />
          ) : null}
          {includingOpen ? (
            <MetricTile
              figure={includingOpen}
              scope={scope}
              period={data.period}
              onRetry={refetch}
            />
          ) : null}
          {breaches ? (
            <MetricTile
              figure={breaches}
              name="Breaches"
              scope={scope}
              period={data.period}
              onRetry={refetch}
            />
          ) : null}
          {median ? (
            <MetricTile figure={median} scope={scope} period={data.period} onRetry={refetch} />
          ) : null}
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
          {data.charts?.sla_by_stage ? (
            <div data-chart-key="sla_by_stage">
              <SlaByStage chart={data.charts.sla_by_stage} onRetry={refetch} />
            </div>
          ) : null}
          {data.charts?.breach_reasons ? (
            <div data-chart-key="breach_reasons">
              <BreachReasons
                chart={data.charts.breach_reasons}
                onRetry={refetch}
              />
            </div>
          ) : null}
        </div>
        <OutcomeTiles
          outcomes={data.outcomes ?? NONE}
          onSelect={(outcome) => apply({ ...filter, outcomes: [outcome] })}
        />
        <section data-section="attempts" className="flex flex-col gap-3">
          <h2 className="text-h2">Attempts</h2>
          <AttemptTable
            rows={rows}
            users={users}
            asOfIso={data.asOfIso}
            onOpen={setOpenRow}
            paging={{
              first,
              last: first + rows.length - (rows.length > 0 ? 1 : 0),
              total,
              hasPrevious: cursors.length > 0,
              hasNext: Boolean(meta?.nextCursor),
              onPrevious: () =>
                setPaging({ filterKey, cursors: cursors.slice(0, -1) }),
              onNext: () =>
                setPaging({
                  filterKey,
                  cursors: [...cursors, meta.nextCursor],
                }),
            }}
          />
        </section>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="SLA compliance"
        actions={
          <>
            {refreshing && !failed ? (
              <span className="text-small text-muted">Updating</span>
            ) : null}
            {/* The page's one density control, read by the Attempts table (UI-WORK-TABLE-045). */}
            <DensityControl />
            {/* The whole filtered attempt set, never only the table page shown. */}
            <ExportCsvButton
              kind="sla-attempts"
              body={filter}
              rowSetLabel="SLA attempts matching the filters"
            />
          </>
        }
      />
      <div data-section="filters" className="flex flex-col gap-2">
        <InsightsFilterBar
          filter={filter}
          programs={programs}
          period={shown?.period ?? null}
          onChange={apply}
        >
          {LIST_FILTERS.map(
            ({ name, label: fieldLabel, all, keys, labels }) => {
              const offered =
                name === "stageTypes"
                  ? keys.filter((key) => stageKeys.includes(key))
                  : keys;
              return (
                <Field key={name} label={fieldLabel} className="w-48">
                  <Select
                    options={[
                      { value: ALL, label: all },
                      ...offered.map((key) => ({
                        value: key,
                        label: label(labels, key),
                      })),
                    ]}
                    value={filter[name]?.[0] ?? ALL}
                    onValueChange={(value) => setList(name, value)}
                  />
                </Field>
              );
            },
          )}
        </InsightsFilterBar>
        <p className="text-small text-muted">
          Attempts count in the period by attempt date; times show in each
          attempt&apos;s calendar zone.
        </p>
      </div>
      {content}
      <AttemptSheet
        row={openRow}
        users={users}
        onClose={() => setOpenRow(null)}
      />
    </div>
  );
}

/**
 * One tile per outcome: its count under a link-style button that applies that
 * outcome as the filter (RPT-COMPLY-007). The applied outcome shows in the
 * Outcome filter, so the tiles carry no pressed state (UI-DS-A11Y-002).
 */
function OutcomeTiles({ outcomes, onSelect }) {
  return (
    <section data-section="outcomes" className="flex flex-col gap-3">
      <h2 className="text-h2">Outcomes</h2>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3">
        {outcomes.map((figure) => {
          const outcome = figure.params?.outcome;
          return (
            <div key={outcome} className="flex flex-col items-start gap-1 rounded-lg border border-border bg-surface p-3">
              <Button variant="link" size={32} onClick={() => onSelect(outcome)}>
                {label(OUTCOME_LABELS, outcome)}
              </Button>
              <span className="text-h2 tabular-nums">
                {figure.error ? figure.error.message : figure.display}
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/**
 * The attempts table; the Live state cell is `SlaChip` compact at the
 * figure's `asOfIso`, so a row reads the state it was counted in. Below 768 px
 * each attempt is a card holding the same columns as a definition list.
 * @spec RPT-COMPLY-015, RPT-COMPLY-016, RPT-COMPLY-017
 */
function AttemptTable({ rows, users, asOfIso, onOpen, paging }) {
  const columns = [
    {
      key: "evaluation",
      header: "Evaluation",
      cell: (row) => (
        <Link
          to={routeFor({ type: "evaluation", id: row.evaluationId })}
          className={`font-mono ${CELL_LINK}`}
        >
          {row.evaluationId}
        </Link>
      ),
    },
    {
      key: "stage",
      header: "Stage",
      cell: (row) => label(STAGE_LABELS, row.attempt?.stageType),
    },
    {
      key: "outcome",
      header: "Outcome",
      cell: (row) => label(OUTCOME_LABELS, row.outcome),
    },
    {
      key: "liveState",
      header: "Live state",
      cell: (row) =>
        row.attempt ? (
          <SlaChip
            attempt={{ ...row.attempt, attemptId: row.attemptId }}
            now={asOfIso}
            compact
          />
        ) : (
          label(LIVE_STATE_LABELS, row.liveState ?? "closed")
        ),
    },
    {
      key: "owner",
      header: "Owner",
      cell: (row) => ownerName(currentOwner(row.attempt), users),
    },
    {
      key: "deadline",
      header: "Deadline",
      cell: (row) => attemptTime(row.attempt?.deadlineIso, row.attempt),
    },
    {
      key: "closed",
      header: "Closed",
      cell: (row) => attemptTime(row.attempt?.closedAtIso, row.attempt),
    },
    {
      // The opener last, so the 26-character attempt ID never leads or widens the table; the ID stays in the
      // accessible name, the detail and the export (RPT-COMPLY-016).
      key: "attempt",
      header: "Attempt",
      cell: (row) => (
        <Button
          variant="ghost"
          size={32}
          aria-label={`Details, attempt ${row.attemptId}`}
          onClick={() => onOpen(row)}
        >
          Details
        </Button>
      ),
    },
  ];
  return (
    <DataTable
      label="SLA attempts"
      columns={columns}
      rows={rows}
      rowKey={(row) => row.attemptId}
      renderCard={(row) => (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
          {columns.map((column) => (
            <div key={column.key} className="contents">
              <dt className="text-muted">{column.header}</dt>
              <dd className="min-w-0 break-words">{column.cell(row)}</dd>
            </div>
          ))}
        </dl>
      )}
      empty={
        <EmptyState
          title="No attempts"
          description="No SLA attempts match these filters."
        />
      }
      paging={paging}
    />
  );
}

function Item({ term, children }) {
  return (
    <div className="flex flex-col gap-1 sm:flex-row sm:gap-3">
      <dt className="w-40 shrink-0 text-small text-muted">{term}</dt>
      <dd className="text-small">{children}</dd>
    </div>
  );
}

/**
 * Every attempt field SLA defines, with ownership periods and their
 * reassignment flags (the attempt's reassignment history) and the row's
 * effective breach documentation, times in the attempt's zone.
 * @spec RPT-COMPLY-011, RPT-COMPLY-016
 */
function AttemptSheet({ row, users, onClose }) {
  const attempt = row?.attempt;
  const time = (iso) => attemptTime(iso, attempt);
  return (
    <Sheet
      open={Boolean(row)}
      onOpenChange={(open) => (open ? null : onClose())}
      title={
        row && attempt
          ? `${row.evaluationId}, ${label(STAGE_LABELS, attempt.stageType)}, attempt ${attempt.attemptNumber}`
          : "Attempt"
      }
    >
      {attempt ? (
        <div className="flex flex-col gap-5">
          <dl className="flex flex-col gap-2">
            <Item term="Evaluation">
              <Link
                to={routeFor({ type: "evaluation", id: row.evaluationId })}
                className={`font-mono ${CELL_LINK}`}
              >
                {row.evaluationId}
              </Link>
            </Item>
            <Item term="Stage">{`${label(STAGE_LABELS, attempt.stageType)}, attempt ${attempt.attemptNumber}`}</Item>
            <Item term="Attempt ID">
              <span className="font-mono">{row.attemptId}</span>
            </Item>
            <Item term="Program">{attempt.programCode}</Item>
            <Item term="Outcome">{label(OUTCOME_LABELS, row.outcome)}</Item>
            <Item term="Live state">
              {label(LIVE_STATE_LABELS, row.liveState ?? "closed")}
            </Item>
          </dl>
          <section className="flex flex-col gap-2">
            <h3 className="text-h3">Ownership</h3>
            <ol className="flex flex-col gap-2">
              {(attempt.ownershipHistory ?? NONE).map((entry) => (
                <li key={entry.id} className="flex flex-col gap-1 text-small">
                  <span className="font-medium">{ownerName(entry, users)}</span>
                  <span className="text-muted">{`From ${time(entry.assignedAtIso)}${entry.releasedAtIso ? ` to ${time(entry.releasedAtIso)}` : ", current owner"}`}</span>
                  {entry.assignedByUserId ? (
                    <span className="text-muted">{`Reassigned by ${formatUserName(users, entry.assignedByUserId)}`}</span>
                  ) : null}
                  {entry.reason ? (
                    <span className="whitespace-pre-wrap">{entry.reason}</span>
                  ) : null}
                  {entry.alreadyOverdueAtAssignment ? (
                    <span className="text-muted">Already overdue at reassignment</span>
                  ) : entry.alreadyDueSoonAtAssignment ? (
                    <span className="text-muted">Already due soon at reassignment</span>
                  ) : null}
                </li>
              ))}
            </ol>
          </section>
          <section className="flex flex-col gap-2">
            <h3 className="text-h3">Timing</h3>
            <dl className="flex flex-col gap-2">
              <Item term="Allowance">
                {formatBusinessDuration(
                  (attempt.allowanceBusinessHours ?? 0) * 60,
                  { suffix: true },
                )}
              </Item>
              {attempt.effectiveSeveritySnapshot ? (
                <Item term="Severity at start">
                  {label(
                    CLASSIFICATION_LABELS,
                    attempt.effectiveSeveritySnapshot,
                  )}
                </Item>
              ) : null}
              <Item term="Calendar">{`${formatZoneName(attempt.calendarSnapshot?.timezone)}, revision ${attempt.calendarSnapshot?.revision ?? ""}`}</Item>
              <Item term="SLA configuration">{`Revision ${attempt.slaConfigRevisionSnapshot ?? ""}`}</Item>
              <Item term="Alert policy">{alertPolicyText(attempt.alertPolicySnapshot)}</Item>
              <Item term="Started">{time(attempt.startedAtIso)}</Item>
              <Item term="Start basis">{label(SLA_START_BASIS_LABELS, attempt.startBasis)}</Item>
              <Item term="Due soon from">{time(attempt.dueSoonAtIso)}</Item>
              <Item term="Deadline">{time(attempt.deadlineIso)}</Item>
              <Item term="Follow-up at">{time(attempt.followUpAtIso)}</Item>
              {attempt.closedAtIso ? (
                <>
                  <Item term="Closed">{`${time(attempt.closedAtIso)} by ${formatUserName(users, attempt.closedByUserId)}`}</Item>
                  <Item term="Closure">{`${label(SLA_CLOSURE_KIND_LABELS, attempt.closureKind)}: ${label(SLA_CLOSURE_REASON_LABELS, attempt.closureReason)}`}</Item>
                </>
              ) : null}
              {attempt.breachedAtIso ? (
                <Item term="Breached">{time(attempt.breachedAtIso)}</Item>
              ) : null}
              {attempt.continuesAttemptId ? (
                <Item term="Continues">{attempt.continuesAttemptId}</Item>
              ) : null}
              {attempt.chainRootAttemptId && attempt.chainRootAttemptId !== attempt.id ? (
                <Item term="First attempt of the chain">{attempt.chainRootAttemptId}</Item>
              ) : null}
            </dl>
          </section>
          <section className="flex flex-col gap-2">
            <h3 className="text-h3">Breach documentation</h3>
            <BreachDetail row={row} users={users} time={time} />
          </section>
        </div>
      ) : null}
    </Sheet>
  );
}

/**
 * The row's effective breach: its own documentation, or its predecessor's for
 * a restore continuation; an open attempt past its deadline reads "Not
 * documented yet".
 * @spec RPT-COMPLY-011
 */
function BreachDetail({ row, users, time }) {
  const attempt = row.attempt;
  const status = attempt.breachDocumentationStatus ? (
    <Item term="Documentation">{label(BREACH_DOCUMENTATION_STATUS_LABELS, attempt.breachDocumentationStatus)}</Item>
  ) : null;
  const breach = row.breach ?? null;
  if (!breach) {
    let text = "No breach";
    if (row.outcome === "noncompliant") text = attempt.closedAtIso ? "Not documented" : "Not documented yet";
    return (
      <div className="flex flex-col gap-2">
        {status ? <dl className="flex flex-col gap-2">{status}</dl> : null}
        <p className="text-small text-muted">{text}</p>
      </div>
    );
  }
  return (
    <dl className="flex flex-col gap-2">
      {status}
      <Item term="Category">{breach.categoryLabelSnapshot}</Item>
      {breach.otherReason ? (
        <Item term="Other reason">{breach.otherReason}</Item>
      ) : null}
      <Item term="Explanation">
        <span className="whitespace-pre-wrap">{breach.explanation}</span>
      </Item>
      {breach.documentedAtIso ? (
        <Item term="Documented">{`${time(breach.documentedAtIso)} by ${formatUserName(users, breach.documentedByUserId)}`}</Item>
      ) : null}
    </dl>
  );
}

/** The alert policy frozen at open: the Due Soon share of the allowance and the follow-up after overdue. */
function alertPolicyText(policy) {
  if (!policy) return "Not recorded";
  const dueSoon = `Due Soon at ${Math.round(policy.dueSoonRemainingFraction * 100)}% of the allowance left`;
  const followUp =
    policy.followUpAfterOverdueBusinessHours == null
      ? "no follow-up"
      : `follow-up ${formatBusinessDuration(policy.followUpAfterOverdueBusinessHours * 60, { suffix: true })} after the deadline`;
  return `${dueSoon}, ${followUp}`;
}
