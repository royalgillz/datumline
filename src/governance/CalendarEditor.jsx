// The calendar proposal Sheet (SLA design, Governance Screens: Proposal
// Sheets, Federal holiday pre-fill, Unsaved changes), opened from SLA
// settings by "Request change" (Program Director) or "Edit" (Administrator).
// Also holds the frame both proposal Sheets share (ProposalSheet: reason,
// activation, preview, the one create and its results, the dirty
// registration) and the reason and activation fields the breach category
// submit and direct-create dialogs reuse.
import { useRef, useState } from 'react';
import { Ellipsis } from 'lucide-react';

import { SLA_TIMEZONES, WORKING_DAY_KEYS } from '../domain/schemas/sla.js';
import { useOptionalToast, useShellBoot } from '../shell/NotificationBell.jsx';
import { useUnsavedChanges, useUnsavedChangesGuard } from '../shell/unsavedChanges.jsx';
import { Banner } from '../ui/Banner.jsx';
import { Button, IconButton } from '../ui/Button.jsx';
import { Checkbox } from '../ui/Checkbox.jsx';
import { DateTime } from '../ui/DateTime.jsx';
import { DateInput, DateTimeInput, wallClockInZone } from '../ui/DateTimeInput.jsx';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../ui/DropdownMenu.jsx';
import { Field, FieldError } from '../ui/Field.jsx';
import { Input } from '../ui/Input.jsx';
import { RadioGroup, RadioGroupItem } from '../ui/RadioGroup.jsx';
import { Select } from '../ui/Select.jsx';
import { Sheet } from '../ui/Sheet.jsx';
import { Textarea } from '../ui/Textarea.jsx';
import { TimeInput } from '../ui/TimeInput.jsx';
import { formatZoneName } from '../ui/format.js';
import {
  CLASSIFICATION_LABELS,
  GOVERNANCE_ACTION_LABELS,
  GOVERNANCE_SUBJECT_LABELS,
  STAGE_LABELS,
  WEEKDAY_LABELS,
  governanceFieldLabel,
  label,
} from '../ui/labels.js';
import { useServerNow } from '../work/useServerNow.js';
import { federalHolidayPrefill, prefillYear, validateProposal } from './proposalForms.js';
import { governanceRecordTitle } from './GovernanceDecisionDialog.jsx';
import { governanceSendResult, sendEffect } from './sendResults.js';

const REQUEST_PATH = '/api/sla-configuration-requests';
const PREVIEW_PATH = `${REQUEST_PATH}/queries/preview`;
const SUBJECT_PATHS = Object.freeze({ calendar: '/api/program-calendars', sla_config: '/api/program-sla-configs' });
export const REASON_MIN_LENGTH = 10;

/** One send through the boot as `{ data }` or `{ error }`; a create or action carries a fresh Idempotency-Key. */
export function sendOutcome(boot, path, body, { idempotent = true } = {}) {
  const options = idempotent ? { idempotencyKey: crypto.randomUUID() } : undefined;
  return boot.post(path, body, options).then(
    (answer) => ({ data: answer?.data ?? null }),
    (error) => ({ error }),
  );
}

/** The activation bounds in `timeZone`: from now to the same wall-clock time one year ahead. */
export function activationBounds(nowIso, timeZone) {
  const clock = wallClockInZone(nowIso, timeZone);
  if (!clock) return { min: undefined, max: undefined };
  const nextYear = `${Number(clock.date.slice(0, 4)) + 1}${clock.date.slice(4)}`.replace(/-02-29$/, '-02-28');
  return { min: `${clock.date}T${clock.time}`, max: `${nextYear}T${clock.time}` };
}

/** The client check of a reason and an activation choice, as `{ path: message }`. */
export function checkReasonAndActivation(reason, choice, when) {
  const fields = {};
  if (reason.trim().length < REASON_MIN_LENGTH) fields.requestReason = `Enter at least ${REASON_MIN_LENGTH} characters.`;
  if (choice === 'at_time' && !when) fields.activationLocal = 'Choose the date and time the change activates.';
  return fields;
}

