// Unit tests for IAM's projection, `project(collection, record, actor, context)`
// in server/iam/projection.js (sub-slice 2b): the full and directory
// projections of users, program trimming of multi-program records, the MRN
// projection of evaluations and the full-MRN disclosure report.
//
// Expected behavior comes from docs/intent/identity-access/identity-access-design.md:
//   - Visibility and Program Scope: a multi-program record returned to a
//     program-scoped actor is trimmed to the intersecting programs; `users` are
//     returned to Administrators in the full projection and to everyone else in
//     the directory projection;
//   - User Directory: `{ id, name, role, status }` for every user plus
//     `programCodes` trimmed to the programs shared with the caller; email and
//     sign-in data are Administrator-only;
//   - User Records and Lifecycle: sign-in status derived from `credentialState`
//     ("Not set up", "Password set", ...);
//   - Patient Identifier Display Policy: the full `mrn` plus `mrnMasked` for a
//     reader whose projection includes content, applied to the current field
//     and every copy (version snapshots, correction histories); no MRN, masked
//     or full, in a summary-projection draft; free text is not scanned; the
//     stored value stays as entered; masking happens in `project`, which
//     reports a full-MRN disclosure to its caller;
// and the evaluation-workflow design, Visibility (a QA Lead sees a live draft
// as a summary only: ID, status, assigned QAS, SLA state, `createdAtIso`).
//
// Module contract: identity-access design, Code modules
// (`server/iam/projection.js`: `project(collection, record, actor, context)`;
// `server/iam/actor.js`: `buildActor(userRecord, { sessionId, provider })`).
// These tests fix two names the designs leave open:
//   - the disclosure report is `context.onFullMrn({ collection, id })`, called
//     once per projected record that discloses a full MRN, and `project`
//     works with an empty context (the standard reads pass `{}`);
//   - the derived sign-in status is the field `signInStatus` of the full user
//     projection, and each `mrnMasked` sits beside the `mrn` it masks.
// The value of `project` is awaited, so a synchronous or asynchronous
// implementation both pass.
//
// Not asserted here: `lastSignInAtIso` and the active session count of the
// full projection (they come from the credentials file and the session map;
// tests/api/iam/users-read.test.js covers them), and the exact key set of the
// summary projection beyond the fields EVAL names.
//
// Test data only: every name and MRN below is fictional.
//
// Vitest project 'server' (node environment).

import { describe, expect, it, vi } from 'vitest';

import { buildActor } from '../../../server/iam/actor.js';
import { project } from '../../../server/iam/projection.js';
import { testUlid } from '../../helpers/server/seeded-random.js';
import { START_ISO } from '../../helpers/server/timings.js';

const USERS_MS = Date.parse('2026-01-01T00:00:00.000Z');
const MRN = 'AB-1234-5678';
const MRN_MASKED = '•••• 5678';
const LATER_ISO = '2026-10-05T15:00:00.000Z';

function uid(n) {
  return `USR-${testUlid(n, USERS_MS)}`;
}

function userRecord({ n, name, email, role, programCodes, status = 'active', hasPassword = true }) {
  return {
    id: uid(n),
    version: 1,
    createdAtIso: START_ISO,
    createdByUserId: null,
    updatedAtIso: START_ISO,
    updatedByUserId: null,
    name,
    email,
    role,
    programCodes,
    status,
    deactivation: status === 'inactive' ? { atIso: START_ISO, byUserId: uid(1), reason: 'Moved to another team.' } : null,
    credentialState: { hasPassword, linkedProviders: [], pendingLink: null },
  };
}

