// The result of a governance create, update or submit (SLA design,
// Governance Screens: Proposal Sheets and Breach categories), read once here
// so every form branches on the same kinds. Decisions on a shown record take
// the shared action results instead (evaluation-page actionResults.js).
import { routeFor } from '../shell/routes.js';

const ROUTE_TYPES = Object.freeze({
  slaConfigurationRequests: 'sla_configuration_request',
  breachCategoryChangeSets: 'breach_category_change_set',
});

/** The open item a `GOVERNANCE_ITEM_OPEN` names, with its page link. */
function openItemOf(details) {
  const id = details?.id ?? null;
  if (!id) return null;
  const collection = details.collection ?? (String(id).startsWith('BCS-') ? 'breachCategoryChangeSets' : 'slaConfigurationRequests');
  return { collection, id, href: routeFor({ type: ROUTE_TYPES[collection], id }) };
}

/**
 * @param {{ data: object } | { error: Error }} outcome the answer of one send
 * @returns {{ kind: 'success' | 'fields' | 'base_revision_changed' | 'open_item' | 'duplicate_draft' | 'stale_version' | 'error',
 *   record: object | null, fields: Record<string, string>, current: unknown, openItem: { collection: string, id: string, href: string } | null,
 *   message: string | null, requestId: string | null }}
 */
// @spec SLA-SCREEN-014, SLA-SCREEN-015, SLA-SCREEN-016
export function governanceSendResult(outcome) {
  const result = { kind: 'error', record: null, fields: {}, current: null, openItem: null, message: null, requestId: null };
  if (!outcome?.error) return { ...result, kind: 'success', record: outcome?.data ?? null };
  const error = outcome.error;
  const failed = { ...result, message: error.message ?? null, requestId: error.requestId ?? null };
  switch (error.code) {
    case 'VALIDATION_FAILED':
      return { ...failed, kind: 'fields', fields: { ...(error.fields ?? {}) } };
    case 'BASE_REVISION_CHANGED':
      return { ...failed, kind: 'base_revision_changed', current: error.details?.current ?? null };
    case 'GOVERNANCE_ITEM_OPEN':
      return { ...failed, kind: 'open_item', openItem: openItemOf(error.details) };
    case 'DUPLICATE_KEY':
      return { ...failed, kind: 'duplicate_draft' };
    case 'STALE_VERSION':
      return { ...failed, kind: 'stale_version' };
    default:
      return failed;
  }
}

const SEND_EFFECTS = Object.freeze({ pending_approval: 'submitted for approval', scheduled: 'scheduled', activated: 'activated' });

/**
 * The effect a successful governance send confirms, read from the created or submitted item's status, for the
 * confirmation "{record title}: {effect}" (SLA design, Proposal Sheets and Breach categories); null for any other status.
 * @spec SLA-SCREEN-047
 */
export function sendEffect(record) {
  return Object.hasOwn(SEND_EFFECTS, record?.status) ? SEND_EFFECTS[record.status] : null;
}
