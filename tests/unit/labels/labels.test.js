// Slice-1 label maps and the single lookup function label(map, key, { role, short })
// (UI-DS, Formatting and Labels). The maps are keyed by the literal keys the
// design lists until the shared domain enums exist (slice 2).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as labels from '@/ui/labels.js';
import {
  STATUS_LABELS,
  STAGE_LABELS,
  CLASSIFICATION_LABELS,
  OUTCOME_LABELS,
  LIVE_STATE_LABELS,
  ACTION_LABELS,
  ROLE_LABELS,
  FLAG_KIND_LABELS,
  label,
} from '@/ui/labels.js';

const ROLE_KEYS = ['qas', 'qa_lead', 'ops_personnel', 'ops_lead', 'program_director', 'administrator'];

let errorSpy;
beforeEach(() => {
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  errorSpy.mockRestore();
});

function expectMap(map, expected, options) {
  expect(Object.keys(map).sort()).toEqual(Object.keys(expected).sort());
  for (const [key, text] of Object.entries(expected)) {
    expect(label(map, key, options)).toBe(text);
  }
}

describe('STATUS_LABELS', () => {
  const LONG = {
    draft: 'Draft',
    submitted: 'Submitted for QA Lead Review',
    returned: 'Returned for Rework',
    assigned_ops: 'Assigned to Operations',
    coaching_delivered: 'Coaching Delivered',
    closed: 'Closed',
  };
  const SHORT = {
    draft: 'Draft',
    submitted: 'QA Lead Review',
    returned: 'Rework',
    assigned_ops: 'With Operations',
    coaching_delivered: 'Coaching to verify',
    closed: 'Closed',
  };

  // @spec UI-DS-LABEL-002
  it('maps each evaluation status to its long label', () => {
    expectMap(STATUS_LABELS, LONG);
  });

  // @spec UI-DS-LABEL-002
  it('maps each evaluation status to its short label with short: true', () => {
    expectMap(STATUS_LABELS, SHORT, { short: true });
  });

  // @spec UI-DS-LABEL-002
  it('stores each status entry as { long, short }', () => {
    for (const key of Object.keys(LONG)) {
      expect(STATUS_LABELS[key]).toEqual({ long: LONG[key], short: SHORT[key] });
    }
  });
});

describe('single-form maps', () => {
  // @spec UI-DS-LABEL-003
  it('maps SLA stages', () => {
    expectMap(STAGE_LABELS, {
      qas_submission: 'QAS Submission',
      qas_rework: 'QAS Rework',
      qa_lead_review: 'QA Lead Review',
      ops_coaching: 'Ops Coaching',
      qa_lead_verification: 'QA Lead Verification',
    });
  });

  // @spec UI-DS-LABEL-023
  it('maps flag kinds', () => {
    expectMap(FLAG_KIND_LABELS, {
      critical_failure: 'Critical Failure',
      red_flag: 'Red Flag',
    });
  });

  // @spec UI-DS-LABEL-004
  it('maps classifications', () => {
    expectMap(CLASSIFICATION_LABELS, {
      meets_standard: 'Meets Standard',
      medium: 'Medium',
      high: 'High',
      critical: 'Critical',
    });
  });

  // @spec UI-DS-LABEL-005
  it('maps SLA outcomes', () => {
    expectMap(OUTCOME_LABELS, {
      pending: 'Pending',
      compliant: 'Compliant',
      noncompliant: 'Noncompliant',
      not_applicable: 'Not Applicable',
    });
  });

  // @spec UI-DS-LABEL-006
  it('maps SLA live states', () => {
    expectMap(LIVE_STATE_LABELS, {
      on_track: 'On track',
      due_soon: 'Due soon',
      overdue: 'Overdue',
      overdue_follow_up: 'Overdue follow-up',
      closed: 'Closed',
    });
  });

  // @spec UI-DS-LABEL-009
  it('maps the six IAM role keys for the user menu and shell preview', () => {
    expectMap(ROLE_LABELS, {
      qas: 'QAS',
      qa_lead: 'QA Lead',
      ops_personnel: 'Operational Personnel',
      ops_lead: 'Operational Lead',
      program_director: 'Program Director',
      administrator: 'Administrator',
    });
  });
});

