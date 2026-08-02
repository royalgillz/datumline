// The record schemas of the SLA episode and governance collections in the
// shared domain module (src/domain/schemas/sla.js, sub-slice 2d), checked
// through DATA's `validate(schema, value)` wrapper.
//
// Expected shapes come from docs/intent/sla/sla-design.md: Missing-owner
// episodes (the `slaOwnerEpisodes` field table; "versioned ... never
// deleted", so the record has no `deleted` key), SLA Configuration Governance
// (the request field table and the history entry `{ id, programCode, subject,
// priorValue, newValue, priorRevision, newRevision, sourceCollection,
// sourceId, activatedAtIso, effectiveFromIso }`) and Breach Category
// Governance (the change set field list). Schemas are strict (data-platform
// design, Schema validation).
//
// Test data only. Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';

import {
  breachCategoryChangeSetRecordSchema,
  createChangeSetRequestSchema,
  createConfigurationRequestSchema,
  governanceActionSchemas,
  reassignSlaOwnerRequestSchema,
  slaConfigurationHistoryRecordSchema,
  slaConfigurationRequestRecordSchema,
  slaOwnerEpisodeRecordSchema,
} from '../../../src/domain/schemas/sla.js';
import { validate } from '../../../src/domain/schemas/validate.js';
import { testUlid } from '../../helpers/server/seeded-random.js';

const AT = '2026-10-05T14:00:00.000Z';
const USER = `USR-${testUlid(11)}`;
const envelope = (prefix, n) => ({ id: `${prefix}-${testUlid(n)}`, version: 1, createdAtIso: AT, createdByUserId: null, updatedAtIso: AT, updatedByUserId: null });

const CALENDAR_VALUE = {
  timezone: 'America/New_York',
  businessStartLocal: '09:00',
  businessEndLocal: '18:00',
  workingDays: ['mon', 'tue', 'wed', 'thu', 'fri'],
  holidays: [{ holidayDate: '2026-12-25', label: 'Christmas Day' }],
  holidaysCoveredThroughDate: '2027-12-31',
};

function episode(overrides = {}) {
  return {
    ...envelope('SOE', 1),
    programCode: 'HAVEN',
    evaluationId: 'EV-1061',
    attemptId: `ATT-${testUlid(2)}`,
    chainRootAttemptId: `ATT-${testUlid(2)}`,
    ownershipEntryId: `OWN-${testUlid(3)}`,
    missingOwnerSinceIso: AT,
    startedBy: 'attempt_open',
    reasonAtStart: 'pool_empty',
    endedAtIso: null,
    endReason: null,
    ...overrides,
  };
}

function request(overrides = {}) {
  return {
    ...envelope('SCR', 4),
    programCode: 'HAVEN',
    subject: 'calendar',
    direct: false,
    baseRevision: 1,
    priorValue: CALENDAR_VALUE,
    proposedValue: { ...CALENDAR_VALUE, businessEndLocal: '17:00' },
    changedFields: [{ field: 'businessEndLocal', from: '18:00', to: '17:00' }],
    requestReason: 'The team now closes an hour earlier.',
    requestedByUserId: USER,
    requestedAtIso: AT,
    activationLocal: null,
    timezone: null,
    activationAtIso: null,
    decision: null,
    status: 'pending_approval',
    activatedAtIso: null,
    effectiveFromIso: null,
    activationError: null,
    ...overrides,
  };
}

const CATEGORIES = [
  { id: `BRC-${testUlid(5)}`, programCode: 'HAVEN', label: 'Workload', active: true, order: 1, kind: 'standard' },
  { id: `BRC-${testUlid(6)}`, programCode: 'HAVEN', label: 'Other', active: true, order: 2, kind: 'other' },
];

describe('slaOwnerEpisodeRecordSchema', () => {
  // @spec SLA-EPISODE-001
  it('accepts an open episode and an ended one', () => {
    expect(validate(slaOwnerEpisodeRecordSchema, episode()).fields).toEqual({});
    expect(validate(slaOwnerEpisodeRecordSchema, episode({ endedAtIso: AT, endReason: 'owner_valid' })).ok).toBe(true);
    expect(validate(slaOwnerEpisodeRecordSchema, episode({ endedAtIso: AT, endReason: 'superseded' })).ok).toBe(true);
  });

  // @spec SLA-EPISODE-001
  it('rejects a deleted key, an unknown startedBy, an unknown reason and an unknown endReason', () => {
    expect(Object.keys(validate(slaOwnerEpisodeRecordSchema, episode({ deleted: null })).fields)).toContain('deleted');
    expect(Object.keys(validate(slaOwnerEpisodeRecordSchema, episode({ startedBy: 'admin' })).fields)).toContain('startedBy');
    expect(Object.keys(validate(slaOwnerEpisodeRecordSchema, episode({ reasonAtStart: 'gone' })).fields)).toContain('reasonAtStart');
    expect(Object.keys(validate(slaOwnerEpisodeRecordSchema, episode({ endedAtIso: AT, endReason: 'abandoned' })).fields)).toContain('endReason');
  });
});

describe('slaConfigurationRequestRecordSchema', () => {
  // @spec SLA-GOV-002, SLA-GOV-005
  it('accepts a pending calendar request with its diff', () => {
    expect(validate(slaConfigurationRequestRecordSchema, request()).fields).toEqual({});
  });

  // @spec SLA-GOV-002
  it('checks the values against the schema of the subject', () => {
    const result = validate(slaConfigurationRequestRecordSchema, request({ subject: 'sla_config' }));
    expect(result.ok).toBe(false);
    expect(Object.keys(result.fields)).toEqual(expect.arrayContaining(['proposedValue.allowancesBusinessHours']));
  });
});

