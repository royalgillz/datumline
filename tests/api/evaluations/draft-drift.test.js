// @vitest-environment node
// HTTP tests for configuration drift on never-submitted drafts (sub-slice
// 2e, area A4): the drift basis stored by every draft save
// (`draftConfigRevision`, `draftConfigBasis`), the save after a master-data
// change that drops results and flag selections whose codes left the draft
// configuration, refreshes the kind, severity and name snapshot of every
// selected flag and stores the new basis, the dropped codes in the save's
// audit event, the empty content patch that is committed rather than
// rejected, no stored result weights, and patches naming codes that left the
// configuration.
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (Scoring,
// configuration and counting state; Configuration drift on drafts;
// References) and docs/intent/master-data/master-data-design.md
// (Configuration revision, rules for drafts: the basis
// `{ rubrics: [{ code, weight }], classificationBands, offeredFlags: [{ code, kind, severity }] }`,
// `configRevision` as `cfg-` and 16 hexadecimal characters; offered flags
// ordered by kind, critical_failure first, then code).
//
// The server runs in-process with the real IAM, MDATA, SLA and EVAL
// components (eval-test-server.js) on a store prepared through the MDATA
// API: HAVEN offers rubrics L1 50, L2 30, L3 20 under the default bands and
// the flags CF-01 (critical_failure, critical), RF-02 (red_flag, high,
// "Wrong referral") and RF-03 (red_flag, medium). Slice 2 has no program or
// flag update action, so the master-data change is a store edit
// (eval-store-edits.js) between two servers: L2 removed with L1 70 and L3
// 30, the bands moved to 90, 80, 70, 0, RF-02 changed to severity medium
// and named "Wrong referral destination", and RF-03 deactivated. The first
// server's clock is EVAL_START_ISO (2026-10-06T14:00Z), the second one hour
// later.
//
// Test data only: every name, MRN and comment below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  basisOf,
  createDraft,
  DEFAULT_BANDS,
  draftContent,
  postUpdate,
  rated,
  saveDraft,
  stringsIn,
} from '../../helpers/server/eval-scenarios.js';
import { edits, setFlagFields, setFlagStatus, setProgramBands, setProgramRubrics } from '../../helpers/server/eval-store-edits.js';
import { prepareEvalStore, reloadEvalServer, startEvalServer } from '../../helpers/server/eval-test-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const NEW_BANDS = Object.freeze([
  Object.freeze({ key: 'meets_standard', minScore: 90 }),
  Object.freeze({ key: 'medium', minScore: 80 }),
  Object.freeze({ key: 'high', minScore: 70 }),
  Object.freeze({ key: 'critical', minScore: 0 }),
]);

const BASIS_BEFORE = Object.freeze({
  rubrics: [
    { code: 'L1', weight: 50 },
    { code: 'L2', weight: 30 },
    { code: 'L3', weight: 20 },
  ],
  classificationBands: DEFAULT_BANDS.map((b) => ({ ...b })),
  offeredFlags: [
    { code: 'CF-01', kind: 'critical_failure', severity: 'critical' },
    { code: 'RF-02', kind: 'red_flag', severity: 'high' },
    { code: 'RF-03', kind: 'red_flag', severity: 'medium' },
  ],
});

const BASIS_AFTER = Object.freeze({
  rubrics: [
    { code: 'L1', weight: 70 },
    { code: 'L3', weight: 30 },
  ],
  classificationBands: NEW_BANDS.map((b) => ({ ...b })),
  offeredFlags: [
    { code: 'CF-01', kind: 'critical_failure', severity: 'critical' },
    { code: 'RF-02', kind: 'red_flag', severity: 'medium' },
  ],
});

const RF02_SELECTION = Object.freeze({ evidenceTimestamp: '03:10', comment: 'Referred the caller to the wrong service line.' });
const RF03_SELECTION = Object.freeze({ evidenceTimestamp: '05:00', comment: 'The promised callback was not scheduled.' });

let prepared;
let fixture;

beforeAll(async () => {
  prepared = await prepareEvalStore();
  fixture = prepared.fixture;
});

afterEach(async () => {
  await closeAllTestServers();
});

