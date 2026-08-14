// The scoring form's score panel (scoring-form design, Score Panel; Layout:
// the narrow sticky bottom bar; Write Queue: the save-state indicator;
// Validation and Errors: the issue links). ScoringForm places it in the right
// column and feeds it; the panel computes the preview itself from the content
// and the latest fetched draft configuration with the shared domain
// functions, never from the record's stored score (DATA-DOMAIN-009).
//
//   ScorePanel({ content, config, activeAttempt, now, saveState, issues,
//     completionOnly, disabled, onSave, onReview, onRetry, onDiscard,
//     onCopyRequestId, onShortcuts, configStatus, onShowConfig })
//     saveState { kind: 'clean' | 'dirty' | 'saving' | 'saved' | 'blocked' | 'failed',
//       savedAtIso, timeZone, message, requestId, canDiscard }
//     issues    null (neutral completion facts) | [{ path, fieldId, message }]
//     disabled  { save, review, hint }
//     configStatus  null, or 'loading' | 'failed' while no draft configuration has arrived
//     onShowConfig  null, or what the bar's unavailable Review does: scroll to the configuration's place

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronUp } from 'lucide-react';

import { classifyScore } from '../domain/classification.js';
import { computeWeightedScore, isNumericRating } from '../domain/scoring.js';
import { computeEffectiveSeverity } from '../domain/sla.js';
import { Button } from '../ui/Button.jsx';
import { ClassificationBadge } from '../ui/ClassificationBadge.jsx';
import { cn } from '../ui/cn.js';
import { FlagTag } from '../ui/FlagTag.jsx';
import { formatDateTime, formatScore } from '../ui/format.js';
import { CLASSIFICATION_LABELS, CONTENT_FIELD_LABELS, CONTENT_ITEM_FIELD_LABELS, label } from '../ui/labels.js';
import { copyToClipboard } from '../ui/PreservedText.jsx';
import { SeverityBadge } from '../ui/SeverityBadge.jsx';
import { Skeleton } from '../ui/Skeleton.jsx';
import { ThresholdBand } from '../ui/ThresholdBand.jsx';
import { SlaChip } from '../ui/SlaChip.jsx';
import { serverNowMs } from '../data/status.js';
import { useShellBoot } from '../shell/NotificationBell.jsx';

export const ALL_NA_TEXT = 'All rubrics are N/A; rate at least one to submit';
const SCORE_LOADING = 'Loading the score';
const SCORE_UNAVAILABLE = 'Score unavailable';
const WIDE_QUERY = '(min-width: 1024px)';
const ANNOUNCE_EVERY_MS = 1000;
const MINUTE_MS = 60000;
const QAS_STAGES = new Set(['qas_submission', 'qas_rework']);

