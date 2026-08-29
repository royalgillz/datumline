// @vitest-environment node
//
// API tests for the demo clock (data-platform design: Background Job Runner
// "Clock"): GET /api/admin/demo-clock and POST /api/admin/demo-clock/actions/advance,
// against the in-process server with the data component, a stub IAM, the
// fixture component and a stand-in SLA component whose sla.scan and
// sla.activations jobs record the server time they ran at.
//
// The caller is the stub IAM's `admin` user. Test data only: no record holds PHI.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { createFixtureComponent, createStubIam, createStubNotify } from '../../helpers/server/fixture-component.js';
import { resetBuilderIds } from '../../helpers/server/record-builders.js';
import { readStoreFile } from '../../helpers/server/temp-store.js';
import { closeAllTestServers, dataComponent, startTestServer } from '../../helpers/server/test-server.js';
import { START_ISO } from '../../helpers/server/timings.js';

const STATE_PATH = '/api/admin/demo-clock';
const ADVANCE_PATH = '/api/admin/demo-clock/actions/advance';
const MINUTE_MS = 60_000;

/** SLA's two jobs, recording the server time of each run. */
function createSlaStandIn() {
  const runs = [];
  const record = (name) => async (ctx) => {
    runs.push({ name, nowIso: ctx.now });
  };
  return {
    runs,
    component: {
      key: 'sla-stand-in',
      register(platform) {
        platform.job({ name: 'sla.scan', owner: 'SLA', everyMs: null, triggers: [], run: record('sla.scan') });
        platform.job({ name: 'sla.activations', owner: 'SLA', everyMs: null, triggers: [], run: record('sla.activations') });
      },
    },
  };
}

async function waitFor(check, timeoutMs = 2000) {
  const until = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > until) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function startDemoServer({ demo = true } = {}) {
  const sla = createSlaStandIn();
  const iam = createStubIam();
  const notify = createStubNotify();
  const fixture = createFixtureComponent();
  const server = await startTestServer({
    iam,
    notify,
    fixture,
    components: [dataComponent, iam.component, notify.component, fixture, sla.component],
    config: demo ? { demoClock: true, clockFrozenIso: START_ISO } : {},
  });
  return { server, sla };
}

beforeEach(() => {
  resetBuilderIds();
});

afterEach(async () => {
  await closeAllTestServers();
});

describe('the demo clock', () => {
  // @spec DATA-JOB-045
  it('answers its current and starting instants while in use', async () => {
    const { server } = await startDemoServer();
    const res = await server.api.get(STATE_PATH);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toEqual({ nowIso: START_ISO, startedAtIso: START_ISO });
  });

  // @spec DATA-JOB-043
  it('moves forward by the minutes asked, audits the move, runs the SLA jobs at the new time and answers the new time', async () => {
    const { server, sla } = await startDemoServer();
    const res = await server.api.post(ADVANCE_PATH, { minutes: 40 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const after = new Date(Date.parse(START_ISO) + 40 * MINUTE_MS).toISOString();
    expect(res.body.data).toEqual({ nowIso: after });
    expect(server.clock.nowIso()).toBe(after);

    await waitFor(() => sla.runs.length >= 2);
    expect(sla.runs.map((r) => r.name).sort()).toEqual(['sla.activations', 'sla.scan']);

    const stored = await readStoreFile(server.dataPath);
    const events = (stored.auditEvents ?? []).filter((e) => e.action === 'demo_clock.advanced');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ entityType: 'demo_clock', programCode: null, details: { fromIso: START_ISO, toIso: after, minutes: 40 } });

    expect((await server.api.get(STATE_PATH)).body.data).toEqual({ nowIso: after, startedAtIso: START_ISO });
  });

  // @spec DATA-JOB-046
  it.each([[0], [481], [1.5], ['10'], [null]])('refuses minutes %j and leaves the clock where it was', async (minutes) => {
    const { server } = await startDemoServer();
    const res = await server.api.post(ADVANCE_PATH, { minutes });
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED' });
    expect(res.body.error.fields).toHaveProperty('minutes');
    expect(server.clock.nowIso()).toBe(START_ISO);
  });

  // @spec DATA-JOB-046
  it('refuses a field other than minutes', async () => {
    const { server } = await startDemoServer();
    const res = await server.api.post(ADVANCE_PATH, { minutes: 5, back: true });
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED' });
    expect(res.body.error.fields).toHaveProperty('back');
    expect(server.clock.nowIso()).toBe(START_ISO);
  });

  // @spec DATA-JOB-044
  it('answers 404 on both routes and writes nothing when the demo clock is not in use', async () => {
    const { server, sla } = await startDemoServer({ demo: false });
    expectErrorEnvelope(await server.api.get(STATE_PATH), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await server.api.post(ADVANCE_PATH, { minutes: 5 }), { status: 404, code: 'NOT_FOUND' });
    const stored = await readStoreFile(server.dataPath);
    expect((stored.auditEvents ?? []).filter((e) => e.action === 'demo_clock.advanced')).toEqual([]);
    expect(sla.runs).toEqual([]);
  });
});
