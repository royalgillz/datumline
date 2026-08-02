// UI-WORK's My Work request schema and enums in the shared domain module
// (work-queues design: Work item read model, Sources per role, Module Map).
//
// - `myWorkQueryRequest`: the body of `POST /api/work-items/queries/myWork`,
//   the strict empty object, checked through DATA's `validate`.
// - `WORK_VERBS`: the work-verb keys, one per row of the Sources per role
//   table; UI-DS's `WORK_VERB_LABELS` is keyed by them.
// - `WORK_ITEM_KINDS`: the seven `WorkItem.kind` values.
//
// Pure module: zod is the one third-party import.
// @spec UI-WORK-API-021, UI-WORK-API-008, UI-WORK-API-009
import { z } from 'zod';

/** The My Work query body: `{}` and nothing else. */
export const myWorkQueryRequest = z.strictObject({});

export const WORK_VERBS = Object.freeze([
  'continue_draft',
  'rework',
  'awaiting_qa_review',
  'review',
  'verify_coaching',
  'follow_up',
  'act_on_case',
  'assign_owner',
  'with_operations',
  'coach',
  'revise_coaching',
  'coaching_draft_in_progress',
  'awaiting_verification',
  'log_completion_evidence',
  'escalated_follow_up',
  'review_routed_case',
  'awaiting_decision',
  'decide',
  'finish_setup',
  'check_system_health',
]);

export const WORK_ITEM_KINDS = Object.freeze([
  'evaluation',
  'recurrence_case',
  'sla_configuration_request',
  'breach_category_change_set',
  'sla_missing_owner',
  'user_setup',
  'system_health',
]);
