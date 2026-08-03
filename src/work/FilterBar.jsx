// FilterBar: one chip per active evaluation list filter, each editable in a
// popover and removable, "+ Filter", "Clear all", the result count and a
// warning chip per URL parameter that failed to parse (work-queues design,
// Filter Chips and URL State).
//
//   <FilterBar filters onChange(nextFilters) resultCount invalidParams
//              options={{ programs, careNavigators, qasUsers, opsUsers, timeZone? }}
//              actions />   controls at the right end of the row (the page's density control)
//
// Filters are `{ field, op, values }` as src/work/listUrl.js reads them. The
// MRN filter's chip never shows its value; only its own editor does.
import { useState } from 'react';
import { TriangleAlert, X } from 'lucide-react';

import { EVALUATION_STATUSES } from '../domain/constants.js';
import { Button, IconButton } from '../ui/Button.jsx';
import { cn } from '../ui/cn.js';
import { Checkbox } from '../ui/Checkbox.jsx';
import { Combobox } from '../ui/Combobox.jsx';
import { Field } from '../ui/Field.jsx';
import { formatDateTime, formatLocalDate } from '../ui/format.js';
import { Input } from '../ui/Input.jsx';
import { CLASSIFICATION_LABELS, label, LIVE_STATE_LABELS, STATUS_LABELS } from '../ui/labels.js';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/Popover.jsx';
import { RadioGroup, RadioGroupItem } from '../ui/RadioGroup.jsx';

const toOptions = (labels) => Object.entries(labels).map(([value, text]) => ({ value, label: text }));

const STATUS_OPTIONS = EVALUATION_STATUSES.map((key) => ({ value: key, label: label(STATUS_LABELS, key, { short: true }) }));
const CLASSIFICATION_OPTIONS = [...toOptions(CLASSIFICATION_LABELS), { value: 'unclassified', label: 'Unclassified' }];
const SLA_OPTIONS = ['on_track', 'due_soon', 'overdue', 'overdue_follow_up'].map((key) => ({ value: key, label: label(LIVE_STATE_LABELS, key) }));
const FLAG_OPTIONS = [
  { value: 'any', label: 'Any' },
  { value: 'none', label: 'None' },
];

/**
 * Every filter field the bar knows: its label, its editor kind and its
 * choices. `addable: false` fields arrive only through the URL (or a preset)
 * and show as chips.
 */
const FIELDS = Object.freeze({
  status: { label: 'Status', kind: 'checks', choices: () => STATUS_OPTIONS },
  programCode: { label: 'Program', kind: 'checks', choices: (o) => o.programs ?? [] },
  careNavigatorId: { label: 'Care Navigator', kind: 'person', choices: (o) => o.careNavigators ?? [] },
  qasUserId: { label: 'QAS', kind: 'person', choices: (o) => o.qasUsers ?? [] },
  assignedQasUserId: { label: 'Assigned QAS', kind: 'person', choices: (o) => o.qasUsers ?? [], addable: false },
  opsAssigneeUserId: { label: 'Operational Personnel (ever assigned)', kind: 'person', choices: (o) => o.opsUsers ?? [] },
  scoreClassification: { label: 'Classification', kind: 'checks', choices: () => CLASSIFICATION_OPTIONS },
  effectiveSeverity: { label: 'Effective severity', kind: 'checks', choices: () => toOptions(CLASSIFICATION_LABELS) },
  slaLiveState: { label: 'SLA', kind: 'checks', choices: () => SLA_OPTIONS },
  redFlag: { label: 'Red Flag', kind: 'flag', choices: () => FLAG_OPTIONS },
  criticalFailure: { label: 'Critical Failure', kind: 'flag', choices: () => FLAG_OPTIONS },
  encounterDate: { label: 'Encounter date', kind: 'dates' },
  q: { label: 'Evaluation ID', kind: 'text' },
  mrn: { label: 'MRN is', kind: 'mrn' },
  closedFromIso: { label: 'Closed since', kind: 'fixed', addable: false },
  counted: { label: 'Counted', kind: 'fixed', addable: false },
  includeDeleted: { label: 'Deleted', kind: 'fixed', addable: false },
  encounterTypeId: { label: 'Encounter type', kind: 'fixed', addable: false },
});

/** The words of an invalid URL parameter in its warning chip. */
const PARAM_WORDS = Object.freeze({
  status: 'status',
  programCode: 'program',
  careNavigatorId: 'Care Navigator',
  qasUserId: 'QAS',
  assignedQasUserId: 'assigned QAS',
  opsAssigneeUserId: 'Operational Personnel',
  scoreClassification: 'classification',
  effectiveSeverity: 'effective severity',
  slaLiveState: 'SLA',
  redFlag: 'Red Flag',
  criticalFailure: 'Critical Failure',
  encounterFromDate: 'encounter date',
  encounterToDate: 'encounter date',
  closedFromIso: 'closed since',
  counted: 'counted',
  includeDeleted: 'deleted',
  encounterTypeId: 'encounter type',
  sort: 'sort',
});