function plural(n, one, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * The live preview of `content` under `config`: score, classification and
 * effective severity from the shared functions, the null score passed to
 * classifyScore unchanged (EVAL-FORM-016).
 */
// @spec EVAL-FORM-001, EVAL-FORM-008, EVAL-FORM-010, EVAL-FORM-011, EVAL-FORM-012, EVAL-FORM-015, EVAL-FORM-016, DATA-DOMAIN-009, UI-SCORE-FLAG-008, UI-SCORE-PANEL-024
export function previewScore(content, config) {
  const rubrics = config?.rubrics ?? [];
  const results = content?.results ?? {};
  const { score, scoredCount } = computeWeightedScore(rubrics, results);
  const classification = config ? classifyScore(config.classificationBands, score) : null;
  const total = rubrics.length;
  const anyNumeric = rubrics.some((r) => isNumericRating(results[r.code]?.rating));
  const offered = new Map((config?.offeredFlags ?? []).map((f) => [f.code, f]));
  const selected = Object.entries(content?.flags ?? {}).filter(([, flag]) => flag);
  const severityFlags = {};
  for (const [code] of selected) {
    const flag = offered.get(code);
    if (flag) severityFlags[code] = { kind: flag.kind, severity: flag.severity };
  }
  const flagCount = Object.keys(severityFlags).length;
  // Without a classification the flags alone decide; meets_standard is the lowest rank, so it adds nothing.
  const severity =
    classification === null && flagCount === 0
      ? null
      : computeEffectiveSeverity({ scoreClassification: classification ?? 'meets_standard', content: { flags: severityFlags } });
  const criticalFailure = Object.values(severityFlags).some((f) => f.kind === 'critical_failure');
  return {
    score,
    classification,
    severity,
    criticalFailure,
    rated: scoredCount,
    total,
    complete: total > 0 && scoredCount === total,
    allNa: total > 0 && scoredCount === total && !anyNumeric,
    selectedFlags: selected.map(([code, flag]) => ({
      code,
      name: offered.get(code)?.name ?? flag.nameSnapshot ?? null,
      kind: offered.get(code)?.kind ?? flag.kind ?? null,
    })),
  };
}

/** The issue's field words ("L3 rating", "MRN"), or null for a path with no known field. */
export function issueLabel(path) {
  const row = /^content\.(results|flags)\.([^.]+)\.([^.]+)$/.exec(path ?? '');
  if (row) return `${row[2]} ${Object.hasOwn(CONTENT_ITEM_FIELD_LABELS, row[3]) ? label(CONTENT_ITEM_FIELD_LABELS, row[3]) : row[3]}`;
  if (path === 'content.results') return 'Rubrics';
  if (path === 'programCode') return 'Program';
  const field = /^content\.([^.]+)$/.exec(path ?? '');
  return field && Object.hasOwn(CONTENT_FIELD_LABELS, field[1]) ? label(CONTENT_FIELD_LABELS, field[1]) : null;
}

/** Move focus to the field `fieldId` names: the element itself when focusable, else its first control. */
export function focusField(fieldId) {
  let el = document.getElementById(fieldId);
  if (!el) return;
  // The rubric list's first rating group, whose ID ends in -rating (fieldPaths.js).
  if (fieldId === 'rubric-list') el = el.querySelector('[id^="rubric-"][id$="-rating"]') ?? el;
  const focusable = el.matches('input, textarea, select, button, a[href], [tabindex]:not([tabindex="-1"])');
  const target = focusable
    ? el
    : (el.querySelector('button[data-state="checked"], input:checked') ??
      el.querySelector('input, textarea, select, button, [tabindex]:not([tabindex="-1"])') ??
      el);
  target.focus();
}

function useIsWide() {
  const read = () => (typeof window.matchMedia === 'function' ? window.matchMedia(WIDE_QUERY).matches : true);
  const [wide, setWide] = useState(read);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const list = window.matchMedia(WIDE_QUERY);
    const update = () => setWide(list.matches);
    update();
    list.addEventListener?.('change', update);
    return () => list.removeEventListener?.('change', update);
  }, []);
  return wide;
}

/** `text` for a polite live region, changed at most once per second; the first ready text is the baseline. */
function useThrottledAnnouncement(text, ready) {
  const [announced, setAnnounced] = useState('');
  const baseline = useRef(null);
  const lastAt = useRef(-Infinity);
  const timer = useRef(null);
  useEffect(() => {
    if (!ready) return;
    if (baseline.current === null) {
      baseline.current = text;
      return;
    }
    clearTimeout(timer.current);
    const fire = () => {
      lastAt.current = Date.now();
      setAnnounced(text);
    };
    const wait = lastAt.current + ANNOUNCE_EVERY_MS - Date.now();
    if (wait <= 0) fire();
    else timer.current = setTimeout(fire, wait);
  }, [text, ready]);
  useEffect(() => () => clearTimeout(timer.current), []);
  return announced;
}

