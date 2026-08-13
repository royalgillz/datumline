// The Insights filter bar: period preset, program and the custom dates, read
// from and written to the route query (reporting design: Period basis and
// time zones; Insights Pages). The result's resolved `period` shows beside the
// preset name in words, through `formatPeriod` (RPT-PERIOD-017).
import { PERIOD_PRESETS } from '../domain/metrics/periods.js';
import { Combobox } from '../ui/Combobox.jsx';
import { DateInput } from '../ui/DateTimeInput.jsx';
import { Field } from '../ui/Field.jsx';
import { displayTimeZone, formatDateTime, formatPeriod } from '../ui/format.js';
import { label, PERIOD_PRESET_LABELS } from '../ui/labels.js';
import { Select } from '../ui/Select.jsx';
import { useShellBoot } from '../shell/NotificationBell.jsx';

const ALL_PROGRAMS = '__all';
const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The Insights filter of a route query: `{ preset, fromDate?, toDate?,
 * programCodes? }`. An unknown preset falls back to `defaultPreset`; dates
 * apply to `custom` only; `programCodes` is comma-separated and absent for
 * every program in scope.
 * @spec RPT-PERIOD-017
 */
export function readInsightsFilter(query, { defaultPreset = 'last_30_days' } = {}) {
  const preset = PERIOD_PRESETS.includes(query?.preset) ? query.preset : defaultPreset;
  const filter = { preset };
  if (preset === 'custom') {
    if (DATE_KEY.test(query?.fromDate ?? '')) filter.fromDate = query.fromDate;
    if (DATE_KEY.test(query?.toDate ?? '')) filter.toDate = query.toDate;
  }
  const codes = String(query?.programCodes ?? '')
    .split(',')
    .map((c) => c.trim())
    .filter(Boolean);
  if (codes.length) filter.programCodes = codes;
  return filter;
}

/** The route query of a filter, for buildQuery: programCodes joined with commas. */
export function insightsFilterQuery(filter) {
  return {
    preset: filter.preset,
    fromDate: filter.fromDate,
    toDate: filter.toDate,
    programCodes: filter.programCodes?.length ? filter.programCodes.join(',') : undefined,
  };
}

/** The paused banner's suffix for figures computed at `asOfIso`: "Figures as of 2:05 PM EDT." */
export function figuresAsOfText(asOfIso, timeZone) {
  if (!asOfIso) return null;
  return `Figures as of ${formatDateTime(asOfIso, { timeZone, variant: 'time' })}.`;
}


/**
 * `programs` are `{ code, name }` in scope; `period` is the result's resolved
 * period, shown beside the preset; `onChange(nextFilter)` receives the whole
 * next filter. `children` are a page's further filter controls: they join
 * the row, and the resolved period then moves to its own line beneath it.
 * @spec RPT-PERIOD-017, RPT-COMPLY-014
 */
export function InsightsFilterBar({ filter, programs = [], period = null, onChange, children, actions = null }) {
  const presetOptions = PERIOD_PRESETS.map((key) => ({ value: key, label: label(PERIOD_PRESET_LABELS, key) }));
  const programOptions = [
    { value: ALL_PROGRAMS, label: 'All programs' },
    ...programs.map((p) => ({ value: p.code, label: p.name ? `${p.name} (${p.code})` : p.code })),
  ];
  // shortcut: one program or all; a multi-program query value shows its first code until a multi-select exists.
  const programValue = filter.programCodes?.[0] ?? ALL_PROGRAMS;
  const without = (next, ...keys) => Object.fromEntries(Object.entries(next).filter(([k, v]) => !keys.includes(k) && v !== undefined));

  const choosePreset = (preset) => {
    if (preset === 'custom') {
      onChange(without({ ...filter, preset, fromDate: filter.fromDate ?? period?.fromDate, toDate: filter.toDate ?? period?.toDate }));
    } else {
      onChange(without({ ...filter, preset }, 'fromDate', 'toDate'));
    }
  };
  const chooseProgram = (code) => {
    onChange(code && code !== ALL_PROGRAMS ? { ...filter, programCodes: [code] } : without(filter, 'programCodes'));
  };
  const chooseDate = (key, value) => onChange(without({ ...filter, [key]: DATE_KEY.test(value) ? value : undefined }));
  const resolved = formatPeriod(period) || null;
  // The date inputs cap at today in the period's zone (the organization's before a result).
  const { snapshot } = useShellBoot();
  const timeZone = period?.timezone ?? displayTimeZone({}, snapshot?.bootstrap) ?? undefined;

  const row = (
    <div data-section="filters" className="flex flex-wrap items-end gap-x-4 gap-y-3">
      <Field label="Period" className="w-48">
        <Select options={presetOptions} value={filter.preset} onValueChange={choosePreset} />
      </Field>
      {filter.preset === 'custom' ? (
        <>
          <Field label="From" className="w-40">
            <DateInput timeZone={timeZone} value={filter.fromDate ?? ''} onChange={(e) => chooseDate('fromDate', e.target.value)} />
          </Field>
          <Field label="To" className="w-40">
            <DateInput timeZone={timeZone} value={filter.toDate ?? ''} onChange={(e) => chooseDate('toDate', e.target.value)} />
          </Field>
        </>
      ) : null}
      <Field label="Programs" className="w-60">
        <Combobox options={programOptions} value={programValue} onValueChange={chooseProgram} searchPlaceholder="Search programs" />
      </Field>
      {children}
      {resolved && !children ? <p className="pb-2 text-small text-muted tabular-nums">{resolved}</p> : null}
      {/* The page's one density control at the right end of the row (UI-WORK-TABLE-045). */}
      {actions ? <div className="ml-auto">{actions}</div> : null}
    </div>
  );
  if (!children) return row;
  return (
    <>
      {row}
      {resolved ? <p className="text-small text-muted tabular-nums">{resolved}</p> : null}
    </>
  );
}