function orList(words) {
  if (words.length <= 1) return words.join('');
  return `${words.slice(0, -1).join(', ')} or ${words.at(-1)}`;
}

function nameIn(choices, value) {
  if (value === 'me') return 'Me';
  return choices.find((choice) => choice.value === value)?.label ?? 'an unlisted person';
}

function encounterWords([from, to]) {
  if (from && to) {
    const sameYear = from.slice(0, 4) === to.slice(0, 4);
    const start = formatLocalDate(from);
    return `${sameYear ? start.replace(/, \d{4}$/, '') : start} to ${formatLocalDate(to)}`;
  }
  return from ? `from ${formatLocalDate(from)}` : `until ${formatLocalDate(to)}`;
}

/** The chip's readable label (never an ID for a person, never the MRN). */
export function chipLabel(filter, options = {}) {
  const spec = FIELDS[filter.field];
  const values = filter.values ?? [];
  if (!spec) return `${filter.field}: ${values.join(', ')}`;
  switch (spec.kind) {
    case 'checks':
    case 'person': {
      const choices = spec.choices(options);
      const words = values.map((value) => (spec.kind === 'person' ? nameIn(choices, value) : (choices.find((c) => c.value === value)?.label ?? value)));
      return `${spec.label} is ${orList(words)}`;
    }
    case 'flag':
      return `${spec.label}: ${values.length === 1 && (values[0] === 'any' || values[0] === 'none') ? values[0] : orList(values)}`;
    case 'dates':
      return `Encounter date ${encounterWords(values)}`;
    case 'text':
      return `${spec.label} is ${values[0]}`;
    case 'mrn':
      return 'MRN: exact match';
    default:
      if (filter.field === 'closedFromIso') return `Closed since ${formatDateTime(values[0], { timeZone: options.timeZone, variant: 'date' })}`;
      if (filter.field === 'counted') return values[0] === 'true' ? 'Counted only' : 'Not counted only';
      if (filter.field === 'includeDeleted') return values[0] === 'true' ? 'Including deleted' : 'Excluding deleted';
      return `${spec.label}: ${values.length} selected`;
  }
}

/** The editor of one filter field inside its popover; `onApply(values)` with [] removes it. */
function Editor({ field, initial, options, onApply }) {
  const spec = FIELDS[field];
  const [values, setValues] = useState(() => [...(initial ?? [])]);

  function submit(event) {
    event.preventDefault();
    const kept = spec.kind === 'dates' ? (values.some(Boolean) ? [values[0] || null, values[1] || null] : []) : values.map((v) => (typeof v === 'string' ? v.trim() : v)).filter(Boolean);
    onApply(kept);
  }

  let controls;
  if (spec.kind === 'checks') {
    const choices = spec.choices(options);
    const toggle = (value, checked) => setValues((held) => choices.map((c) => c.value).filter((v) => (v === value ? checked : held.includes(v))));
    controls = (
      <fieldset className="flex max-h-72 flex-col gap-2 overflow-y-auto">
        <legend className="mb-2 text-sm font-medium">{spec.label}</legend>
        {choices.map((choice) => (
          <Field key={choice.value} label={choice.label}>
            <Checkbox checked={values.includes(choice.value)} onCheckedChange={(checked) => toggle(choice.value, checked === true)} />
          </Field>
        ))}
      </fieldset>
    );
  } else if (spec.kind === 'person') {
    controls = (
      <Field label={spec.label}>
        <Combobox options={spec.choices(options)} value={values[0] ?? null} onValueChange={(value) => setValues(value ? [value] : [])} placeholder="Choose a person" />
      </Field>
    );
  } else if (spec.kind === 'flag') {
    controls = (
      <RadioGroup label={spec.label} value={values[0] ?? ''} onValueChange={(value) => setValues([value])}>
        {FLAG_OPTIONS.map((choice) => (
          <RadioGroupItem key={choice.value} value={choice.value} label={choice.label} />
        ))}
      </RadioGroup>
    );
  } else if (spec.kind === 'dates') {
    const set = (i) => (event) => setValues((held) => [i === 0 ? event.target.value : (held[0] ?? null), i === 1 ? event.target.value : (held[1] ?? null)]);
    controls = (
      <div className="flex flex-col gap-3">
        <Field label="From">
          <Input type="date" value={values[0] ?? ''} onChange={set(0)} />
        </Field>
        <Field label="To">
          <Input type="date" value={values[1] ?? ''} onChange={set(1)} />
        </Field>
      </div>
    );
  } else {
    // text (evaluation ID) and mrn: one exact value
    controls = (
      <Field label={spec.kind === 'mrn' ? 'MRN (exact match)' : spec.label}>
        <Input value={values[0] ?? ''} onChange={(event) => setValues([event.target.value])} autoComplete="off" autoFocus />
      </Field>
    );
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      {controls}
      <Button type="submit" size={32} className="self-end">
        Apply
      </Button>
    </form>
  );
}