function ProgressRing({ rated, total }) {
  const r = 14;
  const length = 2 * Math.PI * r;
  const done = total > 0 ? rated / total : 0;
  return (
    <svg viewBox="0 0 36 36" className="size-9 shrink-0 -rotate-90" aria-hidden="true" focusable="false">
      <circle cx="18" cy="18" r={r} fill="none" strokeWidth="4" className="stroke-border" />
      <circle cx="18" cy="18" r={r} fill="none" strokeWidth="4" strokeLinecap="round" className="stroke-brand" strokeDasharray={`${done * length} ${length}`} />
    </svg>
  );
}

/** The SLA row: a live SlaChip for the open QAS-stage attempt, or "SLA not started" (G80: id `sla`). */
// @spec UI-SCORE-PANEL-015, UI-SCORE-PANEL-016, SLA-UI-001, SLA-UI-002, SLA-UI-003, EVAL-CREATE-023
function SlaRow({ attempt }) {
  const offsetMs = useShellBoot().snapshot?.liveStatus?.serverOffsetMs ?? 0;
  const [tick, setTick] = useState(0);
  const { dueSoonAtIso, deadlineIso, followUpAtIso } = attempt ?? {};
  // The chip reads whole minutes counted to the deadline: re-render on each such minute and just after
  // each state boundary (a deadline still reads due soon at its own instant). The delay is taken when
  // the timer is set, so a late effect never shifts it.
  useEffect(() => {
    if (!deadlineIso) return undefined;
    const nowMs = serverNowMs({ serverOffsetMs: offsetMs });
    const deadlineMs = Date.parse(deadlineIso);
    const nextBoundary = [dueSoonAtIso, deadlineIso, followUpAtIso]
      .map((iso) => Date.parse(iso ?? '') + 1)
      .filter((ms) => ms > nowMs)
      .sort((a, b) => a - b)[0];
    const toMinute = Number.isFinite(deadlineMs) ? ((((deadlineMs - nowMs) % MINUTE_MS) + MINUTE_MS) % MINUTE_MS) || MINUTE_MS : MINUTE_MS;
    const delay = Math.max(1, Math.min(toMinute, Number.isFinite(nextBoundary) ? nextBoundary - nowMs : MINUTE_MS));
    const timer = setTimeout(() => setTick((n) => n + 1), delay);
    return () => clearTimeout(timer);
  }, [dueSoonAtIso, deadlineIso, followUpAtIso, offsetMs, tick]);
  const now = new Date(serverNowMs({ serverOffsetMs: offsetMs })).toISOString();
  return (
    <div id="sla" data-slot="score-panel-sla" className="flex items-center gap-2 text-sm">
      {attempt ? (
        <>
          <span className="text-muted">SLA</span>
          <SlaChip attempt={attempt} now={now} />
        </>
      ) : (
        <span className="text-muted">SLA not started</span>
      )}
    </div>
  );
}

