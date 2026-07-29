// @vitest-environment node
// API tests for configuration changes reaching the draft configuration and
// the live-update channel (sub-slice 2c).
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md:
//   - Configuration Changes and Revisions: a configuration change (a change
//     to a revision-bearing field or to a flag's programCodes) applies
//     immediately to new evaluations and never-submitted drafts through the
//     draft configuration; the set of flags offered in a program is
//     captured by configRevision;
//   - Configuration revision: live updates use DATA's `change` refs and
//     MDATA defines no event of its own;
//   - Data Model, Program: offered flags are derived from flag.programCodes;
//   - Reads and Visibility: draftConfigFor(tx, programCode) returns the draft
//     configuration including configRevision;
// and docs/intent/data-platform/data-platform-design.md: Shared conventions,
// Live update events (`change`, `heartbeat`, `session`, `system`, `resync`;
// components never invent other event names; refs are
// { collection, id, version, op }); Module contracts, Platform route bodies
// (GET /api/changes?epoch=&sinceRev= answers { data: { storeEpoch, storeRev,
// changes } }); Live Updates, Change log (audit events and idempotency
// records are not published).
//
// The draft configuration query endpoint arrives in slice 4, so the draft
// state is read with draftConfigFor inside a transaction on the running
// server's repository, as EVAL's save and submit will call it. Records are
// created through the real slice-2c creates (mdata-store-setup.js) on the
// in-process server with the real IAM, MDATA and SLA components and a
// signed-in Administrator (mdata-test-server.js).
//
// Test data only: every name below is fictional.

import { createHash } from 'node:crypto';

import { afterEach, describe, expect, it } from 'vitest';

import { canonicalJson } from '../../../server/http/idempotency.js';
import { draftConfigFor } from '../../../server/services/master-data.js';

import { expectActionEnvelope } from '../../helpers/server/assertions.js';
import { startMasterDataServer } from '../../helpers/server/mdata-test-server.js';
import { activateProgram, createFlag, createProgram, createRubric } from '../../helpers/server/mdata-store-setup.js';
import { openEventStream } from '../../helpers/server/sse-client.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const HAVEN = 'HAVEN';
const OTHER = 'OTHER';
const EVENT_WAIT_MS = 3000;
const SYSTEM_TX = Object.freeze({ source: 'system', actor: Object.freeze({ system: true, jobName: null }) });
/** DATA's live update event names (data-platform design, Live update events). */
const DATA_EVENT_NAMES = Object.freeze(['change', 'heartbeat', 'session', 'system', 'resync']);

const DEFAULT_BANDS = Object.freeze([
  { key: 'meets_standard', minScore: 85 },
  { key: 'medium', minScore: 75 },
  { key: 'high', minScore: 65 },
  { key: 'critical', minScore: 0 },
]);

const FLAG_BODIES = Object.freeze({
  cf03: {
    code: 'CF-03',
    kind: 'critical_failure',
    name: 'Privacy breach',
    description: 'Protected details were shared with someone not verified.',
    severity: 'critical',
    programCodes: [HAVEN],
  },
  rf04: {
    code: 'RF-04',
    kind: 'red_flag',
    name: 'Wrong referral',
    description: 'The caller was referred to the wrong service.',
    severity: 'high',
    programCodes: [HAVEN],
  },
  rf07: {
    code: 'RF-07',
    kind: 'red_flag',
    name: 'Missed callback',
    description: 'A promised callback was not made.',
    severity: 'medium',
    programCodes: [HAVEN],
  },
  rf08Other: {
    code: 'RF-08',
    kind: 'red_flag',
    name: 'Other program flag',
    description: 'A flag used only by the other program.',
    severity: 'high',
    programCodes: [OTHER],
  },
});

const openStreams = [];

afterEach(async () => {
  for (const stream of openStreams.splice(0)) stream.close();
  await closeAllTestServers();
});

function expectedRevision(basis) {
  return `cfg-${createHash('sha256').update(canonicalJson(basis), 'utf8').digest('hex').slice(0, 16)}`;
}

/** The draft configuration as draftConfigFor computes it on the running server's committed store. */
async function draftConfig(server, programCode = HAVEN) {
  const { value, commit } = await server.repo.transact(async (tx) => draftConfigFor(tx, programCode), SYSTEM_TX);
  expect(commit).toBeNull();
  return value;
}

/**
 * HAVEN (Inactive, complete: L1 weighted 60 and L2 weighted 40, one Active
 * encounter type) with CF-03 and RF-04 assigned, and OTHER (Inactive, L3
 * weighted 100).
 */
