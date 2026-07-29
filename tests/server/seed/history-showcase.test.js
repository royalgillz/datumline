// @vitest-environment node
//
// Seed tests for the seeded showcase fields (sub-slice 2h, area A6): active
// time, snippet uses and return reason codes. One full seed at the defaults
// (PRNG seed 20261008, anchor 2026-10-08T16:00:00Z) is read as data; the
// plan is rebuilt with buildPlan(createPrng(20261008), havenConfig) to check
// what its steps supply.
//
// Expected behavior comes from:
//   - docs/intent/data-platform/data-platform-design.md, Seed generator (the
//     active-time, snippet and return reason bullets) and DATA-SEED-059 to
//     DATA-SEED-061;
//   - docs/intent/evaluation-workflow/evaluation-workflow-design.md:
//     Measurement (`activeTime[] { attemptId, stageType, userId,
//     activeSeconds, reportCount, firstReportedAtIso, lastReportedAtIso,
//     methodKey, source }`), Active-Time Measurement (the actions that
//     accept `activeSeconds`, an integer 0 to 28,800; `source: "seed"` in a
//     seed transaction; `methodKey: "visible_focused_input_60s"`),
//     versions[] `snippetUses[] { field, snippetId, edited }`, Return reason
//     codes (`returnReasonCodes[] { code, labelSnapshot, target }`, 1 to 20
//     entries, `target` null or one of the request's `reworkTargets[]`),
//     reworkHistory[] `returned` entries, Starting Data, EVAL-SEED-004 and
//     EVAL-ACTIVE-007 (seed half);
//   - docs/intent/master-data/master-data-design.md, Return reason list (the
//     default list of seven codes and labels, given to a program created
//     without `returnReasons`) and Snippet (`snippets` records, program
//     scoped).
//
// The wording of DATA-SEED-059 to DATA-SEED-061 waits on forLater F1; these
// tests assert the behavior the current wording and the EVAL and MDATA
// designs fix.
//
// Assumptions where no design fixes the detail are listed in
// tests/helpers/server/seed-a6-history.js (a plan step's `input` is the
// action's request body).
//
// Test data only: the seeded store is synthetic. Vitest project 'server'.

import { beforeAll, describe, expect, it } from 'vitest';

import { SNIPPETS } from '../../../scripts/seed/phrases.js';
import { PLAN_VERSION } from '../../../scripts/seed/plan.js';
import { findMrnLikeText, isSnippetEdited } from '../../../src/domain/snippets.js';
import { stepNumberOf } from '../../helpers/server/seed-history-queries.js';
import { SEED_HOOK_TIMEOUT_MS, fullSeed } from '../../helpers/server/seed-runner.js';
import {
  ACTIVE_SECONDS_ACTIONS,
  ACTIVE_TIME_METHOD_KEY,
  DEFAULT_RETURN_REASONS,
  PROGRAM_CODE,
  STAGE_TYPES,
  defaultPlanSteps,
  havenProgram,
  nameIn,
  returnDecisionsOf,
  reworkEntryForDecision,
  seedNames,
} from '../../helpers/server/seed-a6-history.js';

let doc;
let evaluations;
let steps;

beforeAll(async () => {
  doc = (await fullSeed()).document;
  evaluations = doc.evaluations ?? [];
  steps = defaultPlanSteps();
}, SEED_HOOK_TIMEOUT_MS);

