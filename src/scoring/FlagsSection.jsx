// The scoring form's flags section (scoring-form design, Flags, Snippets in
// Comment Fields, Configuration Drift): the flags the configuration offers,
// grouped as Red Flags and Critical Failures, each a checkbox with code,
// name, severity and linked rubric; selecting one reveals its required
// evidence timestamp and comment (with the snippet picker); deselecting one
// whose fields hold text asks first. A drift-removed flag renders read-only
// with its typed text preserved.
import { useId, useRef, useState } from 'react';

import { Checkbox, ConfirmDialog, Field, Input, PreservedText, Textarea } from '../ui/index.js';
import { CLASSIFICATION_LABELS, label } from '../ui/labels.js';
import { fieldIdForPath } from './fieldPaths.js';
import { EVIDENCE_FORMAT_HINT, EVIDENCE_HINT, evidenceLooksOff, RETIRED_TAG } from './RubricRow.jsx';
import { placeholderHint, slashInsertFor } from './snippetInsert.js';

export const FLAG_REQUIRED_HINT = 'Required for every selected flag.';
const TEXT_LIMIT = 4000;
const EVIDENCE_LIMIT = 20;
const GROUPS = Object.freeze([
  { kind: 'red_flag', title: 'Red Flags' },
  { kind: 'critical_failure', title: 'Critical Failures' },
]);

const hasText = (value) => typeof value === 'string' && value.trim() !== '';
const blankToNull = (value) => (value === '' ? null : value);
const joinHints = (...hints) => hints.filter(Boolean).join(' ');

/** One offered flag: the checkbox, and its fields while selected. */
function FlagItem({ flag, entry, programCode, snippets, errors, disabled, onChange, onAskRemove }) {
  const commentRef = useRef(null);
  const { code } = flag;
  const evidenceId = fieldIdForPath(`content.flags.${code}.evidenceTimestamp`);
  const commentId = fieldIdForPath(`content.flags.${code}.comment`);
  const comment = entry?.comment ?? '';
  const record = entry?.commentSnippet ?? null;
  const facts = [`${label(CLASSIFICATION_LABELS, flag.severity)} severity`, flag.relatedRubricCode ? `Rubric ${flag.relatedRubricCode}` : null].filter(Boolean).join(' · ');

  function toggle(checked) {
    if (checked) {
      onChange({ [code]: { evidenceTimestamp: null, comment: null, commentSnippet: null, kind: flag.kind, severity: flag.severity, nameSnapshot: flag.name } });
    } else if (hasText(entry?.evidenceTimestamp) || hasText(entry?.comment)) {
      onAskRemove(code);
    } else {
      onChange({ [code]: null });
    }
  }

  const slashInsert = slashInsertFor({
    snippets,
    select: { programCode, fieldKind: 'flag_comment', flagCode: code },
    context: { flagName: flag.name, evidenceTimestamp: entry?.evidenceTimestamp ?? null },
    onInsert: (inserted) => onChange({ [code]: { comment: blankToNull(commentRef.current?.value ?? comment), commentSnippet: inserted } }),
  });

  return (
    <li className="flex flex-col gap-3">
      <Field label={`${code} ${flag.name}`} hint={facts}>
        <Checkbox checked={Boolean(entry)} disabled={disabled} onCheckedChange={(checked) => toggle(checked === true)} />
      </Field>
      {entry ? (
        <div className="grid grid-cols-1 gap-3 pl-8 md:grid-cols-[12rem_1fr]">
          <Field
            id={evidenceId}
            label="Evidence timestamp"
            required
            hint={joinHints(FLAG_REQUIRED_HINT, EVIDENCE_HINT, evidenceLooksOff(entry.evidenceTimestamp) && EVIDENCE_FORMAT_HINT)}
            error={errors[evidenceId]}
          >
            <Input
              value={entry.evidenceTimestamp ?? ''}
              maxLength={EVIDENCE_LIMIT}
              autoComplete="off"
              disabled={disabled}
              onChange={(event) => onChange({ [code]: { evidenceTimestamp: blankToNull(event.target.value) } })}
            />
          </Field>
          <Field id={commentId} label="Comment" required hint={joinHints(FLAG_REQUIRED_HINT, placeholderHint(comment))} error={errors[commentId]}>
            <Textarea
              ref={commentRef}
              value={comment}
              maxLength={TEXT_LIMIT}
              disabled={disabled}
              slashInsert={disabled ? undefined : slashInsert}
              onChange={(event) => {
                const text = event.target.value;
                onChange({ [code]: text === '' && record ? { comment: null, commentSnippet: null } : { comment: blankToNull(text) } });
              }}
            />
          </Field>
        </div>
      ) : null}
    </li>
  );
}

