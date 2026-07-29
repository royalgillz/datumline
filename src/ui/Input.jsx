// Input: the native input element inside a Field, with a --border-control
// boundary and the global 2 px focus ring (index.css).
import { cn } from './cn.js';
import { useFieldControl } from './Field.jsx';

// Shared look of the text-entry controls (Input, Textarea, DateTimeInput).
export const CONTROL_CLASSES =
  'w-full min-w-0 rounded-md border border-control bg-surface px-3 text-sm text-text ' +
  'placeholder:text-muted aria-invalid:border-status-danger-fg ' +
  'disabled:cursor-not-allowed disabled:bg-bg disabled:text-disabled read-only:bg-bg';

// @spec UI-DS-FORM-005, UI-DS-FORM-006, UI-DS-TOKEN-051
export function Input({ type = 'text', className, ref, ...props }) {
  const fieldProps = useFieldControl('Input', props);
  return (
    <input
      ref={ref}
      type={type}
      data-slot="input"
      {...props}
      {...fieldProps}
      className={cn(CONTROL_CLASSES, 'h-9', className)}
    />
  );
}
