// The governance label maps (sub-slice 9, area A1, decision G207): the maps
// the five governance screens read, each keyed by an SLA enum of the shared
// domain module, and governanceFieldLabel(path), the label of a changed-field
// path of an SLA configuration request.
//
// Staged under tests/_pending/slice9/unit/labels/; the slice-9 pre-flight
// moves it to tests/unit/labels/. Imports use the `@` alias (src/), so the
// move changes nothing.
//
// Expected behavior comes from:
//   - docs/intent/workspace-ui/design-system/design-system-design.md,
//     Formatting and Labels (every map keyed by a domain enum; the coverage
//     test; no key shown through replaceAll("_", " ")), UI-DS-LABEL-001 and
//     UI-DS-LABEL-010;
//   - docs/intent/sla/sla-design.md: the request and change set statuses
//     (CONFIGURATION_REQUEST_STATUSES, CHANGE_SET_STATUSES), the subjects
//     (CONFIGURATION_SUBJECTS, and `breach_categories` on history entries),
//     working days, category kinds, the five change set operations and the
//     alert policy fields; `changedFields[].field` is a dotted path
//     (`allowancesBusinessHours.qa_lead_review.critical`);
//   - decision G207 in docs/research/slice9/decisions-9.md and the A1 notes of
//     docs/research/slice9/slice9-plan.json: GOVERNANCE_STATUS_LABELS,
//     GOVERNANCE_SUBJECT_LABELS, GOVERNANCE_ACTION_LABELS (Approve, Reject,
//     Cancel activation, Withdraw, Discard draft, Save changes, Submit for
//     approval, and the direct create), WEEKDAY_LABELS,
//     BREACH_CATEGORY_KIND_LABELS, CATEGORY_OPERATION_LABELS (keyed by the new
//     CATEGORY_OPERATIONS export of src/domain/schemas/sla.js),
//     ALERT_POLICY_FIELD_LABELS, and governanceFieldLabel(path) built from
//     STAGE_LABELS, CLASSIFICATION_LABELS, WEEKDAY_LABELS and the alert-policy
//     labels ("allowancesBusinessHours.qa_lead_review.critical" reads
//     "QA Lead Review, Critical").
//
// Contract choices where no design fixes the detail:
//   - ALERT_POLICY_FIELD_LABELS is keyed by the fields of alertPolicySchema
//     (its zod shape), the domain declaration of the alert policy.
//   - The direct create's key in GOVERNANCE_ACTION_LABELS is not named by any
//     design yet (the G206 SLA-API specs name it), so the test checks the
//     seven named keys and exactly one more key.
//   - A stage-only allowance path reads its STAGE_LABELS text; an alert policy
//     path reads its ALERT_POLICY_FIELD_LABELS text; a calendar field path
//     reads a non-empty text with no raw key in it. The exact calendar field
//     texts are not asserted, because no design fixes them.
//
// Not asserted, because no design fixes it: the texts of the status, subject,
// weekday, kind and operation labels, and the entry form of
// GOVERNANCE_STATUS_LABELS (string or { long, short }); every check reads them
// through label().
//
// UI-DS-LABEL-001 stays [ ] (cross-page close in slice 11, G148); this file
// adds the governance record type's citations.
//
// Vitest project 'ui'. Test data only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ACTION_LABELS,
  ALERT_POLICY_FIELD_LABELS,
  BREACH_CATEGORY_KIND_LABELS,
  CATEGORY_OPERATION_LABELS,
  CLASSIFICATION_LABELS,
  GOVERNANCE_ACTION_LABELS,
  GOVERNANCE_STATUS_LABELS,
  GOVERNANCE_SUBJECT_LABELS,
  STAGE_LABELS,
  WEEKDAY_LABELS,
  governanceFieldLabel,
  label,
} from '@/ui/labels.js';
import {
  BREACH_CATEGORY_KINDS,
  CATEGORY_OPERATIONS,
  CHANGE_SET_STATUSES,
  CONFIGURATION_REQUEST_STATUSES,
  CONFIGURATION_SUBJECTS,
  WORKING_DAY_KEYS,
  alertPolicySchema,
} from '@/domain/schemas/sla.js';

const sorted = (list) => [...list].sort();

const ALERT_POLICY_FIELDS = () => Object.keys(alertPolicySchema.shape);

