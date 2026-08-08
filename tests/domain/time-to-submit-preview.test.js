// Unit tests for the shared time-to-submit function (build slice 10,
// sub-slice 10b, area B10; decision G247): the pure
// `timeToSubmitBusinessHours(evaluation, encounterAtIso)` in `src/domain`,
// which the Correct encounter date and time dialog previews and EVAL's
// correction handler stores, so one function gives both. It returns the
// business hours from `encounterAtIso` to the evaluation's `submittedAtIso`
// under the calendar snapshot of the first `qas_submission` attempt chain,
// and null when the evaluation has no `qas_submission` attempt.
//
// Staged under tests/_pending/slice10/domain/; the 10b pre-flight moves it to
// tests/domain/ by removing the `_pending/slice10/` segment, so the imports
// below are relative to that final place. G247 names the module only as
// `src/domain`; the import is src/domain/workflow.js, where EVAL's shared
// encounter helpers live (encounterLocalProblem, used by the same dialog).
// The pre-flight corrects the path if the design names another module.
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (Corrections:
// time to submit recomputed on the basis of the first `qas_submission`
// attempt's calendar; the submit handler's "business hours from the
// encounter to the first submission, under the calendar snapshot of the first
// qas_submission attempt chain"), the SLA design (businessHoursBetween) and
// decision G247 in docs/research/slice10/decisions-10.md. Every expected value
// below is worked by hand from the calendar snapshots (09:00 to 18:00 local,
// Monday to Friday, Columbus Day Oct 12, 2026 a holiday).
//
// Vitest project 'server' (node). Test data only: every ID is fictional.

import { describe, expect, it } from 'vitest';

import { timeToSubmitBusinessHours } from '../../src/domain/workflow.js';
import { CALENDAR_SNAPSHOT } from '../helpers/server/sla-close-fixtures.js';

const PACIFIC = Object.freeze({ ...CALENDAR_SNAPSHOT, timezone: 'America/Los_Angeles' });
const CENTRAL = Object.freeze({ ...CALENDAR_SNAPSHOT, timezone: 'America/Chicago' });

function attempt(id, stageType, calendarSnapshot) {
  return { id, stageType, calendarSnapshot, startedAtIso: '2026-10-01T13:00:00.000Z', closedAtIso: null };
}

/** A submitted evaluation: first submission Fri Oct 2, 2026 13:00 EDT (17:00Z). */
function evaluation({ submittedAtIso = '2026-10-02T17:00:00.000Z', slaAttempts = [attempt('ATT-1', 'qas_submission', CALENDAR_SNAPSHOT)] } = {}) {
  return Object.freeze({ id: 'EV-1034', status: 'submitted', submittedAtIso, slaAttempts });
}

describe('timeToSubmitBusinessHours', () => {
  // @spec UI-PAGE-DIALOG-006
  it('counts business hours from the encounter to the first submission on the first qas_submission calendar', () => {
    // Thu Oct 1 09:00 EDT to Fri Oct 2 13:00 EDT: 9 + 4.
    expect(timeToSubmitBusinessHours(evaluation(), '2026-10-01T13:00:00.000Z')).toBe(13);
    // Thu 15:00 to 18:00 and Fri 09:00 to 13:00: 3 + 4.
    expect(timeToSubmitBusinessHours(evaluation(), '2026-10-01T19:00:00.000Z')).toBe(7);
    // Fri 11:15 to 13:00.
    expect(timeToSubmitBusinessHours(evaluation(), '2026-10-02T15:15:00.000Z')).toBe(1.75);
  });

  // @spec UI-PAGE-DIALOG-006
  it('skips nights, weekends and the snapshot\'s holidays', () => {
    // Fri Oct 9 17:00 EDT to Tue Oct 13 10:00 EDT: 1 (Fri) + 0 (weekend) + 0 (Columbus Day) + 1 (Tue).
    const record = evaluation({ submittedAtIso: '2026-10-13T14:00:00.000Z' });
    expect(timeToSubmitBusinessHours(record, '2026-10-09T21:00:00.000Z')).toBe(2);
  });

  // @spec UI-PAGE-DIALOG-006
  it('uses the calendar of the first qas_submission attempt chain, not a later attempt\'s', () => {
    // Encounter Thu Oct 1 18:30 EDT = 15:30 PDT. On the Pacific calendar: Thu 15:30 to 18:00 (2.5) and Fri 09:00 to
    // 10:00 PDT (1); on the Eastern calendar it would be 0 + 4.
    const record = evaluation({
      slaAttempts: [attempt('ATT-1', 'qas_submission', PACIFIC), attempt('ATT-2', 'qa_lead_review', CALENDAR_SNAPSHOT), attempt('ATT-3', 'qas_rework', CENTRAL)],
    });
    expect(timeToSubmitBusinessHours(record, '2026-10-01T22:30:00.000Z')).toBe(3.5);
  });

  // @spec UI-PAGE-DIALOG-006
  it('is zero when the encounter is the submission instant, and null without a qas_submission attempt', () => {
    expect(timeToSubmitBusinessHours(evaluation(), '2026-10-02T17:00:00.000Z')).toBe(0);
    expect(timeToSubmitBusinessHours(evaluation({ slaAttempts: [] }), '2026-10-01T13:00:00.000Z')).toBeNull();
  });

  // @spec UI-PAGE-DIALOG-006
  it('is pure: the evaluation is not changed', () => {
    const record = evaluation();
    const before = JSON.stringify(record);
    timeToSubmitBusinessHours(record, '2026-10-01T13:00:00.000Z');
    expect(JSON.stringify(record)).toBe(before);
  });
});
