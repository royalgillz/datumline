// Pure helpers of the recurrence case action panel (evaluation-page design,
// Recurrence Case Page: Confirmations).
//
//   caseNoticeAudience(action, caseRecord, programName) -> string | null

import { routedInCurrentEpisode } from '../domain/recurrence.js';

/**
 * Who a confirmed case action notifies, by role, from RECUR's Notification
 * Requests table: Route notifies the program's Operational Leads and Program
 * Directors; Resolve and Lower requirement notify the other QA Leads, and the
 * program's leadership too when the case was routed in its current episode.
 * Null for an action sent without a confirmation (Log action).
 * @spec UI-PAGE-RECUR-014
 */
export function caseNoticeAudience(action, caseRecord, programName) {
  const leadership = `Operational Leads and Program Directors of ${programName}`;
  if (action === 'route') return `${leadership} are notified.`;
  if (action === 'resolve' || action === 'confirmLowerTier') {
    return routedInCurrentEpisode(caseRecord) ? `Other QA Leads and the ${leadership} are notified.` : 'Other QA Leads are notified.';
  }
  return null;
}