function Chip({ filter, options, onApply, onRemove }) {
  const [open, setOpen] = useState(false);
  const text = chipLabel(filter, options);
  const editable = FIELDS[filter.field] && FIELDS[filter.field].kind !== 'fixed';
  const chipClass = 'inline-flex h-8 items-center rounded-l-full border border-control bg-surface pr-2 pl-3 text-sm font-normal text-text hover:bg-bg';
  return (
    <li className="inline-flex items-center">
      {editable ? (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button variant="ghost" size={32} className={chipClass}>
              {text}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start">
            <Editor
              field={filter.field}
              initial={filter.values}
              options={options}
              onApply={(values) => {
                setOpen(false);
                onApply(values);
              }}
            />
          </PopoverContent>
        </Popover>
      ) : (
        <Button variant="ghost" size={32} className={cn(chipClass, 'aria-disabled:cursor-default aria-disabled:bg-surface aria-disabled:text-text')} aria-disabled="true">
          {text}
        </Button>
      )}
      <IconButton aria-label={`Remove ${text}`} size={32} variant="ghost" onClick={onRemove} className="h-8 rounded-l-none rounded-r-full border border-l-0 border-control">
        <X aria-hidden="true" focusable="false" className="size-4" />
      </IconButton>
    </li>
  );
}

function AddFilter({ active, options, onAdd }) {
  const [open, setOpen] = useState(false);
  const [field, setField] = useState(null);
  const addable = Object.entries(FIELDS).filter(([key, spec]) => spec.addable !== false && !active.includes(key));
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setField(null);
      }}
    >
      <PopoverTrigger asChild>
        <Button variant="ghost" size={32}>
          + Filter
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" aria-label={field ? FIELDS[field].label : 'Add a filter'}>
        {field ? (
          <Editor
            field={field}
            options={options}
            onApply={(values) => {
              setOpen(false);
              setField(null);
              if (values.length > 0) onAdd(field, values);
            }}
          />
        ) : (
          <ul className="flex flex-col">
            {addable.map(([key, spec]) => (
              <li key={key}>
                <Button variant="ghost" size={32} onClick={() => setField(key)} className="h-auto w-full justify-start rounded-md px-2 py-2 text-left font-normal">
                  {spec.label}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}

const opOf = (field) => (field === 'encounterDate' ? 'between' : field === 'mrn' || field === 'q' ? 'is' : 'in');

/**
 * @spec UI-WORK-FILTER-002, UI-WORK-FILTER-003, UI-WORK-FILTER-004, UI-WORK-FILTER-005, UI-WORK-FILTER-006, UI-WORK-FILTER-007, UI-WORK-FILTER-012
 * @spec UI-WORK-URL-005, UI-WORK-MRN-001, UI-WORK-MRN-002, UI-WORK-MRN-003, UI-DS-FORM-023, UI-WORK-TABLE-045
 */
export function FilterBar({ filters = [], onChange, resultCount, invalidParams = [], options = {}, actions = null }) {
  const replace = (index, values) => onChange(values.length === 0 ? filters.filter((_, i) => i !== index) : filters.map((f, i) => (i === index ? { ...f, values } : f)));
  const warnings = [...new Set(invalidParams.map((param) => PARAM_WORDS[param] ?? param))];

  return (
    <div className="flex flex-wrap items-center gap-2" data-slot="filter-bar">
      <ul aria-label="Filters" className="flex flex-wrap items-center gap-2">
        {filters.map((filter, index) => (
          <Chip key={filter.field} filter={filter} options={options} onApply={(values) => replace(index, values)} onRemove={() => onChange(filters.filter((_, i) => i !== index))} />
        ))}
        {warnings.map((words) => (
          <li key={words} className="inline-flex h-8 items-center gap-1 rounded-full border border-status-warning-fg bg-status-warning-bg px-3 text-sm text-status-warning-fg">
            <TriangleAlert aria-hidden="true" focusable="false" className="size-4 shrink-0" />
            <span>Ignored invalid filter: {words}</span>
          </li>
        ))}
      </ul>
      <AddFilter active={filters.map((f) => f.field)} options={options} onAdd={(field, values) => onChange([...filters, { field, op: opOf(field), values }])} />
      {filters.length > 0 ? (
        <Button variant="ghost" size={32} onClick={() => onChange([])}>
          Clear all
        </Button>
      ) : null}
      {resultCount != null || actions ? (
        <div className="ml-auto flex flex-wrap items-center gap-3">
          {resultCount != null ? (
            <p className="text-sm text-muted tabular-nums" aria-live="polite">
              {resultCount} {resultCount === 1 ? 'evaluation' : 'evaluations'}
            </p>
          ) : null}
          {actions}
        </div>
      ) : null}
    </div>
  );
}
