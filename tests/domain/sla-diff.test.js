// Domain tests for `diffValues(prior, proposed)` in the shared domain module
// (src/domain/sla.js, sub-slice 2d): the server-computed `changedFields` of an
// SLA configuration request and of the preview query.
//
// Expected behavior comes from docs/intent/sla/sla-design.md, SLA
// Configuration Governance, Request bodies and diff: `changedFields` (built
// by `diffValues`) lists one `{ field, from, to }` per changed leaf of the
// value, `field` a dotted path (`businessEndLocal`,
// `allowancesBusinessHours.qa_lead_review.critical`,
// `alertPolicy.dueSoonRemainingFraction`); arrays (`workingDays`,
// `holidays`) are compared and listed whole. The value shapes are those of
// the same section: a calendar value `{ timezone, businessStartLocal,
// businessEndLocal, workingDays, holidays, holidaysCoveredThroughDate }` and
// an SLA configuration value `{ allowancesBusinessHours, alertPolicy }`.
// Code modules: `diffValues` is a shared domain function of `sla.js`, pure,
// so it never changes its inputs (data-platform design, Shared Domain Module,
// purity rules).
//
// Not asserted, because no design or spec fixes it: the order of the entries
// when several leaves change (compared here sorted by `field`), and whether
// two arrays with the same elements in another order count as changed.
//
// Test data only. Vitest project 'server' (node environment).

import { describe, expect, it } from 'vitest';

import { diffValues } from '../../src/domain/sla.js';

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

const CALENDAR = deepFreeze({
  timezone: 'America/New_York',
  businessStartLocal: '09:00',
  businessEndLocal: '18:00',
  workingDays: ['mon', 'tue', 'wed', 'thu', 'fri'],
  holidays: [
    { holidayDate: '2026-11-26', label: 'Thanksgiving Day' },
    { holidayDate: '2026-12-25', label: 'Christmas Day' },
  ],
  holidaysCoveredThroughDate: '2027-12-31',
});

const SLA_CONFIG = deepFreeze({
  allowancesBusinessHours: {
    qas_submission: 9,
    qas_rework: 9,
    qa_lead_review: { critical: 2, high: 9, medium: 18, meets_standard: 18 },
    ops_coaching: 9,
    qa_lead_verification: 9,
  },
  alertPolicy: { dueSoonRemainingFraction: 0.5, followUpAfterOverdueBusinessHours: null },
});

function changed(base, edit) {
  const value = structuredClone(base);
  edit(value);
  return deepFreeze(value);
}

const byField = (entries) => [...entries].sort((a, b) => a.field.localeCompare(b.field));

describe('diffValues on calendar values', () => {
  // @spec SLA-GOV-057, SLA-GOV-005
  it('lists one entry for a changed top-level leaf', () => {
    const proposed = changed(CALENDAR, (v) => {
      v.businessEndLocal = '17:00';
    });

    expect(diffValues(CALENDAR, proposed)).toEqual([{ field: 'businessEndLocal', from: '18:00', to: '17:00' }]);
  });

  // @spec SLA-GOV-057
  it('lists nothing for equal values', () => {
    expect(diffValues(CALENDAR, structuredClone(CALENDAR))).toEqual([]);
  });

  // @spec SLA-GOV-057
  it('compares and lists workingDays whole', () => {
    const proposed = changed(CALENDAR, (v) => {
      v.workingDays = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
    });

    expect(diffValues(CALENDAR, proposed)).toEqual([
      { field: 'workingDays', from: ['mon', 'tue', 'wed', 'thu', 'fri'], to: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'] },
    ]);
  });

  // @spec SLA-GOV-057
  it('compares and lists holidays whole, also when only one holiday label changes', () => {
    const added = changed(CALENDAR, (v) => {
      v.holidays.push({ holidayDate: '2027-01-01', label: "New Year's Day" });
    });
    const relabelled = changed(CALENDAR, (v) => {
      v.holidays[1].label = 'Christmas';
    });

    expect(diffValues(CALENDAR, added)).toEqual([{ field: 'holidays', from: CALENDAR.holidays, to: added.holidays }]);
    expect(diffValues(CALENDAR, relabelled)).toEqual([{ field: 'holidays', from: CALENDAR.holidays, to: relabelled.holidays }]);
  });

  // @spec SLA-GOV-057
  it('lists every changed field once', () => {
    const proposed = changed(CALENDAR, (v) => {
      v.timezone = 'America/Chicago';
      v.businessStartLocal = '08:30';
      v.workingDays = ['mon', 'tue', 'wed', 'thu'];
      v.holidaysCoveredThroughDate = '2028-12-31';
    });

    expect(byField(diffValues(CALENDAR, proposed))).toEqual([
      { field: 'businessStartLocal', from: '09:00', to: '08:30' },
      { field: 'holidaysCoveredThroughDate', from: '2027-12-31', to: '2028-12-31' },
      { field: 'timezone', from: 'America/New_York', to: 'America/Chicago' },
      { field: 'workingDays', from: ['mon', 'tue', 'wed', 'thu', 'fri'], to: ['mon', 'tue', 'wed', 'thu'] },
    ]);
  });
});

describe('diffValues on SLA configuration values', () => {
  // @spec SLA-GOV-057, SLA-GOV-005
  it('names a nested leaf by its dotted path', () => {
    const proposed = changed(SLA_CONFIG, (v) => {
      v.allowancesBusinessHours.qa_lead_review.critical = 3;
    });

    expect(diffValues(SLA_CONFIG, proposed)).toEqual([{ field: 'allowancesBusinessHours.qa_lead_review.critical', from: 2, to: 3 }]);
  });

  // @spec SLA-GOV-057
  it('lists alert policy leaves, including a change from null', () => {
    const proposed = changed(SLA_CONFIG, (v) => {
      v.alertPolicy.dueSoonRemainingFraction = 0.25;
      v.alertPolicy.followUpAfterOverdueBusinessHours = 4.5;
      v.allowancesBusinessHours.ops_coaching = 12;
    });

    expect(byField(diffValues(SLA_CONFIG, proposed))).toEqual([
      { field: 'alertPolicy.dueSoonRemainingFraction', from: 0.5, to: 0.25 },
      { field: 'alertPolicy.followUpAfterOverdueBusinessHours', from: null, to: 4.5 },
      { field: 'allowancesBusinessHours.ops_coaching', from: 9, to: 12 },
    ]);
  });

  // @spec SLA-GOV-057
  it('lists a change back to null', () => {
    const prior = changed(SLA_CONFIG, (v) => {
      v.alertPolicy.followUpAfterOverdueBusinessHours = 9;
    });

    expect(diffValues(prior, SLA_CONFIG)).toEqual([{ field: 'alertPolicy.followUpAfterOverdueBusinessHours', from: 9, to: null }]);
  });

  // @spec SLA-GOV-057
  it('lists nothing for equal values and never changes its inputs', () => {
    const prior = structuredClone(SLA_CONFIG);
    const proposed = structuredClone(SLA_CONFIG);

    expect(diffValues(deepFreeze(prior), deepFreeze(proposed))).toEqual([]);
    expect(prior).toEqual(SLA_CONFIG);
    expect(proposed).toEqual(SLA_CONFIG);
  });
});
