// One rubric row of the scoring form (scoring-form design, Rubric Rows,
// Snippets in Comment Fields, Configuration Drift): the h3 with code and
// name, the weight and description, the "Rating guide" disclosure from
// MDATA, the rating radiogroup (5, 4, 3, 2, 1, N/A, the guidance in each
// segment's name, one brand fill for every value), and the progressive
// fields: evidence timestamp and comment (required on 1 or 2), the N/A
// justification, "+ Add note". The comment offers the snippet picker. A
// drift-removed rubric renders read-only with its typed text preserved.
//
// The rating control is built on the Radix RadioGroup the design system's
// SegmentedControl wraps, because that primitive has neither the brand fill
// nor the 40 by 36 px segment the design asks for here.
import { useEffect, useId, useRef, useState } from 'react';
import { RadioGroup as RadioGroupPrimitive } from 'radix-ui';

import { NA_RATING } from '../domain/scoring.js';
import { Button, Field, Input, PreservedText, Textarea } from '../ui/index.js';
import { ReworkTag } from '../evaluation/RecordColumn.jsx';
import { cn } from '../ui/cn.js';
import { fieldIdForPath } from './fieldPaths.js';
import { isUneditedInsertion, placeholderHint, slashInsertFor, snippetsByIdFrom } from './snippetInsert.js';

export const LOW_RATING_HINT = 'Required for ratings of 1 or 2.';
export const NA_HINT = 'Say why the rubric does not apply, in at least 10 characters.';
export const EVIDENCE_HINT = 'e.g. 04:12 or 04:12-05:30';
export const EVIDENCE_FORMAT_HINT = 'This does not look like a time or a time range; it still saves.';
export const UNEDITED_HINT = 'Edit the inserted text to describe this call.';
export const RETIRED_TAG = 'No longer in this rubric';
const TEXT_LIMIT = 4000;
const EVIDENCE_LIMIT = 20;
const SEGMENTS = Object.freeze(['5', '4', '3', '2', '1', NA_RATING]);
// "04:12", "4:12", "1:04:12", or two of them as a range.
const TIME = String.raw`\d{1,2}:\d{2}(?::\d{2})?`;
const TIME_OR_RANGE = new RegExp(`^${TIME}(?:\\s*-\\s*${TIME})?$`);

const hasText = (value) => typeof value === 'string' && value.trim() !== '';
const blankToNull = (value) => (value === '' ? null : value);
const joinHints = (...hints) => hints.filter(Boolean).join(' ');

/** True when a non-empty evidence timestamp does not look like a time or a range (the non-blocking hint). */
export function evidenceLooksOff(value) {
  return hasText(value) && !TIME_OR_RANGE.test(value.trim());
}

function segmentLabel(value) {
  return value === NA_RATING ? 'N/A' : value;
}

function ratingValue(value) {
  return value === NA_RATING ? NA_RATING : Number(value);
}

/** The read-only row of a rubric the configuration no longer holds. */
function RetiredRubricRow({ rubric, result, disabled }) {
  const typed = [
    hasText(result?.evidenceTimestamp) ? `Evidence timestamp: ${result.evidenceTimestamp}` : null,
    hasText(result?.comment) ? `Comment: ${result.comment}` : null,
    hasText(result?.naJustification) ? `N/A justification: ${result.naJustification}` : null,
  ].filter(Boolean);
  const rating = result?.rating === null || result?.rating === undefined ? 'Not rated' : `Rated ${segmentLabel(String(result.rating))}`;
  return (
    <div data-rubric-code={rubric.code} className="flex flex-col gap-2 rounded-lg border border-dashed border-border p-4">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 className="text-h3">
          {rubric.code} {rubric.name}
        </h3>
        <span className="rounded border border-control px-2 py-1 text-xs leading-4 font-medium text-muted">{RETIRED_TAG}</span>
      </div>
      <p className="text-sm text-muted">{rating}</p>
      {typed.length > 0 && !disabled ? <PreservedText title={`Your text for ${rubric.code}`} text={typed.join('\n')} /> : null}
    </div>
  );
}