// [name, map, the src/domain key list it is keyed by]
const GOVERNANCE_MAPS = [
  ['GOVERNANCE_STATUS_LABELS', () => GOVERNANCE_STATUS_LABELS, () => CHANGE_SET_STATUSES],
  ['GOVERNANCE_SUBJECT_LABELS', () => GOVERNANCE_SUBJECT_LABELS, () => [...CONFIGURATION_SUBJECTS, 'breach_categories']],
  ['WEEKDAY_LABELS', () => WEEKDAY_LABELS, () => WORKING_DAY_KEYS],
  ['BREACH_CATEGORY_KIND_LABELS', () => BREACH_CATEGORY_KIND_LABELS, () => BREACH_CATEGORY_KINDS],
  ['CATEGORY_OPERATION_LABELS', () => CATEGORY_OPERATION_LABELS, () => CATEGORY_OPERATIONS],
  ['ALERT_POLICY_FIELD_LABELS', () => ALERT_POLICY_FIELD_LABELS, ALERT_POLICY_FIELDS],
];

const NAMED_GOVERNANCE_ACTIONS = Object.freeze({
  approve: 'Approve',
  reject: 'Reject',
  cancel: 'Cancel activation',
  withdraw: 'Withdraw',
  discard: 'Discard draft',
  update: 'Save changes',
  submit: 'Submit for approval',
});

const ALLOWANCE_STAGES = ['qas_submission', 'qas_rework', 'ops_coaching', 'qa_lead_verification'];
const REVIEW_SEVERITIES = ['critical', 'high', 'medium', 'meets_standard'];
const CALENDAR_FIELDS = ['timezone', 'businessStartLocal', 'businessEndLocal', 'workingDays', 'holidays', 'holidaysCoveredThroughDate'];

/** True when the text is a usable label: non-empty, not the Unknown fallback, no raw key in it. */
function readable(text) {
  return typeof text === 'string' && text.trim() !== '' && !text.startsWith('Unknown (') && !/_/.test(text) && !/[a-z][A-Z]/.test(text);
}

let errorSpy;
beforeEach(() => {
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  errorSpy.mockRestore();
});

describe('the governance key lists in the shared domain module', () => {
  // @spec UI-DS-LABEL-010
  it('exports the five change set operations SLA stores, frozen', () => {
    expect(sorted(CATEGORY_OPERATIONS)).toEqual(sorted(['create', 'rename', 'activate', 'deactivate', 'reorder']));
    expect(Object.isFrozen(CATEGORY_OPERATIONS)).toBe(true);
  });

  // @spec UI-DS-LABEL-001
  it('keys the change set statuses as a superset of the request statuses, so one status map serves both records', () => {
    for (const status of CONFIGURATION_REQUEST_STATUSES) expect(CHANGE_SET_STATUSES).toContain(status);
  });
});

describe('every governance map is keyed by its domain enum', () => {
  // @spec UI-DS-LABEL-001, UI-DS-LABEL-047, UI-DS-LABEL-049
  it.each(GOVERNANCE_MAPS)('%s holds exactly one entry per key of its src/domain enum, frozen', (_name, getMap, getEnum) => {
    const map = getMap();
    const keys = getEnum();
    expect(map).toBeTruthy();
    expect(Object.isFrozen(map)).toBe(true);
    expect(new Set(keys).size).toBe(keys.length);
    expect(sorted(Object.keys(map))).toEqual(sorted(keys));
  });

  // @spec UI-DS-LABEL-001, UI-DS-LABEL-048
  it('labels governance actions in their own map, with the texts G207 fixes, beside one direct-create entry', () => {
    expect(Object.isFrozen(GOVERNANCE_ACTION_LABELS)).toBe(true);
    for (const [key, text] of Object.entries(NAMED_GOVERNANCE_ACTIONS)) {
      expect(label(GOVERNANCE_ACTION_LABELS, key), key).toBe(text);
    }
    const extra = Object.keys(GOVERNANCE_ACTION_LABELS).filter((key) => !Object.hasOwn(NAMED_GOVERNANCE_ACTIONS, key));
    expect(extra).toHaveLength(1);
    expect(readable(label(GOVERNANCE_ACTION_LABELS, extra[0]))).toBe(true);
  });

  // @spec UI-DS-LABEL-001, UI-DS-LABEL-048
  it('leaves the evaluation meaning of ACTION_LABELS update and submit untouched', () => {
    expect(label(ACTION_LABELS, 'update')).toBe('Save draft');
    expect(label(ACTION_LABELS, 'submit')).toBe('Submit for QA Lead review');
    expect(label(GOVERNANCE_ACTION_LABELS, 'update')).not.toBe(label(ACTION_LABELS, 'update'));
    expect(label(GOVERNANCE_ACTION_LABELS, 'submit')).not.toBe(label(ACTION_LABELS, 'submit'));
  });
});