const ADMIN = userRecord({ n: 1, name: 'Test Administrator', email: 'admin@test.local', role: 'administrator', programCodes: [] });
const QAS = userRecord({ n: 2, name: 'Test QAS', email: 'qas@test.local', role: 'qas', programCodes: ['HAVEN'] });
const QA_LEAD = userRecord({ n: 3, name: 'Test QA Lead', email: 'qa.lead@test.local', role: 'qa_lead', programCodes: ['HAVEN'] });
const OUTSIDER = userRecord({ n: 4, name: 'Test Outside QAS', email: 'outsider@test.local', role: 'qas', programCodes: ['OTHER'] });
const MULTI = userRecord({ n: 5, name: 'Test Multi Ops Lead', email: 'multi@test.local', role: 'ops_lead', programCodes: ['HAVEN', 'OTHER'] });
const INACTIVE = userRecord({ n: 6, name: 'Test Inactive QAS', email: 'inactive@test.local', role: 'qas', programCodes: ['HAVEN'], status: 'inactive' });
const UNSET = userRecord({ n: 7, name: 'Test Unset QAS', email: 'unset@test.local', role: 'qas', programCodes: ['HAVEN'], hasPassword: false });
const DIRECTOR = userRecord({ n: 8, name: 'Test Program Director', email: 'director@test.local', role: 'program_director', programCodes: ['HAVEN'] });

function actorOf(user) {
  return buildActor(user, { sessionId: null, provider: null });
}

/** Freezes value and every object and array reachable from it, as the repository serves committed records. */
function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

/** Every key of every object reachable from value. */
function keysDeep(value, out = new Set()) {
  if (value === null || typeof value !== 'object') return out;
  for (const [key, child] of Object.entries(value)) {
    if (!Array.isArray(value)) out.add(key);
    keysDeep(child, out);
  }
  return out;
}

function careNavigator(programCodes) {
  return {
    id: `CN-${testUlid(40)}`,
    version: 3,
    createdAtIso: START_ISO,
    createdByUserId: uid(1),
    updatedAtIso: LATER_ISO,
    updatedByUserId: uid(1),
    deleted: null,
    name: 'Test Navigator Avery',
    employeeId: 'EMP-0042',
    programCodes,
    status: 'active',
  };
}

function evaluationContent(mrn) {
  return {
    careNavigatorId: `CN-${testUlid(40)}`,
    careNavigatorNameSnapshot: 'Test Navigator Avery',
    mrn,
    encounterTypeId: `ENT-${testUlid(41)}`,
    encounterTypeNameSnapshot: 'Inbound call',
    encounterLocal: '2026-10-02T10:15',
    timezone: 'America/New_York',
    encounterAtIso: '2026-10-02T14:15:00.000Z',
    sourceReference: 'REC-TEST-0001',
    results: {
      L1: {
        rating: 2,
        comment: `Caller read ${mrn} aloud before verification.`,
        commentSnippet: null,
        evidenceTimestamp: '04:35',
        naJustification: null,
        nameSnapshot: 'Verification',
        weightSnapshot: 20,
      },
    },
    flags: {},
    overallComment: `Summary mentions ${mrn} in free text.`,
  };
}

/** A submitted evaluation holding the MRN in content, versions[] and a correction history entry. */
function submittedEvaluation({ mrn = MRN } = {}) {
  const content = evaluationContent(mrn);
  return {
    id: 'EV-1001',
    version: 4,
    createdAtIso: START_ISO,
    createdByUserId: QAS.id,
    updatedAtIso: LATER_ISO,
    updatedByUserId: QA_LEAD.id,
    deleted: null,
    programCode: 'HAVEN',
    programNameSnapshot: 'Haven',
    qasUserId: QAS.id,
    qasNameSnapshot: QAS.name,
    assignedQasUserId: QAS.id,
    assignedOpsUserId: null,
    assignedOpsNameSnapshot: null,
    opsAssigneeUserIds: [],
    status: 'submitted',
    currentVersionNumber: 1,
    submittedAtIso: START_ISO,
    closedAtIso: null,
    content,
    score: 72.5,
    scoreClassification: 'high',
    effectiveSeverity: 'high',
    versions: [
      {
        id: `VER-${testUlid(50)}`,
        versionNumber: 1,
        reasonKey: 'submitted',
        createdAtIso: START_ISO,
        createdByUserId: QAS.id,
        createdByRole: 'qas',
        programCode: 'HAVEN',
        content: structuredClone(content),
        score: 72.5,
        scoreClassification: 'high',
        effectiveSeverity: 'high',
        configSnapshot: { revision: 1 },
        snippetUses: [],
      },
    ],
    reviewDecisions: [],
    reworkHistory: [],
    coachingResponse: null,
    coachingHistory: [],
    closure: null,
    administrativeReopenings: [],
    encounterCorrectionHistory: [],
    // A copy of the MRN held in a correction history entry (IAM-MRN-001: the
    // policy applies to every copy, correction histories included).
    careNavigatorCorrectionHistory: [
      {
        id: `HIS-${testUlid(51)}`,
        fromCareNavigatorId: `CN-${testUlid(42)}`,
        fromNameSnapshot: 'Test Navigator Blake',
        toCareNavigatorId: `CN-${testUlid(40)}`,
        toNameSnapshot: 'Test Navigator Avery',
        reason: 'The call was handled by Avery, not Blake.',
        actorUserId: QA_LEAD.id,
        actorRole: 'qa_lead',
        workflowContext: 'correction',
        atIso: LATER_ISO,
        relatedVersionNumber: 1,
        mrn,
      },
    ],
    duplicateAcknowledgements: [],
    slaAttempts: [],
  };
}

