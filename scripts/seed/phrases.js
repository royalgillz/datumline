// The seed's fixed text: the phrase bank and the HAVEN snippet library
// (data-platform design: Starting Data: Archive and Seed > Seed generator,
// the plan bullets on comments, evidence and snippets; Module Map > Scripts
// `scripts/seed/phrases.js`).
//
// PHRASES groups every sentence the plan writes into an evaluation, a
// review, a coaching record, a breach, a governance item or a recurrence
// case. SNIPPETS is the snippet library the seed creates through MDATA's
// snippet create action. No entry holds a person's name or a run of six or
// more digits, so nothing here reads as a patient identifier.
// Test data only.
// @spec DATA-SEED-034, DATA-SEED-060

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

/** The phrase bank, grouped by the field each group fills. Every leaf is a string. */
export const PHRASES = deepFreeze({
  rubricComment: {
    low: [
      'The required verification step was skipped before discussing medications.',
      'The caller was interrupted several times and the concern was not explored.',
      'The medication list was not confirmed against the prescription on file.',
      'The agent gave incomplete next steps and no callback window.',
      'Key program information was missing from the explanation.',
      'The objection was dismissed instead of being addressed.',
    ],
    mid: [
      'Most steps were followed; the summary at the end was brief.',
      'Good listening overall, with one missed chance to confirm understanding.',
      'The explanation was accurate but used some program jargon.',
      'Follow-up was planned, though the timing was left vague.',
      'Pacing was uneven during the medication review.',
      'The escalation path was mentioned but not fully explained.',
    ],
    high: [
      'Clear, complete and courteous throughout the call.',
      'Confirmed every prescription detail and read back the changes.',
      'Explained the program plainly and checked understanding.',
      'Handled the concern calmly and offered a concrete next step.',
      'Excellent structure with a clear summary and callback plan.',
      'Recognized the risk early and followed the escalation steps.',
    ],
    rework: [
      'Updated after review: the verification gap is now described precisely.',
      'Revised to reflect the full medication confirmation heard on the recording.',
      'Clarified after review; the follow-up plan was confirmed at the end.',
      'Rating revisited after listening again to the second half of the call.',
    ],
  },
  flagComment: {
    'RF-04': [
      'The required confirmation of the dosage change was not completed.',
      'Pharmacy confirmation was promised but never completed on the call.',
    ],
    'RF-07': [
      'A reported side effect was not escalated or scheduled for follow-up.',
      'No follow-up was arranged after the caller described new symptoms.',
    ],
    'CF-03': [
      'The agent told the caller to stop a medication without clinical direction.',
      'The agent suggested a dose change, which is outside the agent role.',
    ],
  },
  naJustification: [
    'No objection was raised during the call, so this rubric does not apply.',
    'Audio and video were not part of this encounter type.',
    'No medication concern came up, so this rubric does not apply.',
    'The call ended before any follow-up planning was possible.',
  ],
  overallComment: {
    meets_standard: [
      'A strong call that met the program standard throughout.',
      'Well handled from start to finish; no coaching needed.',
    ],
    medium: [
      'A solid call with a few gaps worth a short coaching conversation.',
      'Generally good, with room to tighten the confirmation steps.',
    ],
    high: [
      'Several required steps were missed; coaching is recommended.',
      'The call needs targeted coaching on confirmation and follow-up.',
    ],
    critical: [
      'Serious gaps on this call; leadership review and coaching are needed.',
      'This call fell well below standard and needs prompt coaching.',
    ],
    rework: [
      'Revised after review to describe the gaps more precisely.',
      'Updated summary after the second listen to the recording.',
    ],
  },
  closeComment: [
    'Reviewed and confirmed; no escalation is needed for this call.',
    'Scores agree with the recording; closing without escalation.',
  ],
  returnReason: [
    'Please recheck the ratings against the recording and add evidence.',
    'The flag selection does not match what was heard on the call.',
    'Some comments are missing for the low ratings; please complete them.',
    'Please review the encounter details and the N/A choices.',
  ],
  instructions: [
    'Review the verification steps with the agent using this call.',
    'Coach on escalation of reported side effects and document the plan.',
    'Walk through the confirmation checklist and agree on a practice plan.',
  ],
  coachingNotes: [
    'Reviewed the call together and listened to the key section twice.',
    'Discussed the missed steps and practiced the confirmation script.',
  ],
  correctiveAction: [
    'Use the confirmation checklist on every medication call for two weeks.',
    'Escalate every reported side effect through the documented path.',
  ],
  expectedImprovement: [
    'Complete confirmations on all calls in the next review period.',
    'Consistent escalation and a clear callback plan on each call.',
  ],
  coachingReturnReason: [
    'Please add the corrective action and the agreed follow-up date.',
    'The coaching notes do not cover the critical failure; please expand.',
  ],
  acceptComment: [
    'Coaching record reviewed and accepted; the plan looks complete.',
    'Accepted after review; the follow-up was confirmed with the agent.',
  ],
  breachExplanation: [
    'The review queue was longer than usual after a staffing gap.',
    'The recording could not be opened until access was restored.',
    'The work waited on clarification from another team.',
    'A coverage gap delayed the next step on this evaluation.',
  ],
  breachOtherReason: [
    'A planned team training session took the whole afternoon.',
    'An unplanned site closure interrupted the working day.',
  ],
  reopenReason: [
    'Reopened to review the flag decision after new information.',
    'Reopened so the QAS can correct the scoring on this call.',
  ],
  correctionReason: [
    'The encounter time was entered from the wrong recording.',
    'The call was handled by a different Care Navigator than recorded.',
  ],
  deleteReason: ['Created by mistake for a call that was already audited.'],
  governanceReason: [
    'Add the company closure day to the program calendar.',
    'Extend the QA Lead review allowance for medium severity calls.',
    'Shorten the QAS submission allowance to speed up audits.',
    'Add a breach category for training days.',
    'Seed setup: bring in the archived Haven configuration.',
  ],
  decisionReason: [
    'Approved: the closure day is confirmed by operations leadership.',
    'Rejected: the current allowance is meeting the service target.',
    'Approved: training days need their own breach category.',
  ],
  caseNote: [
    'Coaching session scheduled and the plan shared with the agent.',
    'Discussed the repeated pattern with the agent and set goals.',
    'Pattern reviewed; routing to leadership as the tier requires.',
  ],
  evidenceNote: [
    'Completion evidence: retraining finished and attendance confirmed.',
    'Corrective action plan signed and reviewed with the agent.',
  ],
  resolveNote: [
    'Resolved: coaching completed and no repeat in recent calls.',
    'Resolved after the corrective plan was completed and verified.',
  ],
  lowerTierReason: ['The pattern no longer warrants the higher tier after the correction.'],
  deactivateReason: ['Left the program at the end of the assignment period.'],
  activateReason: ['Seed setup: the program is configured and ready for audits.'],
  policyReason: ['Seed setup: the organization default recurrence policy.'],
  // The missing-owner story's SLA owner reassignment (G243); the seed draws no PRNG value for it.
  reassignReason: ['The assigned Operations user left the program, so the coaching moves to the Operations team.'],
});

/**
 * The HAVEN snippet library (DATA-SEED-060): `{ title, body, fieldKind,
 * ratingBand }`, created in this order. Bodies carry no placeholders, so the
 * inserted text is the body itself.
 */
export const SNIPPETS = deepFreeze([
  { title: 'Verification skipped', body: 'Identity verification was not completed before the medication discussion.', fieldKind: 'rubric_comment', ratingBand: 'low' },
  { title: 'Confirmation incomplete', body: 'The prescription details were not read back to the caller for confirmation.', fieldKind: 'rubric_comment', ratingBand: 'low' },
  { title: 'Summary brief', body: 'The call closed with a brief summary; the next steps could be clearer.', fieldKind: 'rubric_comment', ratingBand: 'mid' },
  { title: 'Follow-up vague', body: 'A follow-up was offered without a specific time or channel.', fieldKind: 'rubric_comment', ratingBand: 'mid' },
  { title: 'Clear and complete', body: 'Every required step was covered clearly and in order.', fieldKind: 'rubric_comment', ratingBand: 'high' },
  { title: 'Strong listening', body: 'Listened well, confirmed the concern and checked understanding.', fieldKind: 'rubric_comment', ratingBand: 'high' },
]);
