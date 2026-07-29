// Field: the one way a form control gets its label. It generates one ID,
// renders the Label (htmlFor), an optional hint and error, a visible
// "Required" marker, and hands the control its id, aria-describedby (hint
// and error IDs), aria-invalid and aria-required through context. Every form
// control primitive reads that context with useFieldControl and refuses to
// render without it, so no control can ship unlabelled.
import { Children, createContext, isValidElement, useContext, useId } from 'react';
import { CircleAlert } from 'lucide-react';
import { cn } from './cn.js';

const FieldContext = createContext(null);

function joinIds(...ids) {
  const joined = ids
    .flatMap((id) => (typeof id === 'string' ? id.split(/\s+/) : []))
    .filter(Boolean)
    .filter((id, index, all) => all.indexOf(id) === index)
    .join(' ');
  return joined || undefined;
}

function hasContent(value) {
  return value !== undefined && value !== null && value !== false && value !== '';
}

/** The surrounding Field's context ({ id, labelId, hintId, errorId, label, invalid, required }), or null. */
export function useField() {
  return useContext(FieldContext);
}

/**
 * The props a form control primitive spreads onto its focusable element.
 * Throws when the control is rendered outside a Field (UI-DS-FORM-005).
 * `extraDescribedBy` adds the control's own description IDs (for example a
 * Textarea's minimum-length hint).
 */
// @spec UI-DS-FORM-001, UI-DS-FORM-002, UI-DS-FORM-003, UI-DS-FORM-004, UI-DS-FORM-005
export function useFieldControl(component, props = {}, extraDescribedBy = []) {
  const field = useContext(FieldContext);
  if (!field) {
    throw new Error(`${component} must be rendered inside a Field, which gives it its label.`);
  }
  return {
    id: field.id,
    'aria-describedby': joinIds(field.hintId, ...extraDescribedBy, props['aria-describedby'], field.errorId),
    'aria-invalid': field.invalid ? true : props['aria-invalid'],
    'aria-required': field.required ? true : props['aria-required'],
  };
}

export function Label({ className, ref, ...props }) {
  return (
    <label ref={ref} data-slot="label" {...props} className={cn('text-sm font-medium text-muted', className)} />
  );
}

export function FieldHint({ className, ref, ...props }) {
  return <p ref={ref} data-slot="field-hint" {...props} className={cn('text-sm text-muted', className)} />;
}

export function FieldError({ className, children, ref, ...props }) {
  return (
    <p
      ref={ref}
      data-slot="field-error"
      {...props}
      className={cn('flex items-start gap-1 text-sm font-medium text-status-danger-fg', className)}
    >
      <span aria-hidden="true" className="flex h-5 shrink-0 items-center">
        <CircleAlert aria-hidden="true" focusable="false" className="size-4" />
      </span>
      {children}
    </p>
  );
}

function RequiredMarker() {
  // aria-required carries the state for assistive technology; the marker is
  // the visible form of the same fact.
  return (
    <span aria-hidden="true" className="text-xs leading-4 font-medium text-muted">
      Required
    </span>
  );
}

// Checkbox and Switch set `fieldLayout = 'inline'`: control first, label beside it.
function isInlineControl(children) {
  return Children.toArray(children).some((child) => isValidElement(child) && child.type?.fieldLayout === 'inline');
}

// @spec UI-DS-FORM-001, UI-DS-FORM-002, UI-DS-FORM-003, UI-DS-FORM-004, UI-DS-FORM-005, UI-DS-STYLE-010
export function Field({ label, hint, error, required = false, id: idProp, className, children, ref, ...props }) {
  const generated = useId();
  const id = idProp || `field${generated}`;
  const labelId = `${id}-label`;
  const hintId = hasContent(hint) ? `${id}-hint` : undefined;
  const errorId = hasContent(error) ? `${id}-error` : undefined;
  const context = {
    id,
    labelId,
    hintId,
    errorId,
    label,
    invalid: Boolean(errorId),
    required: Boolean(required),
  };

  const inline = isInlineControl(children);
  // Beside a 24 px inline control (Checkbox, Switch) the label row is 24 px
  // tall and centred, so the label lines up with the control.
  const labelRow = (
    <div className={cn('flex flex-wrap items-baseline gap-x-2', inline && 'min-h-6 items-center')}>
      <Label id={labelId} htmlFor={id}>
        {label}
      </Label>
      {required ? <RequiredMarker /> : null}
    </div>
  );
  const hintNode = hintId ? <FieldHint id={hintId}>{hint}</FieldHint> : null;
  const errorNode = errorId ? <FieldError id={errorId}>{error}</FieldError> : null;

  if (inline) {
    return (
      <FieldContext.Provider value={context}>
        <div ref={ref} data-slot="field" {...props} className={cn('flex items-start gap-3', className)}>
          <div className="flex min-h-6 shrink-0 items-center">{children}</div>
          <div className="flex min-w-0 flex-col gap-1">
            {labelRow}
            {hintNode}
            {errorNode}
          </div>
        </div>
      </FieldContext.Provider>
    );
  }

  return (
    <FieldContext.Provider value={context}>
      <div ref={ref} data-slot="field" {...props} className={cn('flex flex-col gap-2', className)}>
        {labelRow}
        {hintNode}
        {children}
        {errorNode}
      </div>
    </FieldContext.Provider>
  );
}