/** A live, never-submitted draft assigned to QAS. */
function liveDraft() {
  return {
    ...submittedEvaluation(),
    id: 'EV-1002',
    version: 2,
    status: 'draft',
    currentVersionNumber: 0,
    submittedAtIso: null,
    score: null,
    scoreClassification: null,
    effectiveSeverity: null,
    versions: [],
    careNavigatorCorrectionHistory: [],
  };
}

describe('project: users', () => {
  // @spec IAM-VIS-027, IAM-ADMIN-023, IAM-IFACE-004
  it('returns the full projection, with email and credential state, to an Administrator', async () => {
    const projected = await project('users', MULTI, actorOf(ADMIN), {});
    expect(projected).toMatchObject({
      id: MULTI.id,
      name: 'Test Multi Ops Lead',
      email: 'multi@test.local',
      role: 'ops_lead',
      status: 'active',
      programCodes: ['HAVEN', 'OTHER'],
      credentialState: { hasPassword: true, linkedProviders: [], pendingLink: null },
    });
  });

  // @spec IAM-USER-013, IAM-ADMIN-023
  it('derives the sign-in status "Not set up" without a password and "Password set" with one', async () => {
    const unset = await project('users', UNSET, actorOf(ADMIN), {});
    const set = await project('users', QAS, actorOf(ADMIN), {});
    expect(unset.signInStatus).toBe('Not set up');
    expect(set.signInStatus).toBe('Password set');
  });

  // @spec IAM-VIS-028, IAM-ADMIN-024, IAM-DIR-001, IAM-DIR-002, IAM-DIR-003
  it('returns only { id, name, role, status, programCodes } to a non-Administrator, trimmed to shared programs', async () => {
    const projected = await project('users', MULTI, actorOf(QAS), {});
    expect(projected).toEqual({
      id: MULTI.id,
      name: 'Test Multi Ops Lead',
      role: 'ops_lead',
      status: 'active',
      programCodes: ['HAVEN'],
    });
  });

  // @spec IAM-DIR-001, IAM-DIR-003, IAM-VIS-028
  it('includes inactive users in the directory without their deactivation details', async () => {
    const projected = await project('users', INACTIVE, actorOf(DIRECTOR), {});
    expect(projected).toEqual({
      id: INACTIVE.id,
      name: 'Test Inactive QAS',
      role: 'qas',
      status: 'inactive',
      programCodes: ['HAVEN'],
    });
  });

  // @spec IAM-DIR-002
  it('gives an empty programCodes when the caller shares no program, and [] for an Administrator entry', async () => {
    const havenOnly = await project('users', QAS, actorOf(OUTSIDER), {});
    const admin = await project('users', ADMIN, actorOf(QAS), {});
    expect(havenOnly).toEqual({ id: QAS.id, name: 'Test QAS', role: 'qas', status: 'active', programCodes: [] });
    expect(admin).toEqual({ id: ADMIN.id, name: 'Test Administrator', role: 'administrator', status: 'active', programCodes: [] });
  });

  // @spec IAM-VIS-028, IAM-DIR-003
  it('gives a non-Administrator only the directory projection of their own record', async () => {
    const projected = await project('users', QAS, actorOf(QAS), {});
    expect(projected).toEqual({ id: QAS.id, name: 'Test QAS', role: 'qas', status: 'active', programCodes: ['HAVEN'] });
    expect(JSON.stringify(projected)).not.toContain('qas@test.local');
  });

  // @spec IAM-USER-013
  it('derives "Setup link issued" for a pending link expiring after now and "Setup link expired" at or after its expiry, the expiry in credentialState', async () => {
    const pending = (expiresAtIso) => ({ ...UNSET, credentialState: { hasPassword: false, linkedProviders: [], pendingLink: { purpose: 'setup', expiresAtIso } } });
    const expiresAtIso = '2026-10-08T14:00:00.000Z';

    const issued = await project('users', pending(expiresAtIso), actorOf(ADMIN), { nowIso: () => '2026-10-08T13:59:59.999Z' });
    expect(issued.signInStatus).toBe('Setup link issued');
    expect(issued.credentialState.pendingLink).toEqual({ purpose: 'setup', expiresAtIso });

    const atExpiry = await project('users', pending(expiresAtIso), actorOf(ADMIN), { nowIso: () => expiresAtIso });
    expect(atExpiry.signInStatus).toBe('Setup link expired');
    const after = await project('users', pending(expiresAtIso), actorOf(ADMIN), { nowIso: '2026-10-09T00:00:00.000Z' });
    expect(after.signInStatus).toBe('Setup link expired');
    expect(after.credentialState.pendingLink.expiresAtIso).toBe(expiresAtIso);
  });

  // @spec IAM-USER-013
  it('derives "Linked: {provider}" from linkedProviders, and "Password set" when a password is also set', async () => {
    const linked = { ...UNSET, credentialState: { hasPassword: false, linkedProviders: ['entra'], pendingLink: null } };
    const twoLinks = { ...UNSET, credentialState: { hasPassword: false, linkedProviders: ['entra', 'oidc-test'], pendingLink: null } };
    const both = { ...QAS, credentialState: { hasPassword: true, linkedProviders: ['entra'], pendingLink: null } };
    expect((await project('users', linked, actorOf(ADMIN), {})).signInStatus).toBe('Linked: entra');
    expect((await project('users', twoLinks, actorOf(ADMIN), {})).signInStatus).toBe('Linked: entra, oidc-test');
    expect((await project('users', both, actorOf(ADMIN), {})).signInStatus).toBe('Password set');
  });

  // @spec IAM-ADMIN-025
  it('shows an Administrator linked identities as { provider, emailAtLink } only, and a non-Administrator none', async () => {
    const identities = [
      {
        id: `IDN-${testUlid(60)}`,
        userId: QAS.id,
        provider: 'entra',
        issuer: 'https://login.example.test/tenant-fictional/v2.0',
        tenantId: 'tenant-fictional',
        subject: 'subject-fictional-0042',
        emailAtLink: 'qas@corp.example.test',
        linkedAtIso: START_ISO,
        linkedByUserId: ADMIN.id,
      },
    ];
    const context = { linkedIdentities: (userId) => identities.filter((i) => i.userId === userId) };
    const full = await project('users', QAS, actorOf(ADMIN), context);
    expect(full.linkedIdentities).toEqual([{ provider: 'entra', emailAtLink: 'qas@corp.example.test' }]);
    const text = JSON.stringify(full);
    for (const hidden of ['subject-fictional-0042', 'tenant-fictional', 'login.example.test', identities[0].id]) expect(text).not.toContain(hidden);
    const keys = keysDeep(full);
    for (const key of ['subject', 'issuer', 'tenantId', 'linkedByUserId']) expect(keys.has(key)).toBe(false);

    const directory = await project('users', QAS, actorOf(QA_LEAD), context);
    expect(directory).not.toHaveProperty('linkedIdentities');
    expect(JSON.stringify(directory)).not.toContain('qas@corp.example.test');
  });

  // @spec IAM-ADMIN-025
  it('never carries a hash, token or subject key in either projection', async () => {
    for (const actor of [actorOf(ADMIN), actorOf(QA_LEAD)]) {
      const keys = keysDeep(await project('users', MULTI, actor, {}));
      for (const forbidden of ['passwordHash', 'tokenHash', 'token', 'subject', 'sessionEpoch']) {
        expect(keys.has(forbidden)).toBe(false);
      }
    }
  });
});