/**
 * @param {object} props
 * @param {{ code: string, name: string, weight: number, description?: string, ratingGuidance?: object }} props.rubric
 * @param {object|null} props.result the content's result for the rubric
 * @param {string} props.programCode
 * @param {object[]} props.snippets the bootstrap snippets
 * @param {Record<string, string>} props.errors field errors by field ID
 * @param {boolean} [props.noteOpen] "+ Add note" opened by the host (the N key)
 * @param {() => void} [props.onOpenNote]
 * @param {(patch: object) => void} props.onChange EVAL's per-field result patch
 * @param {(record: object) => void} [props.onSnippetRecord]
 * @param {boolean} [props.disabled]
 * @param {boolean} [props.retired] a drift-removed rubric, read-only
 * @param {boolean} [props.flagged] a rework target: tagged "Flagged for rework" and outlined
 * @spec UI-SCORE-RUBRIC-001, UI-SCORE-RUBRIC-003, UI-SCORE-RUBRIC-004, UI-SCORE-RUBRIC-005, UI-SCORE-RUBRIC-006, UI-SCORE-RUBRIC-007, UI-SCORE-RUBRIC-008, UI-SCORE-RUBRIC-009, UI-SCORE-RUBRIC-010
 * @spec UI-SCORE-RUBRIC-011, UI-SCORE-RUBRIC-012, UI-SCORE-RUBRIC-013, UI-SCORE-RUBRIC-014, UI-SCORE-RUBRIC-015, UI-SCORE-RUBRIC-016, UI-SCORE-RUBRIC-017, UI-SCORE-RUBRIC-018, UI-SCORE-RUBRIC-019
 * @spec UI-SCORE-RUBRIC-020, UI-SCORE-RUBRIC-021, UI-SCORE-RUBRIC-023, MDATA-RUB-014, UI-DS-FORM-007, UI-DS-FORM-030, UI-DS-A11Y-002, UI-DS-A11Y-006
 * @spec UI-SCORE-KEY-002, UI-SCORE-DRIFT-010, UI-SCORE-DRIFT-011, UI-SCORE-RUBRIC-026, UI-SCORE-RUBRIC-027
 * @spec UI-SCORE-RUBRIC-022, EVAL-REWORK-003
 * @spec UI-SCORE-SNIP-001, UI-SCORE-SNIP-002, UI-SCORE-SNIP-003, UI-SCORE-SNIP-005, UI-SCORE-SNIP-006, UI-SCORE-SNIP-007, UI-SCORE-SNIP-008, UI-SCORE-SNIP-009, UI-SCORE-SNIP-011
 */