/**
 * The "Rationale" Textarea and the activation RadioGroup: "Immediately" (a
 * direct change) or "On approval", chosen by default, and "At a time" with a
 * DateTimeInput bounded from now to one year ahead in the program zone.
 * @spec SLA-SCREEN-010, SLA-SCREEN-011, UI-DS-FORM-050, UI-DS-LABEL-066
 */
export function ReasonAndActivation({ direct, reason, setReason, choice, setChoice, when, setWhen, timeZone, errors }) {
  const nowIso = useServerNow();
  const bounds = activationBounds(nowIso, timeZone);
  return (
    <>
      <Field label="Rationale" required error={errors.requestReason}>
        <Textarea value={reason} minLength={REASON_MIN_LENGTH} onChange={(event) => setReason(event.target.value)} />
      </Field>
      <RadioGroup label="Activation" value={choice} onValueChange={setChoice} error={choice === 'at_time' ? undefined : errors.activationLocal}>
        <RadioGroupItem value="default" label={direct ? 'Immediately' : 'On approval'} />
        <RadioGroupItem value="at_time" label="At a time" />
      </RadioGroup>
      {choice === 'at_time' ? (
        <Field label="Activation time" required error={errors.activationLocal}>
          <DateTimeInput timeZone={timeZone} min={bounds.min} max={bounds.max} value={when} onChange={(event) => setWhen(event.target.value)} />
        </Field>
      ) : null}
    </>
  );
}

