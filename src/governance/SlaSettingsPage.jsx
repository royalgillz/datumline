// SLA settings (route sla.settings; SLA design, Governance Screens: SLA
// settings): per program in scope, the live calendar, allowances and alert
// policy as read-only definition lists (calendar first), read from SLA's GET
// endpoints and never from the bootstrap copy; per subject "Edit" for an
// Administrator or "Request change" for a Program Director opening the
// proposal Sheet, or a link to the subject's open item; then the
// configuration history and the program's requests and change sets,
// read-only. Also exports the small read helpers the Breach categories page
// shares (readAll, useRead, useProgramChoice, useLiveReload).
import { useCallback, useEffect, useRef, useState } from 'react';

import { useSession } from '../app/session.jsx';
import { holdsCapability, isProgramScoped } from '../domain/capabilities.js';
import { useShellBoot } from '../shell/NotificationBell.jsx';
import { useReloadData } from '../shell/useReloadData.js';
import { PlaceholderPage } from '../shell/pages/PlaceholderPage.jsx';
import { routeFor } from '../shell/routes.js';
import { Button } from '../ui/Button.jsx';
import { EmptyState } from '../ui/EmptyState.jsx';
import { Field } from '../ui/Field.jsx';
import { displayTimeZone, formatLocalDate, formatTimeOfDay, formatZoneName } from '../ui/format.js';
import {
  ALERT_POLICY_FIELD_LABELS,
  GOVERNANCE_STATUS_LABELS,
  GOVERNANCE_SUBJECT_LABELS,
  WEEKDAY_LABELS,
  governanceFieldLabel,
  label,
} from '../ui/labels.js';
import { PageHeader } from '../ui/PageHeader.jsx';
import { DensityControl, DensityProvider } from '../work/DataTable.jsx';
import { Select } from '../ui/Select.jsx';
import { Skeleton } from '../ui/Skeleton.jsx';
import { TERM_COLUMNS } from '../ui/layout.js';
import { wallClockInZone } from '../ui/DateTimeInput.jsx';
import { useServerNow } from '../work/useServerNow.js';
import { CalendarEditor } from './CalendarEditor.jsx';
import { ChangeSetList, HistoryList, RequestList } from './GovernanceLists.jsx';
import { SlaConfigEditor, allowanceEntries } from './SlaConfigEditor.jsx';

export const CALENDAR_PATH = '/api/program-calendars';
export const SLA_CONFIG_PATH = '/api/program-sla-configs';
const HISTORY_PATH = '/api/sla-configuration-history';
const REQUEST_PATH = '/api/sla-configuration-requests';
const CHANGE_SET_PATH = '/api/breach-category-change-sets';
const OPEN_STATUSES = new Set(['pending_approval', 'scheduled']);
const NONE = Object.freeze([]);
const SETTINGS_COLLECTIONS = Object.freeze([
  'programCalendars',
  'programSlaConfigs',
  'slaConfigurationHistory',
  'slaConfigurationRequests',
  'breachCategoryChangeSets',
]);

/** Every row of a list read, following `meta.nextCursor`; a single-record read returns its `data`. */
export async function readAll(boot, path) {
  const rows = [];
  let cursor = null;
  do {
    const separator = path.includes('?') ? '&' : '?';
    const body = await boot.get(cursor ? `${path}${separator}cursor=${encodeURIComponent(cursor)}` : path);
    if (!Array.isArray(body?.data)) return body?.data ?? null;
    rows.push(...body.data);
    cursor = body?.meta?.nextCursor ?? null;
  } while (cursor);
  return rows;
}

/**
 * One server read of `path` (null sends nothing): `{ data, error, loading, reload }`.
 * A reload keeps the rows already shown until its answer arrives.
 */
export function useRead(boot, path) {
  const [state, setState] = useState({ path: null, data: undefined, error: null });
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    if (!boot || !path) return undefined;
    let current = true;
    readAll(boot, path).then(
      (data) => current && setState({ path, data, error: null }),
      (error) => current && setState({ path, data: undefined, error }),
    );
    return () => {
      current = false;
    };
  }, [boot, path, nonce]);
  const own = state.path === path ? state : { data: undefined, error: null };
  const reload = useCallback(() => setNonce((n) => n + 1), []);
  useReloadData(reload);
  return { data: own.data, error: own.error, loading: Boolean(path) && own.data === undefined && !own.error, reload };
}