export function RubricRow({ rubric, result, programCode, snippets = [], errors = {}, noteOpen = false, onOpenNote, onChange, onSnippetRecord, disabled = false, retired = false, flagged = false }) {
  const guideId = useId();
  const [guideOpen, setGuideOpen] = useState(false);
  // Once shown, a field stays for the life of the row, so clearing it while typing never hides it.
  const [noteShown, setNoteShown] = useState(false);
  const [naShown, setNaShown] = useState(false);
  const [focusNote, setFocusNote] = useState(false);
  const commentRef = useRef(null);

  useEffect(() => {
    if (focusNote && commentRef.current) {
      commentRef.current.focus();
      setFocusNote(false);
    }
  }, [focusNote]);

  const shownNow = !retired && (result?.rating === 1 || result?.rating === 2 || hasText(result?.comment) || hasText(result?.evidenceTimestamp));
  const naNow = !retired && (result?.rating === NA_RATING || hasText(result?.naJustification));
  useEffect(() => {
    if (shownNow) setNoteShown(true);
  }, [shownNow]);
  useEffect(() => {
    if (naNow) setNaShown(true);
  }, [naNow]);

  if (retired) return <RetiredRubricRow rubric={rubric} result={result} disabled={disabled} />;

  const { code, name } = rubric;
  const rating = result?.rating ?? null;
  const low = rating === 1 || rating === 2;
  const na = rating === NA_RATING;
  const guidance = rubric.ratingGuidance && typeof rubric.ratingGuidance === 'object' ? rubric.ratingGuidance : null;
  const levels = guidance ? ['5', '4', '3', '2', '1'].filter((level) => hasText(guidance[level])) : [];

  const id = (field) => fieldIdForPath(`content.results.${code}.${field}`);
  const noteFields = low || noteOpen || noteShown || hasText(result?.comment) || hasText(result?.evidenceTimestamp);
  const showNa = na || naShown || hasText(result?.naJustification);
  const offerNote = !low && !noteFields;

  const comment = result?.comment ?? '';
  const record = result?.commentSnippet ?? null;
  const unedited = low && isUneditedInsertion(comment, record, snippetsByIdFrom(snippets));
  const slashInsert = slashInsertFor({
    snippets,
    select: { programCode, fieldKind: 'rubric_comment', rubricCode: code, rating },
    context: { rubricName: name, evidenceTimestamp: result?.evidenceTimestamp ?? null },
    onInsert: (inserted) => {
      // The comment text rides along, so the record and the text land in one patch.
      onChange?.({ comment: blankToNull(commentRef.current?.value ?? comment), commentSnippet: inserted });
      onSnippetRecord?.(inserted);
    },
  });

  function changeComment(event) {
    const text = event.target.value;
    onChange?.(text === '' && record ? { comment: null, commentSnippet: null } : { comment: blankToNull(text) });
  }

  return (
    <div
      data-rubric-code={code}
      className={cn('flex flex-col gap-3 border-b border-border py-4 last:border-b-0', flagged && 'rounded-lg px-3 outline-2 outline-status-warning-fg')}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h3 className="text-h3">
            {code} {name}
          </h3>
          {flagged ? <ReworkTag /> : null}
        </div>
        <span className="text-sm text-muted tabular-nums">{`Weight ${rubric.weight}%`}</span>
      </div>
      {hasText(rubric.description) ? <p className="text-sm text-muted">{rubric.description}</p> : null}

      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <RadioGroupPrimitive.Root
          id={id('rating')}
          aria-label={`Rating for ${code} ${name}`}
          aria-invalid={errors[id('rating')] ? true : undefined}
          aria-describedby={errors[id('rating')] ? `${id('rating')}-error` : undefined}
          value={rating === null ? '' : String(rating)}
          onValueChange={(value) => onChange?.({ rating: ratingValue(value) })}
          disabled={disabled}
          className="inline-flex w-fit flex-wrap gap-1 rounded-lg border border-control bg-bg p-1"
        >
          {SEGMENTS.map((value) => (
            <RadioGroupPrimitive.Item
              key={value}
              value={value}
              aria-label={value !== NA_RATING && guidance && hasText(guidance[value]) ? `${value}: ${guidance[value]}` : undefined}
              className={cn(
                'inline-flex min-h-9 min-w-10 items-center justify-center rounded-md px-3 text-sm font-medium text-muted',
                'hover:bg-surface data-[state=checked]:bg-brand data-[state=checked]:font-semibold data-[state=checked]:text-on-brand',
                'disabled:cursor-not-allowed disabled:text-disabled',
              )}
            >
              {segmentLabel(value)}
            </RadioGroupPrimitive.Item>
          ))}
        </RadioGroupPrimitive.Root>
        {levels.length > 0 ? (
          <div className="flex flex-col gap-1">
            <Button variant="link" size={36} aria-expanded={guideOpen} aria-controls={guideId} onClick={() => setGuideOpen((open) => !open)} className="w-fit">
              Rating guide
            </Button>
            {guideOpen ? (
              <dl id={guideId} className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
                {levels.map((level) => (
                  <div key={level} className="contents">
                    <dt className="font-semibold tabular-nums">{level}</dt>
                    <dd className="text-muted">{guidance[level]}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
          </div>
        ) : null}
      </div>
      {errors[id('rating')] ? <p id={`${id('rating')}-error`} className="text-sm font-medium text-status-danger-fg">{errors[id('rating')]}</p> : null}

      {noteFields ? (
        // 14rem shows the whole example placeholder (UI-SCORE-RUBRIC-027).
        <div className="grid grid-cols-1 gap-3 md:grid-cols-[14rem_1fr]">
          <Field
            id={id('evidenceTimestamp')}
            label="Evidence timestamp"
            required={low}
            hint={joinHints(low && LOW_RATING_HINT, evidenceLooksOff(result?.evidenceTimestamp) && EVIDENCE_FORMAT_HINT) || undefined}
            error={errors[id('evidenceTimestamp')]}
          >
            {/* The example is the placeholder and the description, never a visible hint under every rubric (UI-SCORE-RUBRIC-020). */}
            <span id={`${id('evidenceTimestamp')}-example`} className="sr-only">
              {EVIDENCE_HINT}
            </span>
            <Input
              placeholder={EVIDENCE_HINT}
              aria-describedby={`${id('evidenceTimestamp')}-example`}
              value={result?.evidenceTimestamp ?? ''}
              maxLength={EVIDENCE_LIMIT}
              autoComplete="off"
              disabled={disabled}
              onChange={(event) => onChange?.({ evidenceTimestamp: blankToNull(event.target.value) })}
            />
          </Field>
          <Field
            id={id('comment')}
            label="Comment"
            required={low}
            hint={joinHints(low && LOW_RATING_HINT, placeholderHint(comment), unedited && UNEDITED_HINT) || undefined}
            error={errors[id('comment')]}
          >
            <Textarea ref={commentRef} value={comment} maxLength={TEXT_LIMIT} disabled={disabled} slashInsert={disabled ? undefined : slashInsert} onChange={changeComment} />
          </Field>
        </div>
      ) : null}
      {showNa ? (
        <Field id={id('naJustification')} label="N/A justification" required={na} hint={na ? NA_HINT : undefined} error={errors[id('naJustification')]}>
          <Textarea
            value={result?.naJustification ?? ''}
            placeholder={hasText(rubric.naCriteria) ? rubric.naCriteria : undefined}
            maxLength={TEXT_LIMIT}
            disabled={disabled}
            onChange={(event) => onChange?.({ naJustification: blankToNull(event.target.value) })}
          />
        </Field>
      ) : null}
      {offerNote ? (
        <div>
          <Button
            variant="link"
            size={36}
            disabled={disabled}
            onClick={() => {
              setNoteShown(true);
              setFocusNote(true);
              onOpenNote?.();
            }}
            className="no-underline hover:underline"
          >
            + Add note
          </Button>
        </div>
      ) : null}
    </div>
  );
}
