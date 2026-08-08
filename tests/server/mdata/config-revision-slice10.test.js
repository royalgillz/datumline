// @vitest-environment node
//
// Server tests for the program revision and the configuration revision once
// the program update action exists (slice 10, sub-slice 10a, area A3): each
// revision-bearing change made through `programs.update` raises the program's
// `revision` by exactly 1, a description-only or unchanged update leaves it,
// and `draftConfigFor(tx, programCode)` and `computeConfigRevision(tx,
// programCode)` from server/services/master-data.js reflect the committed
// change on the very next read, with no scheduled activation.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md:
//   - Configuration Changes and Revisions: program revision-bearing fields
//     are `name`, `rubrics` (codes, order, weights) and
//     `classificationBands`; `description`, `encounterTypes`,
//     `returnReasons` and `status` are not; a change applies immediately to
//     new evaluations and never-submitted drafts through the draft
//     configuration; program revisions are numbered per program;
//   - Configuration revision: `cfg-` plus the first 16 hexadecimal
//     characters of the SHA-256 of the canonical JSON of
//     { programCode, rubrics: [{ code, weight }], classificationBands,
//       offeredFlags: [{ code, kind, severity }] }; a name change does not
//     move it;
//   - Reads and Visibility, Draft configuration: `programName`,
//     `programRevision`, `configRevision`, `rubrics`, `classificationBands`.
// The canonical JSON is DATA's canonicalJson (server/http/idempotency.js).
//
// The update runs through HTTP on the in-process server with the real IAM,
// MDATA and SLA components and a signed-in Administrator
// (mdata-test-server.js); the reads run in a system transaction on the
// running server's repository, as EVAL's save and submit call them. No flag
// is offered, so `offeredFlags` is empty in every revision basis.
//
// Test data only: every name below is fictional.

import { createHash } from 'node:crypto';

import { afterEach, describe, expect, it } from 'vitest';

import { canonicalJson } from '../../../server/http/idempotency.js';
import { computeConfigRevision, draftConfigFor } from '../../../server/services/master-data.js';

import { expectActionEnvelope } from '../../helpers/server/assertions.js';
import { startMasterDataServer } from '../../helpers/server/mdata-test-server.js';
import { activateProgram, createProgram, createRubric } from '../../helpers/server/mdata-store-setup.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const HAVEN = 'HAVEN';
const SYSTEM_TX = Object.freeze({ source: 'system', actor: Object.freeze({ system: true, jobName: null }) });

const band = (meets, medium, high, critical = 0) => [
  { key: 'meets_standard', minScore: meets },
  { key: 'medium', minScore: medium },
  { key: 'high', minScore: high },
  { key: 'critical', minScore: critical },
];

const DEFAULT_BANDS = Object.freeze(band(85, 75, 65));

const BASE_RUBRICS = Object.freeze([
  { rubricCode: 'L1', weight: 60 },
  { rubricCode: 'L2', weight: 40 },
]);

afterEach(async () => {
  await closeAllTestServers();
});

function expectedRevision({ rubrics = BASE_RUBRICS, classificationBands = DEFAULT_BANDS } = {}) {
  const basis = { programCode: HAVEN, rubrics: rubrics.map(({ rubricCode, weight }) => ({ code: rubricCode, weight })), classificationBands, offeredFlags: [] };
  return `cfg-${createHash('sha256').update(canonicalJson(basis), 'utf8').digest('hex').slice(0, 16)}`;
}

/**
 * Rubrics L1 to L4 and HAVEN ("Haven", L1 60 and L2 40, default bands, one
 * encounter type), activated unless `active` is false.
 * @returns {Promise<{ server: object, haven: object }>}
 */
async function start({ active = true } = {}) {
  const server = await startMasterDataServer();
  for (const name of ['Greeting and verification', 'Needs assessment', 'Call closure', 'Benefits explanation']) await createRubric(server.client, { name });
  const created = await createProgram(server.client, {
    programCode: HAVEN,
    name: 'Haven',
    description: 'Care navigation pilot.',
    rubrics: BASE_RUBRICS.map((r) => ({ ...r })),
    encounterTypes: [{ label: 'Inbound call' }],
  });
  const haven = active ? await activateProgram(server.client, HAVEN, created.version) : created;
  expect(haven.revision).toBe(1);
  return { server, haven };
}

/** The draft configuration and the computed configRevision, read in one system transaction that commits nothing. */
async function readConfig(server) {
  const { value, commit } = await server.repo.transact(
    async (tx) => ({ draft: await draftConfigFor(tx, HAVEN), computed: await computeConfigRevision(tx, HAVEN) }),
    SYSTEM_TX,
  );
  expect(commit).toBeNull();
  expect(value.draft.configRevision).toBe(value.computed);
  return value.draft;
}

async function update(server, body) {
  const res = await server.client.action('programs', HAVEN, 'update', body);
  return expectActionEnvelope(res, { status: 200, primary: { id: HAVEN, version: body.baseVersion + 1 } }).data;
}