describe('enum coverage', () => {
  // @spec UI-DS-LABEL-010, UI-DS-LABEL-047, UI-DS-LABEL-049
  it.each(GOVERNANCE_MAPS)('every key of the enum behind %s resolves to a label without "Unknown" and without console.error', (_name, getMap, getEnum) => {
    const map = getMap();
    const keys = getEnum();
    expect(keys.length).toBeGreaterThan(0);
    const missing = keys.filter((key) => !readable(label(map, key, { role: 'administrator' })));
    expect(missing).toEqual([]);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  // @spec UI-DS-LABEL-010, UI-DS-LABEL-048
  it('gives every governance action key a label without "Unknown" and without console.error', () => {
    const missing = Object.keys(GOVERNANCE_ACTION_LABELS).filter((key) => !readable(label(GOVERNANCE_ACTION_LABELS, key)));
    expect(missing).toEqual([]);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  // @spec UI-DS-LABEL-010
  it('fails for a status an enum would add without a label: label() reports it as Unknown', () => {
    expect(label(GOVERNANCE_STATUS_LABELS, 'a_status_with_no_label')).toBe('Unknown (a_status_with_no_label)');
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });
});

describe('governanceFieldLabel(path)', () => {
  // @spec UI-DS-LABEL-001, UI-DS-LABEL-050
  it('reads a QA Lead review allowance as the stage and severity labels: "QA Lead Review, Critical"', () => {
    expect(governanceFieldLabel('allowancesBusinessHours.qa_lead_review.critical')).toBe('QA Lead Review, Critical');
  });

  // @spec UI-DS-LABEL-001, UI-DS-LABEL-050
  it.each(REVIEW_SEVERITIES)('builds the qa_lead_review.%s path from STAGE_LABELS and CLASSIFICATION_LABELS', (severity) => {
    expect(governanceFieldLabel(`allowancesBusinessHours.qa_lead_review.${severity}`)).toBe(
      `${STAGE_LABELS.qa_lead_review}, ${CLASSIFICATION_LABELS[severity]}`,
    );
  });

  // @spec UI-DS-LABEL-001, UI-DS-LABEL-050
  it.each(ALLOWANCE_STAGES)('reads the %s allowance path as its stage label', (stage) => {
    expect(governanceFieldLabel(`allowancesBusinessHours.${stage}`)).toBe(STAGE_LABELS[stage]);
  });

  // @spec UI-DS-LABEL-001, UI-DS-LABEL-050
  it('reads each alert policy path as its ALERT_POLICY_FIELD_LABELS text', () => {
    for (const field of ALERT_POLICY_FIELDS()) {
      expect(governanceFieldLabel(`alertPolicy.${field}`), field).toBe(label(ALERT_POLICY_FIELD_LABELS, field));
    }
  });

  // @spec UI-DS-LABEL-001, UI-DS-LABEL-050
  it.each(CALENDAR_FIELDS)('reads the calendar field %s as a label, never the raw key', (field) => {
    const text = governanceFieldLabel(field);
    expect(readable(text)).toBe(true);
    expect(text).not.toBe(field);
  });

  // @spec UI-DS-LABEL-001, UI-DS-LABEL-050
  it('gives distinct labels to distinct paths, so two diff rows never read alike', () => {
    const paths = [
      ...CALENDAR_FIELDS,
      ...ALLOWANCE_STAGES.map((stage) => `allowancesBusinessHours.${stage}`),
      ...REVIEW_SEVERITIES.map((severity) => `allowancesBusinessHours.qa_lead_review.${severity}`),
      ...ALERT_POLICY_FIELDS().map((field) => `alertPolicy.${field}`),
    ];
    const texts = paths.map((path) => governanceFieldLabel(path));
    expect(new Set(texts).size).toBe(paths.length);
    expect(errorSpy).not.toHaveBeenCalled();
  });
});