/** The master-data change applied between the two servers. */
const configChange = edits(
  (document, { atIso }) =>
    setProgramRubrics(
      document,
      'HAVEN',
      [
        { rubricCode: 'L1', weight: 70 },
        { rubricCode: 'L3', weight: 30 },
      ],
      { atIso },
    ),
  (document, { atIso }) => setProgramBands(document, 'HAVEN', NEW_BANDS, { atIso }),
  (document, { atIso }) => setFlagFields(document, 'RF-02', { severity: 'medium', name: 'Wrong referral destination' }, { atIso }),
  (document, { atIso }) => setFlagStatus(document, 'RF-03', 'inactive', { atIso }),
);

/**
 * Creates EV-1001 rating L1 4, L2 3, L3 5 with RF-02 and RF-03 selected,
 * then reloads the store with the master-data change applied.
 */
async function draftThenConfigChange() {
  const first = await startEvalServer({ document: prepared.document });
  const configBefore = await first.draftConfig('HAVEN');
  await createDraft(
    first.client,
    draftContent(fixture, {
      results: { L1: rated(4), L2: rated(3), L3: rated(5) },
      flags: { 'RF-02': { ...RF02_SELECTION }, 'RF-03': { ...RF03_SELECTION } },
    }),
  );
  const before = structuredClone(first.evaluation('EV-1001'));
  const { server } = await reloadEvalServer(first, { edit: configChange });
  const configAfter = await server.draftConfig('HAVEN');
  return { server, before, configBefore, configAfter };
}

describe('the drift basis stored by a draft save', () => {
  // @spec EVAL-REC-049, EVAL-DRIFT-006, EVAL-DRIFT-003
  it('stores draftConfigRevision and the compact basis of the draft configuration at create, refreshes selected flags, and stores no weights', async () => {
    const server = await startEvalServer({ document: prepared.document });
    const config = await server.draftConfig('HAVEN');
    expect(config.configRevision).toMatch(/^cfg-[0-9a-f]{16}$/);

    await createDraft(
      server.client,
      draftContent(fixture, { results: { L1: rated(4), L2: rated(3) }, flags: { 'RF-02': { ...RF02_SELECTION } } }),
    );

    const stored = server.evaluation('EV-1001');
    expect(stored.draftConfigRevision).toBe(config.configRevision);
    expect(stored.draftConfigBasis).toEqual(BASIS_BEFORE);
    expect(stored.draftConfigBasis).toEqual(basisOf(config));
    expect(stored.content.flags['RF-02']).toMatchObject({ ...RF02_SELECTION, kind: 'red_flag', severity: 'high', nameSnapshot: 'Wrong referral' });
    for (const result of Object.values(stored.content.results)) {
      expect(result.weightSnapshot ?? null).toBeNull();
      expect(result).not.toHaveProperty('weight');
    }
    expect(stored).toMatchObject({ score: null, scoreClassification: null, effectiveSeverity: null });
    expect(stored.configSnapshot ?? null).toBeNull();
  });
});

