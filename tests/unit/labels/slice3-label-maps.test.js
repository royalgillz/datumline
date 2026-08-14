// The label maps slice-3 screens read (sub-slice 3b, area B5): the work-verb,
// counting-basis, version-reason, timeline-kind, notification-category,
// evaluation closure-kind, required-action, case-status, missing-owner reason,
// notification ledger reason and earlier-coaching outcome maps in
// src/ui/labels.js, each keyed by an enum exported from src/domain, and the
// enum-coverage test that fails when any enum key lacks a label.
//
// Staged under tests/_pending/unit/labels/; the 3b pre-flight moves it to
// tests/unit/labels/. Imports use the `@` alias (src/), so the move changes
// nothing.
//
// Expected behavior comes from:
//   - docs/intent/workspace-ui/design-system/design-system-design.md,
//     Formatting and Labels (the map table and the coverage test sentence);
//   - UI-DS-LABEL-024, 025, 027 and RECUR-UI-001, 023 (exact texts);
//   - the evaluation-page design, Counting (UI-PAGE-COUNT-003: "QA Lead
//     decision", "correction", "administrator reopening");
//   - decisions G2 (WORK_VERBS in src/domain/schemas/workItems.js), G16 (the
//     named enums: EVAL COUNTING_BASES, VERSION_REASON_KEYS, TIMELINE_KINDS in
//     src/domain/timeline.js, EVALUATION_CLOSURE_KINDS; RECUR REQUIRED_ACTIONS;
//     NOTIF enums; CLOSURE_KIND_LABELS keyed by EVALUATION_CLOSURE_KINDS) and
//     G50 (EARLIER_COACHING_OUTCOMES, exported from src/domain/metrics.js as
//     the reporting design names it) in docs/research/slice3/decisions-3.md.
//
// Contract choices where no design fixes the detail:
//   - EVAL's COUNTING_BASES, VERSION_REASON_KEYS and EVALUATION_CLOSURE_KINDS
//     are exported from src/domain/schemas/evaluation.js, beside
//     EVALUATION_STATUS_KEYS and the inline enums they replace there.
//   - RECUR's REQUIRED_ACTIONS is exported from src/domain/recurrence.js,
//     beside TIER_KEYS (the same four keys in rank order).
//   - NOTIFICATION_CATEGORY_LABELS is keyed by NOTIFICATION_CATEGORIES and
//     NOTIFICATION_LEDGER_REASON_LABELS by every reason listed in
//     LEDGER_REASONS (src/domain/notificationRules.js);
//     MISSING_OWNER_REASON_LABELS by MISSING_OWNER_REASONS
//     (src/domain/schemas/sla.js); CASE_STATUS_LABELS by CASE_STATUSES
//     (src/domain/recurrence.js).
//
// Not asserted, because no design fixes it: the texts of the timeline kinds,
// notification categories, closure kinds, version reasons and the work verbs
// other than the four the design table names.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  ACTION_LABELS,
  CASE_STATUS_LABELS,
  CLASSIFICATION_LABELS,
  CLOSURE_KIND_LABELS,
  COUNTING_BASIS_LABELS,
  EARLIER_COACHING_OUTCOME_LABELS,
  ENTITY_TYPE_LABELS,
  FLAG_KIND_LABELS,
  LIVE_STATE_LABELS,
  MISSING_OWNER_REASON_LABELS,
  NOTIFICATION_CATEGORY_LABELS,
  NOTIFICATION_LEDGER_REASON_LABELS,
  OUTCOME_LABELS,
  REQUIRED_ACTION_LABELS,
  ROLE_LABELS,
  SEARCH_TYPE_LABELS,
  STAGE_LABELS,
  STATUS_LABELS,
  TIMELINE_KIND_LABELS,
  VERSION_REASON_LABELS,
  WORK_CLOSED_REASON_LABELS,
  WORK_VERB_LABELS,
  label,
  poolLabel,
} from '@/ui/labels.js';
import { CLASSIFICATION_KEYS, FLAG_KINDS, SLA_LIVE_STATES, SLA_OUTCOMES, SLA_STAGE_TYPES } from '@/domain/constants.js';
import { ROLE_KEYS } from '@/domain/capabilities.js';
import { CASE_ACTIONS, CASE_STATUSES, REQUIRED_ACTIONS } from '@/domain/recurrence.js';
import { LEDGER_REASONS, LINK_ENTITY_TYPES, NOTIFICATION_CATEGORIES, WORK_CLOSED_REASONS } from '@/domain/notificationRules.js';
import { SEARCH_TYPES } from '@/domain/schemas/search.js';
import { MISSING_OWNER_REASONS } from '@/domain/schemas/sla.js';
import {
  COUNTING_BASES,
  EVALUATION_CLOSURE_KINDS,
  EVALUATION_STATUS_KEYS,
  VERSION_REASON_KEYS,
} from '@/domain/schemas/evaluation.js';
import { TIMELINE_KINDS } from '@/domain/timeline.js';
import { WORK_VERBS } from '@/domain/schemas/workItems.js';
import { EARLIER_COACHING_OUTCOMES } from '@/domain/metrics.js';
import { REPO_ROOT, groundlineSourceFiles, readRepoFile, stripComments } from '../helpers/formatting.js';

