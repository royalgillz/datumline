// The scoring form's merge view (scoring-form design, Conflict Merge): a
// dialog named "Review changes" listing every conflict first, each with both
// values side by side and the choices Keep mine and Use theirs, then the
// fields taken from the other change. Apply is enabled once every conflict
// has a choice; the form applies applyChoices(result, choices).
//
//   ConflictMerge({ result, labels, format, onApply, onCancel })
//     result   threeWayMerge's output (src/scoring/merge.js)
//     labels   (path) -> the field label ("L2 comment", "Overall comment")
//     format   (path, value) -> the value as text (default: the value, "Empty" when blank)
import { useState } from 'react';

import { Button } from '../ui/Button.jsx';
import { Dialog } from '../ui/Dialog.jsx';
import { RadioGroup, RadioGroupItem } from '../ui/RadioGroup.jsx';

export const UPDATED_MARK = 'Updated by the other change';

function plain(_path, value) {
  if (value === null || value === undefined || value === '') return 'Empty';
  return typeof value === 'object' ? 'Selected' : String(value);
}

/** The value at a merge path (no `content.` prefix) of `content`. */
export function valueAtPath(content, path) {
  let node = content;
  for (const part of path.split('.')) node = node?.[part];
  return node ?? null;
}

/**
 * @spec UI-SCORE-MERGE-004, UI-SCORE-MERGE-005, UI-SCORE-MERGE-007, UI-SCORE-MERGE-008, UI-SCORE-MERGE-009, UI-SCORE-MERGE-010
 */
export function ConflictMerge({ result, labels, format = plain, onApply, onCancel }) {
  const [choices, setChoices] = useState({});
  const complete = result.conflicts.every((c) => choices[c.path] === 'mine' || choices[c.path] === 'theirs');
  return (
    <Dialog
      open
      onOpenChange={(open) => (open ? null : onCancel?.())}
      title="Review changes"
      description="Someone else changed this evaluation while you were editing. Choose a value for each field changed on both sides, then apply."
      className="max-h-[85vh] overflow-y-auto sm:max-w-2xl"
      footer={
        <>
          <Button variant="secondary" onClick={() => onCancel?.()}>
            Cancel
          </Button>
          <Button disabled={!complete} onClick={() => onApply(choices)}>
            Apply
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-6">
        {result.conflicts.length > 0 ? (
          <div className="flex flex-col gap-4">
            {result.conflicts.map(({ path, mine, theirs }) => (
              <fieldset key={path} className="flex min-w-0 flex-col gap-3 rounded-lg border p-4">
                <legend className="px-1 text-sm font-semibold">{labels(path)}</legend>
                <RadioGroup
                  aria-label={labels(path)}
                  value={choices[path] ?? ''}
                  onValueChange={(choice) => setChoices((old) => ({ ...old, [path]: choice }))}
                  groupClassName="grid gap-4 sm:grid-cols-2"
                >
                  <RadioGroupItem value="mine" label="Keep mine" description={format(path, mine)} />
                  <RadioGroupItem value="theirs" label="Use theirs" description={format(path, theirs)} />
                </RadioGroup>
              </fieldset>
            ))}
          </div>
        ) : null}
        {result.fromTheirs.length > 0 ? (
          <div className="flex flex-col gap-2">
            <h3 className="text-sm font-semibold">Taken from the other change</h3>
            <ul className="flex flex-col gap-2 text-sm">
              {result.fromTheirs.map((path) => (
                <li key={path} className="flex flex-col gap-1">
                  <span>
                    <span className="font-medium">{labels(path)}</span>: {format(path, valueAtPath(result.theirs, path))}
                  </span>
                  <span className="text-muted">{UPDATED_MARK}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
