// @vitest-environment node
//
// API tests for the server half of SLA-BREACH-019: breach documentation
// supplied when none is required is accepted and not stored, and the
// action's response `data` shows the closed attempt with its stored outcome
// (`compliant` for a completion, `not_applicable` for a withdrawal) and
// `breach: null`.
//
// Expected behavior comes from docs/intent/sla/sla-design.md (Breach
// Documentation: documentation supplied but not required is not stored and
// the response shows the closed attempt) and
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (Coaching
// Loop; Deleting a draft withdraws its qas_submission; an Administrator's
// reopening withdraws the open attempt).
//
// Test data only: every name and comment below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectActionEnvelope } from '../../helpers/server/assertions.js';
import { A8_LATER_ISO, prepareA8Store, startA8Server } from '../../helpers/server/eval-a8-server.js';
import { attemptsOf, COACHING_FIELDS, DEFAULT_STEP_ISOS, prepareCoachingStore, startCoachingServer } from '../../helpers/server/eval-coaching-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const EXPLANATION = 'Supplied although the stage was still on time.';

let coachingDocument;
let a8Prepared;
const open = [];

beforeAll(async () => {
  coachingDocument = await prepareCoachingStore();
  a8Prepared = await prepareA8Store();
});

afterEach(async () => {
  await Promise.allSettled(open.splice(0).map((s) => s.close()));
  await closeAllTestServers();
});

describe('breach documentation supplied but not required', () => {
  // @spec SLA-BREACH-019
  it('completes an on-time ops_coaching attempt and the response data shows it compliant with breach null', async () => {
    const server = await startCoachingServer(coachingDocument);
    open.push(server);
    const before = await server.driveTo('assigned_ops');
    server.setClock(DEFAULT_STEP_ISOS.submit);
    const category = server.breachCategory();

    const res = await server.act('opsPersonnel', before.id, 'submitCoaching', {
      ...structuredClone(COACHING_FIELDS),
      breach: { breachCategoryId: category.id, explanation: EXPLANATION },
    });
    expectActionEnvelope(res, { status: 200, primary: { id: before.id, version: before.version + 1 } });

    const [closed] = attemptsOf(res.body.data, 'ops_coaching');
    expect(closed).toMatchObject({ closureKind: 'completed', outcome: 'compliant', breach: null, breachDocumentationStatus: 'not_required' });
    expect(JSON.stringify(res.body.data)).not.toContain(EXPLANATION);
  });

  // @spec SLA-BREACH-019
  it('withdraws an on-time qas_submission when a draft is deleted and the response data shows it not_applicable with breach null', async () => {
    const h = await startA8Server(a8Prepared);
    open.push(h);
    const { id } = await h.createDraft();
    h.setClock(A8_LATER_ISO);
    const category = h.server.repo.list('breachCategories', {}).find((c) => c.active && c.kind === 'standard');
    expect(category, 'an active standard breach category').toBeTruthy();

    const res = await h.act('qas', id, 'deleteDraft', {
      baseVersion: h.stored(id).version,
      breach: { breachCategoryId: category.id, explanation: EXPLANATION },
    });
    expectActionEnvelope(res, { status: 200, primary: { id } });

    const closed = res.body.data.slaAttempts.find((a) => a.stageType === 'qas_submission');
    expect(closed).toMatchObject({ closureKind: 'withdrawn', closureReason: 'draft_deleted', outcome: 'not_applicable', breach: null, breachDocumentationStatus: 'not_required' });
    expect(JSON.stringify(res.body.data)).not.toContain(EXPLANATION);
  });

  // @spec SLA-BREACH-019
  it('withdraws an on-time ops_coaching attempt when an Administrator reopens and the response data shows it not_applicable with breach null', async () => {
    const h = await startA8Server(a8Prepared);
    open.push(h);
    const id = await h.build('assigned_ops');
    const coaching = h.stored(id).slaAttempts.find((a) => a.closedAtIso === null);
    expect(coaching.stageType).toBe('ops_coaching');
    h.setClock(A8_LATER_ISO);
    const category = h.server.repo.list('breachCategories', {}).find((c) => c.active && c.kind === 'standard');
    expect(category, 'an active standard breach category').toBeTruthy();

    const res = await h.act('admin', id, 'adminReopen', {
      baseVersion: h.stored(id).version,
      destination: 'qa_lead_review',
      reason: 'Reopened in a test with breach documentation the stage did not need.',
      breach: { breachCategoryId: category.id, explanation: EXPLANATION },
    });
    expectActionEnvelope(res, { status: 200, primary: { id } });

    const closed = res.body.data.slaAttempts.find((a) => a.id === coaching.id);
    expect(closed).toMatchObject({ closureKind: 'withdrawn', closureReason: 'reopened_by_admin', outcome: 'not_applicable', breach: null, breachDocumentationStatus: 'not_required' });
    expect(JSON.stringify(res.body.data)).not.toContain(EXPLANATION);
  });
});
