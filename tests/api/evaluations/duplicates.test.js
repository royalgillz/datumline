// @vitest-environment node
//
// API tests for the duplicate-evaluation check at submission (sub-slice 2e,
// area A5): which evaluations match, what each match reveals (ID, status,
// masked MRN, QAS name and `canOpen`), the acknowledgement a submission needs
// when matches exist, the rejection of a match the acknowledgement does not
// list, the breach code winning over the duplicate failure while still
// carrying the matches, and the stored acknowledgement.
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md:
// Duplicate-evaluation warning (key: program code, Care Navigator ID,
// normalized MRN, encounter minute in the evaluation timezone; matches are
// other non-deleted evaluations of the program in any status, excluding the
// current record; `duplicateAcknowledgement: { matchedEvaluationIds, reason }`
// with a reason of at least 10 characters; new matches fail the submit),
// Errors this component raises (VALIDATION_FAILED with
// `details.duplicateMatches: [{ id, status, mrnMasked, qasNameSnapshot,
// canOpen }]`; BREACH_DOCUMENTATION_REQUIRED wins and also carries
// `duplicateMatches`), Visibility (another QAS's draft is not visible),
// Submit effects and The Evaluation Record (`duplicateAcknowledgements[]`);
// docs/intent/identity-access/identity-access-design.md, `maskMrn` (8 or more
// normalized characters: "•••• " and the last 4) and the duplicate warning
// rule (IAM-MRN-015); docs/intent/sla/sla-design.md, Breach Documentation.
//
// Each test starts a fresh server (tests/helpers/server/eval-submit-server.js)
// and builds, at T0, in this order:
//   - own: submitted by the QAS (create with `submit: true`) with the shared
//     key (Care Navigator One, MRN MRN-5512-1234, 2026-10-02 09:30);
//   - unrelated: submitted by the QAS with another MRN (not a match);
//   - other: a draft of the second QAS with the shared key;
//   - deleted: a draft of the second QAS with the shared key, then deleted
//     by its QAS (`deleteDraft`);
//   - subject: the QAS's draft with the shared key, the evaluation submitted
//     in each test.
// The matches of `subject` are therefore `own` (submitted, the QAS's own
// evaluation: canOpen true) and `other` (draft of another QAS: canOpen false).
//
// Assumptions where no design fixes the detail:
//   - a missing acknowledgement reports at least one failing path starting
//     with `duplicateAcknowledgement`, and a missing breach documentation one
//     starting with `breach`;
//   - `duplicateMatches` order is not fixed, so entries are compared sorted by
//     ID; `matchedEvaluationIds` likewise;
//   - the acknowledgement appears in the evaluation.submitted audit event's
//     details, with its matched IDs and reason (the key name is not fixed).
//
// Test data only. Vitest project 'api' (node environment).

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  DEFAULT_MRN,
  DEFAULT_MRN_MASKED,
  driveTo,
  havenContent,
  makeOverdue,
  prepareSubmitStore,
  startSubmitServer,
  SUBMIT_ACCOUNTS,
  T0,
} from '../../helpers/server/eval-submit-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ACK_REASON = 'Second audit of the same call for calibration.';

beforeAll(async () => {
  await prepareSubmitStore();
});

afterEach(async () => {
  await closeAllTestServers();
});