describe('project: program trimming', () => {
  // @spec IAM-SCOPE-006
  it('trims a Care Navigator in HAVEN and OTHER to [HAVEN] for a HAVEN QA Lead and leaves the rest unchanged', async () => {
    const stored = careNavigator(['HAVEN', 'OTHER']);
    const projected = await project('careNavigators', stored, actorOf(QA_LEAD), {});
    expect(projected).toEqual({ ...stored, programCodes: ['HAVEN'] });
  });

  // @spec IAM-SCOPE-006
  it('keeps every program for an Administrator and for an actor holding both programs', async () => {
    const stored = careNavigator(['HAVEN', 'OTHER']);
    expect((await project('careNavigators', stored, actorOf(ADMIN), {})).programCodes).toEqual(['HAVEN', 'OTHER']);
    expect((await project('careNavigators', stored, actorOf(MULTI), {})).programCodes).toEqual(['HAVEN', 'OTHER']);
    expect((await project('careNavigators', stored, actorOf(OUTSIDER), {})).programCodes).toEqual(['OTHER']);
  });

  // @spec IAM-SCOPE-006
  it('does not change the stored Care Navigator record', async () => {
    const stored = deepFreeze(careNavigator(['HAVEN', 'OTHER']));
    const before = structuredClone(stored);
    await project('careNavigators', stored, actorOf(QA_LEAD), {});
    expect(stored).toEqual(before);
  });
});