function SaveState({ saveState, onRetry, onDiscard, onCopyRequestId }) {
  const { kind = 'clean', savedAtIso = null, timeZone, message, requestId, canDiscard } = saveState ?? {};
  const savedText = savedAtIso ? `Draft saved ${formatDateTime(savedAtIso, { timeZone, variant: 'time' })}` : '';
  const text =
    kind === 'dirty'
      ? 'Unsaved changes'
      : kind === 'saving'
        ? 'Saving'
        : kind === 'blocked' || kind === 'failed'
          ? 'Not saved'
          : kind === 'saved'
            ? savedText || 'Draft saved'
            : savedText;
  const notSaved = kind === 'blocked' || kind === 'failed';
  const copy = () => (onCopyRequestId ? onCopyRequestId(requestId) : copyToClipboard(requestId));
  return (
    <div data-slot="score-panel-save-state" hidden={!text && !notSaved} className="flex flex-col gap-2 text-sm">
      <p role="status" className={cn(notSaved ? 'font-medium text-status-danger-fg' : 'text-muted')}>
        {text}
        {notSaved && message ? <span className="block font-normal text-text">{message}</span> : null}
      </p>
      {notSaved ? (
        <div className="flex flex-wrap gap-2">
          {kind === 'blocked' ? (
            <Button size={32} variant="secondary" onClick={onRetry}>
              Retry
            </Button>
          ) : null}
          {kind === 'blocked' && canDiscard ? (
            <Button size={32} variant="ghost" onClick={onDiscard}>
              Discard
            </Button>
          ) : null}
          {requestId ? (
            <Button size={32} variant="ghost" onClick={copy}>
              Copy request ID
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function Issues({ preview, issues, completionOnly }) {
  if (!Array.isArray(issues) || completionOnly) {
    const unrated = preview.total - preview.rated;
    return (
      <div data-slot="score-panel-issues" className="text-sm text-muted">
        {unrated > 0 ? plural(unrated, 'rubric') + ' unrated' : preview.total > 0 ? 'All rubrics rated' : null}
      </div>
    );
  }
  return (
    <div data-slot="score-panel-issues" className="flex flex-col gap-1 text-sm">
      <p className={cn('font-medium', issues.length > 0 ? 'text-status-danger-fg' : 'text-muted')}>
        {issues.length > 0 ? plural(issues.length, 'issue') : 'No issues'}
      </p>{' '}
      {issues.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {issues.map((issue) => {
            const words = issueLabel(issue.path);
            const text = words ? `${words}: ${issue.message}` : issue.message;
            return (
              <li key={issue.path}>
                {issue.fieldId ? (
                  <a
                    href={`#${issue.fieldId}`}
                    className="text-brand underline underline-offset-4 hover:decoration-2"
                    onClick={(event) => {
                      // A hash link would change the route: move focus instead.
                      event.preventDefault();
                      focusField(issue.fieldId);
                    }}
                  >
                    {text}
                  </a>
                ) : (
                  <span>{text}</span>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

function ActionButton({ disabled, hint, ...props }) {
  if (disabled && hint) return <Button disabledReason={hint} {...props} />;
  return <Button disabled={Boolean(disabled)} {...props} />;
}

/** The bar's one-line reading: "77.4% · Medium (provisional) · 7/10". */
function barReading(preview) {
  const progress = `${preview.rated}/${preview.total}`;
  if (preview.allNa) return `All rubrics N/A · ${progress}`;
  if (preview.score === null) return `Not scored · ${progress}`;
  const word = preview.classification ? ` · ${label(CLASSIFICATION_LABELS, preview.classification)}${preview.complete ? '' : ' (provisional)'}` : '';
  return `${formatScore(preview.score)}${word} · ${progress}`;
}

/**
 * The score panel `aside` (id `summary`, G80) and, below 1024 px, the sticky
 * bottom bar that expands it.
 */
// @spec UI-SCORE-PANEL-001, UI-SCORE-PANEL-002, UI-SCORE-PANEL-003, UI-SCORE-PANEL-004, UI-SCORE-PANEL-005, UI-SCORE-PANEL-006
// @spec UI-SCORE-PANEL-007, UI-SCORE-PANEL-008, UI-SCORE-PANEL-009, UI-SCORE-PANEL-010, UI-SCORE-PANEL-011, UI-SCORE-PANEL-012
// @spec UI-SCORE-PANEL-013, UI-SCORE-PANEL-014, UI-SCORE-PANEL-017, UI-SCORE-PANEL-018, UI-SCORE-PANEL-019, UI-SCORE-PANEL-020
// @spec UI-SCORE-PANEL-021, UI-SCORE-PANEL-022, UI-SCORE-PANEL-023, UI-SCORE-LAYOUT-005, UI-SCORE-LAYOUT-006, UI-DS-A11Y-016
// @spec UI-SCORE-DRIFT-012, UI-SCORE-DRIFT-014, UI-SCORE-DRIFT-019, UI-SCORE-PANEL-025, UI-SCORE-PANEL-026, UI-SCORE-PANEL-027
// @spec UI-SCORE-DRIFT-024, UI-SCORE-DRIFT-026, UI-SCORE-PANEL-028, UI-SCORE-PANEL-029
export function ScorePanel({
  content,
  config,
  activeAttempt = null,
  saveState,
  issues = null,
  completionOnly = false,
  disabled = {},
  onSave,
  onReview,
  onRetry,
  onDiscard,
  onCopyRequestId,
  onShortcuts,
  configStatus = null,
  onShowConfig = null,
}) {
  const barHintId = useId();
  // No draft configuration yet: nothing to score against, so no count and no "Not scored".
  const loading = configStatus === 'loading';
  const unavailable = configStatus !== null && !loading;
  const preview = useMemo(() => previewScore(content, config), [content, config]);
  const wide = useIsWide();
  const [expanded, setExpanded] = useState(false);
  const [barHeight, setBarHeight] = useState(0);
  const barRef = useRef(null);
  const attempt = QAS_STAGES.has(activeAttempt?.stageType) ? activeAttempt : null;
  const hint = disabled?.hint ?? null;

  const scoreText = preview.allNa ? ALL_NA_TEXT : preview.score === null ? 'Not scored' : formatScore(preview.score);
  const classificationWord = preview.classification ? label(CLASSIFICATION_LABELS, preview.classification) : null;
  const announcement = useThrottledAnnouncement(
    `Score ${scoreText}${classificationWord ? `, ${classificationWord}` : ''}${preview.score !== null && !preview.complete ? ', provisional' : ''}.`,
    Boolean(config),
  );

  // The page scrolls content clear of the fixed bar (UI-DS-A11Y-016).
  useLayoutEffect(() => {
    if (wide) return undefined;
    const bar = barRef.current;
    const root = document.documentElement;
    const apply = () => {
      const height = bar?.getBoundingClientRect().height ?? 0;
      setBarHeight(height);
      root.style.scrollPaddingBottom = `${height}px`;
    };
    apply();
    const observer = typeof ResizeObserver === 'function' && bar ? new ResizeObserver(apply) : null;
    observer?.observe(bar);
    return () => {
      observer?.disconnect();
      root.style.scrollPaddingBottom = '';
    };
  }, [wide]);

  const provisional = preview.score !== null && !preview.complete;

  return (
    <>
      <aside
        id="summary"
        aria-label="Score summary"
        hidden={!wide && !expanded}
        className={cn(
          'flex flex-col gap-4 rounded-lg border bg-surface p-4',
          wide ? 'sticky top-20 max-h-[calc(100vh-6rem)] overflow-y-auto' : 'fixed inset-x-0 z-30 max-h-[70vh] overflow-y-auto rounded-b-none shadow-e3',
        )}
        style={wide ? undefined : { bottom: barHeight }}
      >
        <div data-slot="score-panel-progress" className="flex items-center gap-3 text-sm">
          {loading ? <Skeleton className="h-6 w-40" /> : null}
          {unavailable ? <span className="text-muted">{SCORE_UNAVAILABLE}</span> : null}
          {configStatus === null ? (
            <>
              <ProgressRing rated={preview.rated} total={preview.total} />
              <span>{`${preview.rated} of ${preview.total} rated`}</span>
            </>
          ) : null}
        </div>

        <div data-slot="score-panel-score" className="flex flex-wrap items-baseline gap-2">
          {loading ? <Skeleton className="h-8 w-24" /> : null}
          {configStatus === null ? (
            <span className={cn(preview.score === null ? 'text-sm text-muted' : 'text-2xl font-semibold tabular-nums')}>{scoreText}</span>
          ) : null}
          {provisional ? <span className="text-xs text-muted">Provisional</span> : null}
        </div>

        {/* While "Not scored" the classification and severity parts are left out, reserving no space (UI-SCORE-PANEL-029). */}
        {preview.classification ? (
          <div data-slot="score-panel-classification" className="flex flex-wrap items-center gap-2">
            <ClassificationBadge classification={preview.classification} score={preview.score} />
            {provisional ? <span className="text-xs text-muted">Provisional</span> : null}
          </div>
        ) : null}

        {/* The severity shows only where it adds to the classification badge: a flag raised it, nothing is rated yet, or a Critical Failure overrides it (UI-SCORE-PANEL-011). */}
        {preview.severity && (preview.severity !== preview.classification || preview.criticalFailure) ? (
          <div data-slot="score-panel-severity">
            <SeverityBadge severity={preview.severity} criticalFailureOverride={preview.criticalFailure} />
          </div>
        ) : null}

        {config?.classificationBands?.length ? (
          <div data-slot="score-panel-bands">
            <ThresholdBand bands={config.classificationBands} score={preview.score} />
          </div>
        ) : null}

        <div data-slot="score-panel-flags" className="flex flex-wrap gap-1">
          {preview.selectedFlags.length > 0 ? (
            preview.selectedFlags.map((flag) => <FlagTag key={flag.code} code={flag.code} name={flag.name} kind={flag.kind} />)
          ) : (
            <span className="text-sm text-muted">No flags selected</span>
          )}
        </div>

        <SlaRow attempt={attempt} />

        <Issues preview={preview} issues={issues} completionOnly={completionOnly} />

        <SaveState saveState={saveState} onRetry={onRetry} onDiscard={onDiscard} onCopyRequestId={onCopyRequestId} />

        <div data-slot="score-panel-actions" className="flex flex-col gap-2">
          <ActionButton variant="secondary" disabled={disabled?.save} hint={hint} onClick={onSave}>
            Save draft
          </ActionButton>
          <ActionButton variant="primary" disabled={disabled?.review} hint={hint} onClick={onReview}>
            Review and submit
          </ActionButton>
          {hint && (disabled?.save || disabled?.review) ? (
            <p aria-hidden="true" className="text-sm text-muted">
              {hint}
            </p>
          ) : null}
        </div>

        {onShortcuts ? (
          <Button variant="link" size={32} className="self-start" onClick={onShortcuts}>
            Keyboard shortcuts
          </Button>
        ) : null}
      </aside>

      {/* Outside the aside, which is hidden below 1024 px until expanded. */}
      <div aria-live="polite" className="sr-only">
        {announcement}
      </div>

      {wide ? null : (
        <div ref={barRef} data-slot="score-bar" className="fixed inset-x-0 bottom-0 z-30 flex items-center gap-2 border-t bg-surface px-4 py-2">
          <Button
            variant="ghost"
            size={40}
            aria-expanded={expanded}
            aria-controls="summary"
            onClick={() => setExpanded((open) => !open)}
            className="h-auto min-h-10 min-w-0 flex-1 shrink justify-start px-0 text-left font-normal hover:bg-transparent"
          >
            <span className="truncate tabular-nums">{loading ? SCORE_LOADING : unavailable ? SCORE_UNAVAILABLE : barReading(preview)}</span>
            <span className="sr-only"> Score summary</span>
            <ChevronUp aria-hidden="true" focusable="false" className={cn('size-4 shrink-0 transition-transform', expanded && 'rotate-180')} />
          </Button>
          {disabled?.review && onShowConfig ? (
            // Unavailable but focusable: activating it brings the configuration's skeleton or Retry into view.
            <>
              <Button size={36} variant="primary" aria-disabled="true" aria-describedby={hint ? barHintId : undefined} onClick={onShowConfig}>
                Review
              </Button>
              <span id={barHintId} hidden>
                {hint}
              </span>
            </>
          ) : (
            <ActionButton size={36} variant="primary" disabled={disabled?.review} hint={hint} onClick={onReview}>
              Review
            </ActionButton>
          )}
        </div>
      )}
    </>
  );
}
