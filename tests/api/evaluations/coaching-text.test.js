// @vitest-environment node
//
// API tests for the multiline text rules on the coaching loop (sub-slice 6a,
// area A1): the server stores coaching text with `\r\n` turned into `\n` and
// its ends trimmed, and a minimum-length rule counts the trimmed text.
//
// Expected behavior comes from
// docs/intent/data-platform/data-platform-design.md (Naming: multiline text
// fields) and docs/intent/evaluation-workflow/evaluation-workflow-design.md
// (Coaching Loop: returnCoaching takes a reason of at least 10 characters;
// submitCoaching requires notes, correctiveAction and coachingDeliveredDate).
// Server and fixtures: tests/helpers/server/eval-coaching-server.js (real
// EVAL, SLA, MDATA and IAM components, manual clock, Monday 2026-10-05 in
// New York).
//
// Staged under tests/_pending/slice6/api/evaluations/; final location
// tests/api/evaluations/ (imports below are relative to that location).
//
// Test data only: every name and text below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { COACHING_FIELDS, prepareCoachingStore, startCoachingServer } from '../../helpers/server/eval-coaching-server.js';

let document;
const servers = [];

beforeAll(async () => {
  document = await prepareCoachingStore();
});

afterEach(async () => {
  const open = servers.splice(0);
  await Promise.allSettled(open.map((s) => s.close()));
});

async function start() {
  const server = await startCoachingServer(document);
  servers.push(server);
  return server;
}

describe('coaching text is stored normalized', () => {
  // @spec DATA-NAME-011
  it('saveCoachingDraft stores every multiline coaching field with \r\n as \n and leading and trailing whitespace trimmed', async () => {
    const server = await start();
    const before = await server.driveTo('assigned_ops');
    server.setClock('2026-10-05T15:30:00.000Z');

    const res = await server.act('opsPersonnel', before.id, 'saveCoachingDraft', {
      notes: '  \r\nListened to the call together.\r\nMarked the greeting.\r\n  ',
      correctiveAction: '\tRead the verification script aloud.\r\n',
      expectedImprovement: '   Verification on the next five calls.   ',
      coachingDeliveredDate: '2026-10-05',
      supportingNotes: '\r\n\r\nShared the checklist.\r\nNavigator kept a copy.\r\n\r\n',
      careNavigatorResponse: { kind: 'disagreed', comment: '  Felt the caller\r\nrushed the greeting.  ' },
    });
    expect(res.status, res.text).toBe(200);

    const stored = server.record(before.id).coachingResponse;
    expect(stored).toMatchObject({
      notes: 'Listened to the call together.\nMarked the greeting.',
      correctiveAction: 'Read the verification script aloud.',
      expectedImprovement: 'Verification on the next five calls.',
      supportingNotes: 'Shared the checklist.\nNavigator kept a copy.',
      careNavigatorResponse: { kind: 'disagreed', comment: 'Felt the caller\nrushed the greeting.' },
    });
  });

  // @spec DATA-NAME-011
  it('returnCoaching stores the return reason normalized on the ended response', async () => {
    const server = await start();
    const before = await server.driveTo('coaching_delivered');
    server.setClock('2026-10-05T16:30:00.000Z');

    const res = await server.act('qaLead', before.id, 'returnCoaching', { reason: '\r\n  Add the corrective\r\naction the instructions named.  \r\n' });
    expect(res.status, res.text).toBe(200);

    const after = server.record(before.id);
    expect(after.coachingHistory).toHaveLength(1);
    expect(after.coachingHistory[0].endedReason).toBe('Add the corrective\naction the instructions named.');
  });
});

describe('minimum lengths count the trimmed text', () => {
  // @spec DATA-NAME-012
  it('returnCoaching answers 422 VALIDATION_FAILED on reason for 9 characters with padding, changing nothing', async () => {
    const server = await start();
    const stored = await server.driveTo('coaching_delivered');
    server.setClock('2026-10-05T16:30:00.000Z');
    const revBefore = server.repo.storeRev();

    // 9 characters of text, 17 with the padding.
    const res = await server.act('qaLead', stored.id, 'returnCoaching', { reason: '    Too short\r\n  ' });
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['reason'] });
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.record(stored.id)).toEqual(stored);
  });

  // @spec DATA-NAME-012
  it('returnCoaching accepts a reason of exactly 10 trimmed characters with padding', async () => {
    const server = await start();
    const before = await server.driveTo('coaching_delivered');
    server.setClock('2026-10-05T16:30:00.000Z');

    const res = await server.act('qaLead', before.id, 'returnCoaching', { reason: '   Add steps.\r\n ' });
    expect(res.status, res.text).toBe(200);
    expect(server.record(before.id).coachingHistory[0].endedReason).toBe('Add steps.');
  });

  // @spec DATA-NAME-012
  it('submitCoaching answers 422 VALIDATION_FAILED on notes and correctiveAction when they hold only whitespace and line breaks', async () => {
    const server = await start();
    const stored = await server.driveTo('assigned_ops');
    server.setClock('2026-10-05T16:00:00.000Z');
    await server.clientFor('opsPersonnel'); // signing in writes a session; take the store revision after it
    const revBefore = server.repo.storeRev();

    const res = await server.act('opsPersonnel', stored.id, 'submitCoaching', {
      ...structuredClone(COACHING_FIELDS),
      notes: '  \r\n\t  ',
      correctiveAction: '\r\n\r\n',
    });
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['notes', 'correctiveAction'] });
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.record(stored.id)).toEqual(stored);
  });
});