describe('programs.update raises the program revision on a revision-bearing change', () => {
  // @spec MDATA-REV-001, MDATA-REV-007
  it.each([
    {
      label: 'the name changes',
      fields: { name: 'Haven Navigation' },
      rubrics: BASE_RUBRICS,
      bands: DEFAULT_BANDS,
      name: 'Haven Navigation',
      configMoves: false,
    },
    {
      label: 'a rubric is added',
      fields: { rubrics: [{ rubricCode: 'L1', weight: 50 }, { rubricCode: 'L2', weight: 30 }, { rubricCode: 'L3', weight: 20 }] },
      rubrics: [{ rubricCode: 'L1', weight: 50 }, { rubricCode: 'L2', weight: 30 }, { rubricCode: 'L3', weight: 20 }],
      bands: DEFAULT_BANDS,
      configMoves: true,
    },
    {
      label: 'a rubric is removed',
      fields: { rubrics: [{ rubricCode: 'L1', weight: 100 }] },
      rubrics: [{ rubricCode: 'L1', weight: 100 }],
      bands: DEFAULT_BANDS,
      configMoves: true,
    },
    {
      label: 'the rubrics are reordered',
      fields: { rubrics: [{ rubricCode: 'L2', weight: 40 }, { rubricCode: 'L1', weight: 60 }] },
      rubrics: [{ rubricCode: 'L2', weight: 40 }, { rubricCode: 'L1', weight: 60 }],
      bands: DEFAULT_BANDS,
      configMoves: true,
    },
    {
      label: 'a rubric is reweighted',
      fields: { rubrics: [{ rubricCode: 'L1', weight: 70 }, { rubricCode: 'L2', weight: 30 }] },
      rubrics: [{ rubricCode: 'L1', weight: 70 }, { rubricCode: 'L2', weight: 30 }],
      bands: DEFAULT_BANDS,
      configMoves: true,
    },
    {
      label: 'a band moves',
      fields: { classificationBands: band(90, 80, 70) },
      rubrics: BASE_RUBRICS,
      bands: band(90, 80, 70),
      configMoves: true,
    },
  ])('raises revision 1 to 2 when $label, and the next draft configuration read shows it', async ({ fields, rubrics, bands, name = 'Haven', configMoves }) => {
    const { server, haven } = await start();
    const before = await readConfig(server);
    expect(before.configRevision).toBe(expectedRevision());
    expect(before.programRevision).toBe(1);

    const data = await update(server, { baseVersion: haven.version, ...fields });

    expect(data.revision).toBe(2);
    expect(server.repo.get('programs', HAVEN).revision).toBe(2);

    // No clock advance: the committed change is the draft configuration at once.
    const after = await readConfig(server);
    expect(after.programRevision).toBe(2);
    expect(after.programName).toBe(name);
    expect(after.rubrics.map(({ code, weight }) => ({ rubricCode: code, weight }))).toEqual(rubrics);
    expect(after.classificationBands).toEqual(bands);
    expect(after.configRevision).toBe(expectedRevision({ rubrics, classificationBands: bands }));
    if (configMoves) expect(after.configRevision).not.toBe(before.configRevision);
    else expect(after.configRevision).toBe(before.configRevision);
  });

  // @spec MDATA-REV-001
  it('raises the revision by exactly 1 when name, rubrics and bands change in one update', async () => {
    const { server, haven } = await start();

    const data = await update(server, {
      baseVersion: haven.version,
      name: 'Haven Navigation',
      rubrics: [{ rubricCode: 'L3', weight: 100 }],
      classificationBands: band(95, 85, 75),
    });

    expect(data.revision).toBe(2);
    expect((await readConfig(server)).programRevision).toBe(2);
  });

  // @spec MDATA-REV-001
  it('numbers revisions per program: two successive changes give 3, and the other program stays at 1', async () => {
    const { server, haven } = await start();
    await createProgram(server.client, { programCode: 'OTHER', name: 'Other Program', rubrics: [{ rubricCode: 'L4', weight: 100 }] });

    const first = await update(server, { baseVersion: haven.version, name: 'Haven Navigation' });
    const second = await update(server, { baseVersion: first.version, classificationBands: band(90, 80, 70) });

    expect(first.revision).toBe(2);
    expect(second.revision).toBe(3);
    expect(server.repo.get('programs', 'OTHER').revision).toBe(1);
  });

  // @spec MDATA-REV-001, MDATA-REV-007
  it('raises the revision of an Inactive program too, and its draft configuration shows the change', async () => {
    const { server, haven } = await start({ active: false });
    const rubrics = [{ rubricCode: 'L1', weight: 50 }, { rubricCode: 'L2', weight: 46 }];

    const data = await update(server, { baseVersion: haven.version, rubrics });

    expect(data.revision).toBe(2);
    const after = await readConfig(server);
    expect(after).toMatchObject({ programStatus: 'inactive', programRevision: 2, complete: false });
    expect(after.configRevision).toBe(expectedRevision({ rubrics }));
  });
});

describe('programs.update leaves the program revision when nothing revision-bearing changes', () => {
  // @spec MDATA-REV-002, MDATA-REV-007
  it('keeps revision 1 and the configRevision on a description-only update', async () => {
    const { server, haven } = await start();
    const before = await readConfig(server);

    const data = await update(server, { baseVersion: haven.version, description: 'Only the description changes.' });

    expect(data.revision).toBe(1);
    expect(data.description).toBe('Only the description changes.');
    const after = await readConfig(server);
    expect(after.programRevision).toBe(1);
    expect(after.configRevision).toBe(before.configRevision);
  });

  // "When ... changes": resending the stored values is no change.
  // @spec MDATA-REV-001
  it('keeps revision 1 when the stored name, rubrics and bands are sent unchanged', async () => {
    const { server, haven } = await start();
    const before = await readConfig(server);

    const res = await server.client.action('programs', HAVEN, 'update', {
      baseVersion: haven.version,
      name: 'Haven',
      rubrics: BASE_RUBRICS.map((r) => ({ ...r })),
      classificationBands: DEFAULT_BANDS.map((b) => ({ ...b })),
    });

    expect(res.status).toBe(200);
    expect(res.body.data.revision).toBe(1);
    expect(server.repo.get('programs', HAVEN).revision).toBe(1);
    const after = await readConfig(server);
    expect(after.programRevision).toBe(1);
    expect(after.configRevision).toBe(before.configRevision);
  });
});