describe('the save after a configuration change', () => {
  // @spec EVAL-DRIFT-007, EVAL-DRIFT-003, EVAL-DRIFT-004, EVAL-REC-049, EVAL-DRIFT-006
  it('commits an empty content patch: drops L2 and RF-03, refreshes RF-02, lists the dropped codes in the audit event and overwrites the basis', async () => {
    const { server, before, configBefore, configAfter } = await draftThenConfigChange();
    expect(before.draftConfigRevision).toBe(configBefore.configRevision);
    expect(configAfter.configRevision).not.toBe(configBefore.configRevision);
    expect(Object.keys(before.content.results).sort()).toEqual(['L1', 'L2', 'L3']);
    expect(Object.keys(before.content.flags).sort()).toEqual(['RF-02', 'RF-03']);

    const res = await postUpdate(server.client, 'EV-1001', before.version, {});

    const body = expectActionEnvelope(res, { status: 200, primary: { id: 'EV-1001', version: before.version + 1 } });
    const stored = server.evaluation('EV-1001');
    expect(stored.status).toBe('draft');
    expect(Object.keys(stored.content.results).sort()).toEqual(['L1', 'L3']);
    expect(stored.content.results.L1).toMatchObject({ rating: 4 });
    expect(stored.content.results.L3).toMatchObject({ rating: 5 });
    expect(Object.keys(stored.content.flags)).toEqual(['RF-02']);
    expect(stored.content.flags['RF-02']).toMatchObject({
      ...RF02_SELECTION,
      kind: 'red_flag',
      severity: 'medium',
      nameSnapshot: 'Wrong referral destination',
    });

    expect(stored.draftConfigRevision).toBe(configAfter.configRevision);
    expect(stored.draftConfigBasis).toEqual(BASIS_AFTER);
    for (const result of Object.values(stored.content.results)) {
      expect(result.weightSnapshot ?? null).toBeNull();
      expect(result).not.toHaveProperty('weight');
    }
    expect(stored.score).toBeNull();

    expect(body.meta.auditEventIds).toHaveLength(1);
    const event = server.auditEventById(body.meta.auditEventIds[0]);
    expect(event).toMatchObject({ action: 'evaluation.draft_saved', entityType: 'evaluation', entityId: 'EV-1001' });
    const listed = stringsIn(event.details);
    expect(listed).toContain('L2');
    expect(listed).toContain('RF-03');
  });

  // @spec EVAL-DRIFT-003, EVAL-DRIFT-004
  it('applies the same drops and refresh on a save that carries other edits', async () => {
    const { server, before } = await draftThenConfigChange();

    const res = await postUpdate(server.client, 'EV-1001', before.version, { overallComment: 'Reviewed again after the program update.' });

    const body = expectActionEnvelope(res, { status: 200, primary: { id: 'EV-1001', version: before.version + 1 } });
    const stored = server.evaluation('EV-1001');
    expect(stored.content.overallComment).toBe('Reviewed again after the program update.');
    expect(Object.keys(stored.content.results).sort()).toEqual(['L1', 'L3']);
    expect(Object.keys(stored.content.flags)).toEqual(['RF-02']);
    expect(stored.content.flags['RF-02'].severity).toBe('medium');
    expect(stored.draftConfigBasis).toEqual(BASIS_AFTER);
    const listed = stringsIn(server.auditEventById(body.meta.auditEventIds[0]).details);
    expect(listed).toEqual(expect.arrayContaining(['L2', 'RF-03']));
  });

  // @spec EVAL-PATCH-009, EVAL-SAVE-014
  it('answers 422 on a patch that names a rubric or flag code that left the draft configuration', async () => {
    const { server, before } = await draftThenConfigChange();

    const res = await postUpdate(server.client, 'EV-1001', before.version, {
      results: { L2: { rating: 4 } },
      flags: { 'RF-03': { comment: 'Callback still not scheduled.' } },
    });

    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['content.results.L2', 'content.flags.RF-03'] });
    const stored = server.evaluation('EV-1001');
    expect(stored.version).toBe(before.version);
    expect(stored.draftConfigBasis).toEqual(BASIS_BEFORE);
  });
});

describe('an empty patch without drift', () => {
  // @spec EVAL-DRIFT-007, EVAL-REC-049
  it('commits an empty content patch on a draft whose configuration has not changed, keeping its content and basis', async () => {
    const server = await startEvalServer({ document: prepared.document });
    await createDraft(server.client, draftContent(fixture, { flags: { 'RF-02': { ...RF02_SELECTION } } }));
    const before = structuredClone(server.evaluation('EV-1001'));

    const res = await postUpdate(server.client, 'EV-1001', 1, {});

    const body = expectActionEnvelope(res, { status: 200, primary: { id: 'EV-1001', version: 2 } });
    const stored = server.evaluation('EV-1001');
    expect(stored.content).toEqual(before.content);
    expect(stored.draftConfigRevision).toBe(before.draftConfigRevision);
    expect(stored.draftConfigBasis).toEqual(BASIS_BEFORE);
    expect(body.meta.auditEventIds.map((id) => server.auditEventById(id).action)).toEqual(['evaluation.draft_saved']);
  });

  // @spec EVAL-REC-049
  it('overwrites the basis on each save rather than freezing the first one', async () => {
    const first = await startEvalServer({ document: prepared.document });
    await createDraft(first.client, draftContent(fixture));
    const { server } = await reloadEvalServer(first, { edit: configChange });
    const after = await server.draftConfig('HAVEN');

    const saved = await saveDraft(server.client, 'EV-1001', 1, { mrn: 'TEST-MRN-000789' });

    expect(saved.version).toBe(2);
    const stored = server.evaluation('EV-1001');
    expect(stored.draftConfigRevision).toBe(after.configRevision);
    expect(stored.draftConfigBasis).toEqual(BASIS_AFTER);
  });
});