/** The read-only item of a flag the configuration no longer offers. */
function RetiredFlagItem({ retired, disabled }) {
  const entry = retired.flag ?? {};
  const typed = [
    hasText(entry.evidenceTimestamp) ? `Evidence timestamp: ${entry.evidenceTimestamp}` : null,
    hasText(entry.comment) ? `Comment: ${entry.comment}` : null,
  ].filter(Boolean);
  return (
    <li className="flex flex-col gap-2 rounded-lg border border-dashed border-border p-4">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-sm font-medium">
          {retired.code} {retired.name ?? entry.nameSnapshot ?? ''}
        </span>
        <span className="rounded border border-control px-2 py-1 text-xs leading-4 font-medium text-muted">{RETIRED_TAG}</span>
      </div>
      {typed.length > 0 && !disabled ? <PreservedText title={`Your text for ${retired.code}`} text={typed.join('\n')} /> : null}
    </li>
  );
}

/**
 * @param {object} props
 * @param {object[]} props.offeredFlags the configuration's offered flags
 * @param {Record<string, object>} props.flags the content's selected flags
 * @param {string} props.programCode
 * @param {object[]} props.snippets the bootstrap snippets
 * @param {Record<string, string>} props.errors field errors by field ID
 * @param {(patch: Record<string, object|null>) => void} props.onChange EVAL's flags patch
 * @param {boolean} [props.disabled]
 * @param {{ code: string, name?: string, flag: object }[]} [props.retiredFlags] drift-removed flags with input
 * @spec UI-SCORE-FLAG-001, UI-SCORE-FLAG-003, UI-SCORE-FLAG-004, UI-SCORE-FLAG-005, UI-SCORE-FLAG-006, UI-SCORE-FLAG-007, UI-SCORE-FLAG-008, UI-SCORE-FLAG-009, UI-DS-FORM-007
 * @spec UI-SCORE-DRIFT-010, UI-SCORE-DRIFT-011
 * @spec UI-SCORE-SNIP-001, UI-SCORE-SNIP-004, UI-SCORE-SNIP-005, UI-SCORE-SNIP-006, UI-SCORE-SNIP-007, UI-SCORE-SNIP-008, UI-SCORE-SNIP-009
 */
export function FlagsSection({ offeredFlags = [], flags = {}, programCode, snippets = [], errors = {}, onChange, disabled = false, retiredFlags = [] }) {
  const [removing, setRemoving] = useState(null);
  const change = (patch) => onChange?.(patch);

  return (
    <section aria-labelledby="scoring-flags" className="flex flex-col gap-4">
      <h2 id="scoring-flags" className="text-h2">
        Red Flags and Critical Failures
      </h2>
      {GROUPS.map(({ kind, title }) => {
        const offered = offeredFlags.filter((flag) => flag.kind === kind);
        if (offered.length === 0) return null;
        return (
          <fieldset key={kind} className="flex flex-col gap-3">
            <legend className="mb-2 text-h3">{title}</legend>
            <ul className="flex flex-col gap-4">
              {offered.map((flag) => (
                <FlagItem
                  key={flag.code}
                  flag={flag}
                  entry={flags?.[flag.code] ?? null}
                  programCode={programCode}
                  snippets={snippets}
                  errors={errors}
                  disabled={disabled}
                  onChange={change}
                  onAskRemove={setRemoving}
                />
              ))}
            </ul>
          </fieldset>
        );
      })}
      {retiredFlags.length > 0 ? (
        <ul className="flex flex-col gap-3">
          {retiredFlags.map((retired) => (
            <RetiredFlagItem key={retired.code} retired={retired} disabled={disabled} />
          ))}
        </ul>
      ) : null}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title={`Remove ${removing ?? ''} and its evidence?`}
        description="The evidence timestamp and comment typed for this flag are cleared."
        confirmLabel="Remove"
        confirmVariant="danger"
        onConfirm={() => {
          const code = removing;
          setRemoving(null);
          if (code) change({ [code]: null });
        }}
      />
    </section>
  );
}
