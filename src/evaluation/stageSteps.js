// The evaluation page's stage steps (evaluation-page design, Stage Stepper):
// a pure function from the stored record to the five fixed steps, the current
// cycle and any data error. Rendering lives in Stepper.jsx.

export const STAGE_STEPS = Object.freeze([
  { key: 'qas_scoring', stages: ['qas_submission', 'qas_rework'] },
  { key: 'qa_lead_review', stages: ['qa_lead_review'] },
  { key: 'ops_coaching', stages: ['ops_coaching'] },
  { key: 'qa_lead_verification', stages: ['qa_lead_verification'] },
  { key: 'closed', stages: [] },
]);

const QAS_STEP = 0;
const OPS_STEP = 2;
const VERIFY_STEP = 3;
const CLOSED_STEP = 4;

// Rule 3: the current step of each status.
const CURRENT_STEP = Object.freeze({ draft: 0, returned: 0, submitted: 1, assigned_ops: 2, coaching_delivered: 3, closed: 4 });

// The stage whose attempt each open status holds open (SLA INV-3).
const OPEN_STAGE = Object.freeze({
  draft: 'qas_submission',
  returned: 'qas_rework',
  submitted: 'qa_lead_review',
  assigned_ops: 'ops_coaching',
  coaching_delivered: 'qa_lead_verification',
});

const ms = (iso) => Date.parse(iso);

/** The latest attempt by startedAtIso; a tie goes to the later stored one. */
function latestOf(attempts) {
  let best = null;
  for (const a of attempts) if (best === null || ms(a.startedAtIso) >= ms(best.startedAtIso)) best = a;
  return best;
}

function dataError(status, closure, deleted, attempts, openAttempts) {
  if (openAttempts.length > 1) return { kind: 'multiple_open_attempts', attemptIds: openAttempts.map((a) => a.id) };
  if (status === 'closed' && !closure) return { kind: 'missing_closure', attemptIds: [] };
  if (deleted || !Object.hasOwn(OPEN_STAGE, status)) return null;
  // A draft without an encounter date-time has no attempt yet.
  if (status === 'draft' && attempts.length === 0) return null;
  if (openAttempts[0]?.stageType !== OPEN_STAGE[status]) return { kind: 'missing_attempt', attemptIds: [] };
  return null;
}

/**
 * @param {object} evaluation the record; only status, closure, deleted,
 *   slaAttempts and administrativeReopenings are read
 * @param {string} now ISO instant (no step state depends on it today)
 * @returns {{ steps: Array<object>, cycle: { number: number, startedAtIso: string | null, reopeningId: string | null }, earlierCycleCount: number, error: null | { kind: string, attemptIds: string[] } }}
 */
// @spec UI-PAGE-STEP-001, UI-PAGE-STEP-002, UI-PAGE-STEP-003, UI-PAGE-STEP-004, UI-PAGE-STEP-005, UI-PAGE-STEP-006, UI-PAGE-STEP-007, UI-PAGE-STEP-008, UI-PAGE-STEP-009
// @spec UI-PAGE-STEP-010, UI-PAGE-STEP-011, UI-PAGE-STEP-012, UI-PAGE-STEP-013, UI-PAGE-STEP-014, UI-PAGE-STEP-016, UI-PAGE-STEP-017, UI-PAGE-STEP-019, UI-PAGE-STEP-020
// @spec UI-PAGE-STEP-021, UI-PAGE-STEP-022, UI-PAGE-STEP-023, UI-PAGE-STEP-024, UI-PAGE-STEP-027, UI-PAGE-STEP-029, UI-PAGE-STEP-031, UI-PAGE-STEP-033, UI-PAGE-STEP-035
// @spec UI-PAGE-STEP-038, UI-PAGE-STEP-039, UI-PAGE-STEP-040
// eslint-disable-next-line no-unused-vars
export function buildStageSteps(evaluation, now) {
  const { status, closure, deleted } = evaluation;
  const attempts = evaluation.slaAttempts ?? [];
  const reopenings = evaluation.administrativeReopenings ?? [];

  // Rule 1: the current cycle starts at the latest reopening.
  let reopening = null;
  for (const r of reopenings) if (reopening === null || ms(r.reopenedAtIso) >= ms(reopening.reopenedAtIso)) reopening = r;
  const cycleStartMs = reopening ? ms(reopening.reopenedAtIso) : -Infinity;
  const inCycle = (a) => ms(a.startedAtIso) >= cycleStartMs;
  const cycleAttempts = attempts.filter(inCycle);
  const firstStart = attempts.reduce((min, a) => (min === null || ms(a.startedAtIso) < ms(min) ? a.startedAtIso : min), null);

  const openAttempts = attempts.filter((a) => a.closedAtIso === null || a.closedAtIso === undefined);
  const error = dataError(status, closure, deleted, attempts, openAttempts);

  const current = Object.hasOwn(CURRENT_STEP, status) ? CURRENT_STEP[status] : -1;
  const notEscalated = status === 'closed' && closure?.kind === 'not_escalated';
  const reworkRounds = cycleAttempts.filter((a) => a.stageType === 'qas_rework').length;
  const coachingReturns = cycleAttempts.filter((a) => a.stageType === 'qa_lead_verification' && a.closureReason === 'coaching_returned').length;

  const steps = STAGE_STEPS.map(({ key, stages }, index) => {
    const own = attempts.filter((a) => stages.includes(a.stageType));
    const step = {
      key,
      state: 'upcoming',
      attemptId: null,
      fromEarlierCycle: false,
      badges: { reworkRounds: index === QAS_STEP ? reworkRounds : 0, coachingReturns: index === OPS_STEP ? coachingReturns : 0 },
    };
    if (index === CLOSED_STEP) {
      // The Closed step of a closed record is drawn with a check icon, so it is complete.
      if (status === 'closed') step.state = 'complete';
      return step;
    }
    if (index === QAS_STEP && deleted) {
      step.state = 'withdrawn';
      step.attemptId = latestOf(own)?.id ?? null;
      return step;
    }
    if (index === QAS_STEP && status === 'draft' && attempts.length === 0) {
      step.state = 'not_started';
      return step;
    }
    if (index < current) {
      if (notEscalated && (index === OPS_STEP || index === VERIFY_STEP)) {
        step.state = 'skipped';
        return step;
      }
      step.state = 'complete';
      const inThisCycle = latestOf(own.filter(inCycle));
      const earlier = inThisCycle ? null : latestOf(own.filter((a) => !inCycle(a)));
      step.attemptId = (inThisCycle ?? earlier)?.id ?? null;
      step.fromEarlierCycle = Boolean(earlier);
      return step;
    }
    if (index === current) {
      step.state = 'current';
      const open = openAttempts.find((a) => stages.includes(a.stageType));
      step.attemptId = open?.id ?? null;
    }
    return step;
  });

  return {
    steps,
    cycle: { number: reopenings.length + 1, startedAtIso: reopening ? reopening.reopenedAtIso : firstStart, reopeningId: reopening ? reopening.id : null },
    earlierCycleCount: reopenings.length,
    error,
  };
}
