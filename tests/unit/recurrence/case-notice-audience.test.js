// Who a confirmed recurrence case action notifies, as the case page's
// ConfirmDialog states it (sub-slice 8, area A3; decisions G182 and G183 in
// docs/research/slice8/decisions-8.md).
//
// caseNoticeAudience(action, caseRecord, programName) in
// src/recurrence/caseActions.js is pure and names roles only, from RECUR's
// Notification Requests table (docs/intent/recurrence/recurrence-design.md):
//   route                "Operational Leads and Program Directors of {program} are notified."
//   resolve and
//   confirmLowerTier     "Other QA Leads are notified." or, when
//                        routedInCurrentEpisode(caseRecord), "Other QA Leads
//                        and the Operational Leads and Program Directors of
//                        {program} are notified."
// A routing in an earlier episode does not count (RECUR-CORE-020).
//
// Staged under tests/_pending/slice8/unit/recurrence/; the sub-slice 8
// pre-flight moves it to tests/unit/recurrence/, so the relative imports
// below are written for that final place.
//
// Vitest project 'ui'. Test data only.

import { describe, expect, it } from 'vitest';

import { routedInCurrentEpisode } from '../../../src/domain/recurrence.js';
import { caseNoticeAudience } from '../../../src/recurrence/caseActions.js';
import { caseRecord } from '../../helpers/ui/recurrence-case-fixtures.js';

const PROGRAM = 'Test Program North';
const LEADS = `Operational Leads and Program Directors of ${PROGRAM} are notified.`;
const QA_ONLY = 'Other QA Leads are notified.';
const QA_AND_LEADS = `Other QA Leads and the Operational Leads and Program Directors of ${PROGRAM} are notified.`;

const neverRouted = () => caseRecord('action_logged');
const routed = () => caseRecord('routed');
/** Reopened in episode 2 after a routing in episode 1. */
const routedEarlierEpisode = () => ({ ...caseRecord('routed'), status: 'open', episode: 2 });

describe('caseNoticeAudience', () => {
  it('the fixtures are what their names say', () => {
    expect(routedInCurrentEpisode(neverRouted())).toBe(false);
    expect(routedInCurrentEpisode(routed())).toBe(true);
    expect(routedInCurrentEpisode(routedEarlierEpisode())).toBe(false);
  });

  // @spec UI-PAGE-RECUR-014
  it.each([
    ['route', 'never routed', neverRouted, LEADS],
    ['route', 'routed', routed, LEADS],
    ['resolve', 'never routed', neverRouted, QA_ONLY],
    ['resolve', 'routed in the current episode', routed, QA_AND_LEADS],
    ['resolve', 'routed in an earlier episode only', routedEarlierEpisode, QA_ONLY],
    ['confirmLowerTier', 'never routed', neverRouted, QA_ONLY],
    ['confirmLowerTier', 'routed in the current episode', routed, QA_AND_LEADS],
    ['confirmLowerTier', 'routed in an earlier episode only', routedEarlierEpisode, QA_ONLY],
  ])('%s on a case %s names the roles RECUR notifies', (action, _what, build, sentence) => {
    const record = build();
    const before = structuredClone(record);
    expect(caseNoticeAudience(action, record, PROGRAM)).toBe(sentence);
    expect(record, 'the case record is not changed').toEqual(before);
  });

  // @spec UI-PAGE-RECUR-014
  it('puts the given program name in the sentence', () => {
    const text = caseNoticeAudience('route', routed(), 'Haven');
    expect(text).toBe('Operational Leads and Program Directors of Haven are notified.');
    expect(text).not.toContain(PROGRAM);
  });
});
