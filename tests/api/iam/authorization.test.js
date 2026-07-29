// @vitest-environment node
//
// API tests for authorization in the action pipeline with the real IAM
// component (sub-slice 2b): the order of visibility, baseVersion and
// permission (data-platform design, Check order steps 9 to 11; identity-access
// design, How scope is applied), FORBIDDEN before NOT_CURRENT_OWNER,
// capability alternatives, authorization that never reads the request body,
// the absence of whole-state endpoints, and the Administrator-only platform
// routes.
//
// The server is the in-process server with `data`, the real `iam`, stub
// `mdata` and `notif`, and the `iamfix` component, whose `snippets`
// collection is pure program scope under IAM's canSee (IAM-VIS-045,
// IAM-VIS-046) and whose permissions are declared through
// iam.declarePermissions (see tests/helpers/server/iam-fixture-component.js):
//   - snippets.create  requires evaluation.author (QAS);
//   - snippets.approve requires evaluation.review (QA Lead) and the
//     responsibility predicate "ownerUserId is the actor";
//   - snippets.rename  requires evaluation.author or evaluation.review.
// Every request signs in through POST /api/auth/login and sends the session
// cookie with the expected-user header.
//
// Test data only: every user and record below is fictional.

import { afterEach, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope, expectReadEnvelope } from '../../helpers/server/assertions.js';
import { buildSnippet, IAM_USER, OTHER_PROGRAM_CODE, startIamServer } from '../../helpers/server/iam-authz-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const { admin: ADMIN, qas: QAS, qaLead: QA_LEAD, qaLead2: QA_LEAD_2 } = IAM_USER;

afterEach(async () => {
  await closeAllTestServers();
});

function auditEventsOf(server, action) {
  return [].concat(server.repo.list('auditEvents', {}) ?? []).filter((e) => e.action === action);
}