function byId(a, b) {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function fieldPaths(error) {
  return Object.keys(error.fields);
}

/** Builds own, unrelated, other, deleted and subject (see the header) and returns their IDs and the expected matches. */
async function buildMatches(server) {
  const content = havenContent(server.ids);
  const own = await driveTo(server, 'submitted', { content });
  const unrelated = await driveTo(server, 'submitted', { content: havenContent(server.ids, { mrn: 'MRN-9034-5521' }) });
  const other = await driveTo(server, 'draft', { content, authorKey: 'qas2' });
  const deleted = await driveTo(server, 'draft', { content, authorKey: 'qas2' });
  const removal = await server.act('qas2', deleted.id, 'deleteDraft', {});
  expectActionEnvelope(removal, { primary: { id: deleted.id } });
  expect(server.evaluation(deleted.id).deleted).not.toBeNull();
  const subject = await driveTo(server, 'draft', { content });

  // Another program's evaluation of the same Care Navigator, MRN and encounter minute is never a match.
  await server.editRecord('careNavigators', server.ids.cn1, (cn) => ({ ...cn, programCodes: ['HAVEN', 'OTHER'] }));
  const otherProgram = server.repo.get('programs', 'OTHER');
  const outside = await server.create('outsider', {
    programCode: 'OTHER',
    content: {
      careNavigatorId: server.ids.cn1,
      mrn: content.mrn,
      encounterTypeId: otherProgram.encounterTypes[0].id,
      encounterLocal: content.encounterLocal,
      results: { [otherProgram.rubrics[0].rubricCode]: { rating: 5 } },
      flags: {},
      overallComment: null,
    },
  });
  const outsideId = expectActionEnvelope(outside, { status: 201 }).data.id;

  const matches = [
    { id: own.id, status: 'submitted', mrnMasked: DEFAULT_MRN_MASKED, qasNameSnapshot: SUBMIT_ACCOUNTS.qas.name, canOpen: true },
    { id: other.id, status: 'draft', mrnMasked: DEFAULT_MRN_MASKED, qasNameSnapshot: SUBMIT_ACCOUNTS.qas2.name, canOpen: false },
  ].sort(byId);
  const configRevision = await server.configRevision();
  return { own: own.id, unrelated: unrelated.id, other: other.id, deleted: deleted.id, subject: subject.id, outside: outsideId, matches, configRevision };
}

describe('duplicate matches at submission', () => {
  // @spec EVAL-DUP-003, EVAL-DUP-004, EVAL-DUP-005, EVAL-DUP-009, EVAL-ERR-002, IAM-MRN-015
  it('rejects a submission without acknowledgement with 422 VALIDATION_FAILED listing the matches in any status with masked MRN and canOpen', async () => {
    const server = await startSubmitServer();
    const built = await buildMatches(server);
    const before = server.evaluation(built.subject);
    const revBefore = server.repo.storeRev();

    const res = await server.act('qas', built.subject, 'submit', { configRevision: built.configRevision });

    const error = expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED' });
    expect(fieldPaths(error).some((p) => p.startsWith('duplicateAcknowledgement'))).toBe(true);
    expect([...error.details.duplicateMatches].sort(byId)).toEqual(built.matches);
    const listed = error.details.duplicateMatches.map((m) => m.id);
    expect(listed).not.toContain(built.subject);
    expect(listed).not.toContain(built.deleted);
    expect(listed).not.toContain(built.unrelated);
    expect(listed).not.toContain(built.outside);

    const text = JSON.stringify(res.body);
    expect(text).not.toContain(DEFAULT_MRN);
    expect(text).not.toContain('MRN55121234');

    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.evaluation(built.subject)).toEqual(before);
  });

  // @spec EVAL-DUP-005, EVAL-API-012, EVAL-CHECK-021
  it('rejects an acknowledgement whose reason is shorter than 10 characters on duplicateAcknowledgement.reason', async () => {
    const server = await startSubmitServer();
    const built = await buildMatches(server);
    const revBefore = server.repo.storeRev();

    const res = await server.act('qas', built.subject, 'submit', {
      configRevision: built.configRevision,
      duplicateAcknowledgement: { matchedEvaluationIds: [built.own, built.other], reason: 'Same call' },
    });

    const error = expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED' });
    expect(fieldPaths(error)).toContain('duplicateAcknowledgement.reason');
    // The reason minimum is a body schema rule (EVAL-REC-023, EVAL-CHECK-021): it fails at check-order
    // step 7, before visibility, so the response names the path and lists no matches (Pipeline and check order).
    expect(error.details.duplicateMatches).toBeUndefined();
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.evaluation(built.subject).status).toBe('draft');
  });

  // @spec EVAL-DUP-006, EVAL-DUP-009
  it('rejects a submission whose acknowledgement does not list a match, returning the unlisted match', async () => {
    const server = await startSubmitServer();
    const built = await buildMatches(server);
    const revBefore = server.repo.storeRev();

    const res = await server.act('qas', built.subject, 'submit', {
      configRevision: built.configRevision,
      duplicateAcknowledgement: { matchedEvaluationIds: [built.own], reason: ACK_REASON },
    });

    const error = expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED' });
    expect(error.details.duplicateMatches).toContainEqual(built.matches.find((m) => m.id === built.other));
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.evaluation(built.subject).status).toBe('draft');
  });

  // @spec EVAL-ERR-005, EVAL-DUP-005, EVAL-ERR-003
  it('answers 422 BREACH_DOCUMENTATION_REQUIRED carrying duplicateMatches when the overdue submission also lacks the acknowledgement', async () => {
    const server = await startSubmitServer();
    const built = await buildMatches(server);
    const { attempt } = makeOverdue(server, built.subject);
    // Sign in first: a sign-in writes to the store, and only the refused request is measured.
    await server.client('qas');
    const revBefore = server.repo.storeRev();

    const res = await server.act('qas', built.subject, 'submit', { configRevision: built.configRevision });

    const error = expectErrorEnvelope(res, { status: 422, code: 'BREACH_DOCUMENTATION_REQUIRED' });
    expect(error.details).toMatchObject({ attemptId: attempt.id, stageType: 'qas_submission', deadlineIso: '2026-10-06T14:00:00.000Z' });
    expect(error.details.categories.map((c) => c.label)).toEqual(['Workload', 'Awaiting information', 'System issue', 'Other']);
    expect([...error.details.duplicateMatches].sort(byId)).toEqual(built.matches);
    expect(fieldPaths(error).some((p) => p.startsWith('breach'))).toBe(true);
    expect(fieldPaths(error).some((p) => p.startsWith('duplicateAcknowledgement'))).toBe(true);
    expect(server.repo.storeRev()).toBe(revBefore);
  });

  // @spec EVAL-SUBMIT-025, EVAL-DUP-003
  it('accepts a submission acknowledging every match and stores the acknowledgement on the record and in the audit event', async () => {
    const server = await startSubmitServer();
    const built = await buildMatches(server);

    const res = await server.act('qas', built.subject, 'submit', {
      configRevision: built.configRevision,
      duplicateAcknowledgement: { matchedEvaluationIds: [built.other, built.own], reason: ACK_REASON },
    });

    const body = expectActionEnvelope(res, { primary: { id: built.subject } });
    expect(body.data.status).toBe('submitted');
    const record = server.evaluation(built.subject);
    expect(record.status).toBe('submitted');
    expect(record.duplicateAcknowledgements).toHaveLength(1);
    const acknowledgement = record.duplicateAcknowledgements[0];
    expect(acknowledgement.id).toMatch(/^HIS-[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(acknowledgement).toMatchObject({ reason: ACK_REASON, actorUserId: SUBMIT_ACCOUNTS.qas.id, atIso: T0, versionNumber: 1 });
    expect([...acknowledgement.matchedEvaluationIds].sort()).toEqual([built.own, built.other].sort());

    const events = server.auditEventsById(body.meta.auditEventIds);
    const submitted = events.find((e) => e.action === 'evaluation.submitted');
    expect(submitted).toBeDefined();
    const details = JSON.stringify(submitted.details);
    expect(details).toContain(ACK_REASON);
    expect(details).toContain(built.own);
    expect(details).toContain(built.other);
    expect(details).not.toContain(DEFAULT_MRN);
  });
});