async function startWithHaven() {
  const server = await startMasterDataServer();
  const l1 = await createRubric(server.client, { name: 'Greeting and verification' });
  const l2 = await createRubric(server.client, { name: 'Needs assessment' });
  const l3 = await createRubric(server.client, { name: 'Call closure' });
  expect([l1.code, l2.code, l3.code]).toEqual(['L1', 'L2', 'L3']);
  await createProgram(server.client, {
    programCode: HAVEN,
    name: 'Haven',
    rubrics: [
      { rubricCode: 'L1', weight: 60 },
      { rubricCode: 'L2', weight: 40 },
    ],
    encounterTypes: [{ label: 'Inbound call' }],
  });
  await createProgram(server.client, { programCode: OTHER, name: 'Other Program', rubrics: [{ rubricCode: 'L3', weight: 100 }] });
  const cf03 = await createFlag(server.client, FLAG_BODIES.cf03);
  const rf04 = await createFlag(server.client, FLAG_BODIES.rf04);
  return { server, cf03, rf04 };
}

/** Opens GET /api/events for the signed-in Administrator. */
async function openAdminStream(server) {
  const url = `${server.url}/api/events?expectedUserId=${encodeURIComponent(server.session.account.id)}`;
  const stream = await openEventStream(url, { headers: { Cookie: server.session.cookie } });
  openStreams.push(stream);
  expect(stream.response.status).toBe(200);
  return stream;
}

/** The draft configuration entry of a created flag, its flagId read from the store by code (MDATA-READ-019). */
function offeredEntry(server, body) {
  const stored = server.repo.list('flags', {}).find((flag) => flag.code === body.code);
  expect(stored, `flag ${body.code} is stored`).toBeTruthy();
  return {
    flagId: stored.id,
    code: body.code,
    kind: body.kind,
    name: body.name,
    description: body.description,
    severity: body.severity,
    relatedRubricCode: null,
    revision: 1,
  };
}

describe('configuration changes reach the draft configuration at once', () => {
  // @spec MDATA-REV-007, MDATA-FN-003, MDATA-PROG-018
  it('lists a flag created for HAVEN in the next draft configuration with a new configRevision', async () => {
    const { server } = await startWithHaven();

    const before = await draftConfig(server);
    expect(before.offeredFlags).toEqual([offeredEntry(server, FLAG_BODIES.cf03), offeredEntry(server, FLAG_BODIES.rf04)]);
    const rubricsBasis = [
      { code: 'L1', weight: 60 },
      { code: 'L2', weight: 40 },
    ];
    expect(before.configRevision).toBe(
      expectedRevision({
        programCode: HAVEN,
        rubrics: rubricsBasis,
        classificationBands: DEFAULT_BANDS,
        offeredFlags: [
          { code: 'CF-03', kind: 'critical_failure', severity: 'critical' },
          { code: 'RF-04', kind: 'red_flag', severity: 'high' },
        ],
      }),
    );

    const created = await server.client.create('flags', FLAG_BODIES.rf07);
    expectActionEnvelope(created, { status: 201, primary: { version: 1 } });
    expect(created.body.data).toMatchObject({ code: 'RF-07', status: 'active', programCodes: [HAVEN], revision: 1 });
    expect(created.body.data).not.toHaveProperty('configRevision');

    const after = await draftConfig(server);
    expect(after.offeredFlags).toEqual([offeredEntry(server, FLAG_BODIES.cf03), offeredEntry(server, FLAG_BODIES.rf04), offeredEntry(server, FLAG_BODIES.rf07)]);
    expect(after.configRevision).not.toBe(before.configRevision);
    expect(after.configRevision).toBe(
      expectedRevision({
        programCode: HAVEN,
        rubrics: rubricsBasis,
        classificationBands: DEFAULT_BANDS,
        offeredFlags: [
          { code: 'CF-03', kind: 'critical_failure', severity: 'critical' },
          { code: 'RF-04', kind: 'red_flag', severity: 'high' },
          { code: 'RF-07', kind: 'red_flag', severity: 'medium' },
        ],
      }),
    );
    // The rest of the draft configuration is unchanged.
    expect(after.rubrics).toEqual(before.rubrics);
    expect(after.classificationBands).toEqual(before.classificationBands);
    expect(after.encounterTypes).toEqual(before.encounterTypes);
    expect(after.programRevision).toBe(before.programRevision);

    // Neither the program nor the flags store the derived set or the revision.
    const storedProgram = server.repo.get('programs', HAVEN);
    expect(storedProgram).not.toHaveProperty('offeredFlags');
    expect(storedProgram).not.toHaveProperty('configRevision');
    for (const f of server.repo.list('flags', {})) expect(f).not.toHaveProperty('configRevision');
  });

  // @spec MDATA-REV-007, MDATA-PROG-018
  it('leaves the HAVEN draft configuration and configRevision unchanged when a flag is created for OTHER only', async () => {
    const { server } = await startWithHaven();
    const havenBefore = await draftConfig(server, HAVEN);
    const otherBefore = await draftConfig(server, OTHER);
    expect(otherBefore.offeredFlags).toEqual([]);

    const created = await server.client.create('flags', FLAG_BODIES.rf08Other);
    expectActionEnvelope(created, { status: 201, primary: { version: 1 } });

    const havenAfter = await draftConfig(server, HAVEN);
    expect(havenAfter).toEqual(havenBefore);

    const otherAfter = await draftConfig(server, OTHER);
    expect(otherAfter.offeredFlags).toEqual([offeredEntry(server, FLAG_BODIES.rf08Other)]);
    expect(otherAfter.configRevision).not.toBe(otherBefore.configRevision);
  });

  // @spec MDATA-REV-007
  it('keeps the draft configuration unchanged when a rubric is created that no program assigns', async () => {
    const { server } = await startWithHaven();
    const before = await draftConfig(server);

    // A new library rubric assigned nowhere changes no program's configuration.
    const l4 = await createRubric(server.client, { name: 'Benefits explanation' });
    expect(l4.code).toBe('L4');
    expect(await draftConfig(server)).toEqual(before);
  });
});