/** Calls `onChange` for a live `change` event whose refs name one of `collections`. */
export function useLiveReload(boot, collections, onChange) {
  const latest = useRef(onChange);
  latest.current = onChange;
  useEffect(() => {
    if (!boot?.onLiveEvent) return undefined;
    return boot.onLiveEvent((type, payload) => {
      if (type === 'change' && (payload?.changes ?? []).some((ref) => collections.includes(ref.collection))) latest.current();
    });
  }, [boot, collections]);
}

/**
 * The reader's programs (their program codes, or every bootstrap program for
 * an unscoped role) and the chosen one, with a program Select only when there
 * is more than one (SLA-SCREEN-008).
 */
export function useProgramChoice() {
  const { snapshot } = useShellBoot();
  const { user } = useSession();
  const programs = snapshot?.bootstrap?.programs ?? NONE;
  // A program record's code is its ID; fixtures may also carry `code`.
  const codeOf = (p) => p.code ?? p.id;
  const codes = user && isProgramScoped(user.role) ? (user.programCodes ?? NONE) : programs.map(codeOf);
  const [chosen, setChosen] = useState(null);
  const programCode = codes.includes(chosen) ? chosen : (codes[0] ?? null);
  const nameOf = (code) => programs.find((p) => codeOf(p) === code)?.name;
  const select =
    codes.length > 1 ? (
      <Field label="Program" className="max-w-xs">
        <Select
          value={programCode ?? ''}
          onValueChange={setChosen}
          options={codes.map((code) => ({ value: code, label: nameOf(code) ? `${nameOf(code)} (${code})` : code }))}
        />
      </Field>
    ) : null;
  return { programCode, select };
}

/** "Edit" (Administrator), "Request change" (Program Director) or null (read-only governance roles). */
export function governanceRole(capabilities) {
  if (holdsCapability(capabilities, 'governance.approve')) return 'administrator';
  if (holdsCapability(capabilities, 'governance.propose')) return 'program_director';
  return null;
}

function hoursText(hours) {
  return `${hours} business ${hours === 1 ? 'hour' : 'hours'}`;
}

