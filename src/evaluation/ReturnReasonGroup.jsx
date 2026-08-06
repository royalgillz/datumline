// The "Why is it returned?" group of the review decision panel
// (evaluation-page design, Return reason codes): one row for the whole
// evaluation, then one row per chosen rework target in the targets' order,
// each a multi-select Combobox of the record's `returnReasonOptions` labels.
// Controlled: `value` is the `returnReasonCodes` list in send order and every
// change hands back the whole next list in that order.
import { Combobox } from '../ui/Combobox.jsx';
import { Field } from '../ui/Field.jsx';

export const WHOLE_EVALUATION = 'Whole evaluation';

/**
 * The entries of `codesByRow` (a Map of row target to chosen codes) in send order: the whole
 * evaluation first, then each target in `targets` order, each row in `options` order.
 */
function inSendOrder(targets, options, codesByRow) {
  const rows = [null, ...targets.map((t) => t.path)];
  return rows.flatMap((target) => {
    const chosen = codesByRow.get(target) ?? [];
    return options.filter((o) => chosen.includes(o.code)).map((o) => ({ code: o.code, target }));
  });
}

/**
 * @spec UI-PAGE-REASON-001, UI-PAGE-REASON-002, UI-PAGE-REASON-003, UI-PAGE-REASON-006, UI-PAGE-REASON-007
 * @param {{ targets: Array<{ path: string, label: string }>, options?: Array<{ code: string, label: string }>,
 *   value: Array<{ code: string, target: string | null }>, onChange: (next: Array<object>) => void,
 *   errors?: Record<string, string>, program?: string, id?: string }} props (`id`: the Whole evaluation row's control)
 */
export function ReturnReasonGroup({ targets, options = [], value, onChange, errors = {}, program = '', id }) {
  const list = options ?? [];
  const rows = [{ path: null, label: WHOLE_EVALUATION }, ...targets];
  const codesOf = (target) => value.filter((e) => (e.target ?? null) === target).map((e) => e.code);

  const change = (target, codes) => {
    const byRow = new Map(rows.map((row) => [row.path, codesOf(row.path)]));
    byRow.set(target, codes);
    onChange(inSendOrder(targets, list, byRow));
  };

  // A `returnReasonCodes.{i}...` message belongs to the row that produced entry i.
  const rowErrors = (target) =>
    Object.entries(errors ?? {})
      .filter(([path]) => {
        const index = /^returnReasonCodes\.(\d+)(\.|$)/.exec(path)?.[1];
        return index !== undefined && (value[Number(index)]?.target ?? null) === target;
      })
      .map(([, message]) => message)
      .join(' ');

  return (
    <fieldset className="flex min-w-0 flex-col gap-4">
      <legend className="mb-2 text-sm font-semibold text-text">Why is it returned?</legend>
      {list.length === 0 ? (
        <p className="text-sm text-status-danger-fg">{`No return reasons are available for ${program}. An Administrator must add one before work can be returned.`}</p>
      ) : (
        rows.map((row) => (
          <Field key={row.path ?? ''} id={row.path === null ? id : undefined} label={row.label} error={rowErrors(row.path) || undefined}>
            <Combobox
              multiple
              value={codesOf(row.path)}
              onValueChange={(codes) => change(row.path, codes)}
              placeholder="Choose reasons"
              options={list.map((o) => ({ value: o.code, label: o.label }))}
            />
          </Field>
        ))
      )}
    </fieldset>
  );
}