const LEDGER_REASON_KEYS = Object.values(LEDGER_REASONS ?? {}).flat();

// Every label map a slice-3 screen reads, with the domain enum that keys it.
const KEYED_MAPS = [
  ['WORK_VERB_LABELS', () => WORK_VERB_LABELS, () => WORK_VERBS],
  ['COUNTING_BASIS_LABELS', () => COUNTING_BASIS_LABELS, () => COUNTING_BASES],
  ['VERSION_REASON_LABELS', () => VERSION_REASON_LABELS, () => VERSION_REASON_KEYS],
  ['TIMELINE_KIND_LABELS', () => TIMELINE_KIND_LABELS, () => TIMELINE_KINDS],
  ['ROLE_LABELS', () => ROLE_LABELS, () => ROLE_KEYS],
  ['NOTIFICATION_CATEGORY_LABELS', () => NOTIFICATION_CATEGORY_LABELS, () => NOTIFICATION_CATEGORIES],
  ['CLOSURE_KIND_LABELS', () => CLOSURE_KIND_LABELS, () => EVALUATION_CLOSURE_KINDS],
  ['REQUIRED_ACTION_LABELS', () => REQUIRED_ACTION_LABELS, () => REQUIRED_ACTIONS],
  ['CASE_STATUS_LABELS', () => CASE_STATUS_LABELS, () => CASE_STATUSES],
  ['MISSING_OWNER_REASON_LABELS', () => MISSING_OWNER_REASON_LABELS, () => MISSING_OWNER_REASONS],
  ['NOTIFICATION_LEDGER_REASON_LABELS', () => NOTIFICATION_LEDGER_REASON_LABELS, () => LEDGER_REASON_KEYS],
  ['EARLIER_COACHING_OUTCOME_LABELS', () => EARLIER_COACHING_OUTCOME_LABELS, () => EARLIER_COACHING_OUTCOMES],
  ['ENTITY_TYPE_LABELS', () => ENTITY_TYPE_LABELS, () => LINK_ENTITY_TYPES],
  ['SEARCH_TYPE_LABELS', () => SEARCH_TYPE_LABELS, () => SEARCH_TYPES],
  ['WORK_CLOSED_REASON_LABELS', () => WORK_CLOSED_REASON_LABELS, () => WORK_CLOSED_REASONS],
];

// The slice-1 maps and the enums that already key them.
const SLICE1_MAPS = [
  ['STATUS_LABELS', () => STATUS_LABELS, () => EVALUATION_STATUS_KEYS],
  ['STAGE_LABELS', () => STAGE_LABELS, () => SLA_STAGE_TYPES],
  ['CLASSIFICATION_LABELS', () => CLASSIFICATION_LABELS, () => CLASSIFICATION_KEYS],
  ['OUTCOME_LABELS', () => OUTCOME_LABELS, () => SLA_OUTCOMES],
  ['LIVE_STATE_LABELS', () => LIVE_STATE_LABELS, () => SLA_LIVE_STATES],
  ['FLAG_KIND_LABELS', () => FLAG_KIND_LABELS, () => FLAG_KINDS],
];

let errorSpy;
beforeEach(() => {
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  errorSpy.mockRestore();
});

const sorted = (list) => [...list].sort();