describe('check order with real IAM: visibility, then baseVersion, then permission', () => {
  // @spec IAM-APPLY-006, DATA-CHECK-013
  it('answers 404 NOT_FOUND, not 409, for a stale action on a record outside the caller program scope', async () => {
    const outside = buildSnippet({ programCode: OTHER_PROGRAM_CODE, ownerUserId: QA_LEAD.id, version: 3 });
    const server = await startIamServer({ snippets: [outside] });
    const lead = await server.signIn('qaLead');

    const res = await lead.action('snippets', outside.id, 'approve', { baseVersion: 1 });
    expectErrorEnvelope(res, { status: 404, code: 'NOT_FOUND' });
    expect(res.body.error.details.latest).toBeUndefined();
    expect(server.repo.get('snippets', outside.id).version).toBe(3);
  });

  // @spec IAM-APPLY-004, IAM-APPLY-006
  it('gives an out-of-scope record and a nonexistent ID the same 404 response', async () => {
    const outside = buildSnippet({ programCode: OTHER_PROGRAM_CODE, version: 3 });
    const server = await startIamServer({ snippets: [outside] });
    const lead = await server.signIn('qaLead');

    const hidden = await lead.action('snippets', outside.id, 'approve', { baseVersion: 1 });
    const missing = await lead.action('snippets', 'SNP-01JA4M2Q7X9K3T5V8B0C6D1E2F', 'approve', { baseVersion: 1 });
    const a = expectErrorEnvelope(hidden, { status: 404, code: 'NOT_FOUND' });
    const b = expectErrorEnvelope(missing, { status: 404, code: 'NOT_FOUND' });
    expect(a.message).toBe(b.message);
    expect(Object.keys(a.details).sort()).toEqual(['requestId']);
    expect(Object.keys(b.details).sort()).toEqual(['requestId']);
  });

  // @spec IAM-APPLY-007, DATA-CHECK-013
  it('answers 409 STALE_VERSION, not 403, for a stale action the caller has no permission for', async () => {
    const record = buildSnippet({ ownerUserId: QA_LEAD.id, version: 3 });
    const server = await startIamServer({ snippets: [record] });
    const qas = await server.signIn('qas');

    const res = await qas.action('snippets', record.id, 'approve', { baseVersion: 1 });
    const error = expectErrorEnvelope(res, { status: 409, code: 'STALE_VERSION', details: { baseVersion: 1, version: 3 } });
    expect(error.details.latest.id).toBe(record.id);
    expect(error.details.latest.version).toBe(3);
    expect(error.details.latest.status).toBe('open');
    expect(server.callsOf('canPerform').filter((c) => c.action === 'snippets.approve')).toEqual([]);
  });

  // @spec IAM-APPLY-008, IAM-IFACE-002, IAM-ROLE-006
  it('answers 403 FORBIDDEN for a capability failure even when the responsibility predicate would also fail', async () => {
    const record = buildSnippet({ ownerUserId: QA_LEAD_2.id });
    const server = await startIamServer({ snippets: [record] });
    const qas = await server.signIn('qas');

    const res = await qas.action('snippets', record.id, 'approve', { baseVersion: 1 });
    expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN', details: { action: 'snippets.approve' } });
    expect(server.repo.get('snippets', record.id).version).toBe(1);
    expect(server.repo.get('snippets', record.id).status).toBe('open');
    expect(auditEventsOf(server, 'snippet.approved')).toEqual([]);
    const calls = server.callsOf('canPerform').filter((c) => c.action === 'snippets.approve');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ actor: { system: false, userId: QAS.id }, recordId: record.id, result: 'FORBIDDEN' });
  });

  // @spec IAM-APPLY-008, IAM-IFACE-003, IAM-ROLE-029
  it('answers 403 NOT_CURRENT_OWNER when the role and scope allow the action but the caller is not the owner', async () => {
    const record = buildSnippet({ ownerUserId: QA_LEAD_2.id });
    const server = await startIamServer({ snippets: [record] });
    const lead = await server.signIn('qaLead');

    const res = await lead.action('snippets', record.id, 'approve', { baseVersion: 1 });
    expectErrorEnvelope(res, { status: 403, code: 'NOT_CURRENT_OWNER', details: { action: 'snippets.approve' } });
    expect(server.repo.get('snippets', record.id).version).toBe(1);
    expect(auditEventsOf(server, 'snippet.approved')).toEqual([]);
  });

  // @spec IAM-ROLE-029
  it("still applies the owner's record-state rule after canPerform allows: the owning QA Lead approving an approved snippet gets 409 INVALID_TRANSITION", async () => {
    const record = buildSnippet({ ownerUserId: QA_LEAD.id, status: 'approved' });
    const server = await startIamServer({ snippets: [record] });
    const lead = await server.signIn('qaLead');
    const before = server.repo.storeRev();

    const res = await lead.action('snippets', record.id, 'approve', { baseVersion: 1 });
    expectErrorEnvelope(res, { status: 409, code: 'INVALID_TRANSITION' });
    // The capability and responsibility allowed the attempt; the handler's state rule refused it.
    const decided = server.callsOf('canPerform').filter((c) => c.action === 'snippets.approve');
    expect(decided).toHaveLength(1);
    expect(decided[0]).toMatchObject({ actor: { userId: QA_LEAD.id }, recordId: record.id, result: null });
    expect(server.repo.get('snippets', record.id)).toMatchObject({ version: 1, status: 'approved' });
    expect(auditEventsOf(server, 'snippet.approved')).toEqual([]);
    expect(server.repo.storeRev()).toBe(before);
  });

  // @spec IAM-IFACE-003, IAM-ROLE-029
  it('applies the action when capability, scope and responsibility all allow it', async () => {
    const record = buildSnippet({ ownerUserId: QA_LEAD.id });
    const server = await startIamServer({ snippets: [record] });
    const lead = await server.signIn('qaLead');

    const res = await lead.action('snippets', record.id, 'approve', { baseVersion: 1 });
    expectActionEnvelope(res, { status: 200, primary: { id: record.id, version: 2 } });
    expect(res.body.data.status).toBe('approved');
    expect(res.body.data.updatedByUserId).toBe(QA_LEAD.id);
  });
});

