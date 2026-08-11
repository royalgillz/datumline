// The sub-slice 10b label maps (decision G226; design-system design, Labels):
// USER_STATUS_LABELS keyed by IAM's USER_STATUSES, HEALTH_STATUS_LABELS and
// JOB_OUTCOME_LABELS keyed by DATA's src/domain/health.js, and
// AUDIT_ENTITY_LABELS and AUDIT_ACTION_LABELS keyed by DATA's
// src/domain/audit.js, and OPEN_WORK_KIND_LABELS keyed by IAM's
// OPEN_WORK_KINDS. Each map is frozen, has exactly one readable label per
// key of its enum, and is on the coverage list (UI-DS-LABEL-010).
//
// Texts the design fixes are asserted (UI-DS-LABEL-055 to 057, and the
// examples of 058 and 059); every other text is checked as readable: no raw
// key, no underscore, no Unknown fallback.
//
// Vitest project 'ui'. Test data only.
import { describe, expect, it } from 'vitest';

import { AUDIT_ACTION_CODES, AUDIT_ENTITY_TYPES } from '@/domain/audit.js';
import { HEALTH_STATUSES, JOB_OUTCOMES } from '@/domain/health.js';
import { OPEN_WORK_KINDS, USER_STATUSES } from '@/domain/schemas/user.js';
import { AUDIT_ACTION_LABELS, AUDIT_ENTITY_LABELS, HEALTH_STATUS_LABELS, JOB_OUTCOME_LABELS, OPEN_WORK_KIND_LABELS, USER_STATUS_LABELS, label } from '@/ui/labels.js';

const sorted = (list) => [...list].sort();

/** A usable label: non-empty, not the Unknown fallback, no raw key in it. */
function readable(text) {
  return typeof text === 'string' && text.trim() !== '' && !text.startsWith('Unknown (') && !/_/.test(text) && !/\./.test(text);
}

// [name, map, the src/domain key list it is keyed by]
const MAPS = [
  ['USER_STATUS_LABELS', () => USER_STATUS_LABELS, () => USER_STATUSES],
  ['OPEN_WORK_KIND_LABELS', () => OPEN_WORK_KIND_LABELS, () => OPEN_WORK_KINDS],
  ['HEALTH_STATUS_LABELS', () => HEALTH_STATUS_LABELS, () => HEALTH_STATUSES],
  ['JOB_OUTCOME_LABELS', () => JOB_OUTCOME_LABELS, () => JOB_OUTCOMES],
  ['AUDIT_ENTITY_LABELS', () => AUDIT_ENTITY_LABELS, () => AUDIT_ENTITY_TYPES],
  ['AUDIT_ACTION_LABELS', () => AUDIT_ACTION_LABELS, () => AUDIT_ACTION_CODES],
];

describe('the sub-slice 10b label maps', () => {
  // @spec UI-DS-LABEL-010, UI-DS-LABEL-055, UI-DS-LABEL-056, UI-DS-LABEL-057, UI-DS-LABEL-058, UI-DS-LABEL-059, UI-DS-LABEL-060
  it.each(MAPS)('%s is frozen and labels exactly the keys of its domain enum, each readably', (name, map, keys) => {
    expect(Object.isFrozen(map()), name).toBe(true);
    expect(sorted(Object.keys(map())), name).toEqual(sorted(new Set(keys())));
    for (const key of keys()) expect(readable(label(map(), key)), `${name}.${key}`).toBe(true);
  });

  // @spec UI-DS-LABEL-055, UI-DS-LABEL-056, UI-DS-LABEL-057
  it('gives the user statuses, health statuses and job outcomes the texts the design names', () => {
    expect(USER_STATUS_LABELS).toEqual({ active: 'Active', inactive: 'Inactive' });
    expect(HEALTH_STATUS_LABELS).toEqual({ ok: 'Healthy', degraded: 'Degraded', unavailable: 'Unavailable' });
    expect(JOB_OUTCOME_LABELS).toEqual({ ok: 'Succeeded', changed: 'Succeeded with changes', failed: 'Failed' });
  });

  // @spec UI-DS-LABEL-060
  it('gives the open-work kinds the texts the design names', () => {
    expect(OPEN_WORK_KIND_LABELS).toEqual({ draft: 'Draft', returned: 'Returned for rework', coaching: 'Coaching', sla_owner: 'Stage owner' });
  });

  // @spec UI-DS-LABEL-058, UI-DS-LABEL-059
  it('names the audit entity types and actions the design gives as examples, RPT codes included', () => {
    expect(AUDIT_ENTITY_LABELS).toMatchObject({ user: 'User', evaluation: 'Evaluation', program: 'Program', job: 'Job', settings: 'Settings' });
    expect(AUDIT_ACTION_LABELS['user.updated']).toBe('User updated');
    expect(AUDIT_ACTION_LABELS['user.setup_link_issued']).toBe('Setup link issued');
    for (const code of AUDIT_ACTION_CODES.filter((c) => c.startsWith('report_definition.') || c === 'export.generated')) {
      expect(readable(AUDIT_ACTION_LABELS[code]), code).toBe(true);
    }
    expect(AUDIT_ACTION_CODES.some((c) => c.startsWith('report_definition.'))).toBe(true);
    expect(AUDIT_ACTION_CODES).toContain('export.generated');
  });

  // @spec UI-DS-LABEL-059
  it('keys every audit action code on an entity type AUDIT_ENTITY_LABELS names', () => {
    for (const code of AUDIT_ACTION_CODES) expect(Object.hasOwn(AUDIT_ENTITY_LABELS, code.split('.')[0]), code).toBe(true);
  });
});