describe('seeded active time', () => {
  // @spec DATA-SEED-059
  it('supplies an integer activeSeconds from 0 to 28,800 on every plan step whose evaluation action accepts it, some positive', () => {
    const accepting = steps.filter((step) => step.collection === 'evaluations' && ACTIVE_SECONDS_ACTIONS.includes(step.name));
    expect(accepting.length).toBeGreaterThan(0);
    const wrong = [];
    steps.forEach((step, index) => {
      if (step.collection !== 'evaluations' || !ACTIVE_SECONDS_ACTIONS.includes(step.name)) return;
      const value = step.input?.activeSeconds;
      if (!Number.isInteger(value) || value < 0 || value > 28_800) wrong.push({ stepNumber: index + 1, name: step.name, activeSeconds: value });
    });
    expect(wrong).toEqual([]);
    expect(accepting.some((step) => step.input.activeSeconds > 0)).toBe(true);
  });

  // @spec DATA-SEED-059, EVAL-SEED-004, EVAL-ACTIVE-007
  it('records activeTime elements for every stage type, each with source seed and positive activeSeconds', () => {
    const elements = evaluations.flatMap((e) => (e.activeTime ?? []).map((element) => ({ evaluation: e, element })));
    expect(elements.length).toBeGreaterThan(0);
    const stages = new Set(elements.map(({ element }) => element.stageType));
    expect(STAGE_TYPES.filter((stage) => !stages.has(stage))).toEqual([]);

    const wrong = elements.filter(({ element }) => element.source !== 'seed'
      || !Number.isInteger(element.activeSeconds) || element.activeSeconds <= 0
      || !Number.isInteger(element.reportCount) || element.reportCount < 1
      || element.methodKey !== ACTIVE_TIME_METHOD_KEY
      || Date.parse(element.firstReportedAtIso) > Date.parse(element.lastReportedAtIso))
      .map(({ evaluation, element }) => ({ id: evaluation.id, attemptId: element.attemptId, source: element.source, activeSeconds: element.activeSeconds }));
    expect(wrong).toEqual([]);
  });

  // @spec EVAL-SEED-004, EVAL-ACTIVE-007
  it('records each seeded activeTime element against an attempt of the same stage on its evaluation, for an existing user', () => {
    const userIds = new Set((doc.users ?? []).map((user) => user.id));
    const unmatched = [];
    for (const e of evaluations) {
      for (const element of e.activeTime ?? []) {
        const attempt = (e.slaAttempts ?? []).find((a) => a.id === element.attemptId);
        if (!attempt || attempt.stageType !== element.stageType || !userIds.has(element.userId)) {
          unmatched.push({ id: e.id, attemptId: element.attemptId, stageType: element.stageType });
        }
      }
    }
    expect(unmatched).toEqual([]);
  });
});

describe('seeded active time against the plan', () => {
  // A create without an encounter date-time opens no attempt, so it records
  // nothing (EVAL-ACTIVE-005); every other step's activeSeconds is recorded.
  // @spec EVAL-SEED-004
  it('records exactly the activeSeconds the stage-working steps carry: the same total and one report per step', () => {
    const recording = steps.filter(
      (step) => step.collection === 'evaluations' && Number.isInteger(step.input?.activeSeconds)
        && !(step.name === 'create' && !step.input?.content?.encounterLocal),
    );
    expect(recording.length).toBeGreaterThan(600);
    const elements = evaluations.flatMap((e) => e.activeTime ?? []);
    expect(elements.reduce((sum, element) => sum + element.activeSeconds, 0)).toBe(recording.reduce((sum, step) => sum + step.input.activeSeconds, 0));
    expect(elements.reduce((sum, element) => sum + element.reportCount, 0)).toBe(recording.length);
  });
});

describe('seeded return reason codes against the plan', () => {
  // @spec EVAL-SEED-004
  it('stores the returnReasonCodes each returnForRework step carries', () => {
    const returns = doc.auditEvents.filter((event) => event.action === 'evaluation.returned_for_rework' && event.jobName === null);
    expect(returns.length).toBe(steps.filter((step) => step.collection === 'evaluations' && step.name === 'returnForRework').length);
    const wrong = [];
    for (const event of returns) {
      const step = steps[stepNumberOf(event.requestId, PLAN_VERSION) - 1];
      const evaluation = evaluations.find((e) => e.id === event.entityId);
      const decision = (evaluation?.reviewDecisions ?? []).find((d) => d.decision === 'returned_for_rework' && d.decidedAtIso === event.atIso);
      const stored = (decision?.returnReasonCodes ?? []).map(({ code, target }) => ({ code, target }));
      if (step?.name !== 'returnForRework' || JSON.stringify(stored) !== JSON.stringify(step.input.returnReasonCodes)) {
        wrong.push({ requestId: event.requestId, stored, planned: step?.input?.returnReasonCodes ?? null });
      }
    }
    expect(wrong).toEqual([]);
  });
});

describe('the seeded HAVEN snippet library', () => {
  // @spec DATA-SEED-060
  it('is the fixed SNIPPETS list, created through the snippet create action, with no names and no MRN-like digit runs', () => {
    expect((doc.snippets ?? []).map(({ title, body }) => ({ title, body }))).toEqual(SNIPPETS.map(({ title, body }) => ({ title, body })));
    for (const snippet of doc.snippets) {
      const created = doc.auditEvents.filter((event) => event.action === 'snippet.created' && event.entityId === snippet.id);
      expect(created).toHaveLength(1);
      expect(created[0].source).toBe('seed');
    }
    const names = seedNames();
    const dirty = SNIPPETS.flatMap(({ title, body }) => [title, body]).filter((text) => findMrnLikeText(text).length > 0 || nameIn(text, names) !== null);
    expect(dirty).toEqual([]);
  });
});