/** The example deadlines inside the proposal Sheet, in the compact date-time form so a row fits one line. */
// @spec UI-DS-PAGE-022
function PreviewTable({ rows, timeZone }) {
  return (
    <table className="w-full text-left text-sm">
      <caption className="pb-2 text-left font-semibold text-text">Example deadlines</caption>
      <thead>
        <tr className="border-b border-border text-muted">
          <th scope="col" className="py-2 pr-3 font-medium">Stage</th>
          <th scope="col" className="py-2 pr-3 font-medium">Current deadline</th>
          <th scope="col" className="py-2 font-medium">Proposed deadline</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row, index) => (
          <tr key={`${row.stageType}:${row.severity ?? ''}:${index}`} className="border-b border-border">
            <td className="py-2 pr-3">
              {label(STAGE_LABELS, row.stageType)}
              {row.severity ? `, ${label(CLASSIFICATION_LABELS, row.severity)}` : ''}
            </td>
            <td className="py-2 pr-3 whitespace-nowrap">
              <DateTime iso={row.currentDeadlineIso} timeZone={timeZone} variant="compact" />
            </td>
            <td className="py-2 whitespace-nowrap">
              <DateTime iso={row.proposedDeadlineIso} timeZone={timeZone} variant="compact" />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * The frame of both proposal Sheets: the subject's fields (children), the
 * reason and activation, "Preview example deadlines" on demand, and one
 * create with the whole value and the live revision, its result read through
 * governanceSendResult. Registered with the dirty registry as
 * `governance:{subject}:{programCode}` while open.
 * @spec SLA-SCREEN-010, SLA-SCREEN-011, SLA-SCREEN-012, SLA-SCREEN-013, SLA-SCREEN-014, SLA-SCREEN-015, SLA-SCREEN-016, SLA-SCREEN-017, SLA-SCREEN-047, SLA-GOV-053, UI-NAV-DIRTY-003
 */
export function ProposalSheet({ subject, programCode, record, timeZone, role, proposedValue, valueChanged, errors, setErrors, onClose, onDone, children }) {
  const { boot } = useShellBoot();
  const toast = useOptionalToast();
  const confirm = useUnsavedChangesGuard();
  const direct = role === 'administrator';
  const subjectLabel = label(GOVERNANCE_SUBJECT_LABELS, subject);
  const [reason, setReason] = useState('');
  const [choice, setChoice] = useState('default');
  const [when, setWhen] = useState('');
  const [baseRevision, setBaseRevision] = useState(record.revision);
  const [notice, setNotice] = useState(null);
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const id = `governance:${subject}:${programCode}`;
  const readPath = SUBJECT_PATHS[subject];
  const activationLocal = choice === 'at_time' ? when : null;

  useUnsavedChanges({
    id,
    label: `${programCode} ${subjectLabel.toLowerCase()} proposal`,
    isDirty: valueChanged || reason.trim() !== '' || choice !== 'default' || when !== '',
    text: () => reason,
    recordKey: `${readPath}/${record.id}`,
  });

  async function reloadRevision() {
    try {
      const body = await boot.get(`${readPath}?programCode=${encodeURIComponent(programCode)}`);
      const live = body?.data?.[0];
      if (live) setBaseRevision(live.revision);
    } catch {
      // The next create answers BASE_REVISION_CHANGED again and reloads then.
    }
  }

  function showResult(result) {
    if (result.kind === 'fields') {
      setErrors(result.fields);
      setNotice({ variant: 'danger', text: result.message ?? 'Check the highlighted fields.' });
    } else if (result.kind === 'open_item') {
      setNotice({ variant: 'warning', text: result.message ?? 'Another item is open for this subject.', openItem: result.openItem });
    } else {
      setNotice({ variant: 'danger', text: result.message ?? 'The change was not sent. Try again.', requestId: result.requestId });
    }
  }

  async function send() {
    if (busy) return;
    const checked = validateProposal(subject, proposedValue);
    const fields = { ...checked.fields, ...checkReasonAndActivation(reason, choice, when) };
    setErrors(fields);
    if (Object.keys(fields).length > 0) {
      setNotice(null);
      return;
    }
    setBusy(true);
    const outcome = await sendOutcome(boot, REQUEST_PATH, {
      programCode,
      subject,
      baseRevision,
      proposedValue,
      requestReason: reason.trim(),
      activationLocal,
    });
    setBusy(false);
    const result = governanceSendResult(outcome);
    if (result.kind === 'success') {
      const effect = sendEffect(result.record);
      if (effect) toast?.({ variant: 'success', title: `${governanceRecordTitle(result.record)}: ${effect}` });
      onDone?.(result.record);
      return;
    }
    if (result.kind === 'base_revision_changed') {
      await reloadRevision();
      setNotice({
        variant: 'warning',
        text: `The ${subjectLabel.toLowerCase()} changed after you opened this form. Your values are kept; check them against the live values and send again.`,
      });
      return;
    }
    showResult(result);
  }

  async function runPreview() {
    setBusy(true);
    const outcome = await sendOutcome(boot, PREVIEW_PATH, { programCode, subject, proposedValue, activationLocal }, { idempotent: false });
    setBusy(false);
    if (outcome.error) {
      setPreview(null);
      showResult(governanceSendResult(outcome));
      return;
    }
    setNotice(null);
    setPreview(outcome.data?.exampleDeadlines ?? []);
  }

  const title = `${direct ? 'Edit' : 'Request change to'} ${subjectLabel.toLowerCase()}`;
  return (
    <Sheet
      open
      title={title}
      description={`Program ${programCode}`}
      onBeforeClose={() => confirm([id])}
      onOpenChange={(open) => (open ? undefined : onClose?.())}
      footer={
        <>
          <Button variant="secondary" onClick={runPreview} loading={busy}>
            Preview example deadlines
          </Button>
          <Button onClick={send} loading={busy}>
            {label(GOVERNANCE_ACTION_LABELS, direct ? 'create' : 'submit')}
          </Button>
        </>
      }
    >
      {notice ? (
        <Banner variant={notice.variant}>
          {notice.text}
          {notice.openItem ? (
            <>
              {' '}
              <a href={notice.openItem.href} className="text-brand underline underline-offset-2">
                Open <span className="font-mono">{notice.openItem.id}</span>
              </a>
            </>
          ) : null}
        </Banner>
      ) : null}
      {children}
      <ReasonAndActivation
        direct={direct}
        reason={reason}
        setReason={setReason}
        choice={choice}
        setChoice={setChoice}
        when={when}
        setWhen={setWhen}
        timeZone={timeZone}
        errors={errors}
      />
      {preview ? (
        preview.length > 0 ? <PreviewTable rows={preview} timeZone={timeZone} /> : <p className="text-sm text-muted">No example deadlines for this change.</p>
      ) : null}
    </Sheet>
  );
}

// ---------------------------------------------------------------------------
// The calendar fields

let holidayKey = 0;
const keyed = (holiday) => ({ key: `h${(holidayKey += 1)}`, holidayDate: holiday.holidayDate, label: holiday.label });

// Rows without a date last; Array.prototype.sort is stable, so ties keep their row order.
const holidayOrder = (a, b) => (!a.holidayDate ? 1 : 0) - (!b.holidayDate ? 1 : 0) || (a.holidayDate < b.holidayDate ? -1 : a.holidayDate > b.holidayDate ? 1 : 0);

/** The row indices of `holidays` in the order they are sent: by date, rows without a date last, ties in row order. */
const sendOrder = (holidays) => holidays.map((_, index) => index).sort((a, b) => holidayOrder(holidays[a], holidays[b]));

function formOf(calendar) {
  return {
    timezone: calendar.timezone,
    businessStartLocal: calendar.businessStartLocal,
    businessEndLocal: calendar.businessEndLocal,
    workingDays: [...(calendar.workingDays ?? [])],
    holidays: [...(calendar.holidays ?? [])].sort(holidayOrder).map(keyed),
    holidaysCoveredThroughDate: calendar.holidaysCoveredThroughDate,
  };
}

function valueOf(form) {
  return {
    timezone: form.timezone,
    businessStartLocal: form.businessStartLocal,
    businessEndLocal: form.businessEndLocal,
    workingDays: WORKING_DAY_KEYS.filter((day) => form.workingDays.includes(day)),
    holidays: sendOrder(form.holidays).map((index) => ({ holidayDate: form.holidays[index].holidayDate, label: form.holidays[index].label })),
    holidaysCoveredThroughDate: form.holidaysCoveredThroughDate,
  };
}

// `sentIndex` is the row's position in the sent list, where a field error at `holidays.<n>` points.
function HolidayRow({ holiday, index, sentIndex, timeZone, error, onChange, onRemove }) {
  const chosen = useRef(false);
  return (
    <li className="flex items-end gap-2">
      <Field label="Holiday date" error={error(`holidays.${sentIndex}.holidayDate`)} className="w-40 shrink-0">
        <DateInput timeZone={timeZone} max={null} value={holiday.holidayDate} onChange={(event) => onChange({ holidayDate: event.target.value })} />
      </Field>
      <Field label="Holiday name" error={error(`holidays.${sentIndex}.label`)} className="min-w-0 flex-1">
        <Input value={holiday.label} onChange={(event) => onChange({ label: event.target.value })} />
      </Field>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <IconButton aria-label={`More actions for holiday ${holiday.holidayDate || index + 1}`} size={36}>
            <Ellipsis aria-hidden="true" focusable="false" className="size-4" />
          </IconButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          onCloseAutoFocus={(event) => {
            if (chosen.current) event.preventDefault();
            chosen.current = false;
          }}
        >
          <DropdownMenuItem
            variant="danger"
            onSelect={() => {
              chosen.current = true;
              onRemove();
            }}
          >
            Remove
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}

/**
 * The calendar proposal Sheet: the timezone Select, the business window in two
 * TimeInputs, the working days as checkboxes, the holiday list (Add holiday,
 * Remove in each row's overflow menu, the federal holiday pre-fill) and the
 * coverage date with no upper bound.
 * @spec SLA-SCREEN-009, SLA-SCREEN-037, SLA-UI-015, SLA-GOV-053, UI-DS-PAGE-006, UI-DS-FMT-035
 */
export function CalendarEditor({ program, calendar, role, onClose, onDone }) {
  const nowIso = useServerNow();
  const [initial] = useState(() => formOf(calendar));
  const [form, setForm] = useState(initial);
  const [errors, setErrors] = useState({});
  const proposedValue = valueOf(form);
  const changed = JSON.stringify(proposedValue) !== JSON.stringify(valueOf(initial));
  const error = (path) => errors[`proposedValue.${path}`];
  const patch = (next) => setForm((f) => ({ ...f, ...next }));
  const setHoliday = (index, next) => setForm((f) => ({ ...f, holidays: f.holidays.map((h, i) => (i === index ? { ...h, ...next } : h)) }));
  const year = prefillYear(form, nowIso, calendar.timezone);

  function addFederalHolidays() {
    const filled = federalHolidayPrefill(valueOf(form), year);
    const labelsByDate = new Map(form.holidays.map((h) => [h.holidayDate, h]));
    patch({
      holidays: filled.holidays.map((h) => labelsByDate.get(h.holidayDate) ?? keyed(h)),
      holidaysCoveredThroughDate: filled.holidaysCoveredThroughDate,
    });
  }

  const sentIndex = new Map(sendOrder(form.holidays).map((formIndex, position) => [formIndex, position]));
  const daysErrorId = `working-days-error-${calendar.id}`;
  return (
    <ProposalSheet
      subject="calendar"
      programCode={program}
      record={calendar}
      timeZone={calendar.timezone}
      role={role}
      proposedValue={proposedValue}
      valueChanged={changed}
      errors={errors}
      setErrors={setErrors}
      onClose={onClose}
      onDone={onDone}
    >
      <Field label={governanceFieldLabel('timezone')} error={error('timezone')}>
        <Select value={form.timezone} onValueChange={(timezone) => patch({ timezone })} options={SLA_TIMEZONES.map((zone) => ({ value: zone, label: formatZoneName(zone) }))} />
      </Field>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label={governanceFieldLabel('businessStartLocal')} error={error('businessStartLocal')}>
          <TimeInput timeZone={form.timezone} value={form.businessStartLocal} onChange={(event) => patch({ businessStartLocal: event.target.value })} />
        </Field>
        <Field label={governanceFieldLabel('businessEndLocal')} error={error('businessEndLocal')}>
          <TimeInput timeZone={form.timezone} value={form.businessEndLocal} onChange={(event) => patch({ businessEndLocal: event.target.value })} />
        </Field>
      </div>
      <fieldset className="flex flex-col gap-2" aria-describedby={error('workingDays') ? daysErrorId : undefined}>
        <legend className="pb-2 text-sm font-medium text-muted">{governanceFieldLabel('workingDays')}</legend>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {WORKING_DAY_KEYS.map((day) => (
            <Field key={day} label={label(WEEKDAY_LABELS, day)}>
              <Checkbox
                checked={form.workingDays.includes(day)}
                onCheckedChange={(checked) =>
                  setForm((f) => ({ ...f, workingDays: checked ? [...f.workingDays, day] : f.workingDays.filter((d) => d !== day) }))
                }
              />
            </Field>
          ))}
        </div>
        {error('workingDays') ? <FieldError id={daysErrorId}>{error('workingDays')}</FieldError> : null}
      </fieldset>
      <section aria-label={governanceFieldLabel('holidays')} className="flex flex-col gap-3">
        <h3 className="text-sm font-medium text-muted">{governanceFieldLabel('holidays')}</h3>
        {error('holidays') ? <FieldError>{error('holidays')}</FieldError> : null}
        <ul className="flex flex-col gap-3">
          {form.holidays.map((holiday, index) => (
            <HolidayRow
              key={holiday.key}
              holiday={holiday}
              index={index}
              sentIndex={sentIndex.get(index)}
              timeZone={form.timezone}
              error={error}
              onChange={(next) => setHoliday(index, next)}
              onRemove={() => setForm((f) => ({ ...f, holidays: f.holidays.filter((_, i) => i !== index) }))}
            />
          ))}
        </ul>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" size={32} onClick={() => patch({ holidays: [...form.holidays, keyed({ holidayDate: '', label: '' })] })}>
            Add holiday
          </Button>
          <Button variant="secondary" size={32} onClick={addFederalHolidays}>
            {`Add US federal holidays for ${year}`}
          </Button>
        </div>
      </section>
      <Field label={governanceFieldLabel('holidaysCoveredThroughDate')} error={error('holidaysCoveredThroughDate')}>
        <DateInput timeZone={form.timezone} max={null} value={form.holidaysCoveredThroughDate ?? ''} onChange={(event) => patch({ holidaysCoveredThroughDate: event.target.value })} />
      </Field>
    </ProposalSheet>
  );
}
