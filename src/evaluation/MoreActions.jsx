// The evaluation page header's More actions menu (evaluation-page design,
// Header): one entry per More actions key of the record's `allowedActions`
// whose dialog the host renders, labelled from ACTION_LABELS, in the Header
// order, then the page's own `extra` entries (Compare versions). A menu that
// would list no entry is not shown. The pipeline side panel (UI-WORK) lists
// the same action entries from the same hosted keys, and no extra entry.
import { useRef } from 'react';
import { ChevronDown } from 'lucide-react';

import { Button } from '../ui/Button.jsx';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../ui/DropdownMenu.jsx';
import { ACTION_LABELS, label } from '../ui/labels.js';
import { actionNames } from './RecordColumn.jsx';

/** The More actions keys whose dialog exists (slice 4: Delete draft and Restore; slice 7: Reassign stage owner; slice 10: the corrections and Reopen). */
export const MORE_ACTIONS_HOSTED = Object.freeze(['reassignSlaOwner', 'correctEncounter', 'correctCareNavigator', 'adminReopen', 'deleteDraft', 'restoreDraft']);

// Every More actions key in the Header order; any other key is never listed.
const HEADER_ORDER = Object.freeze(['reassignSlaOwner', 'correctEncounter', 'correctCareNavigator', 'adminReopen', 'deleteDraft', 'restoreDraft']);

/** The keys the menu lists for `evaluation`: allowed, hosted and labelled, in Header order. */
export function moreActionsOf(evaluation, hosted = MORE_ACTIONS_HOSTED) {
  const allowed = actionNames(evaluation?.allowedActions);
  return HEADER_ORDER.filter((key) => hosted.includes(key) && allowed.includes(key) && Object.hasOwn(ACTION_LABELS, key));
}

/**
 * @spec UI-PAGE-HEADER-016, UI-PAGE-HEADER-017, UI-PAGE-HEADER-020, UI-PAGE-MODE-021, UI-DS-LABEL-001, UI-DS-LABEL-017, SLA-UI-005
 * @param {{ evaluation: object, hosted?: readonly string[], extra?: ReadonlyArray<{ key: string, label: string }>, onChoose: (key: string) => void, disabled?: boolean }} props
 */
export function MoreActions({ evaluation, hosted = MORE_ACTIONS_HOSTED, extra = [], onChoose, disabled = false }) {
  const chosen = useRef(false);
  const entries = [...moreActionsOf(evaluation, hosted).map((key) => ({ key, label: label(ACTION_LABELS, key) })), ...extra];
  if (entries.length === 0) return null;
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button variant="secondary" size={32} disabled={disabled}>
          More actions
          <ChevronDown aria-hidden="true" focusable="false" className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        // The chosen entry's dialog takes focus; the menu does not hand it back to its trigger.
        onCloseAutoFocus={(event) => {
          if (chosen.current) event.preventDefault();
          chosen.current = false;
        }}
      >
        {entries.map(({ key, label: text }) => (
          <DropdownMenuItem
            key={key}
            variant={key === 'deleteDraft' ? 'danger' : 'default'}
            onSelect={() => {
              chosen.current = true;
              onChoose?.(key);
            }}
          >
            {text}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
