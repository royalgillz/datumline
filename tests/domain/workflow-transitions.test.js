// EVAL's transition table in the shared domain module (src/domain/workflow.js).
//
// Expected behavior comes from docs/intent/evaluation-workflow/evaluation-workflow-design.md:
//   - Lifecycle State Machine, Status keys: records store the key
//     (`draft`, `submitted`, `returned`, `assigned_ops`, `coaching_delivered`,
//     `closed`); display labels belong to UI's `STATUS_LABELS` and this
//     component defines none.
//   - Transition table: the actions and their source statuses (create: none;
//     update, submit: draft, returned; closeNotEscalated, returnForRework,
//     assignToOperations, bulkAssignToOperations: submitted; saveCoachingDraft,
//     submitCoaching: assigned_ops; returnCoaching, acceptCoaching,
//     bulkAcceptCoaching: coaching_delivered; adminReopen: assigned_ops,
//     coaching_delivered, closed; correctEncounter, correctCareNavigator:
//     submitted, assigned_ops, coaching_delivered, closed; deleteDraft and
//     restoreDraft: draft).
// Module contract: data-platform design, Module Map (slice 2), shared domain
// module files (`workflow.js`: transition table, owner EVAL, sub-slice 2e).
//
// Contract choices where no design fixes the detail:
//   - The table is the named export `TRANSITIONS`, an object keyed by action
//     name whose entries carry `from`, the array of source status keys
//     (`[]` for create). The order inside `from` is not asserted.
//   - SLA's `reassignSlaOwner` is not an EVAL action and is not a key.
//
// Not asserted, because no design or spec fixes it: the target-status field
// name of an entry, whether the table is frozen, and the soft-deleted and
// never-submitted preconditions of deleteDraft and restoreDraft (they are
// record conditions beyond the status key, covered by the action tests).
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as evaluationSchemas from '../../src/domain/schemas/evaluation.js';
import * as workflow from '../../src/domain/workflow.js';
import { TRANSITIONS } from '../../src/domain/workflow.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Every EVAL server source: the domain module, the record schema, the component and its services (never server/index.cjs). */
const EVAL_SERVER_SOURCES = [
  'src/domain/workflow.js',
  'src/domain/schemas/evaluation.js',
  'server/components/eval.js',
  'server/services/evaluations.js',
  ...readdirSync(path.join(repoRoot, 'server', 'services', 'evaluations'))
    .filter((name) => name.endsWith('.js'))
    .map((name) => `server/services/evaluations/${name}`),
];

const STATUS_KEYS = ['assigned_ops', 'closed', 'coaching_delivered', 'draft', 'returned', 'submitted'];

const EXPECTED_FROM = {
  create: [],
  update: ['draft', 'returned'],
  submit: ['draft', 'returned'],
  closeNotEscalated: ['submitted'],
  returnForRework: ['submitted'],
  assignToOperations: ['submitted'],
  bulkAssignToOperations: ['submitted'],
  saveCoachingDraft: ['assigned_ops'],
  submitCoaching: ['assigned_ops'],
  returnCoaching: ['coaching_delivered'],
  acceptCoaching: ['coaching_delivered'],
  bulkAcceptCoaching: ['coaching_delivered'],
  adminReopen: ['assigned_ops', 'closed', 'coaching_delivered'],
  correctEncounter: ['assigned_ops', 'closed', 'coaching_delivered', 'submitted'],
  correctCareNavigator: ['assigned_ops', 'closed', 'coaching_delivered', 'submitted'],
  deleteDraft: ['draft'],
  restoreDraft: ['draft'],
};

/** The long and short display labels UI's STATUS_LABELS holds (design system). */
const DISPLAY_LABELS = [
  'Submitted for QA Lead Review',
  'QA Lead review',
  'Returned for Rework',
  'Assigned to Operations',
  'With Operations',
  'Coaching Delivered',
  'Coaching to verify',
  'Open / Draft',
];