describe('project: MRN', () => {
  // @spec IAM-MRN-001, IAM-MRN-002, IAM-MRN-022, IAM-IFACE-004
  it('gives an in-program content reader the full mrn plus mrnMasked in content, versions and correction history', async () => {
    const projected = await project('evaluations', submittedEvaluation(), actorOf(QA_LEAD), {});
    expect(projected.content.mrn).toBe(MRN);
    expect(projected.content.mrnMasked).toBe(MRN_MASKED);
    expect(projected.versions).toHaveLength(1);
    expect(projected.versions[0].content.mrn).toBe(MRN);
    expect(projected.versions[0].content.mrnMasked).toBe(MRN_MASKED);
    expect(projected.careNavigatorCorrectionHistory[0].mrn).toBe(MRN);
    expect(projected.careNavigatorCorrectionHistory[0].mrnMasked).toBe(MRN_MASKED);
  });

  // @spec IAM-MRN-002
  it('gives an Administrator (every program) and the assigned QAS of a live draft the full mrn', async () => {
    const asAdmin = await project('evaluations', submittedEvaluation(), actorOf(ADMIN), {});
    const asAssignedQas = await project('evaluations', liveDraft(), actorOf(QAS), {});
    expect(asAdmin.content).toMatchObject({ mrn: MRN, mrnMasked: MRN_MASKED });
    expect(asAssignedQas.content).toMatchObject({ mrn: MRN, mrnMasked: MRN_MASKED });
  });

  // @spec IAM-MRN-002
  it('gives a QA Lead a summary-projection draft with no MRN key at all, masked or full', async () => {
    const draft = liveDraft();
    const projected = await project('evaluations', draft, actorOf(QA_LEAD), {});
    expect(projected).toMatchObject({ id: 'EV-1002', status: 'draft', assignedQasUserId: QAS.id, createdAtIso: START_ISO });
    expect(projected).not.toHaveProperty('content');
    expect(projected).not.toHaveProperty('versions');
    const keys = keysDeep(projected);
    expect(keys.has('mrn')).toBe(false);
    expect(keys.has('mrnMasked')).toBe(false);
    expect(JSON.stringify(projected)).not.toContain('5678');
  });

  // @spec IAM-MRN-023
  it('leaves free-text comments unchanged, MRN-like text included', async () => {
    const projected = await project('evaluations', submittedEvaluation(), actorOf(QA_LEAD), {});
    expect(projected.content.overallComment).toBe(`Summary mentions ${MRN} in free text.`);
    expect(projected.content.results.L1.comment).toBe(`Caller read ${MRN} aloud before verification.`);
    expect(projected.versions[0].content.results.L1.comment).toBe(`Caller read ${MRN} aloud before verification.`);
  });

  // @spec IAM-MRN-017
  it('keeps the mrn as entered and masks from the normalized value', async () => {
    const entered = 'ab 1234-5678';
    const projected = await project('evaluations', submittedEvaluation({ mrn: entered }), actorOf(ADMIN), {});
    expect(projected.content.mrn).toBe(entered);
    expect(projected.content.mrnMasked).toBe(MRN_MASKED);
    expect(projected.versions[0].content.mrn).toBe(entered);
  });

  // @spec IAM-MRN-017, IAM-MRN-022
  it('does not mutate the stored (deep-frozen) record', async () => {
    const stored = deepFreeze(submittedEvaluation());
    const before = structuredClone(stored);
    await project('evaluations', stored, actorOf(QA_LEAD), {});
    await project('evaluations', deepFreeze(liveDraft()), actorOf(QA_LEAD), {});
    expect(stored).toEqual(before);
    expect(stored.content.mrn).toBe(MRN);
    expect(stored.content).not.toHaveProperty('mrnMasked');
  });

  // @spec IAM-MRN-027
  it('calls context.onFullMrn once with { collection, id } when it discloses a full MRN', async () => {
    const onFullMrn = vi.fn();
    await project('evaluations', submittedEvaluation(), actorOf(QA_LEAD), { onFullMrn });
    expect(onFullMrn.mock.calls).toEqual([[{ collection: 'evaluations', id: 'EV-1001' }]]);
  });

  // @spec IAM-MRN-027
  it('does not call context.onFullMrn for a summary-projection draft, a user or a Care Navigator', async () => {
    const onFullMrn = vi.fn();
    await project('evaluations', liveDraft(), actorOf(QA_LEAD), { onFullMrn });
    await project('users', QAS, actorOf(ADMIN), { onFullMrn });
    await project('careNavigators', careNavigator(['HAVEN']), actorOf(QA_LEAD), { onFullMrn });
    expect(onFullMrn).not.toHaveBeenCalled();
  });

  // @spec IAM-MRN-027, IAM-IFACE-004
  it('projects with an empty context, as the standard reads call it', async () => {
    const projected = await project('evaluations', submittedEvaluation(), actorOf(ADMIN), {});
    expect(projected.content.mrnMasked).toBe(MRN_MASKED);
  });
});