describe('breachCategoryChangeSetRecordSchema', () => {
  // @spec SLA-CHANGESET-001
  it('accepts a draft with no reason and a pending set with a created category', () => {
    const draft = {
      ...envelope('BCS', 7),
      programCode: 'HAVEN',
      status: 'draft',
      direct: false,
      baseCategoriesRevision: 1,
      operations: [],
      priorCategories: CATEGORIES,
      proposedCategories: CATEGORIES,
      changeSummary: [],
      requestReason: null,
      requestedByUserId: USER,
      activationLocal: null,
      timezone: null,
      activationAtIso: null,
      decision: null,
      activatedAtIso: null,
      effectiveFromIso: null,
      activationError: null,
    };
    expect(validate(breachCategoryChangeSetRecordSchema, draft).fields).toEqual({});
    const pending = {
      ...draft,
      status: 'pending_approval',
      operations: [{ op: 'create', label: 'Vendor delay' }],
      proposedCategories: [...CATEGORIES, { id: null, programCode: 'HAVEN', label: 'Vendor delay', active: true, order: 3, kind: 'standard' }],
      changeSummary: [{ op: 'create', breachCategoryId: null, labelBefore: null, labelAfter: 'Vendor delay' }],
      requestReason: 'Vendors delay more audits each week.',
    };
    expect(validate(breachCategoryChangeSetRecordSchema, pending).fields).toEqual({});
    expect(validate(breachCategoryChangeSetRecordSchema, { ...pending, operations: [{ op: 'delete', breachCategoryId: CATEGORIES[0].id }] }).ok).toBe(false);
  });
});

describe('slaConfigurationHistoryRecordSchema', () => {
  // @spec SLA-GOV-036
  it('accepts a breach category history entry naming its change set', () => {
    const entry = {
      ...envelope('SCH', 8),
      programCode: 'HAVEN',
      subject: 'breach_categories',
      priorValue: CATEGORIES,
      newValue: CATEGORIES,
      priorRevision: 1,
      newRevision: 2,
      sourceCollection: 'breachCategoryChangeSets',
      sourceId: `BCS-${testUlid(7)}`,
      activatedAtIso: AT,
      effectiveFromIso: AT,
    };
    expect(validate(slaConfigurationHistoryRecordSchema, entry).fields).toEqual({});
    expect(validate(slaConfigurationHistoryRecordSchema, { ...entry, sourceId: 'ATT-1' }).ok).toBe(false);
  });
});

// Request bodies: SLA design, SLA Configuration Governance > Request bodies
// and diff, and Breach Category Governance > Request bodies; data-platform
// design, Schema validation (every request schema in src/domain/schemas/,
// strict, every failing path).
describe('governance request body schemas', () => {
  // @spec SLA-API-006, SLA-API-008
  it('reports every missing field and an unknown key of a configuration request create', () => {
    const result = validate(createConfigurationRequestSchema, { programCode: 'HAVEN', subject: 'calendar', actorUserId: USER });
    expect(result.ok).toBe(false);
    expect(Object.keys(result.fields).sort()).toEqual(['activationLocal', 'actorUserId', 'baseRevision', 'proposedValue', 'requestReason']);
  });

  // @spec SLA-API-007
  it('accepts a Program Director change set create of programCode alone, the direct fields being optional', () => {
    expect(validate(createChangeSetRequestSchema, { programCode: 'HAVEN' }).fields).toEqual({});
  });

  // @spec SLA-CHANGESET-006, SLA-API-008
  it('reports a failing operation at operations.<n> and requires baseVersion on update', () => {
    const result = validate(governanceActionSchemas.update, { baseCategoriesRevision: 1, operations: [{ op: 'create' }] });
    expect(Object.keys(result.fields).sort()).toEqual(['baseVersion', 'operations.0.label']);
  });
});

// Sub-slice 2e: the reassignment action body (SLA design, Active Attempt
// Reassignment; build contract 2e, B2). Strict; `reason` is multiline text
// whose 10-character rule is business validation (`fields.reason`), so the
// schema accepts a short reason.
describe('reassignSlaOwnerRequestSchema', () => {
  const body = (overrides = {}) => ({
    baseVersion: 4,
    attemptId: `ATT-${testUlid(5)}`,
    newOwner: { ownerKind: 'user', ownerUserId: USER },
    reason: '  Covering for a planned absence.\r\n  ',
    ...overrides,
  });

  // @spec SLA-API-008, SLA-REASSIGN-001
  it('accepts the design body, a role pool owner and a short reason, normalizing the reason', () => {
    const result = validate(reassignSlaOwnerRequestSchema, body());
    expect(result.fields).toEqual({});
    expect(result.value.reason).toBe('Covering for a planned absence.');
    expect(validate(reassignSlaOwnerRequestSchema, body({ newOwner: { ownerKind: 'role_pool', ownerUserId: null }, reason: 'short' })).fields).toEqual({});
  });

  // @spec SLA-API-008, SLA-REASSIGN-001
  it('rejects an unknown key, a missing baseVersion and an unknown ownerKind, each at its path', () => {
    const { baseVersion, ...withoutVersion } = body();
    const result = validate(reassignSlaOwnerRequestSchema, { ...withoutVersion, newOwner: { ownerKind: 'team', ownerUserId: USER, extra: 1 }, actorUserId: USER });
    expect(result.ok).toBe(false);
    expect(Object.keys(result.fields).sort()).toEqual(['actorUserId', 'baseVersion', 'newOwner.extra', 'newOwner.ownerKind']);
  });
});
