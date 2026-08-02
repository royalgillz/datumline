// @vitest-environment node
//
// API tests for RECUR's startup validation of the recurrence policies
// (sub-slice 2f, area A7): a server started on an edited store document whose
// policies break RECUR's blocking checks enters DATA's unavailable mode.
//
// Each test edits a copy of the document prepareRecurStore builds
// (tests/helpers/server/recur-store-setup.js: the EVAL master data and
// accounts, an empty `recurrenceCases` and `recurrencePolicies` holding the
// organization default policy with revision 1) and starts the full assembly
// on it with startRecurServer (tests/helpers/server/recur-test-server.js:
// data, the real IAM, MDATA, SLA, EVAL and RECUR components, the stub NOTIF,
// the manual clock, scheduling off), signing nobody in. RECUR's findings are
// also read from the validation severity table directly with runValidation
// over the same document (recurValidation in
// tests/helpers/server/recur-repo.js), because in unavailable mode only
// GET /api/health answers and its reason lists the findings' messages, not
// their codes.
//
// Expected behavior comes from docs/intent/recurrence/recurrence-design.md
// (Fail loud: store validation at startup requires exactly one organization
// default policy whose revisions all pass validation, otherwise the store is
// unavailable and the problem is listed; a program policy with any revision
// that fails validation is blocking in the same way; Registration >
// Validation: `recurrence_default_policy` and `recurrence_policy_revision`,
// both blocking) and docs/intent/data-platform/data-platform-design.md
// (Startup validation and unavailable mode; Validation severity; Platform
// route bodies: GET /api/health answers `{ status, appVersion, reason }`;
// Error envelope: `503 STORE_UNAVAILABLE`; DATA-START-008, DATA-START-012,
// DATA-START-016).
//
// Assumptions where no design fixes the detail:
//   - each RECUR finding's message appears in the unavailable reason, up to
//     its final punctuation (DATA may append the record it names);
//   - a store breaking one of the two checks yields findings of that code
//     only.
//
// Test data only: every name, email and identifier is fictional.
// Vitest project 'api' (node environment).

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { EVAL_ACCOUNTS } from '../../helpers/server/eval-test-server.js';
import { EDIT_ISO } from '../../helpers/server/eval-store-edits.js';
import { IAM_TEST_PASSWORD } from '../../helpers/server/iam-test-server.js';
import { recurrenceCaseRecord } from '../../helpers/server/recur-domain-fixtures.js';
import { recurValidation } from '../../helpers/server/recur-repo.js';
import { DEFAULT_POLICY_REVISION_ID, defaultPolicyRecord, prepareRecurStore } from '../../helpers/server/recur-store-setup.js';
import { startRecurServer } from '../../helpers/server/recur-test-server.js';
import { testUlid } from '../../helpers/server/seeded-random.js';
import { postLogin } from '../../helpers/server/session-client.js';
import { readStoreFile } from '../../helpers/server/temp-store.js';
import { closeAllTestServers, TEST_ORIGIN } from '../../helpers/server/test-server.js';

const EDIT_MS = Date.parse(EDIT_ISO);
const ADMIN = EVAL_ACCOUNTS.admin;

let prepared;

beforeAll(async () => {
  prepared = await prepareRecurStore();
}, 120_000);

afterEach(async () => {
  await closeAllTestServers();
});

// ---------------------------------------------------------------------------
// Document edits

/** A copy of the prepared document changed by `edit`. */
function editedDocument(edit) {
  const document = structuredClone(prepared.document);
  edit(document);
  return document;
}

/** A revision with the default values, the given ID and revision number, changed by `mutate`. */
function revision({ n, revisionNumber = 1, mutate = () => {} }) {
  const value = structuredClone(defaultPolicyRecord().revisions[0]);
  value.id = `RCR-${testUlid(n, EDIT_MS)}`;
  value.revisionNumber = revisionNumber;
  mutate(value);
  return value;
}

/** A policy record for `programCode` (null for an organization default) holding the given revisions. */
function policy({ n, programCode, revisions }) {
  return {
    ...structuredClone(defaultPolicyRecord()),
    id: `RCP-${testUlid(n, EDIT_MS)}`,
    version: revisions.length,
    programCode,
    revisions,
  };
}