describe('seeded snippet uses', () => {
  // @spec DATA-SEED-060
  it('marks a use edited exactly when the comment differs from the rendered snippet body', () => {
    const snippetsById = new Map((doc.snippets ?? []).map((snippet) => [snippet.id, snippet]));
    const uses = evaluations.flatMap((e) => (e.versions ?? []).flatMap((v) => (v.snippetUses ?? []).map((use) => ({ id: e.id, version: v, use }))));
    expect(uses.length).toBeGreaterThan(0);
    const wrong = uses.filter(({ version, use }) => {
      const m = /^content\.(results|flags)\.([^.]+)\.comment$/.exec(use.field);
      const comment = m ? version.content?.[m[1]]?.[m[2]]?.comment : undefined;
      return use.edited !== isSnippetEdited(comment, snippetsById.get(use.snippetId)?.body ?? '');
    }).map(({ id, use }) => ({ id, use }));
    expect(wrong).toEqual([]);
  });


  // @spec DATA-SEED-060
  it('records snippet uses on submitted versions, some edited and some not, each naming a HAVEN snippet and a comment path', () => {
    const snippetsById = new Map((doc.snippets ?? []).map((snippet) => [snippet.id, snippet]));
    const uses = evaluations.flatMap((e) => (e.versions ?? []).flatMap((v) => (v.snippetUses ?? []).map((use) => ({ id: e.id, version: v, use }))));
    expect(uses.length).toBeGreaterThan(0);
    expect(uses.some(({ use }) => use.edited === true)).toBe(true);
    expect(uses.some(({ use }) => use.edited === false)).toBe(true);
    const wrong = uses.filter(({ version, use }) => {
      const snippet = snippetsById.get(use.snippetId);
      const m = /^content\.(results|flags)\.([^.]+)\.comment$/.exec(use.field);
      const comment = m ? version.content?.[m[1]]?.[m[2]]?.comment : undefined;
      return typeof use.edited !== 'boolean'
        || !snippet || snippet.programCode !== PROGRAM_CODE
        || !m || typeof comment !== 'string' || comment.length === 0;
    }).map(({ id, version, use }) => ({ id, versionNumber: version.versionNumber, use }));
    expect(wrong).toEqual([]);
  });
});

describe('seeded return reason codes', () => {
  // @spec DATA-SEED-061
  it('creates HAVEN with MDATA\'s default return reason list', () => {
    const program = havenProgram(doc);
    expect(program.returnReasons.map(({ code, label }) => ({ code, label }))).toEqual(DEFAULT_RETURN_REASONS.map(({ code, label }) => ({ code, label })));
  });

  // @spec DATA-SEED-061, EVAL-SEED-004
  it('gives every returned_for_rework decision one or more default codes, each with the default label and a null or rework target', () => {
    const labels = new Map(DEFAULT_RETURN_REASONS.map(({ code, label }) => [code, label]));
    const decisions = evaluations.flatMap((e) => returnDecisionsOf(e).map((decision) => ({ evaluation: e, decision })));
    expect(decisions.length).toBeGreaterThan(0);
    const wrong = [];
    for (const { evaluation, decision } of decisions) {
      const codes = decision.returnReasonCodes ?? [];
      const entry = reworkEntryForDecision(evaluation, decision);
      const targets = new Set(entry?.reworkTargets ?? []);
      const bad = codes.length < 1 || codes.length > 20 || !entry || codes.some((c) => !labels.has(c.code)
        || c.labelSnapshot !== labels.get(c.code)
        || !(c.target === null || targets.has(c.target)));
      if (bad) wrong.push({ id: evaluation.id, decidedAtIso: decision.decidedAtIso, returnReasonCodes: codes, reworkTargets: entry?.reworkTargets ?? null });
    }
    expect(wrong).toEqual([]);
  });

  // @spec DATA-SEED-061, EVAL-SEED-004
  it('keeps return reason codes on QA Lead returns only: the other decisions carry none', () => {
    const others = evaluations.flatMap((e) => (e.reviewDecisions ?? []).filter((d) => d.decision !== 'returned_for_rework'));
    expect(others.length).toBeGreaterThan(0);
    expect(others.filter((d) => (d.returnReasonCodes ?? []).length !== 0)).toEqual([]);
  });
});
