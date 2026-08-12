// The scoring form instance (scoring-form design: Lifecycle in the Form, Write
// Queue, Layout, Overall Comment, Keyboard Model, Validation and Errors,
// Active-Time Counter, Module Map). UI-PAGE's EvaluationPage hosts it in
// `score` mode for a draft and on #/evaluations/new; it places the Call
// details, the flags, the drift notice, the rubric rows, the overall comment
// and the History disclosure in the left column and the score panel in the
// right one.
//
//   ScoringForm({ boot, record, query, now, onSubmitted, reviewChangesSignal, onRecordGone })
//     record  the evaluation read (full projection), null on #/evaluations/new
//     query   the route query (`step`, `focus`)
//     now     the page's server-adjusted now (ISO)
//     onSubmitted(record)  called once after a 2xx submit or create with submit
//     reviewChangesSignal  a number; each new value refetches the record and opens the merge
//
// It holds the content, the write queue (writeQueue.js) and the active-time
// counter (activeTime.js) for one instance, sends every queue request as a
// DATA intent with its retry and discard handlers (G60), registers with the
// unsaved-changes guard, and owns the keyboard model inside its shortcut
// region. Review and submit validates, saves first, previews and enters
// `?step=review`, where ReviewStep shows in place of the form; Submit goes
// through the queue's `submit` event. A `409 STALE_VERSION` (or Review
// changes) opens ConflictMerge over merge.js.

import { useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

import { checkRequest } from '../data/intents.js';
import { formConfigFromSnapshot } from '../domain/configSnapshot.js';
import { NA_RATING } from '../domain/scoring.js';
import { validateEvaluationForSubmit } from '../domain/workflow.js';
import { handleActionResult, reviewLatest } from '../evaluation/actionResults.js';
import { actionNames, latestReturn, openingDecision, ReasonCodes, recordDate, rubricCodeOf, SlaSection, snapshotOf, userName } from '../evaluation/RecordColumn.jsx';
import { Timeline } from '../evaluation/Timeline.jsx';
import { useOptionalToast, useShellBoot } from '../shell/NotificationBell.jsx';
import { SHORTCUTS_KEY } from '../shell/preferences.js';
import { useRouter } from '../shell/router.jsx';
import { routeFor } from '../shell/routes.js';
import { SHORTCUT_REGION_ATTR } from '../shell/shortcuts.js';
import { useUnsavedChanges } from '../shell/unsavedChanges.jsx';
import { Banner } from '../ui/Banner.jsx';
import { Button } from '../ui/Button.jsx';
import { Dialog } from '../ui/Dialog.jsx';
import { label as mapLabel } from '../ui/labels.js';
import { EmptyState, RequestId } from '../ui/EmptyState.jsx';
import { Field } from '../ui/Field.jsx';
import { DateTime } from '../ui/DateTime.jsx';
import { displayTimeZone, formatDateTime, programLabel } from '../ui/format.js';
import { Kbd } from '../ui/Kbd.jsx';
import { PreservedText } from '../ui/PreservedText.jsx';
import { Skeleton } from '../ui/Skeleton.jsx';
import { readStored } from '../ui/storage.js';
import { Textarea } from '../ui/Textarea.jsx';
import { createActiveTime, step } from './activeTime.js';
import { CallDetails, encounterValidity } from './CallDetails.jsx';
import { ConflictMerge, UPDATED_MARK } from './ConflictMerge.jsx';
import { DRIFT_HINT, DriftNotice, useDraftConfig } from './DriftNotice.jsx';
import { fieldIdForPath } from './fieldPaths.js';
import { FlagsSection } from './FlagsSection.jsx';
import { applyChoices, threeWayMerge } from './merge.js';
import { ReviewStep } from './ReviewStep.jsx';
import { RubricRow } from './RubricRow.jsx';
import { focusField, previewScore, ScorePanel } from './ScorePanel.jsx';
import { snippetsByIdFrom } from './snippetInsert.js';
import { completesStage, createWriteQueue, transition } from './writeQueue.js';

const PREVIEW_PATH = '/api/evaluations/queries/submitPreview';
const STAGE_TYPES = Object.freeze(['qas_submission', 'qas_rework']);
const PROGRAM_REQUIRED = 'Choose a program. A program is required to save the draft.';
// Review and submit waits for the first draft configuration (Configuration Drift, "Loading and failure").
const NO_ACTIVE_PROGRAM = 'You have no active program, so no new evaluation can start.';
const CONFIG_PENDING_HINT = 'Review and submit waits for the scoring configuration.';
const CONFIG_FAILED_HINT = 'The scoring configuration did not load. Retry it above to continue.';
const CONFIG_PLACE_ID = 'scoring-config';
// EVAL's text limit, as the rubric and flag text fields carry it (UI-SCORE-VALID-001).
const TEXT_LIMIT = 4000;
const OVERALL_HINT = 'Required (at least 10 characters) when the effective severity is High or Critical. Visible to Operations if escalated.';
const EMPTY = Object.freeze({});
const NONE = Object.freeze([]);
const NO_INPUTS = Object.freeze({ reason: '', breach: Object.freeze({ breachCategoryId: null, explanation: '', otherReason: '' }) });
// UI-PAGE results table: the 409 IDEMPOTENCY_CONFLICT copy.
const IDEMPOTENCY_TEXT = 'This change was already sent with different details.';
const HEADER_LABELS = Object.freeze({
  careNavigatorId: 'Care Navigator',
  mrn: 'MRN',
  encounterTypeId: 'Encounter type',
  encounterLocal: 'Encounter date and time',
  sourceReference: 'Source reference',
  overallComment: 'Overall comment',
});
const ROW_FIELD_LABELS = Object.freeze({ rating: 'rating', comment: 'comment', evidenceTimestamp: 'evidence timestamp', naJustification: 'N/A justification' });

/** A merge path's field label: "MRN", "L2 comment", "RF-04". */
function mergeLabel(path) {
  if (Object.hasOwn(HEADER_LABELS, path)) return mapLabel(HEADER_LABELS, path);
  const [, code, field] = path.split('.');
  if (!field) return code;
  return `${code} ${Object.hasOwn(ROW_FIELD_LABELS, field) ? mapLabel(ROW_FIELD_LABELS, field) : field}`;
}

const readPathOf = (id) => `/api/evaluations/${encodeURIComponent(id)}`;
/** Only the content and program paths of a submit's 422 belong on the form; the rest stay in the step. */
const formFields = (fields) => Object.fromEntries(Object.entries(fields ?? EMPTY).filter(([path]) => path === 'programCode' || path.startsWith('content.')));

const isMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform ?? '');
const blankToNull = (value) => (value === '' ? null : value);

/** A form not yet created: everything empty, read in the program calendar's zone. */
function emptyContent(timezone) {
  return { careNavigatorId: null, careNavigatorNameSnapshot: null, mrn: null, encounterTypeId: null, encounterTypeNameSnapshot: null, encounterLocal: null, timezone, encounterAtIso: null, sourceReference: null, results: {}, flags: {}, overallComment: null };
}

/** EVAL's content patch from `base` to `content`, computed by the write queue's own rule. */
function patchOf(content, base) {
  return transition(createWriteQueue({ id: 'patch', version: 0, content: base }), { type: 'save', form: { content } }).command?.body.content ?? EMPTY;
}

/** The whole content over EVAL's allowed paths, as a create (and a new form's preview) carries it. */
function wholeContentOf(content) {
  return transition(createWriteQueue({ content: EMPTY }), { type: 'save', form: { programCode: 'whole', content } }).command.body.content;
}

/** The value at an error path (`programCode`, `content.mrn`, `content.results.L2.comment`). */
function valueAt(path, content, programCode) {
  if (path === 'programCode') return programCode;
  let node = { content };
  for (const part of String(path).split('.')) node = node?.[part];
  return node ?? null;
}

const isTextTarget = (el) =>
  el?.tagName === 'TEXTAREA' || el?.tagName === 'SELECT' || el?.isContentEditable || (el?.tagName === 'INPUT' && !['radio', 'checkbox', 'button', 'submit', 'reset'].includes(el.type));

/**
 * The typed text of the content, one labelled line per typed field, for every copy of it (UI-SCORE-QUEUE-038).
 * @spec UI-SCORE-QUEUE-038
 */
function typedText(content) {
  const parts = [content.mrn && `MRN: ${content.mrn}`, content.sourceReference && `Source reference: ${content.sourceReference}`, content.overallComment && `Overall comment: ${content.overallComment}`];
  for (const [code, r] of Object.entries(content.results ?? {})) parts.push(r?.comment && `${code} comment: ${r.comment}`, r?.naJustification && `${code} N/A justification: ${r.naJustification}`);
  for (const [code, f] of Object.entries(content.flags ?? {})) parts.push(f?.comment && `${code} comment: ${f.comment}`);
  return parts.filter(Boolean).join('\n');
}

