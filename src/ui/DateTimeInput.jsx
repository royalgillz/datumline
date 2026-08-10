// DateTimeInput and DateInput: native datetime-local and date inputs inside a
// Field. DateTimeInput holds a wall-clock "YYYY-MM-DDTHH:mm" value, names the
// zone it is interpreted in with a visible suffix, and bounds the value from
// the minimum encounter date to the current time in that zone. DateInput holds
// a calendar date with max today in the record's zone.
//
// The wall clock "now" in a zone is read from formatDateTime (format.js is the
// only module that touches Intl date formatting), whose fixed en-US output is
// parsed back into its parts.
import { useId, useState } from 'react';
import { cn } from './cn.js';
import { useFieldControl } from './Field.jsx';
import { CONTROL_CLASSES } from './Input.jsx';
import { formatDateTime, formatEncounter, formatLocalDate } from './format.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DATETIME_TEXT = /^([A-Z][a-z]{2}) (\d{1,2}), (\d{4}), (\d{1,2}):(\d{2}) (AM|PM) (.+)$/;

function toIso(now) {
  const ms = now === undefined || now === null ? Date.now() : typeof now === 'number' ? now : Date.parse(now);
  return new Date(Number.isNaN(ms) ? Date.now() : ms).toISOString();
}

const pad = (n) => String(n).padStart(2, '0');

/**
 * The wall clock at `now` (ISO string or epoch milliseconds, the current time
 * when omitted) in `timeZone`: { date: "YYYY-MM-DD", time: "HH:mm", zone: "EDT" },
 * or null when it cannot be read.
 */
export function wallClockInZone(now, timeZone) {
  const text = String(formatDateTime(toIso(now), { timeZone, variant: 'datetime' }))
    .replace(/[\s  ]+/g, ' ')
    .trim();
  const m = DATETIME_TEXT.exec(text);
  if (!m) return null;
  const month = MONTHS.indexOf(m[1]) + 1;
  if (month === 0) return null;
  let hour = Number(m[4]) % 12;
  if (m[6] === 'PM') hour += 12;
  return {
    date: `${m[3]}-${pad(month)}-${pad(m[2])}`,
    time: `${pad(hour)}:${m[5]}`,
    zone: m[7],
  };
}

const WALL_CLOCK_VALUE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const ZONE_AFTER_TIME = /\d{1,2}:\d{2}\s[AP]M\s(.+)$/;

/**
 * The zone name in force at the wall-clock `value` ("YYYY-MM-DDTHH:mm") in
 * `timeZone` ("EST" for a January value in America/New_York, whatever the
 * date today), or null when the value is empty or not a wall-clock time.
 */
export function zoneAtWallClock(value, timeZone) {
  if (typeof value !== 'string' || !WALL_CLOCK_VALUE.test(value)) return null;
  const text = String(formatEncounter({ encounterLocal: value, timezone: timeZone }))
    .replace(/[\s  ]+/g, ' ')
    .trim();
  const m = ZONE_AFTER_TIME.exec(text);
  return m ? m[1] : null;
}

// The suffix names the zone at the value being edited, so a value on the
// other side of a daylight-saving change is labelled with its own offset;
// with no value yet it names the zone in force now. An explicit `min` or `max`
// prop, spread after the defaults, replaces that one bound.
// @spec UI-DS-FORM-005, UI-DS-FORM-014, UI-DS-FORM-015, UI-DS-FORM-016, UI-DS-FORM-050
export function DateTimeInput({ timeZone, minDate, now, className, onChange, ref, ...props }) {
  const suffixId = useId();
  const fieldProps = useFieldControl('DateTimeInput', props, [suffixId]);
  const [typed, setTyped] = useState(props.defaultValue ?? '');
  const current = props.value !== undefined ? props.value : typed;
  const clock = wallClockInZone(now, timeZone);
  const min = typeof minDate === 'string' && minDate ? `${minDate.slice(0, 10)}T00:00` : undefined;
  const max = clock ? `${clock.date}T${clock.time}` : undefined;
  const zone = zoneAtWallClock(current, timeZone) ?? (clock ? clock.zone : timeZone);
  const handleChange = (event) => {
    setTyped(event.target.value);
    if (onChange) onChange(event);
  };
  return (
    <div data-slot="datetime-input" className="flex items-center gap-2">
      <input
        ref={ref}
        data-slot="datetime-input-control"
        type="datetime-local"
        min={min}
        max={max}
        {...props}
        {...fieldProps}
        onChange={handleChange}
        className={cn(CONTROL_CLASSES, 'h-9 tabular-nums', className)}
      />
      <span id={suffixId} title={timeZone} className="shrink-0 text-sm whitespace-nowrap text-muted">
        <span className="sr-only">Time zone</span> {zone}
      </span>
    </div>
  );
}

// An explicit `max` (spread after the default) replaces today; `max={null}` leaves the date unbounded above.
// Under the native control, which follows the browser's locale, the value is
// echoed in the app's date form ("Thu, Nov 25, 2027"), joined to the field's
// description.
// @spec UI-DS-FORM-005, UI-DS-FORM-017, UI-DS-FORM-051, UI-DS-FORM-052
export function DateInput({ timeZone, now, className, onChange, ref, ...props }) {
  const echoId = useId();
  const [typed, setTyped] = useState(props.defaultValue ?? '');
  const current = props.value !== undefined ? props.value : typed;
  const echo = formatLocalDate(current, { weekday: true });
  const fieldProps = useFieldControl('DateInput', props, [echo ? echoId : undefined]);
  const clock = wallClockInZone(now, timeZone);
  const handleChange = (event) => {
    setTyped(event.target.value);
    if (onChange) onChange(event);
  };
  return (
    <>
      <input
        ref={ref}
        data-slot="date-input"
        type="date"
        max={clock ? clock.date : undefined}
        {...props}
        {...fieldProps}
        onChange={handleChange}
        className={cn(CONTROL_CLASSES, 'h-9 tabular-nums', className)}
      />
      {echo ? (
        <span id={echoId} data-slot="date-input-echo" className="text-sm text-muted">
          {echo}
        </span>
      ) : null}
    </>
  );
}
