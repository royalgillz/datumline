// The evaluation page's timeline region (evaluation-page design, Timeline):
// the record's `timeline` exactly as EVAL builds it, grouped by day in the
// evaluation's timezone, newest first with an "Oldest first" toggle, filter
// chips, and each entry's icon, kind label, actor, time, reason, stage,
// version with its "Compare with {n-1}" link where the page hosts the version
// comparison (`compareLinks`), and status after.
import { useState } from 'react';
import {
  ArchiveRestore,
  CircleCheck,
  Clock,
  Copy,
  FilePlus,
  FileText,
  Lock,
  MessageSquare,
  Pencil,
  RotateCcw,
  Send,
  Trash2,
  Undo2,
  UserCog,
  Users,
} from 'lucide-react';

import { Link } from '../shell/router.jsx';
import { routeFor } from '../shell/routes.js';
import { DateTime } from '../ui/DateTime.jsx';
import { formatDateTime, formatUserName } from '../ui/format.js';
import { ROLE_LABELS, STAGE_LABELS, TIMELINE_KIND_LABELS, label, poolLabel } from '../ui/labels.js';
import { Field } from '../ui/Field.jsx';
import { SegmentedControl } from '../ui/RadioGroup.jsx';
import { StatusPill } from '../ui/StatusPill.jsx';
import { Switch } from '../ui/Switch.jsx';
import { evaluationTimeZone, OutcomeBadge, RecordSection, useBootstrap } from './RecordColumn.jsx';

const NONE = Object.freeze([]);

const ICONS = Object.freeze({
  created: FilePlus,
  audit_event: FileText,
  submitted: Send,
  resubmitted: Send,
  corrected: Pencil,
  encounter_corrected: Pencil,
  care_navigator_corrected: Pencil,
  reopened: RotateCcw,
  duplicate_acknowledged: Copy,
  closed_not_escalated: Lock,
  returned_for_rework: Undo2,
  assigned_to_operations: Users,
  coaching_draft_saved: MessageSquare,
  coaching_submitted: MessageSquare,
  coaching_returned: Undo2,
  coaching_withdrawn: MessageSquare,
  coaching_accepted: CircleCheck,
  deleted: Trash2,
  restored: ArchiveRestore,
  sla_reassigned: UserCog,
});

const FILTERS = Object.freeze([
  { key: 'all', name: 'All', kinds: null },
  { key: 'decisions', name: 'Decisions', kinds: new Set(['closed_not_escalated', 'returned_for_rework', 'assigned_to_operations', 'coaching_returned', 'coaching_accepted']) },
  { key: 'sla', name: 'SLA', kinds: new Set(['sla_started', 'sla_opened', 'sla_closed', 'sla_breached', 'sla_reassigned']) },
  // The short label keeps the four chips on one line in the 360 px column; the accessible name keeps the whole meaning.
  { key: 'corrections', name: 'Corrections', ariaLabel: 'Corrections and reopenings', kinds: new Set(['corrected', 'encounter_corrected', 'care_navigator_corrected', 'reopened']) },
]);

// @spec IAM-DIR-005, IAM-DIR-006, UI-PAGE-TIME-015, UI-PAGE-TIME-016, SLA-UI-007, UI-PAGE-RECORD-041
function Entry({ entry, evaluation, timeZone, users, compareLinks }) {
  const Icon = ICONS[entry.kind] ?? (entry.kind?.startsWith('sla_') ? Clock : FileText);
  const reopened = entry.kind === 'reopened';
  const destination = entry.destination ?? (reopened ? evaluation.administrativeReopenings?.find((r) => r.reopenedAtIso === entry.atIso)?.destination : null);
  return (
    <li className="flex gap-3 rounded-md px-2 py-2">
      <Icon aria-hidden="true" focusable="false" className="mt-1 size-4 shrink-0 text-muted" />
      <div className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
        {reopened ? <hr className="border-t-2 border-status-info-fg" /> : null}
        <p className="flex flex-wrap items-baseline gap-x-2">
          <span className="font-medium">{label(TIMELINE_KIND_LABELS, entry.kind)}</span>
          {/* A job or the seed has no role: "System" once, not "System (System)". */}
          <span className="text-muted">{entry.actorRole ? `${formatUserName(users, entry.actorUserId, entry.actorNameSnapshot)} (${label(ROLE_LABELS, entry.actorRole)})` : 'System'}</span>
          <DateTime iso={entry.atIso} timeZone={timeZone} variant="time" className="text-muted" />
        </p>
        {destination ? <p>{`To ${label(STAGE_LABELS, destination)}`}</p> : null}
        {entry.stageType ? (
          <p className="flex flex-wrap items-center gap-2">
            <span>{label(STAGE_LABELS, entry.stageType)}</span>
            {entry.outcome ? <OutcomeBadge outcome={entry.outcome} /> : null}
            {entry.breachCategoryLabelSnapshot ? (
              <span className="text-muted">
                {'Breach category: '}
                <span>{entry.breachCategoryLabelSnapshot}</span>
              </span>
            ) : null}
          </p>
        ) : null}
        {/* The owner a reassignment moved the stage to (UI-PAGE-TIME-016). */}
        {entry.newOwner ? (
          <p>{`To ${entry.newOwner.ownerKind === 'role_pool' ? poolLabel(entry.newOwner.ownerRole) : formatUserName(users, entry.newOwner.ownerUserId, entry.newOwner.ownerNameSnapshot)}`}</p>
        ) : null}
        {entry.reason ? <blockquote className="border-l-2 border-border pl-3 whitespace-pre-line break-words">{entry.reason}</blockquote> : null}
        <p className="flex flex-wrap items-center gap-2">
          {entry.versionNumber !== null && entry.versionNumber !== undefined ? <span className="text-muted">{`Version ${entry.versionNumber}`}</span> : null}{' '}
          {compareLinks && entry.versionNumber >= 2 ? (
            <Link
              to={routeFor({ type: 'evaluation', id: evaluation.id, extra: { compare: `${entry.versionNumber - 1}..${entry.versionNumber}` } })}
              className="text-brand underline underline-offset-2 hover:no-underline"
            >
              {`Compare with ${entry.versionNumber - 1}`}
            </Link>
          ) : null}{' '}
          {entry.statusAfter ? <StatusPill status={entry.statusAfter} short /> : null}
        </p>
      </div>
    </li>
  );
}