/** The review step's typed text, one labelled line per input (the preserved-text copy of a refused Submit). */
function stepText({ reason, breach }) {
  const parts = [reason && `Reason for submitting anyway: ${reason}`, breach?.explanation && `Explanation: ${breach.explanation}`, breach?.otherReason && `Other reason: ${breach.otherReason}`];
  return parts.filter((part) => part && part.trim()).join('\n');
}

const SHORTCUTS = [
  [['Tab'], ['Shift+Tab'], 'Move through the form in order'],
  [['←', '→', '↑', '↓'], null, 'Arrow keys: change the rating inside a rubric'],
  [['5', '4', '3', '2', '1'], null, 'Rate the focused rubric'],
  [['0', 'N'], null, 'Rate the focused rubric N/A'],
  [['J'], null, 'Go to the next rubric'],
  [['K'], null, 'Go to the previous rubric'],
  [['E'], null, 'Show the evidence timestamp of the focused rubric'],
  [['C'], null, 'Show the comment of the focused rubric'],
  [['F'], null, 'Go to the Red Flags and Critical Failures'],
  [['{mod}+S'], null, 'Save draft'],
  [['{mod}+Enter'], null, 'Review and submit'],
  [['?'], null, 'Show these shortcuts'],
];

/** The shortcut sheet: every key of the keyboard model with its effect. @spec UI-SCORE-KEY-020 */
function ShortcutSheet({ open, onOpenChange }) {
  const mod = isMac() ? 'Cmd' : 'Ctrl';
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Keyboard shortcuts" description="Single keys work while focus is in the form and not in a text field.">
      <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-4 gap-y-2 text-sm">
        {SHORTCUTS.map(([keys, more, effect]) => (
          <div key={effect} className="contents">
            <dt className="flex flex-wrap gap-1">
              {[...keys, ...(more ?? [])].map((key) => (
                <Kbd key={key}>{key.replace('{mod}', mod)}</Kbd>
              ))}
            </dt>
            <dd>{effect}</dd>
          </div>
        ))}
      </dl>
    </Dialog>
  );
}

/**
 * Below the overall comment: the History disclosure holding the timeline and the SLA attempts (G80),
 * collapsed until a `timeline` focus opens it, at load or by a later link to the open form.
 * @spec UI-PAGE-RECORD-033, NOTIF-LINK-010
 */
function HistoryDisclosure({ record, now, focusTimeline }) {
  const { snapshot } = useShellBoot();
  const [open, setOpen] = useState(focusTimeline);
  const panelId = useId();
  useEffect(() => {
    if (focusTimeline) setOpen(true);
  }, [focusTimeline]);
  return (
    <div id="timeline" className="flex scroll-mt-24 flex-col gap-3 rounded-lg data-highlighted:ring-2 data-highlighted:ring-(--focus-ring)">
      <h2 tabIndex={-1} className="text-lg leading-7 font-semibold outline-none">
        <Button variant="ghost" size={36} aria-expanded={open} aria-controls={panelId} onClick={() => setOpen((o) => !o)} className="px-0 text-lg leading-7 font-semibold underline-offset-4 hover:bg-transparent hover:underline">
          History
        </Button>
      </h2>
      <div id={panelId} hidden={!open} className="flex flex-col gap-4">
        {open ? (
          <>
              <Timeline evaluation={record} id="history-timeline" />
              <SlaSection evaluation={record} bootstrap={snapshot?.bootstrap ?? null} now={now} id="history-sla" />
          </>
        ) : null}
      </div>
    </div>
  );
}

/**
 * The rework banner above Call details (element ID `rework-reason`, the `rework_reason` focus region): who
 * returned it, when and why, the round's frozen return reason labels beside their targets, the rework
 * deadline, and the version comparison line under it. A round opened by an Administrator reopening shows the
 * reopening reason.
 * @spec UI-SCORE-LIFE-018, UI-SCORE-LIFE-019, UI-SCORE-LIFE-020, UI-SCORE-LAYOUT-007, EVAL-REWORK-001, EVAL-REWORK-002, EVAL-REWORK-003
 */
function ReworkBanner({ record, bootstrap, timeZone }) {
  const returned = latestReturn(record);
  const decision = openingDecision(record, returned);
  const reopened = returned?.source === 'administrator_reopening';
  const deadline = record.activeAttempt?.stageType === 'qas_rework' ? record.activeAttempt : null;
  const who = returned ? userName(bootstrap, returned.returnedByUserId) : null;
  return (
    <div className="flex flex-col gap-2">
      <Banner
        id="rework-reason"
        variant="warning"
        className="scroll-mt-24 data-highlighted:ring-2 data-highlighted:ring-(--focus-ring)"
      >
        <div className="flex flex-col gap-2">
          <h2 tabIndex={-1} className="font-semibold outline-none">
            {returned ? `Rework round ${returned.round}` : 'Rework'}
          </h2>
          {returned ? (
            <p className="whitespace-pre-line break-words">
              {`${reopened ? 'Reopened' : 'Returned'} by ${who} on ${recordDate(returned.returnedAtIso, timeZone)}: ${returned.returnReason ?? ''}`}
            </p>
          ) : null}
          {decision ? <ReasonCodes codes={decision.returnReasonCodes} snapshot={snapshotOf(record)} /> : null}
          {deadline?.deadlineIso ? (
            <p>
              {'Rework due '}
              <DateTime iso={deadline.deadlineIso} timeZone={displayTimeZone({ attempt: deadline })} />
            </p>
          ) : null}
        </div>
      </Banner>
      <p className="text-sm text-muted">Every change you make is shown to the QA Lead in the version comparison.</p>
    </div>
  );
}

/**
 * @spec UI-SCORE-LIFE-002, UI-SCORE-LIFE-003, UI-SCORE-LIFE-004, UI-SCORE-LIFE-005, UI-SCORE-LIFE-006, UI-SCORE-LIFE-007, UI-SCORE-LIFE-009, UI-SCORE-LIFE-011, UI-SCORE-LIFE-012
 * @spec UI-SCORE-LIFE-013, UI-SCORE-LIFE-014, UI-SCORE-LIFE-015, UI-SCORE-LIFE-023, UI-SCORE-LIFE-025, UI-SCORE-LIFE-026, UI-SCORE-LIFE-027, UI-SCORE-LIFE-028, UI-SCORE-LIFE-029
 * @spec UI-SCORE-LAYOUT-001, UI-SCORE-LAYOUT-002, UI-SCORE-LAYOUT-003, UI-SCORE-LAYOUT-004, UI-SCORE-COMMENT-001, UI-SCORE-COMMENT-002, UI-PAGE-RECORD-033, NOTIF-LINK-010
 * @spec UI-SCORE-QUEUE-001, UI-SCORE-QUEUE-005, UI-SCORE-QUEUE-006, UI-SCORE-QUEUE-010, UI-SCORE-QUEUE-014, UI-SCORE-QUEUE-015, UI-SCORE-QUEUE-017, UI-SCORE-QUEUE-019, UI-SCORE-QUEUE-021
 * @spec UI-SCORE-QUEUE-022, UI-SCORE-QUEUE-023, UI-SCORE-QUEUE-024, UI-SCORE-QUEUE-025, UI-SCORE-QUEUE-026, UI-SCORE-QUEUE-027, UI-SCORE-QUEUE-029, UI-SCORE-QUEUE-032, UI-SCORE-QUEUE-033, UI-SCORE-QUEUE-034
 * @spec UI-SCORE-SAVE-001, UI-SCORE-SAVE-002, UI-SCORE-SAVE-003, UI-SCORE-SAVE-004, UI-SCORE-SAVE-005, UI-SCORE-SAVE-006, EVAL-CREATE-001, EVAL-CREATE-002, EVAL-CREATE-004, EVAL-CREATE-005, EVAL-CREATE-006
 * @spec EVAL-CREATE-012, EVAL-CREATE-013, EVAL-CREATE-014, EVAL-CREATE-016, EVAL-CREATE-017, EVAL-CREATE-022, EVAL-FORM-006, EVAL-FORM-007, DATA-ID-007, UI-NAV-DIRTY-003
 * @spec UI-SCORE-KEY-001, UI-SCORE-KEY-003, UI-SCORE-KEY-004, UI-SCORE-KEY-005, UI-SCORE-KEY-006, UI-SCORE-KEY-007, UI-SCORE-KEY-008, UI-SCORE-KEY-009, UI-SCORE-KEY-010, UI-SCORE-KEY-011
 * @spec UI-SCORE-KEY-012, UI-SCORE-KEY-013, UI-SCORE-KEY-014, UI-SCORE-KEY-015, UI-SCORE-KEY-016, UI-SCORE-KEY-017, UI-SCORE-KEY-018, UI-SCORE-KEY-019, UI-SCORE-KEY-021
 * @spec UI-SCORE-VALID-001, UI-SCORE-VALID-002, UI-SCORE-VALID-003, UI-SCORE-VALID-004, UI-SCORE-VALID-005, UI-SCORE-VALID-006, UI-SCORE-VALID-007, UI-SCORE-VALID-008, UI-SCORE-VALID-009, UI-SCORE-VALID-010
 * @spec EVAL-SUBMIT-001, UI-SCORE-SNIP-012, UI-DS-A11Y-018, UI-DS-A11Y-019, UI-PAGE-LINK-018, DATA-DOMAIN-015
 * @spec UI-SCORE-ACTIVE-001, UI-SCORE-ACTIVE-003, UI-SCORE-ACTIVE-004, UI-SCORE-ACTIVE-007, UI-SCORE-ACTIVE-005, UI-SCORE-ACTIVE-006, UI-SCORE-ACTIVE-008, UI-SCORE-ACTIVE-009, UI-SCORE-ACTIVE-010
 * @spec UI-SCORE-ACTIVE-011, UI-SCORE-ACTIVE-012, UI-SCORE-ACTIVE-013, EVAL-ACTIVE-012, EVAL-ACTIVE-013, EVAL-ACTIVE-014, EVAL-ACTIVE-015, EVAL-ACTIVE-016, UI-PAGE-ACTIVE-004
 * @spec UI-SCORE-DRIFT-010, UI-SCORE-DRIFT-011, UI-SCORE-DRIFT-012, UI-SCORE-DRIFT-013, UI-SCORE-DRIFT-019, EVAL-DRIFT-005, EVAL-DRIFT-008
 * @spec UI-NAV-SAVE-016, UI-NAV-DIRTY-021, DATA-STATUS-014, UI-SCORE-QUEUE-037, UI-SCORE-CALL-022, UI-SCORE-VALID-011
 * @spec UI-SCORE-REVIEW-003, UI-SCORE-REVIEW-004, UI-SCORE-REVIEW-011, UI-SCORE-REVIEW-032, UI-SCORE-SUBMIT-006, UI-SCORE-SUBMIT-007, UI-SCORE-SUBMIT-008, UI-SCORE-SUBMIT-009
 * @spec UI-SCORE-SUBMIT-013, UI-SCORE-SUBMIT-014, UI-SCORE-SUBMIT-015, UI-SCORE-SUBMIT-016, UI-SCORE-DRIFT-001, UI-SCORE-DRIFT-017, MDATA-CFG-017, SLA-BREACH-019
 * @spec UI-SCORE-MERGE-009, UI-SCORE-MERGE-015, UI-SCORE-MERGE-016, UI-SCORE-MERGE-018
 * @spec UI-SCORE-SUBMIT-017, UI-SCORE-SUBMIT-018, UI-SCORE-SUBMIT-019, UI-SCORE-SUBMIT-020
 * @spec UI-SCORE-LIFE-016, UI-SCORE-LIFE-021, UI-SCORE-LIFE-022, UI-SCORE-LIFE-024, UI-SCORE-DRIFT-002, UI-SCORE-RUBRIC-002, UI-SCORE-FLAG-002, UI-SCORE-PANEL-005
 * @spec UI-SCORE-SNIP-005, EVAL-FORM-002, MDATA-SNAP-015, MDATA-SNAP-016, MDATA-SNAP-017, MDATA-SNAP-018, MDATA-SNAP-019
 * @spec UI-SCORE-DRIFT-024, UI-SCORE-DRIFT-025, UI-SCORE-DRIFT-026
 */