const noDefault = (document) => {
  document.recurrencePolicies = [];
};

const twoDefaults = (document) => {
  document.recurrencePolicies.push(policy({ n: 911, programCode: null, revisions: [revision({ n: 912 })] }));
};

const invalidDefaultRevision = (document) => {
  document.recurrencePolicies[0].revisions[0].thresholds = { targeted_coaching: 2, formal_retraining: 2, escalation_corrective: 4 };
};

const invalidHavenRevision = (document) => {
  document.recurrencePolicies.push(
    policy({
      n: 921,
      programCode: 'HAVEN',
      revisions: [
        revision({
          n: 922,
          mutate: (r) => {
            r.criticalOverride.tierKey = 'urgent';
            r.reason = 'HAVEN program policy for the pilot review.';
          },
        }),
      ],
    }),
  );
};

// ---------------------------------------------------------------------------
// Expectations

function messageStem(message) {
  return String(message).trim().replace(/[.!?]$/, '');
}

/**
 * The document's RECUR findings are all blocking under `code`; a server
 * started on it is unavailable, lists each finding's message in the health
 * reason, answers RECUR's reads and sign-in with 503 STORE_UNAVAILABLE and
 * leaves the store file as it was.
 */
async function expectUnavailable(document, code) {
  const { blocking, warnings } = await recurValidation(document);
  expect(warnings).toEqual([]);
  expect(blocking.length).toBeGreaterThanOrEqual(1);
  expect([...new Set(blocking.map((f) => f.code))]).toEqual([code]);
  for (const finding of blocking) expect(finding).toMatchObject({ code, owner: 'RECUR', severity: 'blocking' });

  const h = await startRecurServer({ document, fixture: prepared.fixture, policy: prepared.policy, signIn: [] });
  const anonymous = h.anonymous();

  const health = await anonymous.get('/api/health');
  expect(health.status).toBe(200);
  expect(Object.keys(health.body).sort()).toEqual(['appVersion', 'reason', 'status']);
  expect(health.body.status).toBe('unavailable');
  for (const finding of blocking) expect(health.body.reason).toContain(messageStem(finding.message));

  for (const path of ['/api/recurrence-cases', '/api/recurrence-policies', `/api/recurrence-policies?programCode=HAVEN`]) {
    expectErrorEnvelope(await anonymous.get(path), { status: 503, code: 'STORE_UNAVAILABLE' });
  }
  const login = await postLogin(h, { email: ADMIN.email, password: IAM_TEST_PASSWORD, origin: TEST_ORIGIN });
  expectErrorEnvelope(login, { status: 503, code: 'STORE_UNAVAILABLE' });

  expect(await readStoreFile(h.dataPath)).toEqual(document);
  return { blocking, health: health.body };
}

// ---------------------------------------------------------------------------

describe('a store whose policies pass RECUR startup validation', () => {
  // @spec RECUR-POLICY-018, RECUR-POLICY-019
  it('the prepared store: no RECUR finding, the server is available and serves the default policy', async () => {
    expect(await recurValidation(prepared.document)).toEqual({ blocking: [], warnings: [] });

    const h = await startRecurServer({ document: prepared.document, fixture: prepared.fixture, policy: prepared.policy, signIn: ['admin'] });
    const health = await h.anonymous().get('/api/health');
    expect(['ok', 'degraded']).toContain(health.body.status);

    const res = await (await h.as('admin')).get('/api/recurrence-policies');
    expect(res.status).toBe(200);
    expect(res.body.data.map((p) => p.id)).toEqual([prepared.policy.id]);
  });

  // @spec RECUR-POLICY-019
  it('a valid HAVEN policy beside the default: no RECUR finding', async () => {
    const document = editedDocument((doc) => {
      doc.recurrencePolicies.push(
        policy({ n: 931, programCode: 'HAVEN', revisions: [revision({ n: 932, mutate: (r) => (r.lookbackDays = 90) })] }),
      );
    });

    expect(await recurValidation(document)).toEqual({ blocking: [], warnings: [] });
  });
});