/**
 * The timeline entries the page shows, in EVAL's order (oldest first, EVAL's kind order within an instant), without
 * an `sla_started` entry that the first attempt's `sla_opened` entry repeats at the same instant.
 * @spec UI-PAGE-TIME-018
 */
export function shownTimeline(evaluation) {
  const entries = evaluation.timeline ?? NONE;
  const firstOpened = entries.find((entry) => entry.kind === 'sla_opened');
  return entries.filter((entry) => !(entry.kind === 'sla_started' && firstOpened && firstOpened.atIso === entry.atIso));
}

/**
 * `entries` with the order of their instants reversed and EVAL's order kept among entries sharing an instant.
 * @spec UI-PAGE-TIME-017
 */
export function reverseInstants(entries) {
  const runs = [];
  for (const entry of entries) {
    if (runs.at(-1)?.[0].atIso === entry.atIso) runs.at(-1).push(entry);
    else runs.push([entry]);
  }
  return runs.reverse().flat();
}

/**
 * @spec UI-PAGE-TIME-001, UI-PAGE-TIME-002, UI-PAGE-TIME-003, UI-PAGE-TIME-004, UI-PAGE-TIME-005, UI-PAGE-TIME-006, UI-PAGE-TIME-007
 * @spec UI-PAGE-TIME-008, UI-PAGE-TIME-009, UI-PAGE-TIME-010, UI-PAGE-TIME-011, UI-PAGE-TIME-012, UI-PAGE-TIME-013, UI-PAGE-TIME-014
 */
// `id` names the section: the read layout's `timeline` region, or another ID inside score mode's History disclosure, which owns `timeline` there (G80).
// `compareLinks` is set where the page hosts the version comparison (read layout), never in score mode.
export function Timeline({ evaluation, id = 'timeline', compareLinks = false }) {
  const bootstrap = useBootstrap();
  const timeZone = evaluationTimeZone(evaluation, bootstrap);
  const [oldestFirst, setOldestFirst] = useState(false);
  const [filter, setFilter] = useState('all');
  const kinds = FILTERS.find((f) => f.key === filter)?.kinds ?? null;
  const given = shownTimeline(evaluation).filter((entry) => !kinds || kinds.has(entry.kind));
  const ordered = oldestFirst ? given : reverseInstants(given);

  const days = [];
  for (const entry of ordered) {
    const day = formatDateTime(entry.atIso, { timeZone, variant: 'date' });
    if (days.at(-1)?.day !== day) days.push({ day, entries: [] });
    days.at(-1).entries.push(entry);
  }

  return (
    <RecordSection id={id} title="Timeline">
      <div className="flex flex-wrap items-center gap-2">
        <SegmentedControl
          label="Show"
          labelHidden
          value={filter}
          onValueChange={setFilter}
          options={FILTERS.map((f) => ({ value: f.key, label: f.name, ariaLabel: f.ariaLabel }))}
          groupClassName="max-w-full"
        />
        <Field label="Oldest first" className="ml-auto">
          <Switch checked={oldestFirst} onCheckedChange={(next) => setOldestFirst(next)} />
        </Field>
      </div>
      {days.length === 0 ? (
        <p className="text-sm text-muted">{(evaluation.timeline ?? NONE).length === 0 ? 'No timeline entries yet' : 'No entries match this filter'}</p>
      ) : (
        days.map(({ day, entries }) => (
          <div key={day} className="flex flex-col gap-1">
            <h3 className="text-overline text-muted uppercase">{day}</h3>
            <ol className="flex flex-col gap-1">
              {entries.map((entry) => (
                <Entry key={entry.key} entry={entry} evaluation={evaluation} timeZone={timeZone} users={bootstrap?.users} compareLinks={compareLinks} />
              ))}
            </ol>
          </div>
        ))
      )}
    </RecordSection>
  );
}
