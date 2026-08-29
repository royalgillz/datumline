// System health (route `admin.health`, #/admin/health; administration
// design, System Health): DATA's health panel from GET /api/admin/health in
// four sections, Server, Browser (this tab's APP_VERSION, live status and
// server clock offset, apart from the server's own version), Jobs (Run now)
// and Notifications (the three 24-hour counters, a non-zero one in the
// warning tone). Every time shows in the organization zone. A `job` query
// naming a listed job scrolls to and highlights its row once the panel has
// loaded; any other value opens the page at its top.
import { useCallback, useEffect, useRef, useState } from 'react';

import { formatBusinessDuration } from '../domain/format.js';
import { useOptionalToast, useShellBoot } from '../shell/NotificationBell.jsx';
import { LiveStatus } from '../shell/LiveStatus.jsx';
import { PlaceholderPage } from '../shell/pages/PlaceholderPage.jsx';
import { Banner } from '../ui/Banner.jsx';
import { APP_VERSION } from '../ui/brand.js';
import { Button } from '../ui/Button.jsx';
import { cn } from '../ui/cn.js';
import { DateTime } from '../ui/DateTime.jsx';
import { EmptyState } from '../ui/EmptyState.jsx';
import { displayTimeZone } from '../ui/format.js';
import { JOB_LABELS, JOB_OUTCOME_LABELS, NOTIFICATION_LEDGER_REASON_LABELS, label } from '../ui/labels.js';
import { PageHeader } from '../ui/PageHeader.jsx';
import { Skeleton } from '../ui/Skeleton.jsx';
import { READING_WIDTH, TERM_COLUMNS } from '../ui/layout.js';
import { useAdminWrite } from './adminKit.jsx';

const HEALTH_PATH = '/api/admin/health';
const NONE = Object.freeze([]);
const MB = 1024 * 1024;

/** The server clock offset (server minus browser, ms) in whole seconds, with a duration and direction from one minute on. */
export function formatClockOffset(offsetMs) {
  const sec = Math.round((offsetMs ?? 0) / 1000) || 0;
  if (Math.abs(sec) < 60) return `${sec} s`;
  const span = formatBusinessDuration(Math.abs(sec) / 60, { businessDayMinutes: 1440 });
  return `${sec} s (server ${span} ${sec < 0 ? 'behind' : 'ahead of'} this browser)`;
}

/** A store size in KB below 1 MB, otherwise in MB with one decimal. */
export function formatStoreSize(bytes) {
  const size = bytes ?? 0;
  return size < MB ? `${Math.round(size / 1024)} KB` : `${(size / MB).toFixed(1)} MB`;
}

/** The panel object (the response body itself): `{ panel, error, reload }`. */
function usePanel(boot) {
  const [state, setState] = useState({ panel: null, error: null });
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let current = true;
    boot.get(HEALTH_PATH).then(
      (body) => current && setState({ panel: body ?? null, error: null }),
      (error) => current && setState((prev) => ({ panel: prev.panel, error })),
    );
    return () => {
      current = false;
    };
  }, [boot, nonce]);
  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { ...state, reload };
}

const DEMO_CLOCK_PATH = '/api/admin/demo-clock';
const DEMO_STEPS = Object.freeze([
  { minutes: 15, label: '+15 min' },
  { minutes: 60, label: '+1 hour' },
]);

/** The demo clock's server time, or null where the server has none (its routes answer 404). */
function useDemoClock(boot) {
  const [nowIso, setNowIso] = useState(null);
  useEffect(() => {
    let current = true;
    boot.get(DEMO_CLOCK_PATH).then(
      (body) => current && setNowIso(body?.data?.nowIso ?? null),
      () => current && setNowIso(null),
    );
    return () => {
      current = false;
    };
  }, [boot]);
  return [nowIso, setNowIso];
}

/**
 * The `admin.health` page; the placeholder in the shell preview (no boot).
 * @spec UI-ADMIN-HEALTH-001, UI-ADMIN-HEALTH-002, UI-ADMIN-HEALTH-003, UI-ADMIN-HEALTH-004, UI-ADMIN-HEALTH-005, UI-ADMIN-HEALTH-006, UI-ADMIN-HEALTH-007, UI-ADMIN-HEALTH-009, UI-DS-BRAND-021, UI-DS-TZ-005, NOTIF-HEALTH-005, NOTIF-LINK-007
 */