function expectMap(map, expected) {
  expect(sorted(Object.keys(map))).toEqual(sorted(Object.keys(expected)));
  for (const [key, text] of Object.entries(expected)) expect(label(map, key)).toBe(text);
  expect(errorSpy).not.toHaveBeenCalled();
}

describe('every label map is keyed by a domain enum', () => {
  // @spec UI-DS-LABEL-001, UI-DS-LABEL-009
  it.each(KEYED_MAPS)('%s holds exactly one entry per key of its src/domain enum', (_name, getMap, getEnum) => {
    const map = getMap();
    const keys = getEnum();
    expect(map).toBeTruthy();
    expect(Array.isArray(keys)).toBe(true);
    expect(keys.length).toBeGreaterThan(0);
    expect(new Set(keys).size).toBe(keys.length);
    expect(sorted(Object.keys(map))).toEqual(sorted(keys));
  });

  // @spec UI-DS-LABEL-001, UI-DS-LABEL-009
  it('keys CLOSURE_KIND_LABELS by the evaluation closure kinds, never by the SLA attempt closure kinds', () => {
    expect(sorted(EVALUATION_CLOSURE_KINDS)).toEqual(['coaching_accepted', 'not_escalated']);
    expect(Object.keys(CLOSURE_KIND_LABELS)).not.toContain('completed');
    expect(Object.keys(CLOSURE_KIND_LABELS)).not.toContain('withdrawn');
  });

  // @spec UI-DS-LABEL-001, UI-DS-LABEL-009
  it('keys COUNTING_BASIS_LABELS and VERSION_REASON_LABELS by the EVAL enums the evaluation record stores', () => {
    expect(sorted(COUNTING_BASES)).toEqual(sorted(['qa_lead_decision', 'correction', 'admin_reopen']));
    expect(sorted(VERSION_REASON_KEYS)).toEqual(
      sorted(['submitted', 'rework_resubmitted', 'encounter_corrected', 'care_navigator_corrected', 'admin_reopened']),
    );
  });
});

