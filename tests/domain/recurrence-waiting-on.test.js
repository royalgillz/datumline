// Domain tests of caseWaitingOn and the exported hasEvidenceAfterCutoff in
// src/domain/recurrence.js (recurrence design, States the UI Must Represent,
// "Waiting on", and the evidence cutoff of the Transition table): the role
// whose move an active case waits on, derived from its status, tier and
// RECUR's evidence rule, so the case header and the case list never say a
// case waits for evidence the server already counts.
//
// Vitest project 'server'. Test data only: every ID is fictional.

import { describe, expect, it } from 'vitest';

import { caseWaitingOn, hasEvidenceAfterCutoff } from '../../src/domain/recurrence.js';

const AT = '2026-10-08T16:00:00.000Z';
const EARLIER = '2026-10-08T15:00:00.000Z';
const rce = (n) => `RCE-01M4E3WC00000000000000${String(n).padStart(4, '0')}`;

/** A routed case in episode 1 on `tier`, routed at `routedAtIso` with entry ID rce(10), plus `log`. */
function routed(tier, log = [], routedAtIso = AT) {
  return {
    status: 'routed',
    episode: 1,
    requiredActionKey: tier,
    computedActionKey: tier,
    routings: [{ id: rce(10), routedAtIso, episode: 1 }],
    tierChanges: [{ id: rce(1), atIso: EARLIER, direction: 'reset', episode: 1 }],
    actionLog: log,
  };
}
const evidence = (id, atIso = AT, episode = 1) => ({ id, type: 'completion_evidence', atIso, episode });

describe('hasEvidenceAfterCutoff', () => {
  // @spec RECUR-STATE-018, UI-PAGE-RECUR-038
  it('counts evidence at the cutoff instant appended after the entry that set the cutoff', () => {
    expect(hasEvidenceAfterCutoff(routed('escalation_corrective', [evidence(rce(11))]))).toBe(true);
  });

  // @spec RECUR-STATE-018, UI-PAGE-RECUR-038
  it('does not count evidence at the cutoff instant appended before it, nor evidence of another episode', () => {
    expect(hasEvidenceAfterCutoff(routed('escalation_corrective', [evidence(rce(9))]))).toBe(false);
    expect(hasEvidenceAfterCutoff(routed('escalation_corrective', [evidence(rce(11), AT, 0)]))).toBe(false);
  });
});

describe('caseWaitingOn', () => {
  // @spec RECUR-UI-032
  it('waits on a QA Lead while the case is open or action_logged', () => {
    expect(caseWaitingOn({ ...routed('targeted_coaching'), status: 'open' })).toBe('qa_lead');
    expect(caseWaitingOn({ ...routed('escalation_corrective'), status: 'action_logged' })).toBe('qa_lead');
  });

  // @spec RECUR-UI-032
  it('waits on an Operational Lead while a routed case on a routing tier has no evidence after the cutoff', () => {
    expect(caseWaitingOn(routed('escalation_corrective'))).toBe('ops_lead');
    expect(caseWaitingOn(routed('immediate_leadership', [evidence(rce(9))]))).toBe('ops_lead');
  });

  // @spec RECUR-UI-032, RECUR-STATE-018
  it('waits on a QA Lead once evidence counts, even at the cutoff instant, and on a routed case below a routing tier', () => {
    expect(caseWaitingOn(routed('escalation_corrective', [evidence(rce(11))]))).toBe('qa_lead');
    expect(caseWaitingOn(routed('targeted_coaching'))).toBe('qa_lead');
  });

  // @spec RECUR-UI-032
  it('waits on no one while the case is resting', () => {
    expect(caseWaitingOn({ ...routed('escalation_corrective'), status: 'resolved' })).toBeNull();
    expect(caseWaitingOn({ ...routed('targeted_coaching'), status: 'adjusted_below_threshold' })).toBeNull();
  });
});
