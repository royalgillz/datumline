// The breach documentation inputs every stage-closing surface renders
// (evaluation-page design, Action Panels item 4; SLA design, Breach
// Documentation): a category Combobox (UI-DS-FORM-023), an explanation and, for a category of
// kind `other`, an other reason. Controlled; validity is SLA's
// validateBreachDocumentation, which the surface runs before it sends.
import { Banner } from '../ui/Banner.jsx';
import { Field } from '../ui/Field.jsx';
import { Combobox } from '../ui/Combobox.jsx';
import { Textarea } from '../ui/Textarea.jsx';
import { useShellBoot } from '../shell/NotificationBell.jsx';

const NOW_OVERDUE = 'This stage is now overdue. Breach documentation is required.';
// SLA design, UI States: the lead line and the hints that tell the two free-text fields apart.
const LEAD = 'Document why this stage passed its deadline.';
const EXPLANATION_HINT = 'What happened on this evaluation to delay this stage.';
const OTHER_REASON_HINT = 'Name the cause the category list does not cover.';

/** The given categories, or the bootstrap's active ones of the program, in `order`. */
function offered(categories, bootCategories, programCode) {
  const list = categories ?? (bootCategories ?? []).filter((c) => c.active !== false && c.programCode === programCode);
  return [...list].sort((a, b) => a.order - b.order);
}

/**
 * @spec EVAL-ACTIONS-006, SLA-BREACH-017, SLA-CATEGORY-010, SLA-CLOCK-004, UI-PAGE-ERR-013, UI-PAGE-PANEL-014, SLA-UI-019, SLA-UI-020
 * @param {{ programCode: string, categories?: Array<{ id: string, label: string, order: number, kind: string }>, value: { breachCategoryId: string | null, explanation: string, otherReason: string }, onChange: (next: object) => void, errors?: Record<string, string>, notice?: boolean }} props
 */
export function BreachFields({ programCode, categories, value, onChange, errors = {}, notice = false }) {
  const { snapshot } = useShellBoot();
  const list = offered(categories, snapshot?.bootstrap?.breachCategories, programCode);
  const chosen = list.find((c) => c.id === value?.breachCategoryId) ?? null;
  const change = (patch) => onChange({ ...value, ...patch });

  return (
    <div data-slot="breach-fields" className="flex flex-col gap-4">
      {notice ? <Banner variant="warning">{NOW_OVERDUE}</Banner> : <p className="text-sm text-text">{LEAD}</p>}
      {errors?.breach ? (
        <p role="alert" className="text-sm font-medium text-status-danger-fg">
          {errors.breach}
        </p>
      ) : null}
      <Field label="Breach category" required error={errors?.['breach.breachCategoryId']}>
        <Combobox
          value={value?.breachCategoryId ?? ''}
          onValueChange={(breachCategoryId) => change({ breachCategoryId })}
          placeholder="Choose a breach category"
          options={list.map((c) => ({ value: c.id, label: c.label }))}
        />
      </Field>
      <Field label="Explanation" required hint={EXPLANATION_HINT} error={errors?.['breach.explanation']}>
        <Textarea value={value?.explanation ?? ''} onChange={(event) => change({ explanation: event.target.value })} minLength={10} />
      </Field>
      {chosen?.kind === 'other' ? (
        <Field label="Other reason" required hint={OTHER_REASON_HINT} error={errors?.['breach.otherReason']}>
          <Textarea value={value?.otherReason ?? ''} onChange={(event) => change({ otherReason: event.target.value })} minLength={10} />
        </Field>
      ) : null}
    </div>
  );
}
