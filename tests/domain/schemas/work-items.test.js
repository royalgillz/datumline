// UI-WORK's My Work request schema and enums in the shared domain module
// (src/domain/schemas/workItems.js, sub-slice 3a area A7), checked through
// DATA's `validate(schema, value) -> { ok, value, fields }` wrapper.
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Work item read
// model: the request schema is the strict empty object `myWorkQueryRequest`;
// a body with any key is refused with the key's path in `error.fields`;
// `WorkItem.kind` and `WorkItem.verb`) and from decision G2 of
// docs/research/slice3/decisions-3.md (the work-verb enum `WORK_VERBS` in
// `src/domain/schemas/workItems.js`, with the 20 keys listed there).
//
// Assumption where no design fixes the detail: the enums follow the shared
// domain module's convention for key lists (a frozen array of strings, as
// EVALUATION_STATUS_KEYS and MISSING_OWNER_REASONS), and the kind list is
// exported as WORK_ITEM_KINDS (plan note of area A7).
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';

import { myWorkQueryRequest, WORK_ITEM_KINDS, WORK_VERBS } from '../../../src/domain/schemas/workItems.js';
import { validate } from '../../../src/domain/schemas/validate.js';

/** Decision G2: the work-verb keys, one per row of the Sources per role table. */
const G2_VERBS = Object.freeze([
  'continue_draft',
  'rework',
  'awaiting_qa_review',
  'review',
  'verify_coaching',
  'act_on_case',
  'assign_owner',
  'with_operations',
  'coach',
  'revise_coaching',
  'coaching_draft_in_progress',
  'awaiting_verification',
  'log_completion_evidence',
  'follow_up',
  'escalated_follow_up',
  'review_routed_case',
  'awaiting_decision',
  'decide',
  'finish_setup',
  'check_system_health',
]);

const KINDS = Object.freeze([
  'evaluation',
  'recurrence_case',
  'sla_configuration_request',
  'breach_category_change_set',
  'sla_missing_owner',
  'user_setup',
  'system_health',
]);

const sorted = (list) => [...list].sort();

describe('myWorkQueryRequest', () => {
  // @spec UI-WORK-API-021, UI-WORK-API-001
  it('accepts the empty object and parses it to an empty object', () => {
    const result = validate(myWorkQueryRequest, {});
    expect(result).toEqual({ ok: true, value: {}, fields: {} });
  });

  // @spec UI-WORK-API-021
  it('refuses a body carrying any key and reports each key path in fields', () => {
    const one = validate(myWorkQueryRequest, { role: 'qa_lead' });
    expect(one.ok).toBe(false);
    expect(one.value).toBeUndefined();
    expect(Object.keys(one.fields)).toEqual(['role']);
    expect(typeof one.fields.role).toBe('string');

    const two = validate(myWorkQueryRequest, { programCode: 'HAVEN', limit: 5 });
    expect(two.ok).toBe(false);
    expect(sorted(Object.keys(two.fields))).toEqual(['limit', 'programCode']);

    // A key whose value is empty is still a key the schema does not allow.
    const empty = validate(myWorkQueryRequest, { filter: undefined, since: null });
    expect(empty.ok).toBe(false);
    expect(Object.keys(empty.fields)).toContain('since');
  });

  // @spec UI-WORK-API-021
  it('refuses a body that is not an object', () => {
    for (const body of [null, [], 'myWork', 0, true]) {
      const result = validate(myWorkQueryRequest, body);
      expect(result.ok, JSON.stringify(body)).toBe(false);
      expect(result.value).toBeUndefined();
    }
  });
});

describe('WORK_VERBS', () => {
  // @spec UI-WORK-API-009
  it('declares exactly the work-verb keys of decision G2, once each, as a frozen list', () => {
    expect(Array.isArray(WORK_VERBS)).toBe(true);
    expect(Object.isFrozen(WORK_VERBS)).toBe(true);
    expect(new Set(WORK_VERBS).size).toBe(WORK_VERBS.length);
    expect(sorted(WORK_VERBS)).toEqual(sorted(G2_VERBS));
  });

  // @spec UI-WORK-API-009
  it('spells every verb key in snake_case, as every enum key the UI labels', () => {
    for (const verb of WORK_VERBS) expect(verb).toMatch(/^[a-z]+(?:_[a-z]+)*$/);
  });
});

describe('WORK_ITEM_KINDS', () => {
  // @spec UI-WORK-API-008
  it('declares exactly the seven My Work item kinds, once each, as a frozen list', () => {
    expect(Array.isArray(WORK_ITEM_KINDS)).toBe(true);
    expect(Object.isFrozen(WORK_ITEM_KINDS)).toBe(true);
    expect(new Set(WORK_ITEM_KINDS).size).toBe(WORK_ITEM_KINDS.length);
    expect(sorted(WORK_ITEM_KINDS)).toEqual(sorted(KINDS));
  });
});