function DefinitionList({ items, label: name }) {
  return (
    <dl aria-label={name} className={`${TERM_COLUMNS} text-sm`}>
      {items.map(([term, value]) => (
        <div key={term} className="contents">
          <dt className="font-medium text-muted">{term}</dt>
          <dd className="min-w-0 break-words text-text">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const byHolidayDate = (a, b) => (a.holidayDate < b.holidayDate ? -1 : a.holidayDate > b.holidayDate ? 1 : 0);

function HolidayList({ holidays, className }) {
  return (
    <ul className={`flex flex-col gap-1 ${className ?? ''}`}>
      {holidays.map((holiday) => (
        <li key={holiday.holidayDate}>
          <span className="tabular-nums">{formatLocalDate(holiday.holidayDate)}</span> {holiday.label}
        </li>
      ))}
    </ul>
  );
}

/**
 * The holidays from today, in the program's zone on the server-adjusted clock, to a year after today, in date order;
 * every other holiday, past or later, folded under "{n} other holidays".
 * @spec SLA-SCREEN-037, SLA-SCREEN-050
 */
function Holidays({ holidays, timeZone, nowIso }) {
  const today = wallClockInZone(nowIso, timeZone)?.date ?? nowIso.slice(0, 10);
  const yearOn = `${Number(today.slice(0, 4)) + 1}${today.slice(4)}`.replace(/-02-29$/, '-02-28');
  const sorted = [...holidays].sort(byHolidayDate);
  const coming = sorted.filter((h) => h.holidayDate >= today && h.holidayDate <= yearOn);
  const others = sorted.filter((h) => !coming.includes(h));
  return (
    <div className="flex flex-col gap-2">
      {coming.length > 0 ? <HolidayList holidays={coming} /> : null}
      {others.length > 0 ? (
        <details>
          <summary className="cursor-pointer text-muted">{`${others.length} other ${others.length === 1 ? 'holiday' : 'holidays'}`}</summary>
          <HolidayList holidays={others} className="mt-1" />
        </details>
      ) : null}
    </div>
  );
}

// @spec SLA-SCREEN-037, UI-DS-FMT-034, UI-DS-FMT-035
function calendarItems(calendar, nowIso) {
  const field = (key) => governanceFieldLabel(key);
  return [
    [field('timezone'), formatZoneName(calendar.timezone)],
    [field('businessStartLocal'), formatTimeOfDay(calendar.businessStartLocal)],
    [field('businessEndLocal'), formatTimeOfDay(calendar.businessEndLocal)],
    [field('workingDays'), (calendar.workingDays ?? NONE).map((day) => label(WEEKDAY_LABELS, day)).join(', ')],
    [
      field('holidays'),
      (calendar.holidays ?? NONE).length === 0 ? 'None listed' : <Holidays holidays={calendar.holidays} timeZone={calendar.timezone} nowIso={nowIso} />,
    ],
    [field('holidaysCoveredThroughDate'), formatLocalDate(calendar.holidaysCoveredThroughDate)],
  ];
}

function followUpText(hours) {
  return hours === null || hours === undefined ? 'One business day after the deadline' : `${hoursText(hours)} after the deadline`;
}

function alertItems(config) {
  const policy = config.alertPolicy ?? {};
  return [
    [label(ALERT_POLICY_FIELD_LABELS, 'dueSoonRemainingFraction'), `${Math.round(Number(policy.dueSoonRemainingFraction) * 10000) / 100}%`],
    [label(ALERT_POLICY_FIELD_LABELS, 'followUpAfterOverdueBusinessHours'), followUpText(policy.followUpAfterOverdueBusinessHours)],
  ];
}

/**
 * The subject's control: a link to its open item named by status and subject, the whole ID beneath
 * it in the ID font as in the governance lists; the role's button; or nothing for a read-only role.
 * @spec SLA-SCREEN-006, SLA-SCREEN-051
 */
function SubjectControl({ subject, openItem, role, onOpen }) {
  if (openItem) {
    return (
      <div className="flex flex-col gap-1">
        <a href={routeFor({ type: 'sla_configuration_request', id: openItem.id })} className="text-sm text-brand underline underline-offset-2 hover:no-underline">
          {`${label(GOVERNANCE_STATUS_LABELS, openItem.status)}: ${label(GOVERNANCE_SUBJECT_LABELS, subject)} change`}
        </a>
        <span className="whitespace-nowrap font-mono text-small text-muted">{openItem.id}</span>
      </div>
    );
  }
  if (!role) return null;
  return (
    <Button variant="secondary" size={32} onClick={onOpen}>
      {role === 'administrator' ? 'Edit' : 'Request change'}
      <span className="sr-only">: {label(GOVERNANCE_SUBJECT_LABELS, subject)}</span>
    </Button>
  );
}

function SubjectSection({ subject, read, openItem, role, onOpen, children }) {
  const title = label(GOVERNANCE_SUBJECT_LABELS, subject);
  let body;
  if (read.error) body = <EmptyState variant="error" error={read.error} onRetry={read.reload} />;
  else if (!read.loading && !read.record) body = <EmptyState variant="no-results" title={`No ${title.toLowerCase()} for this program`} />;
  else body = read.loading ? <Skeleton className="h-32 max-w-3xl" /> : children(read.record);
  return (
    <section aria-label={title} className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-h2">{title}</h2>
        {read.record ? <SubjectControl subject={subject} openItem={openItem} role={role} onOpen={onOpen} /> : null}
      </div>
      {body}
    </section>
  );
}

/**
 * The `sla.settings` page; the placeholder in the shell preview (no boot).
 * @spec SLA-SCREEN-005, SLA-SCREEN-006, SLA-SCREEN-007, SLA-SCREEN-008, UI-DS-PAGE-006, SLA-UI-013, UI-DS-TZ-004, UI-DS-TZ-006, UI-WORK-TABLE-045
 */
export function SlaSettingsPage(props) {
  const { boot } = useShellBoot();
  if (!boot) return <PlaceholderPage {...props} />;
  return (
    <DensityProvider>
      <SlaSettings />
    </DensityProvider>
  );
}

function SlaSettings() {
  const { boot, snapshot } = useShellBoot();
  const { user, capabilities } = useSession();
  const bootstrap = snapshot?.bootstrap;
  const role = governanceRole(capabilities);
  const { programCode, select } = useProgramChoice();
  const [editing, setEditing] = useState(null);
  const nowIso = useServerNow();
  const query = programCode ? `?programCode=${encodeURIComponent(programCode)}` : null;

  const calendars = useRead(boot, query && `${CALENDAR_PATH}${query}`);
  const configs = useRead(boot, query && `${SLA_CONFIG_PATH}${query}`);
  const history = useRead(boot, query && `${HISTORY_PATH}${query}`);
  const requests = useRead(boot, query && `${REQUEST_PATH}${query}`);
  const changeSets = useRead(boot, query && `${CHANGE_SET_PATH}${query}`);
  const reloadAll = () => [calendars, configs, history, requests, changeSets].forEach((read) => read.reload());
  useLiveReload(boot, SETTINGS_COLLECTIONS, reloadAll);

  const calendar = calendars.data?.[0] ?? null;
  const config = configs.data?.[0] ?? null;
  const openItemOf = (subject) => (requests.data ?? NONE).find((r) => r.subject === subject && OPEN_STATUSES.has(r.status)) ?? null;
  const timeZoneFor = (item, field) => displayTimeZone({ governanceItem: item, field }, bootstrap) ?? undefined;
  // The program zone comes from bootstrap only (UI-DS-TZ-006); DATA-LIVE-043 keeps it fresh after a calendar change.
  const programTimeZone = displayTimeZone({ programCode }, bootstrap) ?? undefined;
  const done = () => {
    setEditing(null);
    reloadAll();
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="SLA settings" description="The live business calendar, allowances and alert policy of the program." actions={<DensityControl />} />
      {select}
      <SubjectSection
        subject="calendar"
        read={{ ...calendars, record: calendar }}
        openItem={openItemOf('calendar')}
        role={role}
        onOpen={() => setEditing('calendar')}
      >
        {(record) => <DefinitionList label="Business calendar" items={calendarItems(record, nowIso)} />}
      </SubjectSection>
      <SubjectSection
        subject="sla_config"
        read={{ ...configs, record: config }}
        openItem={openItemOf('sla_config')}
        role={role}
        onOpen={() => setEditing('sla_config')}
      >
        {(record) => (
          <div className="flex flex-col gap-4">
            <h3 className="text-sm font-semibold text-text">Allowances</h3>
            <DefinitionList label="Allowances" items={allowanceEntries(record.allowancesBusinessHours).map(([path, hours]) => [governanceFieldLabel(path), hoursText(hours)])} />
            <h3 className="text-sm font-semibold text-text">Alert policy</h3>
            <DefinitionList label="Alert policy" items={alertItems(record)} />
          </div>
        )}
      </SubjectSection>
      <HistoryList entries={history.data} loading={history.loading} error={history.error} onRetry={history.reload} programTimeZone={programTimeZone} />
      <RequestList items={requests.data} loading={requests.loading} error={requests.error} onRetry={requests.reload} timeZoneFor={timeZoneFor} readOnly />
      <ChangeSetList
        items={changeSets.data}
        loading={changeSets.loading}
        error={changeSets.error}
        onRetry={changeSets.reload}
        timeZoneFor={timeZoneFor}
        ownDraftUserId={user?.id ?? null}
        readOnly
      />
      {editing === 'calendar' && calendar && role ? (
        <CalendarEditor program={programCode} calendar={calendar} role={role} onClose={() => setEditing(null)} onDone={done} />
      ) : null}
      {editing === 'sla_config' && config && role ? (
        <SlaConfigEditor program={programCode} slaConfig={config} timeZone={programTimeZone} role={role} onClose={() => setEditing(null)} onDone={done} />
      ) : null}
    </div>
  );
}