describe('capability alternatives through the pipeline', () => {
  // @spec IAM-IFACE-009, IAM-ROLE-006
  it('lets a QAS (evaluation.author) and a QA Lead (evaluation.review) rename, and refuses Operational Personnel', async () => {
    const record = buildSnippet({ ownerUserId: null });
    const server = await startIamServer({ snippets: [record] });
    const qas = await server.signIn('qas');
    const lead = await server.signIn('qaLead');
    const ops = await server.signIn('opsPersonnel');

    const byQas = await qas.action('snippets', record.id, 'rename', { baseVersion: 1, name: 'Renamed by QAS' });
    expectActionEnvelope(byQas, { status: 200, primary: { id: record.id, version: 2 } });
    const byLead = await lead.action('snippets', record.id, 'rename', { baseVersion: 2, name: 'Renamed by QA Lead' });
    expectActionEnvelope(byLead, { status: 200, primary: { id: record.id, version: 3 } });
    const byOps = await ops.action('snippets', record.id, 'rename', { baseVersion: 3, name: 'Renamed by Ops' });
    expectErrorEnvelope(byOps, { status: 403, code: 'FORBIDDEN', details: { action: 'snippets.rename' } });
    expect(server.repo.get('snippets', record.id).name).toBe('Renamed by QA Lead');
  });
});

describe('authorization never reads the request body', () => {
  // @spec IAM-APPLY-012, IAM-SCOPE-001
  it('refuses a QAS whose approve body claims role qa_lead, extra programs and another user ID', async () => {
    const record = buildSnippet({ ownerUserId: QAS.id });
    const server = await startIamServer({ snippets: [record] });
    const qas = await server.signIn('qas');

    const res = await qas.action('snippets', record.id, 'approve', {
      baseVersion: 1,
      role: 'qa_lead',
      programCodes: ['HAVEN', OTHER_PROGRAM_CODE],
      actorUserId: QA_LEAD.id,
    });
    expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN', details: { action: 'snippets.approve' } });
    expect(server.repo.get('snippets', record.id).status).toBe('open');
  });

  // @spec IAM-APPLY-012, IAM-SCOPE-001
  it('hides an out-of-scope record from a QA Lead whose body claims that program', async () => {
    const outside = buildSnippet({ programCode: OTHER_PROGRAM_CODE, ownerUserId: QA_LEAD.id });
    const server = await startIamServer({ snippets: [outside] });
    const lead = await server.signIn('qaLead');

    const res = await lead.action('snippets', outside.id, 'approve', { baseVersion: 1, programCodes: [OTHER_PROGRAM_CODE] });
    expectErrorEnvelope(res, { status: 404, code: 'NOT_FOUND' });
  });

  // @spec IAM-APPLY-012
  it('records the session user and role on the record and its audit event, not the identity the body claims', async () => {
    const record = buildSnippet({ ownerUserId: QA_LEAD.id });
    const server = await startIamServer({ snippets: [record] });
    const lead = await server.signIn('qaLead');

    const res = await lead.action('snippets', record.id, 'approve', { baseVersion: 1, role: 'administrator', actorUserId: ADMIN.id });
    expectActionEnvelope(res, { status: 200, primary: { id: record.id, version: 2 } });
    expect(server.repo.get('snippets', record.id).updatedByUserId).toBe(QA_LEAD.id);
    const events = auditEventsOf(server, 'snippet.approved');
    expect(events).toHaveLength(1);
    expect(events[0].actorUserId).toBe(QA_LEAD.id);
    expect(events[0].actorRole).toBe('qa_lead');
    expect(res.body.meta.auditEventIds).toEqual([events[0].id]);
  });
});

