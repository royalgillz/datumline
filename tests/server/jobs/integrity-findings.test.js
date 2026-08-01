// @vitest-environment node
//
// Job integrity findings (sub-slice 2d, data-platform design: Background Job
// Runner > Integrity findings, System Health; decision E2 of
// docs/research/slice2-decisions-2b-2c.md).
//
// The runner is exercised inside the in-process server (startTestServer) with
// scheduling off; the fixture job `fixture.tick` takes a custom run function
// through `server.fixture.job.setMode` and is run with `runner.run`.
// Test data only: no record holds PHI.

import { afterEach, describe, expect, it } from 'vitest';

import { closeAllTestServers, startTestServer } from '../../helpers/server/test-server.js';
import { START_ISO } from '../../helpers/server/timings.js';

const TICK = 'fixture.tick';
const MANUAL = Object.freeze({ kind: 'manual' });
const FINDING = Object.freeze({ owner: 'FIXTURE', code: 'fixture_rule', entityType: 'widget', entityId: 'WID-01JA4M2Q7X9K3T5V8B0C6D1E2F' });

async function healthStatus(server) {
  const status = await server.health.status();
  return typeof status === 'string' ? status : status?.status;
}

afterEach(async () => {
  await closeAllTestServers();
});

describe('ctx.recordIntegrityViolation', () => {
  // @spec DATA-JOB-040
  it('records the finding in system health with source set to the running job name, and health turns degraded', async () => {
    const server = await startTestServer({ config: { jobsEnabled: false } });
    expect(await healthStatus(server)).toBe('ok');
    server.fixture.job.setMode(async (ctx) => {
      // A job cannot misstate where the finding came from: a source it passes is ignored.
      ctx.recordIntegrityViolation({ ...FINDING, source: 'somewhere.else' });
    });
    await server.runner.run(TICK, MANUAL);

    const view = await server.health.adminView();
    expect(view.store.integrityViolations).toEqual([{ ...FINDING, source: TICK, atIso: START_ISO }]);
    expect(await healthStatus(server)).toBe('degraded');
    expect((await server.runner.status(TICK)).lastOutcome).toBe('ok');
  });

  // @spec DATA-JOB-040
  it('records every call: the job removes its own duplicates, not the runner', async () => {
    const server = await startTestServer({ config: { jobsEnabled: false } });
    server.fixture.job.setMode(async (ctx) => {
      expect(Object.isFrozen(ctx)).toBe(true);
      ctx.recordIntegrityViolation(FINDING);
      ctx.recordIntegrityViolation(FINDING);
    });
    await server.runner.run(TICK, MANUAL);

    const view = await server.health.adminView();
    expect(view.store.integrityViolations.filter((v) => v.code === FINDING.code && v.source === TICK)).toHaveLength(2);
  });
});