describe('the organization default policy at startup', () => {
  // @spec RECUR-POLICY-018, RECUR-POLICY-002, DATA-START-008
  it('no organization default policy: unavailable, recurrence_default_policy listed, reads answer 503 STORE_UNAVAILABLE', async () => {
    await expectUnavailable(editedDocument(noDefault), 'recurrence_default_policy');
  });

  // @spec RECUR-POLICY-018, RECUR-POLICY-003, DATA-START-008
  it('two organization default policies: unavailable, recurrence_default_policy listed, reads answer 503 STORE_UNAVAILABLE', async () => {
    await expectUnavailable(editedDocument(twoDefaults), 'recurrence_default_policy');
  });

  // @spec RECUR-POLICY-018, RECUR-POLICY-010, DATA-START-008, DATA-START-018
  it('an invalid default revision (thresholds 2, 2, 4): unavailable, recurrence_default_policy listed, reads answer 503', async () => {
    const document = editedDocument(invalidDefaultRevision);
    expect(document.recurrencePolicies[0].revisions[0].id).toBe(DEFAULT_POLICY_REVISION_ID);

    await expectUnavailable(document, 'recurrence_default_policy');
  });

  // @spec RECUR-POLICY-018, RECUR-POLICY-006
  it('a default whose revision 1 is valid and revision 2 invalid (lookbackDays 0): blocking under recurrence_default_policy', async () => {
    const document = editedDocument((doc) => {
      const stored = doc.recurrencePolicies[0];
      stored.revisions.push(revision({ n: 941, revisionNumber: 2, mutate: (r) => (r.lookbackDays = 0) }));
      stored.version = 2;
    });

    const { blocking, warnings } = await recurValidation(document);

    expect(warnings).toEqual([]);
    expect(blocking.length).toBeGreaterThanOrEqual(1);
    expect([...new Set(blocking.map((f) => f.code))]).toEqual(['recurrence_default_policy']);
  });
});

describe('program policies at startup', () => {
  // @spec RECUR-POLICY-019, DATA-START-008, DATA-START-018
  it('an invalid HAVEN policy revision (tierKey urgent): unavailable, recurrence_policy_revision listed, reads answer 503', async () => {
    await expectUnavailable(editedDocument(invalidHavenRevision), 'recurrence_policy_revision');
  });

  // @spec RECUR-POLICY-019
  it('a HAVEN policy whose revision 2 is invalid (minCount 1): blocking under recurrence_policy_revision only', async () => {
    const document = editedDocument((doc) => {
      doc.recurrencePolicies.push(
        policy({
          n: 951,
          programCode: 'HAVEN',
          revisions: [revision({ n: 952 }), revision({ n: 953, revisionNumber: 2, mutate: (r) => (r.criticalOverride.minCount = 1) })],
        }),
      );
    });

    const { blocking, warnings } = await recurValidation(document);

    expect(warnings).toEqual([]);
    expect(blocking.length).toBeGreaterThanOrEqual(1);
    expect([...new Set(blocking.map((f) => f.code))]).toEqual(['recurrence_policy_revision']);
  });
});

describe('two policies for one program at startup', () => {
  // @spec RECUR-POLICY-003, RECUR-POLICY-019
  it('two valid HAVEN policies beside the default: unavailable, recurrence_policy_revision names both, reads answer 503', async () => {
    const twoHaven = (doc) => {
      for (const [n, r] of [[961, 962], [963, 964]]) {
        doc.recurrencePolicies.push(policy({ n, programCode: 'HAVEN', revisions: [revision({ n: r, mutate: (v) => (v.reason = 'HAVEN program policy for the pilot review.') })] }));
      }
    };
    const document = editedDocument(twoHaven);
    const havenIds = document.recurrencePolicies.filter((p) => p.programCode === 'HAVEN').map((p) => p.id);

    const { blocking } = await expectUnavailable(document, 'recurrence_policy_revision');

    expect(blocking.map((f) => f.id).sort()).toEqual([...havenIds].sort());
  });
});