export function ScoringForm({ boot, record, query = EMPTY, now, onSubmitted, reviewChangesSignal, onRecordGone, onPreviewChange }) {
  const { snapshot } = useShellBoot();
  const bootstrap = snapshot?.bootstrap ?? null;
  const user = snapshot?.user ?? null;
  const switched = Boolean(snapshot?.userSwitched);
  const { navigate, location } = useRouter();
  const [, rerender] = useReducer((n) => n + 1, 0);
  const formId = useId();
  const toast = useOptionalToast();
  const onSubmittedRef = useRef(onSubmitted);
  onSubmittedRef.current = onSubmitted;
  const onRecordGoneRef = useRef(onRecordGone);
  onRecordGoneRef.current = onRecordGone;
  const recordRef = useRef(record);
  recordRef.current = record;

  // ---- programs, zones, settings
  const myCodes = user?.programCodes ?? NONE;
  // A stored program's ID is its code (MDATA); the QAS's active programs, as `{ code, name }`.
  const allPrograms = (bootstrap?.programs ?? NONE).map((p) => ({ ...p, code: p.code ?? p.id }));
  const programs = allPrograms.filter((p) => p.status === 'active' && myCodes.includes(p.code));
  // Save status belongs to no program (step 4); a program's instants take its calendar zone (step 3), with no further fallback.
  const orgZone = displayTimeZone({}, bootstrap);
  const minEncounterDate = bootstrap?.settings?.evaluation?.minEncounterDate;
  const snippets = bootstrap?.snippets ?? NONE;

  // ---- the instance state: the program, the content, the queue and the counter
  const [programCode, setProgramCode] = useState(() => record?.programCode ?? (programs.length === 1 ? programs[0].code : null));
  const programZone = (code) => displayTimeZone({ programCode: code }, bootstrap);
  const [initialContent] = useState(() => record?.content ?? emptyContent(programZone(programCode)));
  const [content, setContentState] = useState(initialContent);
  const contentRef = useRef(content);
  const programRef = useRef(programCode);
  const encounterValidRef = useRef(
    encounterValidity(initialContent.encounterLocal, { timeZone: initialContent.timezone, minEncounterDate, nowMs: Date.parse(now) }).valid,
  );
  const queueRef = useRef(null);
  if (queueRef.current === null) {
    const attempt = record?.activeAttempt;
    const started = record?.encounterFirstEnteredAtIso ?? (attempt && STAGE_TYPES.includes(attempt.stageType) ? attempt.startedAtIso : null);
    queueRef.current = createWriteQueue({ id: record?.id ?? null, version: record?.version ?? null, content: initialContent, encounterFirstEnteredAtIso: started ?? null });
  }
  const counts = (r) => !r || ['update', 'submit'].some((a) => actionNames(r.allowedActions).includes(a));
  const activeRef = useRef(null);
  if (activeRef.current === null) {
    activeRef.current = createActiveTime({
      stageTypes: STAGE_TYPES,
      visible: typeof document === 'undefined' || document.visibilityState !== 'hidden',
      focused: typeof document === 'undefined' || document.hasFocus(),
      counting: counts(record),
    });
  }
  const tokens = useRef({ seq: 0, byKey: new Map(), unregister: new Map() });
  const alive = useRef(true);
  const enteringRef = useRef(false); // the form's own preview is pushing `?step=review`
  const waiters = useRef([]);
  const switchedRef = useRef(switched);
  switchedRef.current = switched;
  const routeRef = useRef(location);
  routeRef.current = location;

  const [savedAtIso, setSavedAtIso] = useState(null);
  const [fieldErrors, setFieldErrors] = useState(EMPTY); // path -> { message, server, value }
  const [reviewed, setReviewed] = useState(false);
  // The submit preview the review step shows, kept on the instance so Back keeps it.
  const [review, setReview] = useState(null); // { status, preview, error, lastSaved, refreshed }
  const previewSeq = useRef(0);
  const [formError, setFormError] = useState(null); // a preview that failed before the step was entered
  // The step's inputs, kept across a close and a re-entry until a 2xx submit (UI-SCORE-SUBMIT-015). A ref, so
  // typing in the step re-renders the hidden form only when its text appears or clears.
  const reviewInputs = useRef(NO_INPUTS);
  // Whether the step's inputs hold text: the form then holds its record as a dirty form does (UI-SCORE-SUBMIT-017).
  const [stepTyped, setStepTyped] = useState(false);
  const setInputs = (next) => {
    reviewInputs.current = next;
    setStepTyped(stepText(next) !== '');
  };
  // The form's and the step's typed text, for the preserved-text state and the record guard.
  const lostText = () => [typedText(contentRef.current), stepText(reviewInputs.current)].filter(Boolean).join('\n');
  const [submitIssue, setSubmitIssue] = useState(null);
  const [merge, setMerge] = useState(null); // { result, latest }
  const mergeRef = useRef(null);
  mergeRef.current = merge;
  const [preserved, setPreserved] = useState(null); // { message, text }: the latest record allows no update
  const [theirsMarks, setTheirsMarks] = useState(NONE); // merge paths taken from the other change
  const [saveNotice, setSaveNotice] = useState(null); // a final save failure's text from the results table
  const pendingFocus = useRef(null);
  const [notes, setNotes] = useState(EMPTY); // rubric code -> "+ Add note" opened
  const [sheetOpen, setSheetOpen] = useState(false);
  const regionRef = useRef(null);
  // Drift-removed rubrics and flags, with the input they held when the drift named them (`kind:code` -> item).
  const [retired, setRetired] = useState(() => new Map());

  const draft = useDraftConfig({ boot, programCode, record, content });
  const draftRef = useRef(draft);
  draftRef.current = draft;
  // An evaluation with a configuration snapshot (rework) scores against it and never drifts; the live draft
  // configuration still gives the Care Navigators and encounter types the header offers.
  const frozenSnapshot = record?.configSnapshot ?? null;
  const snapshotConfig = useMemo(() => (frozenSnapshot ? formConfigFromSnapshot(frozenSnapshot) : null), [frozenSnapshot]);
  const config = snapshotConfig ? { ...(draft.config ?? EMPTY), ...snapshotConfig } : draft.config;
  const drift = snapshotConfig ? null : draft.drift;
  const rework = record?.status === 'returned';
  // A never-submitted draft (or a new form) submits its pinned configRevision; rework never drifts.
  const neverSubmitted = !record || (record.status === 'draft' && !record.submittedAtIso);
  // No draft configuration yet for the program: the flags and rubrics wait for it.
  const configPending = !config && (draft.status === 'loading' || draft.status === 'failed');
  const fullConfig = config ? { ...config, minEncounterDate } : null;

  // The page header follows the score panel's preview (UI-PAGE-HEADER-025); reported only when a value changes.
  // @spec UI-PAGE-HEADER-025
  const headerPreview = previewScore(content, config);
  const headerPreviewKey = config
    ? [headerPreview.score, headerPreview.classification, headerPreview.severity, headerPreview.criticalFailure, headerPreview.complete].join('|')
    : '';
  const headerPreviewRef = useRef(headerPreview);
  headerPreviewRef.current = headerPreview;
  useEffect(() => {
    onPreviewChange?.(headerPreviewKey ? headerPreviewRef.current : null);
  }, [headerPreviewKey, onPreviewChange]);

  const created = () => queueRef.current.confirmed.id !== null;
  const formNow = () => ({ programCode: programRef.current, content: contentRef.current, encounterValid: encounterValidRef.current });
  const isDirty = () => Object.keys(patchOf(contentRef.current, queueRef.current.confirmed.content)).length > 0;

  // ---- the queue: one transition, then the command it gives
  const settleWaiters = () => {
    const q = queueRef.current;
    const busy = q.inFlight || q.pending.save || q.pending.submit;
    if (!q.blocked && !q.failure && busy) return;
    const list = waiters.current;
    waiters.current = [];
    for (const w of list) (q.blocked || q.failure ? w.reject : w.resolve)(q.blocked?.error ?? q.failure ?? 'saved');
  };

  const unregisterKey = (key) => {
    tokens.current.unregister.get(key)?.();
    tokens.current.unregister.delete(key);
  };

  const applyServerFields = (fields) => {
    const entries = Object.entries(fields ?? {});
    if (entries.length === 0) return;
    setReviewed(true);
    setFieldErrors((old) => {
      const next = { ...old };
      for (const [path, message] of entries) next[path] = { message, server: true, value: valueAt(path, contentRef.current, programRef.current) };
      return next;
    });
  };

  /** Follow one intent's outcome into the counter and the queue. */
  function follow(key, promise) {
    const token = tokens.current.byKey.get(key);
    promise.then(
      (body) => {
        const saved = body?.data;
        // The in-flight request is the one this 2xx answers (single flight, fresh send or Retry).
        const stage = completesStage(queueRef.current.inFlight);
        // A 2xx submit may already have switched the page out of score mode, so the result runs first.
        if (stage && saved) finishSubmit(saved);
        if (!alive.current) return;
        const wasNew = !created();
        activeRef.current = step(activeRef.current, { type: 'succeeded', ref: token, completesStage: stage, activeAttempt: saved?.activeAttempt ?? null });
        unregisterKey(key);
        // The record time is the server clock the SLA rows and timeline read (UI-SCORE-SAVE-006).
        setSavedAtIso(saved?.updatedAtIso ?? new Date().toISOString());
        setSaveNotice(null);
        setTheirsMarks(NONE);
        // A submitted form is clean: its content is the returned record's (UI-SCORE-SUBMIT-009).
        if (stage && saved?.content) {
          contentRef.current = saved.content;
          setContentState(saved.content);
        }
        dispatch({ type: 'succeeded', key, record: saved, form: formNow() });
        // The first committed save moves the same form instance to the record's URL (G62); a submit drops `step`.
        if ((wasNew || stage) && saved?.id) navigate(routeFor({ type: 'evaluation', id: saved.id }), { replace: true, sameForm: true });
      },
      (error) => {
        if (!alive.current) return;
        const sent = queueRef.current.inFlight;
        // Retryability is DATA's rule by code (the 503 store codes, REQUEST_IN_PROGRESS, no response); the form branches on codes only.
        const retryable = Boolean(boot.intents.get(key)?.failure?.retryable);
        const kept = retryable || error?.code === 'UNAUTHENTICATED';
        activeRef.current = step(activeRef.current, { type: kept ? 'blocked' : 'failed', ref: token });
        if (!kept) {
          // A conflicted intent stays registered: its Save status entry reopens the merge (UI-NAV-SAVE-008).
          if (error?.code !== 'STALE_VERSION') unregisterKey(key);
          applyServerFields(completesStage(sent) ? formFields(error?.fields) : error?.fields);
        }
        const { code, status, message, fields, details, requestId } = error ?? {};
        dispatch({ type: 'failed', key, error: { code, status, message, fields, details, requestId, retryable } });
        if (!kept) finalFailure(sent, error ?? {});
      },
    );
  }

  /** Send a queue `send` command as a DATA intent, carrying the unsent active seconds. */
  function send(command) {
    const token = `t${(tokens.current.seq += 1)}`;
    activeRef.current = step(activeRef.current, { type: 'send', ref: token });
    const seconds = activeRef.current.held[token] ?? 0;
    const body = seconds > 0 ? { ...command.body, activeSeconds: seconds } : command.body;
    const { key, promise } = boot.intents.submit({ action: command.action, path: command.path, body, entityRef: command.entityRef });
    tokens.current.byKey.set(key, token);
    tokens.current.unregister.set(
      key,
      boot.intents.registerHandlers(key, {
        // A Retry from the score panel or the top-bar popover: the queue follows the resent request.
        retry: (retriedKey, retried) => {
          if (queueRef.current.blocked?.key !== retriedKey) return;
          dispatch({ type: 'retry' }, { sent: true });
          if (retried) follow(retriedKey, retried);
        },
        discard: (discardedKey) => {
          if (queueRef.current.blocked?.key !== discardedKey) return;
          activeRef.current = step(activeRef.current, { type: 'discarded', ref: tokens.current.byKey.get(discardedKey) });
          unregisterKey(discardedKey);
          dispatch({ type: 'discard', form: formNow() });
        },
        review: () => reviewChanges(),
      }),
    );
    follow(key, promise);
  }

  /** One queue transition, then the command it gives (a `retry` already sent by DATA is not sent again). */
  function dispatch(event, { sent = false } = {}) {
    // UserSwitched: the browser belongs to someone else, so the queue sends nothing more (G82).
    if (switchedRef.current) return;
    const { state, command } = transition(queueRef.current, event);
    queueRef.current = state;
    if (command?.type === 'send') send(command);
    else if (command?.type === 'retry' && !sent) boot.intents.retry(command.key).promise?.catch?.(() => {});
    settleWaiters();
    rerender();
  }

  /** A 2xx submit or create with submit: the toast, the host's post-action slot, and the step's inputs cleared. */
  function finishSubmit(saved) {
    onSubmittedRef.current?.(saved);
    handleActionResult({ data: saved }, { evaluationId: saved.id, action: 'submit', bound: recordRef.current }).then((result) => {
      if (result.toast) toast?.({ variant: 'success', title: result.toast });
    });
    setInputs(NO_INPUTS);
    setSubmitIssue(null);
    setReview(null);
  }

  const closeStep = () => {
    if (routeRef.current.query?.step === 'review') navigate(routeRef.current.path, { replace: true, sameForm: true });
  };

  /**
   * The three-way merge against `latest` (a 409's details.latest or a refetch), or the preserved-text state
   * when the latest record no longer allows `update`.
   * @spec UI-SCORE-MERGE-001, UI-SCORE-MERGE-002, UI-SCORE-MERGE-014, UI-SCORE-QUEUE-028
   */
  function openMerge(latest, action = 'update') {
    if (!latest?.content) return;
    if (!actionNames(latest.allowedActions).includes('update')) {
      const { unavailable } = reviewLatest({ action, latest, inputs: null, users: bootstrap?.users ?? NONE, timeZone: latest.content?.timezone });
      closeStep();
      setPreserved({ message: unavailable, text: lostText() });
      return;
    }
    setMerge({ result: threeWayMerge({ base: queueRef.current.confirmed.content, mine: contentRef.current, theirs: latest.content }), latest });
  }

  /** Apply: the latest record is the confirmed state and the merged content the form's, still dirty. @spec UI-SCORE-MERGE-011, UI-SCORE-MERGE-012, UI-SCORE-MERGE-013 */
  const applyMerge = (choices) => {
    const { result, latest } = mergeRef.current;
    queueRef.current = transition(queueRef.current, { type: 'rebase', record: latest }).state;
    setMerge(null);
    setTheirsMarks(result.fromTheirs);
    setContent(applyChoices(result, choices));
    // The cache's withheld copy is now the base: show it (clearing changedRemotely), and hold again while dirty or
    // while the step holds typed text.
    const key = readPathOf(latest.id);
    boot.cache?.releaseRecord?.(key);
    if (isDirty() || stepText(reviewInputs.current) !== '') boot.cache?.holdRecord?.(key);
  };

  /**
   * A final failure: 409 STALE_VERSION merges; a submit's 422s and 409 CONFIG_CHANGED stay with the review
   * step; every other code follows UI-PAGE's results table through handleActionResult.
   */
  function finalFailure(sent, error) {
    const { code, details } = error;
    setSaveNotice(null);
    const submitting = completesStage(sent);
    if (code === 'STALE_VERSION') {
      if (submitting) closeStep();
      openMerge(details?.latest, submitting ? 'submit' : 'update');
      return;
    }
    if (submitting && code === 'CONFIG_CHANGED') {
      closeStep();
      draftRef.current.reload();
      return;
    }
    if (submitting && code === 'BREACH_DOCUMENTATION_REQUIRED') {
      const isBreach = ([path]) => path === 'breach' || path.startsWith('breach.');
      const entries = Object.entries(error.fields ?? EMPTY);
      setSubmitIssue({
        breachRequired: true,
        breachErrors: { breach: error.message, ...Object.fromEntries(entries.filter(isBreach)) },
        // The other field messages render too (UI-PAGE-ERR-014).
        fieldMessages: entries.filter((entry) => !isBreach(entry)).map(([, message]) => message),
        categories: details?.categories ?? null,
        stageType: details?.stageType ?? null,
        deadlineIso: details?.deadlineIso ?? null,
      });
      return;
    }
    if (submitting && code === 'VALIDATION_FAILED') {
      const matches = details?.duplicateMatches;
      setReview((r) => (r?.preview ? { ...r, preview: { ...r.preview, ...(matches ? { duplicateMatches: matches } : { fields: error.fields ?? EMPTY, canSubmit: false }) } } : r));
      return;
    }
    // A save's 422 shows at its fields.
    if (code === 'VALIDATION_FAILED' || code === 'BREACH_DOCUMENTATION_REQUIRED') return;
    const action = sent?.action === 'create' ? (submitting ? 'submit' : 'update') : (sent?.action ?? 'update');
    const id = queueRef.current.confirmed.id;
    const context = {
      evaluationId: id,
      action,
      bound: recordRef.current,
      // Typed step text is lost text too: a refusal whose action left keeps it (UI-SCORE-SUBMIT-018).
      dirty: isDirty() || (submitting && stepText(reviewInputs.current) !== ''),
      refetch: () => (id && boot.cache ? boot.cache.fetchQuery(readPathOf(id), { fresh: true }).then((body) => body?.data ?? null) : Promise.resolve(null)),
      users: bootstrap?.users ?? NONE,
      timeZone: contentRef.current.timezone,
    };
    handleActionResult({ error }, context).then((result) => {
      // The refetch may switch the page out of score mode; "{owner} now owns this stage." stays readable (UI-PAGE-ERR-026).
      if (!alive.current) {
        if (result.ownerNotice) toast?.({ variant: 'info', title: result.ownerNotice });
        return;
      }
      // 403 FORBIDDEN, 404 NOT_FOUND: the page puts the record guard in place, with the dirty form's text below it.
      if (result.guard) {
        onRecordGoneRef.current?.({ requestId: result.requestId, label: id ?? 'New evaluation', text: context.dirty ? lostText() : null });
        return;
      }
      const text = result.kind === 'idempotency_conflict' ? IDEMPOTENCY_TEXT : (result.unavailable ?? result.message);
      const message = [text, result.ownerNotice].filter(Boolean).join(' ');
      if (submitting && result.unavailable) {
        // Submit left allowedActions with typed text: the step closes into the preserved-text state.
        closeStep();
        setPreserved({ message, text: lostText() });
      } else if (submitting) setSubmitIssue((old) => ({ ...(old ?? {}), message, requestId: result.requestId }));
      else {
        // The action left allowedActions while the form is dirty: the preserved-text state (UI-PAGE results table).
        if (result.unavailable) setPreserved({ message: result.unavailable, text: typedText(contentRef.current) });
        setSaveNotice(message);
      }
    });
  }

  /** Save through the queue; resolves 'saved' once it settles 2xx, rejects otherwise. */
  const saveAndWait = () =>
    new Promise((resolve, reject) => {
      if (switchedRef.current) return reject(new Error('UserSwitched'));
      if (!programRef.current) {
        setFieldErrors((old) => ({ ...old, programCode: { message: PROGRAM_REQUIRED, server: true, value: null } }));
        return reject(new Error(PROGRAM_REQUIRED));
      }
      waiters.current.push({ resolve, reject });
      dispatch({ type: 'save', form: formNow() });
    });
  // An explicit save of a rework says it is still returned and when it is due (UI-SCORE-LIFE-024).
  const save = () =>
    saveAndWait().then(
      () => {
        const current = recordRef.current;
        if (!alive.current || current?.status !== 'returned') return;
        const due = current.activeAttempt?.stageType === 'qas_rework' ? current.activeAttempt : null;
        const when = due?.deadlineIso ? formatDateTime(due.deadlineIso, { timeZone: displayTimeZone({ attempt: due }) }) : null;
        toast?.({ variant: 'success', title: when ? `Rework draft saved. Still returned for rework, due ${when}.` : 'Rework draft saved. Still returned for rework.' });
      },
      () => {},
    );

  /** A submit preview, its body checked with EVAL's shared schema first: a body that fails it is never sent. */
  const postPreview = (body) => {
    const checked = checkRequest('submitPreview', body);
    if (checked.ok) return boot.post(PREVIEW_PATH, body);
    const fields = Object.fromEntries(Object.entries(checked.fields ?? EMPTY).map(([path, message]) => [path.replace(/^contentPatch\./, 'content.'), message]));
    return Promise.reject({ code: 'VALIDATION_FAILED', clientRefused: true, message: 'Check the highlighted fields.', fields });
  };

  // ---- content changes
  const setContent = (next, sync = false) => {
    contentRef.current = next;
    if (sync) flushSync(() => setContentState(next));
    else setContentState(next);
    dispatch({ type: 'edit', form: formNow() });
  };
  const changeCall = (patch, meta) => {
    if (meta && 'encounterValid' in meta) encounterValidRef.current = Boolean(meta.encounterValid);
    const clean = Object.fromEntries(Object.entries(patch ?? EMPTY).map(([k, v]) => [k, blankToNull(v)]));
    setContent({ ...contentRef.current, ...clean });
  };
  const changeResult = (code, patch, sync) => {
    const results = contentRef.current.results ?? EMPTY;
    setContent({ ...contentRef.current, results: { ...results, [code]: { ...(results[code] ?? {}), ...patch } } }, sync);
  };
  const changeFlags = (patch) => {
    const flags = { ...(contentRef.current.flags ?? EMPTY) };
    for (const [code, fields] of Object.entries(patch ?? EMPTY)) {
      if (fields === null) delete flags[code];
      else flags[code] = { ...(flags[code] ?? {}), ...fields };
    }
    setContent({ ...contentRef.current, flags });
  };
  // Confirmed in CallDetails' ConfirmDialog on an uncreated form: ratings and flags go (UI-SCORE-LIFE-014).
  const changeProgram = (code) => {
    programRef.current = code;
    setProgramCode(code);
    setFieldErrors(({ programCode: _gone, ...rest }) => rest);
    setNotes(EMPTY);
    setRetired(new Map());
    setContent({ ...contentRef.current, timezone: programZone(code), results: {}, flags: {} });
  };

  // ---- the errors shown: client errors while the shared validation still reports them, server errors until their value changes
  const validate = (c) => (fullConfig ? validateEvaluationForSubmit(c, fullConfig, now, snippetsByIdFrom(snippets)) : {});
  const fresh = reviewed ? validate(content) : EMPTY;
  const shown = {};
  for (const [path, e] of Object.entries(fieldErrors)) {
    if (!e.server) {
      if (fresh[path]) shown[path] = fresh[path];
    } else if (JSON.stringify(valueAt(path, content, programCode)) === JSON.stringify(e.value)) shown[path] = e.message;
  }
  const errors = {};
  for (const [path, message] of Object.entries(shown)) {
    const id = fieldIdForPath(path);
    if (id && !errors[id]) errors[id] = message;
  }
  const issues = reviewed ? Object.entries(shown).map(([path, message]) => ({ path, fieldId: fieldIdForPath(path), message })) : null;

  // ---- Review and submit, the step and Submit
  /**
   * The submit preview: `{ evaluationId }` for a created record, `{ programCode, contentPatch }` otherwise.
   * `enter` pushes `?step=review` once it answers 2xx; a version other than the confirmed one runs it once more
   * before Submit is enabled; a configRevision other than the pinned one fetches the configuration again.
   * @spec UI-SCORE-REVIEW-001, UI-SCORE-REVIEW-005, UI-SCORE-REVIEW-006, UI-SCORE-REVIEW-007, UI-SCORE-REVIEW-009, UI-SCORE-REVIEW-026, UI-SCORE-REVIEW-029
   * @spec UI-SCORE-SUBMIT-001, UI-SCORE-DRIFT-015, EVAL-PREVIEW-001, EVAL-PREVIEW-012
   */
  function runPreview({ enter = false, lastSaved = false, refreshed = false, rerun = false } = {}) {
    const id = queueRef.current.confirmed.id;
    const body = id ? { evaluationId: id } : { programCode: programRef.current, contentPatch: wholeContentOf(contentRef.current) };
    const seq = ++previewSeq.current;
    const keepSaved = (r) => lastSaved || (!enter && Boolean(r?.lastSaved));
    setReview((r) => ({ status: 'loading', preview: r?.preview ?? null, error: null, lastSaved: keepSaved(r), refreshed }));
    postPreview(body).then(
      (answer) => {
        if (!alive.current || seq !== previewSeq.current) return;
        const preview = answer?.data ?? null;
        const confirmed = queueRef.current.confirmed;
        const moved = Boolean(confirmed.id) && typeof preview?.version === 'number' && preview.version !== confirmed.version;
        setReview((r) => ({ status: moved && !rerun ? 'loading' : 'ready', preview, error: null, lastSaved: keepSaved(r), refreshed }));
        applyServerFields(preview?.fields);
        const d = draftRef.current;
        const revision = preview?.configRevision;
        if (neverSubmittedRef.current && revision && d.pinnedRevision && revision !== d.pinnedRevision && revision !== d.config?.configRevision) d.reload();
        const here = routeRef.current;
        if (enter && here.query?.step !== 'review') {
          const path = confirmed.id ? routeFor({ type: 'evaluation', id: confirmed.id }) : here.path;
          enteringRef.current = true;
          navigate(`${path}?step=review`, { sameForm: true });
        }
        if (moved && !rerun) runPreview({ refreshed, rerun: true });
      },
      (error) => {
        if (!alive.current || seq !== previewSeq.current) return;
        setReview((r) => ({ status: 'failed', preview: r?.preview ?? null, error, lastSaved: keepSaved(r), refreshed: false }));
        if (enter) setFormError(error);
        // A body the shared schema refused was not sent: its messages show at their fields.
        if (error?.clientRefused) applyServerFields(error.fields);
      },
    );
  }
  const neverSubmittedRef = useRef(neverSubmitted);
  neverSubmittedRef.current = neverSubmitted;

  const reviewAndSubmit = async () => {
    if (switchedRef.current) return;
    setFormError(null);
    const clientFields = validate(contentRef.current);
    setReviewed(true);
    setFieldErrors(Object.fromEntries(Object.entries(clientFields).map(([path, message]) => [path, { message, server: false }])));
    if (!programRef.current) {
      setFieldErrors((old) => ({ ...old, programCode: { message: PROGRAM_REQUIRED, server: true, value: null } }));
      return;
    }
    // The preview is computed on the saved version: a dirty created draft saves first (UI-SCORE-REVIEW-003, 004).
    if (created() && isDirty()) {
      try {
        await saveAndWait();
      } catch {
        return;
      }
    }
    if (!alive.current) return;
    // The step is entered once the form passes the shared validation; the preview runs either way, so the
    // server's own rules join the issue list.
    runPreview({ enter: Object.keys(clientFields).length === 0 });
  };

  /**
   * Submit from the step: `submit` with the preview's baseVersion, the pinned configRevision of a
   * never-submitted draft, the breach documentation and the duplicate acknowledgement; for a form not yet
   * created the queue sends the create with `submit: true` instead.
   * @spec UI-SCORE-SUBMIT-001, UI-SCORE-SUBMIT-002, UI-SCORE-SUBMIT-003, UI-SCORE-SUBMIT-004, UI-SCORE-SUBMIT-005, EVAL-PREVIEW-013, MDATA-CFG-016, EVAL-CREATE-007, EVAL-CREATE-015
   */
  const submitReview = (breach) => {
    if (switchedRef.current || !review?.preview) return;
    const preview = review.preview;
    const matches = preview.duplicateMatches ?? NONE;
    setSubmitIssue((old) => (old ? { ...old, message: null, requestId: null, breachErrors: null, fieldMessages: null } : old));
    dispatch({
      type: 'submit',
      form: formNow(),
      fields: {
        baseVersion: created() && typeof preview.version === 'number' ? preview.version : undefined,
        configRevision: neverSubmitted ? (draft.pinnedRevision ?? undefined) : undefined,
        breach: breach ?? undefined,
        duplicateAcknowledgement: matches.length > 0 ? { matchedEvaluationIds: matches.map((m) => m.id), reason: reviewInputs.current.reason } : undefined,
      },
    });
  };

  /** Fix: back to the form, focus on the issue's field (its note opened first when it is a rubric note). */
  const fixIssue = (path) => {
    const note = /^content\.results\.([^.]+)\.(comment|evidenceTimestamp)$/.exec(path);
    if (note) setNotes((n) => ({ ...n, [note[1]]: true }));
    pendingFocus.current = fieldIdForPath(path);
    closeStep();
  };

  // ---- the guard registry
  const dirty = isDirty();
  const label = queueRef.current.confirmed.id ?? 'New evaluation';
  useUnsavedChanges({
    id: `scoring-form${formId}`,
    label,
    isDirty: dirty && !switched,
    holdsRecord: (dirty || stepTyped) && !switched,
    // A save cannot keep the step's text, so Save and leave is not offered while the step holds some (UI-SCORE-SUBMIT-020).
    save: stepTyped ? undefined : saveAndWait,
    text: () => (switchedRef.current ? '' : lostText()),
    recordKey: queueRef.current.confirmed.id ? `/api/evaluations/${encodeURIComponent(queueRef.current.confirmed.id)}` : undefined,
  });

  // ---- mount and unmount: `step=review` on load, handler cleanup
  useEffect(() => {
    alive.current = true;
    const registered = tokens.current.unregister;
    return () => {
      alive.current = false;
      for (const unregister of registered.values()) unregister();
      registered.clear();
      activeRef.current = step(activeRef.current, { type: 'end' });
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- a newer record for a clean form: its confirmed state and content, and the step's preview again
  // @spec UI-SCORE-MERGE-016, UI-SCORE-REVIEW-026, UI-SCORE-REVIEW-027
  useEffect(() => {
    const q = queueRef.current;
    if (!record || q.confirmed.id !== record.id || !(record.version > q.confirmed.version)) return;
    if (q.inFlight || q.blocked || q.pending.save || q.pending.submit || mergeRef.current || isDirty()) return;
    queueRef.current = transition(q, { type: 'rebase', record }).state;
    contentRef.current = record.content;
    setContentState(record.content);
    if (routeRef.current.query?.step === 'review') runPreview({ refreshed: true });
  }, [record]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- Review changes on the changed-remotely banner or a conflicted Save status entry: refetch, then merge
  // (G88, G61); a merge already open keeps the focus it has.
  // @spec UI-NAV-SAVE-008
  function reviewChanges() {
    const id = queueRef.current.confirmed.id;
    if (!alive.current || mergeRef.current || !id || !boot.cache) return;
    boot.cache.fetchQuery(readPathOf(id), { fresh: true }).then(
      (body) => alive.current && openMerge(body?.data),
      () => {},
    );
  }
  const seenSignal = useRef(reviewChangesSignal);
  useEffect(() => {
    if (reviewChangesSignal === seenSignal.current) return;
    seenSignal.current = reviewChangesSignal;
    reviewChanges();
  }, [reviewChangesSignal]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- `step=review` reached by a load, a typed URL, Back or Forward rather than by the form's own preview:
  // a saved draft shows the review of its saved version; a new form drops the step (nothing is saved yet).
  // @spec UI-SCORE-REVIEW-009, UI-SCORE-REVIEW-010, UI-SCORE-REVIEW-011
  const stepShown = query?.step === 'review';
  useEffect(() => {
    if (!stepShown) return;
    if (enteringRef.current) {
      enteringRef.current = false;
      return;
    }
    if (record) runPreview({ lastSaved: true });
    else navigate(routeRef.current.path, { replace: true, sameForm: true });
  }, [stepShown]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- Fix: focus the field once the form shows again
  useEffect(() => {
    if (stepShown || !pendingFocus.current) return;
    const id = pendingFocus.current;
    pendingFocus.current = null;
    focusField(id);
  });

  // ---- fields taken from the other change: their marks join each field's description (UI-SCORE-MERGE-004)
  const markId = (path) => `${formId}-theirs-${path}`;
  useLayoutEffect(() => {
    const added = [];
    for (const path of theirsMarks) {
      const el = document.getElementById(fieldIdForPath(`content.${path}`) ?? '');
      if (!el) continue;
      const ids = (el.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
      if (!ids.includes(markId(path))) el.setAttribute('aria-describedby', [...ids, markId(path)].join(' '));
      added.push([el, markId(path)]);
    }
    return () => {
      for (const [el, id] of added) {
        const rest = (el.getAttribute('aria-describedby') ?? '').split(/\s+/).filter((x) => x && x !== id);
        if (rest.length > 0) el.setAttribute('aria-describedby', rest.join(' '));
        else el.removeAttribute('aria-describedby');
      }
    };
  });

  // ---- active time: a 1 s tick, the page's input, visibility and focus; nothing is ever shown
  useEffect(() => {
    const feed = (event) => {
      activeRef.current = step(activeRef.current, event);
    };
    const input = () => feed({ type: 'input', nowMs: Date.now() });
    const visibility = () => feed({ type: 'visibility', visible: document.visibilityState !== 'hidden' });
    const focus = () => feed({ type: 'focus', focused: true });
    const blur = () => feed({ type: 'focus', focused: false });
    const end = () => feed({ type: 'end' });
    const kinds = ['keydown', 'pointerdown', 'wheel', 'touchstart', 'input'];
    for (const kind of kinds) document.addEventListener(kind, input, { capture: true, passive: true });
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('focus', focus);
    window.addEventListener('blur', blur);
    window.addEventListener('pagehide', end);
    const timer = setInterval(() => feed({ type: 'tick', nowMs: Date.now() }), 1000);
    return () => {
      clearInterval(timer);
      for (const kind of kinds) document.removeEventListener(kind, input, { capture: true });
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('focus', focus);
      window.removeEventListener('blur', blur);
      window.removeEventListener('pagehide', end);
    };
  }, []);

  // The record's attempt and actions: a new attempt or losing both stage actions drops the unsent seconds.
  const attemptId = record?.activeAttempt?.attemptId ?? null;
  const counting = counts(record);
  useEffect(() => {
    activeRef.current = step(activeRef.current, { type: 'attempt', attemptId });
  }, [attemptId]);
  useEffect(() => {
    activeRef.current = step(activeRef.current, { type: 'counting', counting });
  }, [counting]);

  // ---- the keyboard model
  const rubrics = config?.rubrics ?? NONE;
  const focusRubric = (code) => focusField(fieldIdForPath(`content.results.${code}.rating`));
  const rateByKey = (code, rating) => {
    changeResult(code, { rating }, true);
    if (rating === NA_RATING) return focusField(fieldIdForPath(`content.results.${code}.naJustification`));
    if (rating === 1 || rating === 2) {
      const row = regionRef.current?.querySelector(`[data-rubric-code="${CSS.escape(code)}"]`);
      return row?.querySelector('input[aria-required="true"], textarea[aria-required="true"]')?.focus();
    }
    const at = rubrics.findIndex((r) => r.code === code);
    const next = rubrics.slice(at + 1).find((r) => contentRef.current.results?.[r.code]?.rating == null);
    if (next) focusRubric(next.code);
  };
  const reveal = (code, field) => {
    flushSync(() => setNotes((n) => ({ ...n, [code]: true })));
    focusField(fieldIdForPath(`content.results.${code}.${field}`));
  };
  const focusFlags = () => {
    const heading =
      document.getElementById('scoring-flags') ??
      [...(regionRef.current?.querySelectorAll('h2') ?? [])].find((h) => h.textContent.trim() === 'Red Flags and Critical Failures');
    const section = heading?.closest('section') ?? heading?.parentElement;
    (section?.querySelector('input, button, [tabindex]:not([tabindex="-1"])') ?? heading)?.focus();
  };

  // A form not yet created whose program went inactive, or a QAS with no active program, can start nothing.
  // @spec UI-SCORE-CALL-025
  const notCreated = queueRef.current.confirmed.id === null && !record;
  const inactiveNotice = !notCreated
    ? null
    : programs.length === 0 && !programCode
      ? NO_ACTIVE_PROGRAM
      : programCode && draft.config?.programCode === programCode && draft.config.programStatus === 'inactive'
        ? `${draft.config.programName ?? programLabel(programCode, allPrograms)} is inactive; no new evaluation can start.`
        : null;
  const locked = switched || Boolean(inactiveNotice);
  // Nothing is sent while the merge view is open (UI-SCORE-MERGE-009).
  const saveDisabled = locked || Boolean(drift) || Boolean(merge);
  // The review step scores against the configuration; a save sends only typed paths (UI-SCORE-DRIFT-024).
  const reviewDisabled = saveDisabled || configPending;
  const onKeyDown = (event) => {
    const mod = event.ctrlKey || event.metaKey;
    // The browser's Save Page never runs inside the form, UserSwitched included (UI-SCORE-KEY-019).
    if (mod && (event.key === 's' || event.key === 'S')) {
      event.preventDefault();
      if (!saveDisabled) save();
      return;
    }
    if (mod && event.key === 'Enter') {
      event.preventDefault();
      if (!reviewDisabled) reviewAndSubmit();
      return;
    }
    if (switched) return;
    const target = event.target;
    // Single keys: inside the form region only, never in a text field or a dialog, and only while the switch is on.
    if (mod || event.altKey || !regionRef.current?.contains(target) || isTextTarget(target) || target.closest?.('[role="dialog"]')) return;
    if (readStored(SHORTCUTS_KEY) === 'off') return;
    const key = event.key;
    if (key === 'f' || key === 'F') return (event.preventDefault(), focusFlags());
    if (key === '?') return (event.preventDefault(), setSheetOpen(true));
    const code = target.closest?.('[data-rubric-code]')?.getAttribute('data-rubric-code');
    if (!code || !rubrics.some((r) => r.code === code)) return;
    const at = rubrics.findIndex((r) => r.code === code);
    if (/^[1-5]$/.test(key)) return (event.preventDefault(), rateByKey(code, Number(key)));
    if (key === '0' || key === 'n' || key === 'N') return (event.preventDefault(), rateByKey(code, NA_RATING));
    if ((key === 'j' || key === 'J') && rubrics[at + 1]) return (event.preventDefault(), focusRubric(rubrics[at + 1].code));
    if ((key === 'k' || key === 'K') && at > 0) return (event.preventDefault(), focusRubric(rubrics[at - 1].code));
    if (key === 'e' || key === 'E') return (event.preventDefault(), reveal(code, 'evidenceTimestamp'));
    if (key === 'c' || key === 'C') return (event.preventDefault(), reveal(code, 'comment'));
  };

  // ---- what the sections receive
  const q = queueRef.current;
  const isCreated = q.confirmed.id !== null;
  const attempt = record?.activeAttempt && STAGE_TYPES.includes(record.activeAttempt.stageType) ? record.activeAttempt : null;
  const program = allPrograms.find((p) => p.code === programCode);
  const timezone = isCreated ? content.timezone : programZone(programCode);
  const slaStarted = attempt ? { startedAtIso: attempt.startedAtIso, deadlineIso: attempt.deadlineIso, timeZone: displayTimeZone({ attempt }, bootstrap) } : null;
  const reviewOpen = query?.step === 'review';
  const severity = previewScore(content, config).severity;
  const overallRequired = severity === 'high' || severity === 'critical';
  const driftBlocked = Boolean(drift);
  const configHint = draft.status === 'loading' ? CONFIG_PENDING_HINT : CONFIG_FAILED_HINT;
  const offered = new Set((config?.offeredFlags ?? NONE).map((f) => f.code));
  const rubricCodes = new Set(rubrics.map((r) => r.code));
  // Every removed item stays a read-only row for the life of the instance, input or not, so acknowledging and the
  // drift-apply save (which drops its content) keep its PreservedText until the user dismisses it.
  const retiredItems = [...retired.values()];
  const retiredRubrics = retiredItems.filter((r) => r.kind === 'rubric' && !rubricCodes.has(r.code));
  const reworkRubrics = new Set(rework ? (latestReturn(record)?.reworkTargets ?? NONE).map(rubricCodeOf) : NONE);
  const retiredFlags = retiredItems.filter((f) => f.kind === 'flag' && !offered.has(f.code)).map((f) => ({ code: f.code, name: f.name, flag: f.entry }));

  const blocked = q.blocked;
  const saveState = {
    kind: blocked ? 'blocked' : q.failure ? 'failed' : q.inFlight || q.pending.save || q.pending.submit ? 'saving' : dirty ? 'dirty' : savedAtIso ? 'saved' : 'clean',
    savedAtIso,
    timeZone: orgZone,
    message: blocked?.error?.message ?? saveNotice ?? q.failure?.message ?? null,
    requestId: blocked?.error?.requestId ?? q.failure?.requestId ?? null,
    canDiscard: Boolean(blocked) && blocked.action !== 'create',
  };

  const removedNow = drift?.removed ?? NONE;
  useEffect(() => {
    const fresh = removedNow.filter((item) => !retired.has(`${item.kind}:${item.code}`));
    if (fresh.length === 0) return;
    setRetired((old) => {
      const next = new Map(old);
      for (const item of fresh) {
        const held = item.kind === 'rubric' ? contentRef.current.results : contentRef.current.flags;
        next.set(`${item.kind}:${item.code}`, { kind: item.kind, code: item.code, name: item.name, entry: held?.[item.code] ?? null });
      }
      return next;
    });
  }, [removedNow, retired]);

  // At the review step the preview runs again once the drift-apply save succeeded (UI-SCORE-DRIFT-017).
  const acknowledgeDrift = () => {
    const { applySave } = draft.acknowledge();
    const inStep = routeRef.current.query?.step === 'review';
    if (applySave) {
      if (inStep) waiters.current.push({ resolve: () => alive.current && runPreview(), reject: () => {} });
      dispatch({ type: 'save', form: formNow(), force: true });
    } else if (inStep) runPreview();
  };

  /** A merge value as text: a Care Navigator or encounter type by name, a selected flag, "Empty". */
  const mergeValue = (path, value) => {
    if (value === null || value === undefined || value === '') return 'Empty';
    if (path === 'careNavigatorId') return config?.careNavigators?.find((c) => c.careNavigatorId === value)?.name ?? String(value);
    if (path === 'encounterTypeId') return config?.encounterTypes?.find((e) => e.encounterTypeId === value)?.label ?? String(value);
    if (path.endsWith('.rating') && value === NA_RATING) return 'N/A';
    return typeof value === 'object' ? 'Selected' : String(value);
  };

  // The review step's inputs and state (Pre-Submission Review).
  const stepPreview = review?.preview ?? null;
  const driftPending = Boolean(neverSubmitted && stepPreview?.configRevision && draft.pinnedRevision && stepPreview.configRevision !== draft.pinnedRevision);
  const stepBlocked = blocked && completesStage(blocked) ? { message: blocked.error?.message ?? null, requestId: blocked.error?.requestId ?? null } : null;

  return (
    <>
      {reviewOpen ? (
        <ReviewStep
          record={record}
          programCode={programCode}
          review={review ?? { status: 'loading', preview: null }}
          drift={drift ? <DriftNotice drift={drift} acknowledged={false} onAcknowledge={acknowledgeDrift} disabled={switched} /> : null}
          driftPending={driftPending}
          initialInputs={reviewInputs.current}
          onInputs={setInputs}
          issue={submitIssue}
          sending={Boolean((q.inFlight && completesStage(q.inFlight)) || q.pending.submit) || switched}
          blocked={stepBlocked}
          onRetry={() => blocked && boot.intents.retry(blocked.key).promise?.catch?.(() => {})}
          onDiscard={() => blocked && boot.intents.discard(blocked.key)}
          onBack={closeStep}
          onFix={fixIssue}
          onSubmit={submitReview}
        />
      ) : null}
    <div
      ref={regionRef}
      {...{ [SHORTCUT_REGION_ATTR]: '' }}
      data-slot="scoring-workspace"
      hidden={reviewOpen}
      onKeyDown={onKeyDown}
      className="grid gap-6 pb-16 lg:grid-cols-[minmax(0,65fr)_minmax(360px,35fr)] lg:items-start lg:pb-0"
    >
      <div className="flex min-w-0 flex-col gap-6">
        {rework ? <ReworkBanner record={record} bootstrap={bootstrap} timeZone={timezone} /> : null}
        {inactiveNotice ? <Banner variant="warning" title={inactiveNotice} /> : null}
        {formError ? (
          <Banner variant="danger" title="The review could not be prepared">
            {formError.message}
            {formError.requestId ? <RequestId requestId={formError.requestId} className="justify-start" /> : null}
          </Banner>
        ) : null}
        {preserved ? (
          <div className="flex flex-col gap-3">
            <Banner variant="warning">{preserved.message}</Banner>
            <PreservedText
              title={`Your text for ${label}`}
              text={preserved.text}
              onDismiss={() => {
                setPreserved(null);
                // The step's text was copyable here; clearing it releases the record (UI-SCORE-SUBMIT-019).
                setInputs(NO_INPUTS);
              }}
            />
          </div>
        ) : null}
        {theirsMarks.length > 0 ? (
          <Banner variant="info" title="Fields taken from the other change">
            <ul className="flex flex-col gap-1">
              {theirsMarks.map((path) => (
                <li key={path} id={markId(path)}>
                  {`${mergeLabel(path)}: ${UPDATED_MARK}`}
                </li>
              ))}
            </ul>
          </Banner>
        ) : null}
        <CallDetails
          created={isCreated}
          programs={programs.map(({ code, name }) => ({ code, name }))}
          programCode={programCode}
          programName={program?.name ?? record?.programNameSnapshot ?? programCode}
          config={draft.config}
          reworkTargets={rework ? (latestReturn(record)?.reworkTargets ?? NONE) : null}
          content={content}
          timezone={timezone}
          minEncounterDate={minEncounterDate}
          nowMs={Date.parse(now)}
          slaStarted={slaStarted}
          errors={errors}
          disabled={locked}
          onChange={changeCall}
          onProgramChange={changeProgram}
          duplicate={{
            active: !reviewOpen && !switched,
            evaluationId: q.confirmed.id,
            contentPatch: isCreated ? patchOf(content, q.confirmed.content) : wholeContentOf(content),
            preview: postPreview,
          }}
        />
        {configPending ? (
          <ConfigPlaceholder
            loading={draft.status === 'loading'}
            error={draft.error}
            programName={program?.name ?? record?.programNameSnapshot ?? programCode}
            onRetry={draft.reload}
          />
        ) : (
          <>
            <FlagsSection
              offeredFlags={config?.offeredFlags ?? NONE}
              flags={content.flags ?? EMPTY}
              programCode={programCode}
              snippets={snippets}
              errors={errors}
              onChange={changeFlags}
              disabled={locked}
              retiredFlags={retiredFlags}
            />
            <DriftNotice drift={drift} acknowledged={false} onAcknowledge={acknowledgeDrift} disabled={locked} />
            <div id="rubric-list" className="flex flex-col">
              {rubrics.map((rubric) => (
                <RubricRow
                  key={rubric.code}
                  rubric={rubric}
                  flagged={reworkRubrics.has(rubric.code)}
                  result={content.results?.[rubric.code] ?? null}
                  programCode={programCode}
                  snippets={snippets}
                  errors={errors}
                  noteOpen={Boolean(notes[rubric.code])}
                  onOpenNote={() => setNotes((n) => ({ ...n, [rubric.code]: true }))}
                  onChange={(patch) => changeResult(rubric.code, patch)}
                  disabled={locked}
                />
              ))}
              {retiredRubrics.map((r) => (
                <RubricRow key={`retired-${r.code}`} rubric={{ code: r.code, name: r.name ?? r.code }} result={r.entry} programCode={programCode} retired disabled={switched} />
              ))}
            </div>
          </>
        )}
        <Field
          id={fieldIdForPath('content.overallComment')}
          label="Overall comment"
          required={overallRequired}
          hint={<span className={overallRequired ? 'font-medium text-text' : undefined}>{OVERALL_HINT}</span>}
          error={errors[fieldIdForPath('content.overallComment')]}
        >
          <Textarea value={content.overallComment ?? ''} maxLength={TEXT_LIMIT} disabled={locked} onChange={(event) => changeCall({ overallComment: event.target.value })} />
        </Field>
        {record ? <HistoryDisclosure record={record} now={now} focusTimeline={query?.focus === 'timeline'} /> : null}
      </div>
      <div className="min-w-0 lg:sticky lg:top-20">
        <ScorePanel
          content={content}
          config={config}
          configStatus={configPending ? draft.status : null}
          activeAttempt={attempt}
          now={now}
          saveState={saveState}
          issues={issues}
          disabled={{ save: saveDisabled, review: reviewDisabled, hint: locked ? null : driftBlocked ? DRIFT_HINT : configPending ? configHint : null }}
          onSave={save}
          onReview={reviewAndSubmit}
          onShowConfig={configPending ? () => document.getElementById(CONFIG_PLACE_ID)?.scrollIntoView?.({ block: 'center' }) : null}
          onRetry={() => blocked && boot.intents.retry(blocked.key).promise?.catch?.(() => {})}
          onDiscard={() => blocked && boot.intents.discard(blocked.key)}
          onShortcuts={() => setSheetOpen(true)}
        />
      </div>
      <ShortcutSheet open={sheetOpen} onOpenChange={setSheetOpen} />
      {merge ? <ConflictMerge result={merge.result} labels={mergeLabel} format={mergeValue} onApply={applyMerge} onCancel={() => setMerge(null)} /> : null}
    </div>
    </>
  );
}

/** What stands in for the flags and rubrics until the first draft configuration arrives, or when that read failed. */
// @spec UI-SCORE-DRIFT-022, UI-SCORE-DRIFT-023, UI-SCORE-DRIFT-025
function ConfigPlaceholder({ loading, error, programName, onRetry }) {
  if (!loading) {
    return (
      <div id={CONFIG_PLACE_ID}>
        <EmptyState
          variant="error"
          title={`The scoring configuration for ${programName} did not load.`}
          error={{ message: error?.message, details: { requestId: error?.requestId ?? undefined } }}
          onRetry={onRetry}
        />
      </div>
    );
  }
  return (
    <div id={CONFIG_PLACE_ID} className="flex flex-col gap-4">
      <span role="status" className="sr-only">
        Loading the scoring configuration
      </span>
      {loading ? <Skeleton className="h-24" /> : null}
      {loading ? <Skeleton className="h-40" /> : null}
      {loading ? <Skeleton className="h-40" /> : null}
    </div>
  );
}