describe('enum coverage', () => {
  // @spec UI-DS-LABEL-010
  it.each([...KEYED_MAPS, ...SLICE1_MAPS])(
    'every key of the enum behind %s resolves to a label without "Unknown" and without console.error',
    (_name, getMap, getEnum) => {
      const map = getMap();
      const keys = getEnum();
      expect(Array.isArray(keys)).toBe(true);
      expect(keys.length).toBeGreaterThan(0);
      const missing = keys.filter((key) => {
        const text = label(map, key, { role: 'qa_lead' });
        return typeof text !== 'string' || text === '' || text.startsWith('Unknown (');
      });
      expect(missing).toEqual([]);
      expect(errorSpy).not.toHaveBeenCalled();
    },
  );

  // @spec UI-DS-LABEL-010
  it('labels every recurrence case action key in ACTION_LABELS', () => {
    const missing = CASE_ACTIONS.filter((key) => label(ACTION_LABELS, key, { role: 'ops_lead' }).startsWith('Unknown ('));
    expect(missing).toEqual([]);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  // @spec UI-DS-LABEL-010
  it('fails for a key the enum would add without a label: label() reports it as Unknown', () => {
    // The check above would catch an enum key added before its label.
    expect(label(WORK_VERB_LABELS, 'a_verb_with_no_label')).toBe('Unknown (a_verb_with_no_label)');
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });
});

describe('texts the designs fix', () => {
  // @spec UI-DS-LABEL-009
  it('WORK_VERB_LABELS reads Review, Rework, Coach and Revise coaching for the verbs the design names', () => {
    expect(label(WORK_VERB_LABELS, 'review')).toBe('Review');
    expect(label(WORK_VERB_LABELS, 'rework')).toBe('Rework');
    expect(label(WORK_VERB_LABELS, 'coach')).toBe('Coach');
    expect(label(WORK_VERB_LABELS, 'revise_coaching')).toBe('Revise coaching');
    expect(errorSpy).not.toHaveBeenCalled();
  });

  // @spec UI-DS-LABEL-009
  it('COUNTING_BASIS_LABELS reads QA Lead decision, correction and administrator reopening', () => {
    expectMap(COUNTING_BASIS_LABELS, {
      qa_lead_decision: 'QA Lead decision',
      correction: 'correction',
      admin_reopen: 'administrator reopening',
    });
  });

  // @spec UI-DS-LABEL-028
  it('ENTITY_TYPE_LABELS maps every notification link entity type (decision G31)', () => {
    expectMap(ENTITY_TYPE_LABELS, {
      evaluation: 'Evaluation',
      recurrence_case: 'Recurrence case',
      sla_configuration_request: 'SLA configuration request',
      breach_category_change_set: 'Breach category change set',
      system: 'System',
    });
  });

  // @spec UI-DS-LABEL-029
  it('names a role pool through poolLabel, the role label followed by "pool" (decision G31)', () => {
    expect(poolLabel('qa_lead')).toBe('QA Lead pool');
    expect(poolLabel('ops_personnel')).toBe(`${label(ROLE_LABELS, 'ops_personnel')} pool`);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  // @spec UI-DS-LABEL-024, RPT-CONTEXT-011
  it('EARLIER_COACHING_OUTCOME_LABELS maps the four earlier-coaching outcomes', () => {
    expect(sorted(EARLIER_COACHING_OUTCOMES)).toEqual(sorted(['accepted_first_pass', 'accepted_after_return', 'in_progress', 'ended_by_reopening']));
    expectMap(EARLIER_COACHING_OUTCOME_LABELS, {
      accepted_first_pass: 'Accepted first time',
      accepted_after_return: 'Accepted after return',
      in_progress: 'In progress',
      ended_by_reopening: 'Ended by reopening',
    });
  });

  // @spec UI-DS-LABEL-025
  it('MISSING_OWNER_REASON_LABELS maps the five SLA missing-owner reasons', () => {
    expectMap(MISSING_OWNER_REASON_LABELS, {
      user_missing: 'User not found',
      user_inactive: 'User inactive',
      user_unassigned: 'Not assigned to this program',
      user_role_changed: 'Role changed',
      pool_empty: 'No eligible users',
    });
  });

  // @spec UI-DS-LABEL-027
  it('NOTIFICATION_LEDGER_REASON_LABELS maps the five NOTIF ledger reasons', () => {
    expectMap(NOTIFICATION_LEDGER_REASON_LABELS, {
      no_eligible_recipient: 'No eligible recipient',
      evaluation_deleted: 'Evaluation deleted',
      attempt_not_open: 'Stage no longer open',
      ownership_entry_not_current: 'Owner already changed',
      episode_ended: 'Owner already valid',
    });
  });

  // @spec RECUR-UI-001, UI-DS-LABEL-009
  it('CASE_STATUS_LABELS maps the five recurrence case statuses', () => {
    expectMap(CASE_STATUS_LABELS, {
      open: 'Open',
      action_logged: 'Action Logged',
      routed: 'Routed to Leadership',
      resolved: 'Resolved',
      adjusted_below_threshold: 'Adjusted Below Threshold',
    });
  });

  // @spec RECUR-UI-023, UI-DS-LABEL-009
  it('REQUIRED_ACTION_LABELS maps the four required-action tiers', () => {
    expectMap(REQUIRED_ACTION_LABELS, {
      targeted_coaching: 'Targeted Coaching',
      formal_retraining: 'Formal Retraining & Performance Review',
      escalation_corrective: 'Escalation to Ops Leadership for Corrective Action Plan',
      immediate_leadership: 'Immediate Leadership Review',
    });
  });

  // @spec RECUR-UI-023
  it('REQUIRED_ACTIONS lists the tiers in rank order', () => {
    expect([...REQUIRED_ACTIONS]).toEqual([
      'targeted_coaching',
      'formal_retraining',
      'escalation_corrective',
      'immediate_leadership',
    ]);
  });
});

describe('missing-owner reason wording has one source', () => {
  const REASON_TEXTS = [
    'User not found',
    'User inactive',
    'Not assigned to this program',
    'Role changed',
    'No eligible users',
  ];
  // Server messages may say "User not found" for an unrelated lookup, so the
  // server scan looks only for the wording no other server message uses.
  const SERVER_REASON_TEXTS = ['Not assigned to this program', 'No eligible users'];

  function serverFiles() {
    const root = path.join(REPO_ROOT, 'server');
    return readdirSync(root, { recursive: true })
      .map((rel) => String(rel).split(path.sep).join('/'))
      .filter((rel) => /\.(c|m)?js$/.test(rel))
      .filter((rel) => rel !== 'index.cjs' && !rel.startsWith('archive/'))
      .map((rel) => `server/${rel}`);
  }

  // @spec UI-DS-LABEL-026
  it('takes the reason wording from MISSING_OWNER_REASON_LABELS through label()', () => {
    const texts = MISSING_OWNER_REASONS.map((key) => label(MISSING_OWNER_REASON_LABELS, key));
    expect(sorted(texts)).toEqual(sorted(REASON_TEXTS));
    expect(errorSpy).not.toHaveBeenCalled();
  });

  // @spec UI-DS-LABEL-026
  it('writes no missing-owner reason wording in any client file other than src/ui/labels.js', () => {
    const files = groundlineSourceFiles({ extensions: ['.js', '.jsx'] }).filter((f) => f !== 'src/ui/labels.js');
    expect(files.length).toBeGreaterThan(0);
    const hits = [];
    for (const rel of files) {
      const code = stripComments(readRepoFile(rel));
      for (const text of REASON_TEXTS) if (code.includes(text)) hits.push(`${rel}: ${text}`);
    }
    expect(hits).toEqual([]);
  });

  // @spec UI-DS-LABEL-026
  it('sends no missing-owner reason wording from the server: no server module holds it', () => {
    const files = serverFiles();
    expect(files.length).toBeGreaterThan(0);
    const hits = [];
    for (const rel of files) {
      const code = stripComments(readFileSync(path.join(REPO_ROOT, rel), 'utf8'));
      for (const text of SERVER_REASON_TEXTS) if (code.includes(text)) hits.push(`${rel}: ${text}`);
    }
    expect(hits).toEqual([]);
  });
});

describe('the 3d screen label maps', () => {
  // @spec UI-DS-LABEL-030
  it('key the My Work groups, the stepper steps and the coaching response and ended kinds, and give not_escalated its short form', async () => {
    const labels = await import('../../../src/ui/labels.js');
    const { WORK_GROUP_KEYS } = await import('../../../src/work/workGroups.js');
    const { STAGE_STEPS } = await import('../../../src/evaluation/stageSteps.js');
    expect(sorted(Object.keys(labels.WORK_GROUP_LABELS))).toEqual(sorted(WORK_GROUP_KEYS));
    expect(sorted(Object.keys(labels.STAGE_STEP_LABELS))).toEqual(sorted(STAGE_STEPS.map((step) => step.key)));
    expect(sorted(Object.keys(labels.COACHING_RESPONSE_KIND_LABELS))).toEqual(['acknowledged', 'disagreed', 'not_captured']);
    expect(sorted(Object.keys(labels.COACHING_ENDED_KIND_LABELS))).toEqual(['administrative_reopening', 'returned_to_operations']);
    expect(label(CLOSURE_KIND_LABELS, 'not_escalated')).toBe('Closed, not escalated');
    expect(label(CLOSURE_KIND_LABELS, 'not_escalated', { short: true })).toBe('Not escalated');
    expect(errorSpy).not.toHaveBeenCalled();
  });

  // @spec UI-DS-LABEL-067
  it('names each stepper step that is one SLA stage by that stage\'s STAGE_LABELS name', async () => {
    const labels = await import('../../../src/ui/labels.js');
    expect(labels.STAGE_STEP_LABELS).toEqual({
      qas_scoring: 'QAS scoring',
      qa_lead_review: labels.STAGE_LABELS.qa_lead_review,
      ops_coaching: labels.STAGE_LABELS.ops_coaching,
      qa_lead_verification: labels.STAGE_LABELS.qa_lead_verification,
      closed: 'Closed',
    });
    expect(labels.STAGE_STEP_LABELS.qa_lead_verification).toBe('QA Lead Verification');
  });
});

describe('the record field label maps', () => {
  // @spec UI-DS-LABEL-031, UI-PAGE-RECORD-029
  it('key the review decisions, the content fields and the result and flag fields by the EVAL enums', async () => {
    const labels = await import('../../../src/ui/labels.js');
    const { REVIEW_DECISION_KINDS, EVALUATION_CONTENT_FIELDS, EVALUATION_CONTENT_ITEM_FIELDS } = await import('../../../src/domain/schemas/evaluation.js');
    expect(sorted(Object.keys(labels.REVIEW_DECISION_LABELS))).toEqual(sorted(REVIEW_DECISION_KINDS));
    expect(sorted(Object.keys(labels.CONTENT_FIELD_LABELS))).toEqual(sorted(EVALUATION_CONTENT_FIELDS));
    expect(sorted(Object.keys(labels.CONTENT_ITEM_FIELD_LABELS))).toEqual(sorted(EVALUATION_CONTENT_ITEM_FIELDS));
    for (const map of [labels.REVIEW_DECISION_LABELS, labels.CONTENT_FIELD_LABELS, labels.CONTENT_ITEM_FIELD_LABELS]) {
      for (const value of Object.values(map)) expect(value).not.toMatch(/_/);
    }
    expect(errorSpy).not.toHaveBeenCalled();
  });

  // @spec UI-DS-LABEL-031
  it('lists every field of the stored content, rubric result and flag in the evaluation record schema', async () => {
    const { evaluationRecordSchema, EVALUATION_CONTENT_FIELDS, EVALUATION_CONTENT_ITEM_FIELDS } = await import('../../../src/domain/schemas/evaluation.js');
    const content = evaluationRecordSchema.shape.content.shape;
    expect(sorted(Object.keys(content))).toEqual(sorted(EVALUATION_CONTENT_FIELDS));
    const itemKeys = [...Object.keys(content.results.def.valueType.shape), ...Object.keys(content.flags.def.valueType.shape)];
    expect(sorted([...new Set(itemKeys)])).toEqual(sorted(EVALUATION_CONTENT_ITEM_FIELDS));
  });
});

describe('the live-state bucket labels (sub-slice 3e)', () => {
  // @spec UI-DS-LABEL-032
  it('key every RPT live-state bucket, the SLA states as LIVE_STATE_LABELS writes them and the two Data issue buckets by their defect', async () => {
    const labels = await import('../../../src/ui/labels.js');
    const { LIVE_STATE_BUCKETS } = await import('../../../src/domain/metrics.js');
    expect(labels.LIVE_STATE_BUCKET_LABELS).toBeTruthy();
    expect(sorted(Object.keys(labels.LIVE_STATE_BUCKET_LABELS))).toEqual(sorted(LIVE_STATE_BUCKETS));
    for (const state of ['on_track', 'due_soon', 'overdue', 'overdue_follow_up']) expect(labels.LIVE_STATE_BUCKET_LABELS[state]).toBe(LIVE_STATE_LABELS[state]);
    expect(labels.LIVE_STATE_BUCKET_LABELS.no_open_attempt).toBe('Data issue: no open attempt');
    expect(labels.LIVE_STATE_BUCKET_LABELS.multiple_open_attempts).toBe('Data issue: several open attempts');
  });
});

describe('the Insights label maps (sub-slice 3e)', () => {
  // @spec UI-DS-LABEL-033
  it('names every RPT period preset', async () => {
    const labels = await import('../../../src/ui/labels.js');
    const { PERIOD_PRESETS } = await import('../../../src/domain/metrics.js');
    expect(sorted(Object.keys(labels.PERIOD_PRESET_LABELS))).toEqual(sorted(PERIOD_PRESETS));
  });

  // @spec UI-DS-LABEL-034
  it('names every flow.status_now bucket: the live-state buckets as LIVE_STATE_BUCKET_LABELS writes them, and not_timed', async () => {
    const labels = await import('../../../src/ui/labels.js');
    const { LIVE_STATE_BUCKETS } = await import('../../../src/domain/metrics.js');
    expect(sorted(Object.keys(labels.FLOW_BUCKET_LABELS))).toEqual(sorted([...LIVE_STATE_BUCKETS, 'not_timed']));
    for (const bucket of LIVE_STATE_BUCKETS) expect(labels.FLOW_BUCKET_LABELS[bucket]).toBe(labels.LIVE_STATE_BUCKET_LABELS[bucket]);
    expect(labels.FLOW_BUCKET_LABELS.not_timed).toBe('Not timed');
  });

  // @spec UI-DS-LABEL-035
  it('names every SLA queue aging bucket, Overdue as LIVE_STATE_LABELS writes it', async () => {
    const labels = await import('../../../src/ui/labels.js');
    const { SLA_QUEUE_AGING_BUCKETS } = await import('../../../src/domain/metrics.js');
    expect(Object.keys(labels.QUEUE_AGING_BUCKET_LABELS)).toEqual([...SLA_QUEUE_AGING_BUCKETS]);
    expect(labels.QUEUE_AGING_BUCKET_LABELS.overdue).toBe(LIVE_STATE_LABELS.overdue);
  });

  // @spec UI-DS-LABEL-041
  it('gives every SLA queue aging bucket a short axis name', async () => {
    const labels = await import('../../../src/ui/labels.js');
    expect(labels.QUEUE_AGING_AXIS_LABELS).toEqual({
      overdue: 'Overdue',
      under_2h: 'Under 2h',
      from_2_to_8h: '2 to 8h',
      from_8_to_24h: '8 to 24h',
      over_24h: '24h or more',
    });
    expect(Object.isFrozen(labels.QUEUE_AGING_AXIS_LABELS)).toBe(true);
  });

  // @spec UI-DS-LABEL-042
  it('names the queue.overdue KPI rail card of every role whose rail shows it, by the stages it counts', async () => {
    const labels = await import('../../../src/ui/labels.js');
    const { KPI_COUNTS } = await import('../../../src/work/KpiRail.jsx');
    const roles = Object.keys(KPI_COUNTS).filter((role) => KPI_COUNTS[role].includes('queue.overdue'));
    expect(sorted(Object.keys(labels.KPI_OVERDUE_LABELS ?? {}))).toEqual(sorted(roles));
    expect(labels.KPI_OVERDUE_LABELS).toEqual({
      qa_lead: 'Overdue in QA Lead stages',
      ops_lead: 'Overdue coaching',
      program_director: 'Overdue, escalated to you',
      administrator: 'Overdue, every stage',
    });
    expect(Object.isFrozen(labels.KPI_OVERDUE_LABELS)).toBe(true);
  });

  // @spec UI-DS-LABEL-036
  it('names every named drill group of the RPT catalog', async () => {
    const labels = await import('../../../src/ui/labels.js');
    const { METRICS } = await import('../../../src/domain/metrics/catalog.js');
    // A named group list is an array, or an object of arrays per outcome (sla.outcome: noncompliant closed and open).
    const named = (groups) => (Array.isArray(groups) ? groups : groups && typeof groups === 'object' ? Object.values(groups).flat() : []);
    const groups = Object.values(METRICS).flatMap((m) => named(m.drill?.groups));
    expect(sorted(Object.keys(labels.METRIC_SPLIT_LABELS))).toEqual(sorted(new Set(groups)));
  });
});

describe('the SLA attempt detail label maps (sub-slice 3e)', () => {
  // @spec UI-DS-LABEL-037, UI-DS-LABEL-038, UI-DS-LABEL-039, UI-DS-LABEL-040
  it('name every SLA start basis, attempt closure kind, closure reason and breach documentation status by the SLA enums', async () => {
    const labels = await import('../../../src/ui/labels.js');
    const sla = await import('../../../src/domain/schemas/sla.js');
    for (const [map, keys] of [
      [labels.SLA_START_BASIS_LABELS, sla.START_BASES],
      [labels.SLA_CLOSURE_KIND_LABELS, sla.CLOSURE_KINDS],
      [labels.SLA_CLOSURE_REASON_LABELS, sla.CLOSURE_REASONS],
      [labels.BREACH_DOCUMENTATION_STATUS_LABELS, sla.BREACH_DOCUMENTATION_STATUSES],
    ]) {
      expect(sorted(Object.keys(map))).toEqual(sorted(keys));
      for (const key of keys) {
        expect(typeof map[key], key).toBe('string');
        expect(map[key], key).not.toMatch(/_/);
      }
    }
    // The attempt closure map is its own: the evaluation closure kinds keep CLOSURE_KIND_LABELS.
    expect(labels.SLA_CLOSURE_KIND_LABELS).not.toBe(labels.CLOSURE_KIND_LABELS);
    expect(labels.BREACH_DOCUMENTATION_STATUS_LABELS.documented_on_predecessor).toBe("Documented on the deleted draft's attempt");
  });
});
