// The evaluation page mode (evaluation-page design, Page Modes): one pure
// function shared by the evaluation page and the pipeline side panel.
import { EVALUATION_STATUS_KEYS } from '../domain/schemas/evaluation.js';

// The modes in precedence order with the actions that select each.
const MODES = Object.freeze([
  ['score', ['update', 'submit']],
  ['review', ['closeNotEscalated', 'returnForRework', 'assignToOperations']],
  ['verify', ['acceptCoaching', 'returnCoaching']],
  ['coach', ['saveCoachingDraft', 'submitCoaching']],
]);

/**
 * The page mode for a record, from its status key and `allowedActions` only.
 * `allowedActions` lists names (a summary) or `{ action, requires, minLength }` entries (EVAL's full projection).
 * @param {{ status: string, allowedActions?: (string | { action: string })[] }} record
 * @returns {'read' | 'score' | 'review' | 'verify' | 'coach'}
 */
// @spec UI-PAGE-MODE-002, UI-PAGE-MODE-003, UI-PAGE-MODE-004, UI-PAGE-MODE-005, UI-PAGE-MODE-006, UI-PAGE-MODE-007, UI-PAGE-MODE-008, UI-PAGE-MODE-009, UI-PAGE-MODE-015, UI-DS-LABEL-016
export function pageModeFor(record) {
  if (!EVALUATION_STATUS_KEYS.includes(record.status)) return 'read';
  const allowed = (record.allowedActions ?? []).map((entry) => (typeof entry === 'string' ? entry : entry?.action));
  for (const [mode, actions] of MODES) {
    if (actions.some((action) => allowed.includes(action))) return mode;
  }
  return 'read';
}