describe('ACTION_LABELS', () => {
  // @spec UI-DS-LABEL-007
  it('maps the evaluation workflow actions', () => {
    const expected = {
      update: 'Save draft',
      submit: 'Submit for QA Lead review',
      closeNotEscalated: 'Close, not escalated',
      returnForRework: 'Return for rework',
      assignToOperations: 'Assign to Operations',
      saveCoachingDraft: 'Save coaching draft',
      submitCoaching: 'Submit coaching',
      returnCoaching: 'Return to Operations',
      acceptCoaching: 'Accept and close',
      bulkAssignToOperations: 'Assign to Operations',
      bulkAcceptCoaching: 'Accept and close',
    };
    for (const role of ROLE_KEYS) {
      for (const [key, text] of Object.entries(expected)) {
        expect(label(ACTION_LABELS, key, { role })).toBe(text);
      }
    }
  });

  // @spec UI-DS-LABEL-008
  it('maps the administrative, correction and recurrence actions', () => {
    const expected = {
      adminReopen: 'Reopen',
      correctEncounter: 'Correct encounter date and time',
      correctCareNavigator: 'Correct Care Navigator',
      reassignSlaOwner: 'Reassign stage owner',
      deleteDraft: 'Delete draft',
      restoreDraft: 'Restore',
      route: 'Route to leadership',
      resolve: 'Resolve',
      confirmLowerTier: 'Lower requirement',
    };
    for (const [key, text] of Object.entries(expected)) {
      expect(label(ACTION_LABELS, key, { role: 'qa_lead' })).toBe(text);
    }
  });

  // @spec UI-DS-LABEL-007, UI-DS-LABEL-008
  it('holds exactly the listed action keys, logAction included', () => {
    expect(Object.keys(ACTION_LABELS).sort()).toEqual(
      [
        'update',
        'submit',
        'closeNotEscalated',
        'returnForRework',
        'assignToOperations',
        'saveCoachingDraft',
        'submitCoaching',
        'returnCoaching',
        'acceptCoaching',
        'bulkAssignToOperations',
        'bulkAcceptCoaching',
        'adminReopen',
        'correctEncounter',
        'correctCareNavigator',
        'reassignSlaOwner',
        'deleteDraft',
        'restoreDraft',
        'logAction',
        'route',
        'resolve',
        'confirmLowerTier',
      ].sort(),
    );
  });

  // @spec UI-DS-LABEL-012, UI-DS-LABEL-008
  it('resolves logAction to "Log completion evidence" for ops_lead', () => {
    expect(label(ACTION_LABELS, 'logAction', { role: 'ops_lead' })).toBe('Log completion evidence');
  });

  // @spec UI-DS-LABEL-012, UI-DS-LABEL-008
  it('resolves logAction to "Log action" for every other role', () => {
    for (const role of ROLE_KEYS.filter((r) => r !== 'ops_lead')) {
      expect(label(ACTION_LABELS, 'logAction', { role })).toBe('Log action');
    }
  });

  // @spec UI-DS-LABEL-012
  it('resolves every known key without logging an error', () => {
    for (const map of [STATUS_LABELS, STAGE_LABELS, CLASSIFICATION_LABELS, OUTCOME_LABELS, LIVE_STATE_LABELS, ROLE_LABELS]) {
      for (const key of Object.keys(map)) expect(typeof label(map, key)).toBe('string');
    }
    for (const key of Object.keys(ACTION_LABELS)) {
      expect(typeof label(ACTION_LABELS, key, { role: 'ops_lead' })).toBe('string');
    }
    expect(errorSpy).not.toHaveBeenCalled();
  });
});

describe('label text rules', () => {
  function allTexts() {
    const texts = [];
    for (const [name, value] of Object.entries(labels)) {
      if (!name.endsWith('_LABELS')) continue;
      for (const key of Object.keys(value)) {
        for (const role of ROLE_KEYS) {
          texts.push(label(value, key, { role }));
          texts.push(label(value, key, { role, short: true }));
        }
      }
    }
    return texts;
  }

  // @spec UI-DS-LABEL-011
  it('no label text contains an underscore (keys are never shown as text)', () => {
    const texts = allTexts();
    expect(texts.length).toBeGreaterThan(0);
    expect(texts.filter((t) => t.includes('_'))).toEqual([]);
  });

  // @spec UI-DS-LABEL-022
  it('no label text contains the em dash', () => {
    const texts = allTexts();
    expect(texts.length).toBeGreaterThan(0);
    expect(texts.filter((t) => t.includes(String.fromCharCode(0x2014)))).toEqual([]);
  });
});