describe('TRANSITIONS', () => {
  // @spec EVAL-REC-043
  it('has exactly one entry per EVAL action of the transition table', () => {
    expect(Object.keys(TRANSITIONS).sort()).toEqual(Object.keys(EXPECTED_FROM).sort());
    expect(Object.keys(TRANSITIONS)).toHaveLength(17);
    expect(TRANSITIONS).not.toHaveProperty('reassignSlaOwner');
  });

  // @spec EVAL-REC-043
  it.each(Object.entries(EXPECTED_FROM))('lists the source statuses of %s', (action, from) => {
    expect([...TRANSITIONS[action].from].sort()).toEqual([...from].sort());
  });

  // @spec EVAL-REC-043
  it('names source statuses only by the six lifecycle keys, and every key appears', () => {
    const used = new Set(Object.values(TRANSITIONS).flatMap((entry) => entry.from));
    for (const status of used) {
      expect(STATUS_KEYS, `unexpected status ${status}`).toContain(status);
    }
    expect([...used].sort()).toEqual(STATUS_KEYS);
  });

  // @spec EVAL-REC-043
  it('lets no QA Lead decision start from a draft or returned record', () => {
    for (const action of ['closeNotEscalated', 'returnForRework', 'assignToOperations']) {
      expect(TRANSITIONS[action].from).not.toContain('draft');
      expect(TRANSITIONS[action].from).not.toContain('returned');
    }
    expect(TRANSITIONS.correctEncounter.from).not.toContain('draft');
    expect(TRANSITIONS.correctEncounter.from).not.toContain('returned');
  });
});

describe('no status display labels in workflow.js', () => {
  // @spec EVAL-STATE-022
  it('exports nothing named as a label map', () => {
    const labelExports = Object.keys(workflow).filter((name) => /label/i.test(name));
    expect(labelExports).toEqual([]);
  });

  // @spec EVAL-STATE-022, EVAL-REC-043
  it('exports no object that maps the status keys to text', () => {
    for (const [name, value] of Object.entries(workflow)) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
      const mapsEveryStatus = STATUS_KEYS.every((key) => Object.hasOwn(value, key));
      if (!mapsEveryStatus) continue;
      const textValues = STATUS_KEYS.filter((key) => typeof value[key] === 'string' || typeof value[key]?.long === 'string');
      expect(textValues, `${name} maps status keys to text`).toEqual([]);
    }
  });

  // @spec EVAL-STATE-022
  it('holds none of the UI status labels in its source', () => {
    expect(EVAL_SERVER_SOURCES.length).toBeGreaterThan(5);
    for (const file of EVAL_SERVER_SOURCES) {
      // Comments are prose, not label definitions: only the code is scanned.
      const source = readFileSync(path.join(repoRoot, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      for (const label of DISPLAY_LABELS) {
        expect(source.includes(label), `${file} contains "${label}"`).toBe(false);
      }
      expect(/\bSTATUS_LABELS\b/.test(source), `${file} names STATUS_LABELS`).toBe(false);
      expect(source, `${file} exports a label map`).not.toMatch(/export\s+(const|let|function)\s+\w*label/i);
    }
  });

  // @spec EVAL-STATE-022
  it('exports no status label map from the evaluation schema module', () => {
    for (const [name, value] of Object.entries(evaluationSchemas)) {
      expect(/label/i.test(name), `${name} is named as a label map`).toBe(false);
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
      const textValues = STATUS_KEYS.filter((key) => typeof value[key] === 'string' || typeof value[key]?.long === 'string');
      expect(textValues, `${name} maps status keys to text`).toEqual([]);
    }
  });

  // @spec EVAL-REC-043
  it('moves a record only to null or one of the six lifecycle keys', () => {
    for (const [action, entry] of Object.entries(TRANSITIONS)) {
      expect(entry.to === null || STATUS_KEYS.includes(entry.to), `${action}.to is ${entry.to}`).toBe(true);
    }
  });
});