export function SystemHealthPage(props) {
  const { boot } = useShellBoot();
  if (!boot) return <PlaceholderPage {...props} />;
  return <SystemHealth job={props.query?.job ?? null} />;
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

function Pairs({ rows }) {
  return (
    <dl className={`${TERM_COLUMNS} rounded-lg border border-border bg-surface p-5 text-sm`}>
      {rows.map(([term, value]) => (
        <div key={term} className="contents">
          <dt className="font-medium text-muted">{term}</dt>
          <dd className="min-w-0 break-words">{value ?? <span className="text-muted">None</span>}</dd>
        </div>
      ))}
    </dl>
  );
}

function SystemHealth({ job }) {
  const { boot, snapshot } = useShellBoot();
  const toast = useOptionalToast();
  const send = useAdminWrite();
  const { panel, error, reload } = usePanel(boot);
  const [demoNowIso, setDemoNowIso] = useDemoClock(boot);
  const timeZone = displayTimeZone({}, snapshot?.bootstrap);
  const jobs = panel?.jobs ?? NONE;
  const focused = jobs.some((j) => j.name === job) ? job : null;
  const focusRow = useRef(null);
  const scrolledFor = useRef(null);

  // Each new `job` value, once the panel has loaded: a listed job scrolls its row into view, any other value opens
  // the page at its top (the page stays mounted across a query change).
  useEffect(() => {
    if (job === null) scrolledFor.current = null;
    if (!panel || job === null || scrolledFor.current === job) return;
    scrolledFor.current = job;
    if (focused && focusRow.current) focusRow.current.scrollIntoView?.({ block: 'center' });
    else if (document.scrollingElement) document.scrollingElement.scrollTop = 0;
  }, [job, focused, panel]);

  async function runNow(name) {
    const result = await send({ path: `/api/jobs/${encodeURIComponent(name)}/actions/run`, body: {} });
    if (result.kind === 'success') {
      toast?.({ variant: 'success', title: `${name} queued` });
      reload();
    } else toast?.({ variant: 'error', title: result.message ?? `${name} was not queued.` });
  }

  async function advanceDemoClock(minutes) {
    const result = await send({ path: `${DEMO_CLOCK_PATH}/actions/advance`, body: { minutes } });
    if (result.kind === 'success') {
      setDemoNowIso(result.record?.nowIso ?? demoNowIso);
      reload();
    } else toast?.({ variant: 'error', title: result.message ?? 'The demo clock did not move.' });
  }

  const time = (iso) => <DateTime iso={iso} timeZone={timeZone} />;
  const server = panel?.server ?? {};
  const store = panel?.store ?? {};
  const live = snapshot?.liveStatus;
  const notifications = panel?.notifications ?? {};
  const noRecipient = notifications.noRecipientLast24h ?? { count: 0, reasons: NONE };
  const counters = [
    ['No recipient (24 h)', noRecipient.count ?? 0],
    ['Stale events (24 h)', notifications.staleEventsLast24h ?? 0],
    ['Work closed by reconcile (24 h)', notifications.workClosedByReconcileLast24h ?? 0],
  ];

  let body;
  const loading = !panel && !error;
  if (!panel && error) body = <EmptyState variant="error" error={error} onRetry={reload} />;
  else if (!panel) body = loading ? <Skeleton className="h-64 w-full" /> : null;
  else {
    body = (
      <>
        <Section id="health-server" title="Server">
          {(panel.conditions ?? NONE)
            .filter((c) => c.degraded)
            .map((c) => (
              <Banner key={c.name} variant="warning" title={`${c.owner}: ${c.name}`}>
                {c.message}
              </Banner>
            ))}
          <Pairs
            rows={[
              ['Server version', <span key="v" className="font-mono">{server.appVersion}</span>],
              ['Node version', <span key="n" className="font-mono">{server.nodeVersion}</span>],
              ['Started', time(server.startedAtIso)],
              ['Uptime', formatBusinessDuration((server.uptimeSec ?? 0) / 60)],
              ['Store', `${store.kind ?? ''}, schema ${store.schemaVersion ?? ''}, revision ${store.storeRev ?? ''}`],
              ['Store size', formatStoreSize(store.sizeBytes)],
              ['Last commit', time(store.lastCommitAtIso)],
              ['Last backup', time(store.lastBackupAtIso)],
              ['Backups', <span key="b" className="tabular-nums">{store.backupCount ?? 0}</span>],
              [
                'Integrity violations',
                (store.integrityViolations ?? NONE).length === 0 ? 'None' : (
                  <ul key="i" className="flex flex-col gap-1">
                    {store.integrityViolations.map((v, i) => (
                      <li key={i}>{typeof v === 'string' ? v : (v.message ?? v.code ?? '')}</li>
                    ))}
                  </ul>
                ),
              ],
            ]}
          />
        </Section>
        <Section id="health-browser" title="Browser">
          <Pairs
            rows={[
              ['Version in this tab', <span key="v" className="font-mono">{APP_VERSION}</span>],
              ['Live updates', <LiveStatus key="l" liveStatus={live} />],
              ['Server clock offset', formatClockOffset(live?.serverOffsetMs)],
            ]}
          />
        </Section>
        {demoNowIso ? (
          <Section id="health-demo-clock" title="Demo clock">
            <Pairs rows={[['Server time', time(demoNowIso)]]} />
            <div className="flex flex-wrap gap-2">
              {DEMO_STEPS.map((step) => (
                <Button key={step.minutes} variant="secondary" size={32} onClick={() => advanceDemoClock(step.minutes)}>
                  {step.label}
                </Button>
              ))}
            </div>
          </Section>
        ) : null}
        <Section id="health-jobs" title="Jobs">
          {(panel.jobWarnings ?? NONE).map((warning, i) => (
            <Banner key={i} variant="warning">
              {typeof warning === 'string' ? warning : (warning.message ?? '')}
            </Banner>
          ))}
          {/* The table scrolls in its own box, so the page never scrolls sideways at 390 px (UI-ADMIN-HEALTH-007);
              `relative` keeps the header's sr-only text inside that box. */}
          <div className="relative overflow-x-auto rounded-lg border border-border bg-surface">
            <table aria-label="Jobs" className="w-full border-collapse text-sm">
              <thead>
                <tr className="text-left text-overline text-muted uppercase">
                  {['Name', 'Last outcome', 'Last finished', 'Failures'].map((h) => (
                    <th key={h} scope="col" className="px-3 py-2">
                      {h}
                    </th>
                  ))}
                  <th scope="col" className="px-3 py-2">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {jobs.map((j) => {
                  const highlighted = j.name === focused;
                  return (
                    <tr
                      key={j.name}
                      ref={highlighted ? focusRow : undefined}
                      data-highlighted={highlighted ? '' : undefined}
                      className={cn('border-t border-border align-top', highlighted && 'bg-brand-subtle')}
                    >
                      <td className="px-3 py-3">
                        {/* @spec UI-ADMIN-HEALTH-008, UI-DS-LABEL-063 */}
                        <span className="block">{label(JOB_LABELS, j.name)}</span>
                        <span className="block font-mono text-xs text-muted">{j.name}</span>
                      </td>
                      <td className="px-3 py-3">{j.lastOutcome ? label(JOB_OUTCOME_LABELS, j.lastOutcome) : 'Not run yet'}</td>
                      <td className="px-3 py-3">{time(j.lastFinishedAtIso)}</td>
                      <td className="px-3 py-3 tabular-nums">{j.failures ?? 0}</td>
                      <td className="px-3 py-3 text-right">
                        <Button variant="secondary" size={32} onClick={() => runNow(j.name)} aria-label={`Run now: ${j.name}`}>
                          Run now
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Section>
        <Section id="health-notifications" title="Notifications">
          <dl className={`${TERM_COLUMNS} rounded-lg border border-border bg-surface p-5 text-sm`}>
            {counters.map(([term, count]) => (
              <div key={term} className="contents">
                <dt className={cn('font-medium', count > 0 ? 'text-status-warning-fg' : 'text-muted')}>{term}</dt>
                <dd className={cn('tabular-nums', count > 0 ? 'font-medium text-status-warning-fg' : 'text-text')}>{count}</dd>
              </div>
            ))}
          </dl>
          {(noRecipient.reasons ?? NONE).length > 0 ? (
            <ul aria-label="No recipient reasons" className="flex flex-col gap-1 text-sm">
              {noRecipient.reasons.map((entry, i) => (
                <li key={`${entry.entityId}-${i}`} className="flex flex-wrap gap-x-2">
                  <span className="font-medium">{label(NOTIFICATION_LEDGER_REASON_LABELS, entry.reason)}</span>
                  <span className="font-mono">{entry.entityId}</span>
                  {time(entry.createdAtIso)}
                </li>
              ))}
            </ul>
          ) : null}
        </Section>
      </>
    );
  }

  return (
    <div className={`flex flex-col gap-8 ${READING_WIDTH}`}>
      <PageHeader title="System health" />
      {body}
    </div>
  );
}