describe('master-data live updates use only DATA change refs', () => {
  // @spec MDATA-CFG-015
  it('carries only a programs ref for an activation and a flags ref for a flag create on GET /api/changes', async () => {
    const { server } = await startWithHaven();
    const epoch = server.repo.storeEpoch();
    const sinceRev = server.repo.storeRev();

    const program = server.repo.get('programs', HAVEN);
    const activated = await activateProgram(server.client, HAVEN, program.version);
    expect(activated).toMatchObject({ id: HAVEN, status: 'active', version: 2 });
    const created = await server.client.create('flags', FLAG_BODIES.rf07);
    expectActionEnvelope(created, { status: 201, primary: { version: 1 } });
    const flagId = created.body.data.id;
    const flagRev = created.body.meta.storeRev;

    const res = await server.client.get('/api/changes', { query: { epoch, sinceRev } });
    expect(res.status).toBe(200);
    expect(Object.keys(res.body)).toEqual(['data']);
    expect(res.body.data.storeEpoch).toBe(epoch);
    expect(res.body.data.storeRev).toBe(flagRev);
    expect(res.body.data.changes).toEqual([
      { collection: 'programs', id: HAVEN, version: 2, op: 'updated' },
      { collection: 'flags', id: flagId, version: 1, op: 'created' },
    ]);
    for (const ref of res.body.data.changes) expect(Object.keys(ref).sort()).toEqual(['collection', 'id', 'op', 'version']);
  });

  // @spec MDATA-CFG-015
  it('emits only DATA event names on GET /api/events while master data changes, with change refs holding no content', async () => {
    const { server } = await startWithHaven();
    const stream = await openAdminStream(server);

    const program = server.repo.get('programs', HAVEN);
    await activateProgram(server.client, HAVEN, program.version);
    const created = await server.client.create('flags', FLAG_BODIES.rf07);
    expectActionEnvelope(created, { status: 201, primary: { version: 1 } });
    const flagRev = created.body.meta.storeRev;

    const flagEvent = await stream.waitFor((e) => e.event === 'change' && e.data?.storeRev === flagRev, EVENT_WAIT_MS);
    expect(flagEvent.data.changes).toEqual([{ collection: 'flags', id: created.body.data.id, version: 1, op: 'created' }]);

    const names = new Set(stream.events.map((e) => e.event));
    for (const name of names) expect(DATA_EVENT_NAMES).toContain(name);

    const changeEvents = stream.events.filter((e) => e.event === 'change');
    const activationEvent = changeEvents.find((e) => e.data.changes.some((c) => c.collection === 'programs'));
    expect(activationEvent.data.changes).toEqual([{ collection: 'programs', id: HAVEN, version: 2, op: 'updated' }]);
    for (const event of changeEvents) {
      expect(Object.keys(event.data).sort()).toEqual(['changes', 'storeEpoch', 'storeRev']);
      expect(event.id).toBe(`${event.data.storeEpoch}:${event.data.storeRev}`);
      for (const ref of event.data.changes) {
        expect(Object.keys(ref).sort()).toEqual(['collection', 'id', 'op', 'version']);
        expect(JSON.stringify(ref)).not.toContain('Missed callback');
      }
    }
  });
});
