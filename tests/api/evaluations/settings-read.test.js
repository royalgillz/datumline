// @vitest-environment node
//
// API test for the read audience and the default of `settings.evaluation`
// (sub-slice 3a, area A5): every signed-in user reads the section through
// GET /api/settings/settings, and while it has never been saved it reads as
// EVAL's default without being stored.
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (Save-time
// validation: Evaluation settings, with the section default registered
// through DATA's `platform.sectionDefaults('settings', 'evaluation', fn)`) and
// docs/intent/master-data/master-data-design.md (Reads and Visibility: the
// settings singleton is a standard read; each owner defaults its own section).
//
// Server: the whole production assembly on the master-only seed
// (startSeededAppServer on masterSeed()); the seed never saves
// `settings.evaluation`.
//
// Test data only: the seeded store is synthetic.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { expectReadEnvelope } from '../../helpers/server/assertions.js';
import { masterSeed, SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { SEEDED_ROLE_KEYS, startSeededAppServer } from '../../helpers/server/seeded-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

/** EVAL's default `minEncounterDate` (Evaluation settings). */
const DEFAULT_MIN_ENCOUNTER_DATE = '2020-01-01';

let server;

beforeAll(async () => {
  server = await startSeededAppServer({ run: await masterSeed() });
}, SEED_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await closeAllTestServers();
});

describe('GET /api/settings/settings: the evaluation section', () => {
  // @spec EVAL-SETTING-006
  it('gives every signed-in role settings.evaluation with the default minEncounterDate while the section was never saved, and stores nothing', async () => {
    expect(server.repo.get('settings', 'settings')?.evaluation).toBeUndefined();
    for (const role of SEEDED_ROLE_KEYS) {
      const { client } = await server.signInAs(role);
      const res = await client.get('/api/settings/settings');
      expectReadEnvelope(res, { list: false });
      expect(res.body.data.evaluation, role).toEqual({ minEncounterDate: DEFAULT_MIN_ENCOUNTER_DATE });
    }
    expect(server.repo.get('settings', 'settings')?.evaluation).toBeUndefined();
  });
});
