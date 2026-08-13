// RecordStatusTag: the one form of a record's status in every list, card and
// record page header (design-system design, Page patterns, Record status in
// lists): neutral for Active, muted for Inactive, and the word "Deleted"
// struck through for a soft-deleted record, its text from a label map.
import { cn } from './cn.js';
import { DELETED_RECORD_LABEL, RECORD_STATUS_LABELS, label } from './labels.js';

// @spec UI-DS-PAGE-019
export function RecordStatusTag({ status, deleted = false, labels = RECORD_STATUS_LABELS, className }) {
  const quiet = deleted || status !== 'active';
  return (
    <span
      data-slot="record-status"
      className={cn(
        'inline-flex rounded-sm border px-2 text-xs leading-5 font-medium whitespace-nowrap',
        quiet ? 'border-border text-muted' : 'border-control text-text',
        deleted && 'line-through',
        className,
      )}
    >
      {deleted ? DELETED_RECORD_LABEL : label(labels, status)}
    </span>
  );
}
