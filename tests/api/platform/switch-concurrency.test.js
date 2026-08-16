// @vitest-environment node
// The switch gate's concurrency test (data-platform design, Switch gate and
// switch: "the concurrency test, with zero lost updates and zero duplicate
// IDs"; Versioning and Optimistic Concurrency; ID Allocation).
//
// The whole component assembly runs in-process on a copy of the default
// master-only seed (seeded-server.js) with the designed 10 s writer wait,
// and the seeded QAS signs in twice, so
// two sessions write at once over real HTTP:
//
//   - creates sent in parallel from both sessions each answer 201 with their
//     own evaluation ID, and no ID appears twice among the stored
//     evaluations or the audit events;
//   - saves sent in parallel with the same baseVersion commit exactly one;
//     every other answers 409 STALE_VERSION and changes nothing;
//   - writers that each read the current version and retry on
//     STALE_VERSION all land: every writer's rubric rating is in the final
//     record, whose version rose once per accepted save, with one
//     `evaluation.draft_saved` event per accepted save.
//
// Test data only: the seeded store is synthetic and every MRN here is fictional.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { startSeededAppServer } from '../../helpers/server/seeded-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';
import { DESIGN_TIMINGS, TEST_TIMINGS } from '../../helpers/server/timings.js';

const PROGRAM = 'HAVEN';
const ENCOUNTER_LOCAL = '2026-10-07T10:05';
const PARALLEL_CREATES = 24;
const RACERS = 8;
const RETRY_LIMIT = 60;

let server;
let sessions;
let config;
let mrnSequence = 0;

beforeAll(async () => {
  // The designed 10 s writer wait, as the app runs, not the shortened test wait.
  server = await startSeededAppServer({ timings: { ...TEST_TIMINGS, writerWaitLimitMs: DESIGN_TIMINGS.writerWaitLimitMs } });
  sessions = [await server.signInAs('qas'), await server.signInAs('qas')];
  const res = await sessions[0].client.query('programs', 'draftConfig', { programCode: PROGRAM });
  expect(res.status, res.text).toBe(200);
  config = res.body.data;
  expect(config.careNavigators.length, 'an active Care Navigator').toBeGreaterThan(0);
  expect(config.encounterTypes.length, 'an active encounter type').toBeGreaterThan(0);
  expect(config.rubrics.length, 'rubrics to rate').toBeGreaterThanOrEqual(3);
}, SEED_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await closeAllTestServers();
});

function draftBody(results = {}) {
  mrnSequence += 1;
  return {
    programCode: PROGRAM,
    content: {
      careNavigatorId: config.careNavigators[0].careNavigatorId,
      mrn: `TST-CONC-${String(mrnSequence).padStart(4, '0')}`,
      encounterTypeId: config.encounterTypes[0].encounterTypeId,
      encounterLocal: ENCOUNTER_LOCAL,
      results,
    },
  };
}

async function createDraft(session) {
  const res = await session.client.create('evaluations', draftBody());
  expect(res.status, res.text).toBe(201);
  return res.body.data;
}

async function stored(id) {
  return server.repo.get('evaluations', id);
}

async function draftSavedEventsFor(id) {
  const events = await server.repo.list('auditEvents', {});
  return events.filter((event) => event.entityId === id && event.action === 'evaluation.draft_saved');
}

function duplicates(values) {
  const seen = new Set();
  return values.filter((value) => (seen.has(value) ? true : (seen.add(value), false)));
}

describe('the switch gate: concurrency on the Groundline app', () => {
  // @spec DATA-BUILD-013
  it('gives every create sent in parallel from two sessions its own ID, with no duplicate ID among evaluations or audit events', async () => {
    const before = (await server.repo.list('evaluations', {})).length;
    const responses = await Promise.all(
      Array.from({ length: PARALLEL_CREATES }, (_, i) => sessions[i % 2].client.create('evaluations', draftBody())),
    );

    for (const res of responses) expect(res.status, res.text).toBe(201);
    const ids = responses.map((res) => res.body.data.id);
    expect(duplicates(ids)).toEqual([]);

    const evaluations = await server.repo.list('evaluations', {});
    expect(evaluations).toHaveLength(before + PARALLEL_CREATES);
    expect(duplicates(evaluations.map((record) => record.id))).toEqual([]);
    for (const id of ids) expect(evaluations.filter((record) => record.id === id), id).toHaveLength(1);

    const events = await server.repo.list('auditEvents', {});
    expect(duplicates(events.map((event) => event.id))).toEqual([]);
  });

  // @spec DATA-BUILD-013
  it('commits exactly one of the saves sent in parallel with the same baseVersion and answers every other STALE_VERSION, changing nothing', async () => {
    const draft = await createDraft(sessions[0]);
    const responses = await Promise.all(
      Array.from({ length: RACERS }, (_, i) =>
        sessions[i % 2].client.action('evaluations', draft.id, 'update', { baseVersion: draft.version, content: { overallComment: `Racer ${i} wrote this comment.` } }),
      ),
    );

    const won = responses.filter((res) => res.status === 200);
    const stale = responses.filter((res) => res.status === 409);
    expect(won).toHaveLength(1);
    expect(stale).toHaveLength(RACERS - 1);
    for (const res of stale) expect(res.body.error.code).toBe('STALE_VERSION');

    const record = await stored(draft.id);
    expect(record.version).toBe(draft.version + 1);
    expect(record.content.overallComment).toBe(won[0].body.data.content.overallComment);
    expect(await draftSavedEventsFor(draft.id)).toHaveLength(1);
  });

  // @spec DATA-BUILD-013
  it('loses no update when writers in two sessions each re-read and retry on STALE_VERSION', async () => {
    const draft = await createDraft(sessions[1]);
    const writers = config.rubrics.slice(0, 6).map((rubric, i) => ({ code: rubric.code, rating: (i % 5) + 1, session: sessions[i % 2] }));
    let staleAnswers = 0;

    async function write({ code, rating, session }) {
      for (let attempt = 0; attempt < RETRY_LIMIT; attempt += 1) {
        const read = await session.client.get(`/api/evaluations/${draft.id}`);
        expect(read.status, read.text).toBe(200);
        const res = await session.client.action('evaluations', draft.id, 'update', {
          baseVersion: read.body.data.version,
          content: { results: { [code]: { rating } } },
        });
        if (res.status === 200) return;
        expect(res.status, res.text).toBe(409);
        expect(res.body.error.code).toBe('STALE_VERSION');
        staleAnswers += 1;
      }
      throw new Error(`The writer of ${code} did not land within ${RETRY_LIMIT} attempts.`);
    }

    await Promise.all(writers.map(write));

    const record = await stored(draft.id);
    for (const { code, rating } of writers) expect(record.content.results[code]?.rating, code).toBe(rating);
    expect(record.version).toBe(draft.version + writers.length);
    expect(await draftSavedEventsFor(draft.id)).toHaveLength(writers.length);
    // The writers really overlapped: at least one save met a newer version.
    expect(staleAnswers).toBeGreaterThan(0);
  });
});