describe('stored recurrence cases at startup', () => {
  // @spec RECUR-INV-014
  it('reports every stored case that breaks each invariant under that code as a warning naming the case, and blocks each in strict mode', async () => {
    const defaultPolicy = prepared.document.recurrencePolicies.find((p) => p.programCode === null);
    const caseOf = (n, overrides = {}) => {
      const flagCode = `RF-${600 + n}`;
      return recurrenceCaseRecord({ id: `RC-${testUlid(970 + n, EDIT_MS)}`, flagCode, identityKey: `HAVEN|CN-STARTUP|${flagCode}`, ...overrides });
    };
    const dupA = caseOf(1);
    const dupB = { ...caseOf(2), identityKey: dupA.identityKey };
    const inv3 = caseOf(3, { computedActionKey: null });
    const inv4 = caseOf(4, { computedActionKey: 'formal_retraining', requiredActionKey: 'targeted_coaching' });
    const inv5 = caseOf(5, {
      status: 'routed',
      routings: [
        {
          id: `RCE-${testUlid(981, EDIT_MS)}`,
          routedAtIso: '2026-09-11T14:00:00.000Z',
          routedByUserId: ADMIN.id,
          toRoles: ['ops_lead', 'program_director'],
          tierKey: 'targeted_coaching',
          note: null,
          episode: 1,
        },
      ],
    });
    const inv7Resting = caseOf(6, { status: 'adjusted_below_threshold', computedActionKey: null, windowStartDate: '2026-09-01' });
    const inv7Episode = caseOf(7, {
      windowStartDate: '2026-09-01',
      policyId: defaultPolicy.id,
      tierChanges: [
        {
          id: `RCE-${testUlid(982, EDIT_MS)}`,
          atIso: '2026-09-10T14:00:00.000Z',
          fromKey: null,
          toKey: 'targeted_coaching',
          direction: 'reset',
          count: 2,
          byUserId: null,
          reason: null,
          cause: { kind: 'reconcile_job', jobRunId: 'JOB-RUN-1' },
          policyId: defaultPolicy.id,
          policyRevisionNumber: 1,
          episode: 1,
        },
      ],
    });
    const cases = [dupA, dupB, inv3, inv4, inv5, inv7Resting, inv7Episode];
    const document = editedDocument((doc) => {
      doc.recurrenceCases = structuredClone(cases);
    });

    const startup = await recurValidation(document);
    const idsOf = (findings, code) => findings.filter((f) => f.code === code).map((f) => f.id).sort();

    expect(startup.blocking).toEqual([]);
    for (const finding of startup.warnings) expect(finding).toMatchObject({ owner: 'RECUR', severity: 'warning', collection: 'recurrenceCases' });
    expect(idsOf(startup.warnings, 'recurrence_inv_1')).toEqual([dupA.id, dupB.id].sort());
    expect(idsOf(startup.warnings, 'recurrence_inv_3')).toEqual([inv3.id]);
    expect(idsOf(startup.warnings, 'recurrence_inv_4')).toEqual([inv4.id]);
    expect(idsOf(startup.warnings, 'recurrence_inv_5')).toEqual([inv5.id]);
    expect(idsOf(startup.warnings, 'recurrence_inv_7')).toEqual([inv7Resting.id, inv7Episode.id].sort());
    // No case's evaluations EV-101 and EV-102 are in the store: invariant 2's counted-evaluation rule names every case.
    expect(idsOf(startup.warnings, 'recurrence_inv_2')).toEqual(cases.map((c) => c.id).sort());

    const strict = await recurValidation(document, undefined, 'strict');
    expect(strict.warnings).toEqual([]);
    expect(strict.blocking.map(({ code, id }) => `${code} ${id}`).sort()).toEqual(startup.warnings.map(({ code, id }) => `${code} ${id}`).sort());
  });

  // @spec RECUR-INV-014
  it('a stored case whose count differs from its occurrences: a recurrence_inv_2 warning at startup, blocking in strict mode', async () => {
    const document = editedDocument((doc) => {
      doc.recurrenceCases = [{ ...recurrenceCaseRecord({ status: 'resolved' }), count: 5 }];
    });

    const startup = await recurValidation(document);
    expect(startup.blocking).toEqual([]);
    expect(startup.warnings.map((f) => f.code)).toContain('recurrence_inv_2');

    const strict = await recurValidation(document, undefined, 'strict');
    expect(strict.blocking.map((f) => f.code)).toContain('recurrence_inv_2');
  });
});