describe('no whole-state endpoint', () => {
  // @spec IAM-APPLY-013
  it('answers GET /api/state and PUT /api/state with 404 NOT_FOUND for a signed-in Administrator', async () => {
    const server = await startIamServer({ snippets: [buildSnippet()] });
    const admin = await server.signIn('admin');
    const before = server.repo.storeRev();

    const read = await admin.get('/api/state');
    expectErrorEnvelope(read, { status: 404, code: 'NOT_FOUND' });
    const replace = await admin.raw('PUT', '/api/state', { body: { users: [], snippets: [] } });
    expectErrorEnvelope(replace, { status: 404, code: 'NOT_FOUND' });
    expect(server.repo.storeRev()).toBe(before);
    expect(server.repo.list('snippets', {})).toHaveLength(1);
  });
});

describe('Administrator-only platform routes with real IAM', () => {
  // @spec DATA-ROUTE-003
  it('answers GET /api/admin/health with 403 FORBIDDEN for a QAS and 200 for an Administrator', async () => {
    const server = await startIamServer();
    const qas = await server.signIn('qas');
    const admin = await server.signIn('admin');

    expectErrorEnvelope(await qas.get('/api/admin/health'), { status: 403, code: 'FORBIDDEN', details: { action: 'system.health' } });
    const ok = await admin.get('/api/admin/health');
    expect(ok.status).toBe(200);
    expect(ok.body).not.toHaveProperty('error');
  });

  // @spec DATA-ROUTE-003
  it('answers GET /api/jobs with 403 FORBIDDEN for a QAS and 200 with the run records for an Administrator', async () => {
    const server = await startIamServer();
    const qas = await server.signIn('qas');
    const admin = await server.signIn('admin');

    expectErrorEnvelope(await qas.get('/api/jobs'), { status: 403, code: 'FORBIDDEN', details: { action: 'jobs.read' } });
    const ok = await admin.get('/api/jobs');
    expect(ok.status).toBe(200);
    const names = ok.body.data.map((r) => r.name);
    expect(names).toContain('iamfix.touch');
    expect(names).toContain('iam.prune');
    expect(names).toEqual([...names].sort());
  });

  // @spec DATA-ROUTE-003
  it('answers POST /api/jobs/:jobName/actions/run with 403 FORBIDDEN for a QAS and starts no run', async () => {
    const server = await startIamServer({ snippets: [buildSnippet()] });
    const qas = await server.signIn('qas');
    const before = server.repo.storeRev();

    const res = await qas.post('/api/jobs/iamfix.touch/actions/run', {});
    expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN', details: { action: 'jobs.run' } });
    expect(server.iamfix.jobRuns).toEqual([]);
    expect(server.repo.storeRev()).toBe(before);
    expect(auditEventsOf(server, 'job.run_requested')).toEqual([]);
  });

  // @spec DATA-ROUTE-003
  it('lets an Administrator request a job run', async () => {
    const server = await startIamServer({ snippets: [buildSnippet()] });
    const admin = await server.signIn('admin');

    const res = await admin.post('/api/jobs/iamfix.touch/actions/run', {});
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ jobName: 'iamfix.touch' });
    const events = auditEventsOf(server, 'job.run_requested');
    expect(events).toHaveLength(1);
    expect(events[0].actorUserId).toBe(ADMIN.id);
  });
});

describe('reads with real IAM', () => {
  // @spec IAM-VIS-002
  it('serves an in-scope record to a scoped reader and evaluates canSee for it', async () => {
    const record = buildSnippet();
    const server = await startIamServer({ snippets: [record] });
    const qas = await server.signIn('qas');

    const res = await qas.get(`/api/snippets/${record.id}`);
    expectReadEnvelope(res, { status: 200, list: false });
    expect(res.body.data.id).toBe(record.id);
    const seen = server.callsOf('canSee').filter((c) => c.collection === 'snippets' && c.recordId === record.id);
    expect(seen.length).toBeGreaterThanOrEqual(1);
    expect(seen.every((c) => c.actor.userId === QAS.id && c.result === true)).toBe(true);
  });
});