describe('duplicate matches of an uncreated form', () => {
  // @spec EVAL-DUP-001, EVAL-DUP-002
  it('matches a create with submit: true on the shared key: the same Care Navigator, the MRN typed differently and the same wall-clock minute', async () => {
    const server = await startSubmitServer();
    const existing = await driveTo(server, 'submitted', { content: havenContent(server.ids) });
    const configRevision = await server.configRevision();
    const revBefore = server.repo.storeRev();
    const countBefore = server.repo.list('evaluations', {}).length;

    const res = await server.create('qas', {
      programCode: 'HAVEN',
      // The MRN normalizes to the stored one; the encounter minute is read in the program calendar's zone.
      content: havenContent(server.ids, { mrn: ' mrn 5512 1234 ', encounterLocal: '2026-10-02T09:30' }),
      submit: true,
      configRevision,
    });

    const error = expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED' });
    expect(fieldPaths(error).some((p) => p.startsWith('duplicateAcknowledgement'))).toBe(true);
    expect(error.details.duplicateMatches.map((m) => m.id)).toEqual([existing.id]);
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.repo.list('evaluations', {})).toHaveLength(countBefore);
  });
});

describe('one response for every failure', () => {
  // @spec EVAL-ERR-001, EVAL-SUBMIT-010
  it('lists every failing content path and the duplicate acknowledgement path with details.duplicateMatches in one 422', async () => {
    const server = await startSubmitServer();
    const built = await buildMatches(server);
    // The subject keeps its duplicate key but rates L3 at 1 with neither evidence nor comment.
    const saved = await server.act('qas', built.subject, 'update', { content: { results: { L3: { rating: 1 } } } });
    expectActionEnvelope(saved, { primary: { id: built.subject } });
    const before = server.evaluation(built.subject);
    const revBefore = server.repo.storeRev();

    const res = await server.act('qas', built.subject, 'submit', { configRevision: built.configRevision });

    const error = expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED' });
    const paths = fieldPaths(error);
    expect(paths).toEqual(expect.arrayContaining(['content.results.L3.evidenceTimestamp', 'content.results.L3.comment']));
    expect(paths.some((p) => p.startsWith('duplicateAcknowledgement'))).toBe(true);
    expect([...error.details.duplicateMatches].sort(byId)).toEqual(built.matches);
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.evaluation(built.subject)).toEqual(before);
  });
});
