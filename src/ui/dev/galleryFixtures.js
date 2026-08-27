// Design-system gallery fixtures (development only). Fixed sample values for
// the gallery's specimens: test data only, no real person's name, no real
// patient identifier, reserved test email domains. The gallery draws every
// sample instant, MRN, email and record from here.
// @spec UI-DS-DEV-013

export const GALLERY_FIXTURES = Object.freeze({
  // Display timezone for every instant shown (an organization timezone).
  timeZone: 'America/New_York',

  instants: Object.freeze({
    // The instant every format variant is shown for, and the fixed "now" the
    // relative and compact variants are measured against.
    sampleIso: '2026-10-05T16:29:00.000Z',
    nowIso: '2026-10-05T19:41:00.000Z',
    nextDeadlineIso: '2026-10-06T13:00:00.000Z',
  }),

  dates: Object.freeze({
    localDate: '2026-10-02',
    minEncounterDate: '2026-01-01',
  }),

  // A program calendar's business window (the TimeInput specimens).
  times: Object.freeze({
    businessStartLocal: '08:00',
    businessEndLocal: '17:00',
    invalidEndLocal: '07:00',
  }),

  encounters: Object.freeze({
    recorded: Object.freeze({
      encounterLocal: '2026-10-02T14:10',
      encounterAtIso: '2026-10-02T18:10:00.000Z',
      timezone: 'America/New_York',
    }),
    // No encounter recorded yet: formats as "Not recorded".
    missing: Object.freeze({}),
  }),

  durations: Object.freeze({
    businessDayMinutes: 480,
    shortMinutes: 45,
    mediumMinutes: 200,
    longMinutes: 1215,
  }),

  scores: Object.freeze({
    scored: 77.4,
    notScored: null,
  }),

  mrn: Object.freeze({
    masked: Object.freeze({ mrnMasked: '•••• 1034' }),
    hidden: Object.freeze({ mrnMasked: '••••' }),
    full: Object.freeze({ mrn: 'TEST-4821' }),
  }),

  labels: Object.freeze({
    status: 'submitted',
    stage: 'qa_lead_review',
    outcome: 'compliant',
    liveState: 'due_soon',
    action: 'deleteDraft',
    roleAwareAction: 'logAction',
    opsLeadRole: 'ops_lead',
    otherRole: 'qa_lead',
  }),

  branding: Object.freeze({
    organizationName: 'CARE NETWORK',
    endorsementLine: 'CARE NETWORK · CALL QUALITY',
  }),

  records: Object.freeze({
    evaluationId: 'EV-1034',
    evaluationLabel: 'Evaluation for Ines Calloway',
    recurrenceCaseId: 'RC-0012',
    recurrenceCaseLabel: 'Recurrence case: Ines Calloway, RF-04',
    userId: 'USR-0009',
    userLabel: 'Leah Brannigan',
    programCode: 'HAVEN',
    // The reader whose capabilities decide which entity links are links.
    viewerRole: 'qa_lead',
  }),

  // SlaChip specimens: SLA's shared attempt shape under a 09:00 to 18:00
  // New York calendar, each shown at a fixed now so the chip never depends on
  // the browser clock. A 9-hour attempt starts Monday 2026-10-05 10:00 EDT:
  // Due Soon 14:30, deadline Tuesday 10:00, follow-up Wednesday 10:00.
  sla: (() => {
    const calendarSnapshot = Object.freeze({
      calendarId: 'CAL-GALLERY',
      revision: 1,
      timezone: 'America/New_York',
      businessStartLocal: '09:00',
      businessEndLocal: '18:00',
      workingDays: Object.freeze(['mon', 'tue', 'wed', 'thu', 'fri']),
      holidays: Object.freeze([]),
    });
    const open = Object.freeze({
      attemptId: 'ATT-GALLERY-1',
      stageType: 'qas_submission',
      liveState: 'on_track',
      startedAtIso: '2026-10-05T14:00:00.000Z',
      dueSoonAtIso: '2026-10-05T18:30:00.000Z',
      deadlineIso: '2026-10-06T14:00:00.000Z',
      followUpAtIso: '2026-10-07T14:00:00.000Z',
      allowanceBusinessHours: 9,
      calendarSnapshot,
      currentOwner: Object.freeze({ ownerKind: 'user', ownerUserId: 'USR-0009', ownerRole: 'qas', ownerNameSnapshot: 'Leah Brannigan' }),
      missingOwnerReason: null,
    });
    const closed = (fields) => Object.freeze({ ...open, liveState: 'closed', ...fields });
    return Object.freeze({
      now: Object.freeze({
        onTrack: '2026-10-05T15:40:00.000Z',
        dueSoon: '2026-10-05T21:50:00.000Z',
        overdue: '2026-10-06T18:00:00.000Z',
        followUp: '2026-10-07T16:00:00.000Z',
        later: '2026-10-09T15:00:00.000Z',
      }),
      open,
      qaLeadStage: Object.freeze({ ...open, attemptId: 'ATT-GALLERY-2', stageType: 'qa_lead_review' }),
      unassigned: Object.freeze({ ...open, attemptId: 'ATT-GALLERY-3', currentOwner: null, missingOwnerReason: 'user_inactive' }),
      // An 18-hour QA Lead review completed 2 business hours in.
      met: closed({
        attemptId: 'ATT-GALLERY-4',
        stageType: 'qa_lead_review',
        allowanceBusinessHours: 18,
        dueSoonAtIso: '2026-10-06T14:00:00.000Z',
        deadlineIso: '2026-10-07T14:00:00.000Z',
        followUpAtIso: '2026-10-08T14:00:00.000Z',
        closedAtIso: '2026-10-05T16:00:00.000Z',
        closureKind: 'completed',
        outcome: 'compliant',
      }),
      missed: closed({ attemptId: 'ATT-GALLERY-5', closedAtIso: '2026-10-06T18:00:00.000Z', closureKind: 'completed', outcome: 'noncompliant' }),
      withdrawn: closed({ attemptId: 'ATT-GALLERY-6', closedAtIso: '2026-10-05T16:00:00.000Z', closureKind: 'withdrawn', outcome: 'not_applicable' }),
    });
  })(),

  flags: Object.freeze({
    redFlag: Object.freeze({ code: 'RF-04', name: 'Missed callback commitment', kind: 'red_flag' }),
    criticalFailure: Object.freeze({ code: 'CF-02', name: 'Identity not verified', kind: 'critical_failure' }),
  }),

  people: Object.freeze({
    userEmail: 'leah.brannigan@example.com',
    careNavigators: Object.freeze([
      'Ines Calloway',
      'Darnell Pryce',
      'Mira Holloway',
      'Tobias Renfrew',
      'Aaliyah Brooks',
      'Kenji Moreland',
      'Sofia Albrecht',
      'Marcus Feld',
      'Noor Haddad',
      'Wendell Okafor',
      'Clara Lindgren',
      'Rory Pemberton',
      'Hana Lindqvist',
    ]),
  }),

  options: Object.freeze({
    encounterTypes: Object.freeze([
      Object.freeze({ value: 'inbound', label: 'Inbound call' }),
      Object.freeze({ value: 'outbound', label: 'Outbound call' }),
      Object.freeze({ value: 'callback', label: 'Scheduled callback' }),
    ]),
    outcomes: Object.freeze([
      Object.freeze({ value: 'meets', label: 'Meets expectations' }),
      Object.freeze({ value: 'partial', label: 'Partially meets' }),
      Object.freeze({ value: 'missed', label: 'Does not meet' }),
    ]),
    views: Object.freeze([
      Object.freeze({ value: 'board', label: 'Board' }),
      Object.freeze({ value: 'table', label: 'Table' }),
    ]),
  }),

  text: Object.freeze({
    breachCategoryName: 'Missed callback',
    coachingNote: 'Confirmed the callback window with the member and logged it in the notes.',
    longNoteSentence: 'Sample coaching note sentence. ',
    longNoteRepeat: 122,
    preserved: 'Callback scheduled for Tuesday; member asked for a text reminder first.',
    errorMessage: 'The server could not load this list.',
    requestId: 'req-7f3a2c',
  }),

  // The slash-insert specimen's snippets (UI-DS-DEV-016): synthetic comment
  // text as the scoring form inserts it, already rendered; the third leaves
  // its {timestamp} placeholder unfilled, as renderSnippet does when the form
  // has no evidence timestamp. Ten in all, so the list shows its 8-row cap and
  // scrolls (UI-DS-FORM-034).
  snippets: Object.freeze([
    Object.freeze({
      id: 'SNP-GAL-1',
      title: 'Greeting and identity confirmed',
      text: 'The Care Navigator greeted the member warmly and confirmed identity with two identifiers.',
      unfilled: Object.freeze([]),
    }),
    Object.freeze({
      id: 'SNP-GAL-2',
      title: 'Active listening shown',
      text: 'Active listening: the Care Navigator summarised the concern back before offering options.',
      unfilled: Object.freeze([]),
    }),
    Object.freeze({
      id: 'SNP-GAL-3',
      title: 'Callback window not confirmed',
      text: 'At {timestamp} the callback window was offered but not confirmed with the member.',
      unfilled: Object.freeze(['{timestamp}']),
    }),
    Object.freeze({
      id: 'SNP-GAL-4',
      title: 'Next steps summarised',
      text: 'Before closing, the Care Navigator summarised the agreed next steps and the expected follow-up.',
      unfilled: Object.freeze([]),
    }),
    Object.freeze({
      id: 'SNP-GAL-5',
      title: 'Hold explained before transfer',
      text: 'The Care Navigator explained the hold and the reason for the transfer before connecting the member.',
      unfilled: Object.freeze([]),
    }),
    Object.freeze({
      id: 'SNP-GAL-6',
      title: 'Plain language used',
      text: 'Plain language was used throughout, and medical terms were explained when they came up.',
      unfilled: Object.freeze([]),
    }),
    Object.freeze({
      id: 'SNP-GAL-7',
      title: 'Consent recorded',
      text: 'Consent to share the referral was asked for and recorded before any details were sent.',
      unfilled: Object.freeze([]),
    }),
    Object.freeze({
      id: 'SNP-GAL-8',
      title: 'Member questions answered',
      text: 'Each question from the member was answered before moving on to the next topic.',
      unfilled: Object.freeze([]),
    }),
    Object.freeze({
      id: 'SNP-GAL-9',
      title: 'Resources offered',
      text: 'Community resources were offered and the member chose which ones to receive by text.',
      unfilled: Object.freeze([]),
    }),
    Object.freeze({
      id: 'SNP-GAL-10',
      title: 'Closing check',
      text: 'The Care Navigator asked whether anything else was needed before ending the call.',
      unfilled: Object.freeze([]),
    }),
  ]),
});