describe('project: EVAL Visibility matrix cells', () => {
  const AUTHOR = userRecord({ n: 9, name: 'Test Authoring QAS', email: 'author@test.local', role: 'qas', programCodes: ['HAVEN'] });
  const OPS_LEAD = userRecord({ n: 10, name: 'Test Ops Lead', email: 'ops.lead@test.local', role: 'ops_lead', programCodes: ['HAVEN'] });

  /** A returned evaluation: version 1 by AUTHOR, the working copy now with QAS (reassigned). */
  function returnedEvaluation() {
    const base = submittedEvaluation();
    const latestContent = { ...structuredClone(base.content), overallComment: 'Latest version comment.' };
    return {
      ...base,
      id: 'EV-1003',
      status: 'returned',
      qasUserId: AUTHOR.id,
      assignedQasUserId: QAS.id,
      // The working copy differs from the latest version.
      content: { ...structuredClone(base.content), overallComment: 'Working copy comment, not yet resubmitted.' },
      score: 60,
      scoreClassification: 'critical',
      effectiveSeverity: 'critical',
      draftConfigRevision: 7,
      draftConfigBasis: { revision: 7 },
      versions: [{ ...structuredClone(base.versions[0]), content: latestContent, score: 72.5, scoreClassification: 'high', effectiveSeverity: 'high' }],
    };
  }

  function expectLatestVersionView(projected, record) {
    const latest = record.versions.at(-1);
    expect(projected.reworkInProgress).toBe(true);
    expect(projected.content.overallComment).toBe(latest.content.overallComment);
    expect(projected.content.mrn).toBe(MRN);
    expect(projected.content.mrnMasked).toBe(MRN_MASKED);
    expect(projected).toMatchObject({ score: latest.score, scoreClassification: latest.scoreClassification, effectiveSeverity: latest.effectiveSeverity });
    expect(projected).not.toHaveProperty('draftConfigRevision');
    expect(projected).not.toHaveProperty('draftConfigBasis');
    expect(projected).not.toHaveProperty('activeTime');
  }

  // @spec IAM-VIS-005
  it('gives the authoring QAS, QA Lead, Operational Lead, Program Director and Administrator the latest version view of a returned evaluation', async () => {
    const record = deepFreeze(returnedEvaluation());
    for (const reader of [AUTHOR, QA_LEAD, OPS_LEAD, DIRECTOR, ADMIN]) {
      expectLatestVersionView(await project('evaluations', record, actorOf(reader), {}), record);
    }
  });

  // @spec IAM-VIS-005
  it('gives the assigned QAS the full working copy of a returned evaluation, without reworkInProgress', async () => {
    const record = deepFreeze(returnedEvaluation());
    const projected = await project('evaluations', record, actorOf(QAS), {});
    expect(projected.content.overallComment).toBe('Working copy comment, not yet resubmitted.');
    expect(projected).toMatchObject({ score: 60, scoreClassification: 'critical', draftConfigRevision: 7, draftConfigBasis: { revision: 7 } });
    expect(projected).not.toHaveProperty('reworkInProgress');
  });

  // @spec IAM-VIS-005
  it('gives a QA Lead exactly the summary keys of a live draft: id, status, assignedQasUserId, slaAttempts, createdAtIso plus version, programCode, updatedAtIso and deleted', async () => {
    const draft = deepFreeze({ ...liveDraft(), slaAttempts: [{ id: `ATT-${testUlid(61)}`, stage: 'qas_evaluation', state: 'open' }] });
    const summary = await project('evaluations', draft, actorOf(QA_LEAD), {});
    expect(Object.keys(summary).sort()).toEqual(['assignedQasUserId', 'createdAtIso', 'deleted', 'id', 'programCode', 'slaAttempts', 'status', 'updatedAtIso', 'version'].sort());
    expect(summary).toEqual({
      id: 'EV-1002',
      version: 2,
      status: 'draft',
      programCode: 'HAVEN',
      assignedQasUserId: QAS.id,
      slaAttempts: draft.slaAttempts,
      createdAtIso: START_ISO,
      updatedAtIso: LATER_ISO,
      deleted: null,
    });
  });

  // @spec IAM-VIS-005
  it('gives no projection where the matrix says not visible: another QAS on a draft, the authoring QAS on a reassigned draft, an Operational Lead on a draft', async () => {
    const draft = deepFreeze(liveDraft());
    const reassigned = deepFreeze({ ...liveDraft(), qasUserId: AUTHOR.id });
    expect(await project('evaluations', draft, actorOf(AUTHOR), {})).toBeNull();
    expect(await project('evaluations', reassigned, actorOf(AUTHOR), {})).toBeNull();
    expect(await project('evaluations', draft, actorOf(OPS_LEAD), {})).toBeNull();
    expect(await project('evaluations', draft, actorOf(DIRECTOR), {})).toBeNull();
    expect(await project('evaluations', draft, actorOf(OUTSIDER), {})).toBeNull();
  });

  // @spec IAM-VIS-005
  it('gives every content reader of a submitted evaluation the full record, and the Administrator a live draft in full', async () => {
    const submitted = deepFreeze(submittedEvaluation());
    for (const reader of [QAS, QA_LEAD, OPS_LEAD, DIRECTOR, ADMIN]) {
      const projected = await project('evaluations', submitted, actorOf(reader), {});
      expect(projected).toMatchObject({ id: 'EV-1001', status: 'submitted', score: 72.5 });
      expect(projected.content.mrn).toBe(MRN);
      expect(projected).not.toHaveProperty('reworkInProgress');
    }
    const draft = await project('evaluations', deepFreeze(liveDraft()), actorOf(ADMIN), {});
    expect(draft.content.mrn).toBe(MRN);
    expect(draft).not.toHaveProperty('reworkInProgress');
  });
});
