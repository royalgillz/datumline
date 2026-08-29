// @vitest-environment node
//
// Server clock tests (sub-slice 2a, data-platform design: Module Map
// `server/clock.js`, Background Job Runner "Clock", Test seams "Clock").
//
// createClock({ offsetMs, frozenIso }) is the server clock; it honors the
// offset and the frozen instant only under NODE_ENV=test or
// DL_ALLOW_CLOCK_OFFSET=1 (DATA-JOB-014). createManualClock(startIso) is the
// test clock with set(iso) and advance(ms). Every clock offers nowMs() and
// nowIso().
//
// Module contracts this file relies on (data-platform design, Module Map), each read in one place:
//   - the environment gate may live in loadConfig (which then reports a zero
//     or null clockOffsetMs and a null clockFrozenIso) or in createClock
//     (which then reads process.env). clockFromEnv below exercises both: it
//     sets process.env for the duration of the check and builds the clock
//     from loadConfig(env)'s clockOffsetMs and clockFrozenIso.
//   - nowIso() returns the Date#toISOString() form of nowMs().
// Test data only: no record holds PHI.

import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createServer } from '../../server/server.js';
import { createClock, createManualClock } from '../../server/clock.js';
import { loadConfig } from '../../server/config.js';
import { createLogger } from '../../server/logger.js';

import { createApiClient } from '../helpers/server/api-client.js';
import { createFixtureComponent, createStubIam, createStubNotify } from '../helpers/server/fixture-component.js';
import { buildDocument, resetBuilderIds, TEST_USER } from '../helpers/server/record-builders.js';
import { seededUlidRandom } from '../helpers/server/seeded-random.js';
import { makeTempStoreDir, writeSiblingFile, writeStoreFile } from '../helpers/server/temp-store.js';
import { closeAllTestServers, dataComponent, startTestServer, TEST_ORIGIN } from '../helpers/server/test-server.js';
import { START_ISO, START_MS, TEST_TIMINGS } from '../helpers/server/timings.js';

const ADMIN = TEST_USER.admin;
const FROZEN_ISO = '2026-03-01T09:30:00.000Z';
const ONE_DAY_MS = 86_400_000;
const REAL_TIME_TOLERANCE_MS = 2_000;
const CLOCK_ENV_KEYS = ['NODE_ENV', 'DL_ALLOW_CLOCK_OFFSET', 'DL_CLOCK_OFFSET_MS', 'DL_CLOCK_FROZEN_ISO'];
// A store path that is neither the V1.103 store nor the archive; no file is opened.
const UNUSED_DATA_PATH = join(tmpdir(), 'datumline-clock-test', 'data.json');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Runs fn with process.env holding exactly the clock-related keys of env
 * (keys absent from env are removed), then restores process.env.
 */
async function withEnv(env, fn) {
  const saved = Object.fromEntries(CLOCK_ENV_KEYS.map((key) => [key, process.env[key]]));
  for (const key of CLOCK_ENV_KEYS) {
    if (env[key] === undefined) delete process.env[key];
    else process.env[key] = env[key];
  }
  try {
    return await fn();
  } finally {
    for (const key of CLOCK_ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

/** The server clock as server/main.js builds it from the environment. */
function clockFromEnv(env) {
  const config = loadConfig({ DL_DATA_PATH: UNUSED_DATA_PATH, ...env });
  return createClock({ offsetMs: config.clockOffsetMs, frozenIso: config.clockFrozenIso });
}

function expectRealTime(clock) {
  const before = Date.now();
  const nowMs = clock.nowMs();
  const after = Date.now();
  expect(nowMs).toBeGreaterThanOrEqual(before - REAL_TIME_TOLERANCE_MS);
  expect(nowMs).toBeLessThanOrEqual(after + REAL_TIME_TOLERANCE_MS);
}

function expectOffset(clock, offsetMs) {
  const shift = clock.nowMs() - Date.now();
  expect(Math.abs(shift - offsetMs)).toBeLessThan(REAL_TIME_TOLERANCE_MS);
}

beforeEach(() => {
  resetBuilderIds();
});

afterEach(async () => {
  await closeAllTestServers();
});

describe('createClock without overrides', () => {
  // @spec DATA-SEAM-002
  it('reads real time and reports nowIso as the ISO form of nowMs', async () => {
    const clock = createClock({});
    expectRealTime(clock);
    const ms = clock.nowMs();
    const iso = clock.nowIso();
    expect(iso).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(Math.abs(Date.parse(iso) - ms)).toBeLessThan(REAL_TIME_TOLERANCE_MS);
    await sleep(25);
    expect(clock.nowMs()).toBeGreaterThanOrEqual(ms);
  });
});

describe('DL_CLOCK_OFFSET_MS and DL_CLOCK_FROZEN_ISO gate', () => {
  // @spec DATA-JOB-014
  it('honors DL_CLOCK_FROZEN_ISO under NODE_ENV=test: the clock stays at the frozen instant', async () => {
    const env = { NODE_ENV: 'test', DL_CLOCK_FROZEN_ISO: FROZEN_ISO };
    await withEnv(env, async () => {
      const clock = clockFromEnv(env);
      expect(clock.nowIso()).toBe(FROZEN_ISO);
      expect(clock.nowMs()).toBe(Date.parse(FROZEN_ISO));
      await sleep(30);
      expect(clock.nowIso()).toBe(FROZEN_ISO);
      expect(clock.nowMs()).toBe(Date.parse(FROZEN_ISO));
    });
  });

  // @spec DATA-JOB-014
  it('honors DL_CLOCK_OFFSET_MS under NODE_ENV=test: the clock runs shifted by the offset, forward or back', async () => {
    const forward = { NODE_ENV: 'test', DL_CLOCK_OFFSET_MS: String(ONE_DAY_MS) };
    await withEnv(forward, async () => {
      const clock = clockFromEnv(forward);
      expectOffset(clock, ONE_DAY_MS);
      const first = clock.nowMs();
      await sleep(30);
      expect(clock.nowMs()).toBeGreaterThan(first);
    });
    const back = { NODE_ENV: 'test', DL_CLOCK_OFFSET_MS: String(-3_600_000) };
    await withEnv(back, async () => {
      expectOffset(clockFromEnv(back), -3_600_000);
    });
  });

  // @spec DATA-JOB-014
  it.each(['production', 'development'])(
    'ignores both DL_CLOCK_FROZEN_ISO and DL_CLOCK_OFFSET_MS under NODE_ENV=%s without DL_ALLOW_CLOCK_OFFSET',
    async (nodeEnv) => {
      const frozen = { NODE_ENV: nodeEnv, DL_CLOCK_FROZEN_ISO: FROZEN_ISO };
      await withEnv(frozen, async () => {
        const clock = clockFromEnv(frozen);
        expect(clock.nowIso()).not.toBe(FROZEN_ISO);
        expectRealTime(clock);
      });
      const shifted = { NODE_ENV: nodeEnv, DL_CLOCK_OFFSET_MS: String(ONE_DAY_MS) };
      await withEnv(shifted, async () => {
        expectRealTime(clockFromEnv(shifted));
      });
    },
  );

  // @spec DATA-JOB-014
  it('honors both settings outside NODE_ENV=test when DL_ALLOW_CLOCK_OFFSET=1', async () => {
    const frozen = { NODE_ENV: 'production', DL_ALLOW_CLOCK_OFFSET: '1', DL_CLOCK_FROZEN_ISO: FROZEN_ISO };
    await withEnv(frozen, async () => {
      const clock = clockFromEnv(frozen);
      expect(clock.nowIso()).toBe(FROZEN_ISO);
      await sleep(20);
      expect(clock.nowIso()).toBe(FROZEN_ISO);
    });
    const shifted = { NODE_ENV: 'production', DL_ALLOW_CLOCK_OFFSET: '1', DL_CLOCK_OFFSET_MS: String(ONE_DAY_MS) };
    await withEnv(shifted, async () => {
      expectOffset(clockFromEnv(shifted), ONE_DAY_MS);
    });
  });
});

describe('createManualClock', () => {
  // @spec DATA-SEAM-002
  it('starts at the given instant and does not move with real time', async () => {
    const clock = createManualClock(START_ISO);
    expect(clock.nowIso()).toBe(START_ISO);
    expect(clock.nowMs()).toBe(START_MS);
    await sleep(30);
    expect(clock.nowIso()).toBe(START_ISO);
    expect(clock.nowMs()).toBe(START_MS);
  });

  // @spec DATA-SEAM-002
  it('advance(ms) moves the clock forward by exactly ms, and repeated advances add up', () => {
    const clock = createManualClock(START_ISO);
    clock.advance(1_500);
    expect(clock.nowMs()).toBe(START_MS + 1_500);
    expect(clock.nowIso()).toBe('2026-10-05T14:00:01.500Z');
    clock.advance(60_000);
    clock.advance(3_600_000);
    expect(clock.nowIso()).toBe('2026-10-05T15:01:01.500Z');
    expect(clock.nowMs()).toBe(START_MS + 3_661_500);
  });

  // @spec DATA-SEAM-002
  it('set(iso) moves the clock to that instant, and advance continues from there', () => {
    const clock = createManualClock(START_ISO);
    clock.set('2026-11-02T08:15:00.000Z');
    expect(clock.nowIso()).toBe('2026-11-02T08:15:00.000Z');
    expect(clock.nowMs()).toBe(Date.parse('2026-11-02T08:15:00.000Z'));
    clock.advance(45_000);
    expect(clock.nowIso()).toBe('2026-11-02T08:15:45.000Z');
  });

  // @spec DATA-SEAM-002
  it('keeps two manual clocks independent', () => {
    const a = createManualClock(START_ISO);
    const b = createManualClock(START_ISO);
    a.advance(10_000);
    expect(a.nowMs()).toBe(START_MS + 10_000);
    expect(b.nowMs()).toBe(START_MS);
  });
});

describe('the server reads time only through its clock', () => {
  // @spec DATA-SEAM-002
  it('stamps commits from options.clock when createServer receives a manual clock', async () => {
    const server = await startTestServer();
    const created = await server.api.create('widgets', { code: 'CLK1', name: 'Clock widget' });
    expect(created.status).toBe(201);
    expect(created.body.data.createdAtIso).toBe(START_ISO);
    expect(created.body.data.updatedAtIso).toBe(START_ISO);

    server.clock.advance(90_000);
    const updated = await server.api.action('widgets', created.body.data.id, 'update', { baseVersion: 1, name: 'Clock widget renamed' });
    expect(updated.status).toBe(200);
    expect(updated.body.data.createdAtIso).toBe(START_ISO);
    expect(updated.body.data.updatedAtIso).toBe('2026-10-05T14:01:30.000Z');

    server.clock.set('2027-01-04T10:00:00.000Z');
    const noted = await server.api.action('widgets', created.body.data.id, 'addNote', { baseVersion: 2, text: 'Checked later.' });
    expect(noted.status).toBe(200);
    expect(noted.body.data.updatedAtIso).toBe('2027-01-04T10:00:00.000Z');
    expect(noted.body.data.notes[0].atIso).toBe('2027-01-04T10:00:00.000Z');
  });

  // @spec DATA-SEAM-002, DATA-JOB-014
  it('builds its clock from DL_CLOCK_FROZEN_ISO when createServer receives no clock (NODE_ENV=test)', async () => {
    const savedNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'test';
    const temp = await makeTempStoreDir();
    let server = null;
    try {
      await writeStoreFile(temp.dataPath, buildDocument());
      await writeSiblingFile(temp.dataPath, 'fixture.json', { ok: true });
      const base = loadConfig({
        NODE_ENV: 'test',
        DL_DATA_PATH: temp.dataPath,
        DL_HOST: '127.0.0.1',
        DL_PORT: '0',
        DL_JOBS: 'off',
        DL_ALLOWED_ORIGINS: TEST_ORIGIN,
        DL_CLOCK_FROZEN_ISO: FROZEN_ISO,
      });
      expect(base.clockFrozenIso).toBe(FROZEN_ISO);
      const config = Object.freeze({
        ...base,
        dataPath: temp.dataPath,
        storeDir: temp.dir,
        host: '127.0.0.1',
        port: 0,
        jobsEnabled: false,
        nodeEnv: 'test',
        allowedOrigins: [TEST_ORIGIN],
      });
      const iam = createStubIam();
      const notify = createStubNotify();
      const fixture = createFixtureComponent();
      server = await createServer({
        config,
        components: [dataComponent, iam.component, notify.component, fixture],
        timings: TEST_TIMINGS,
        ulidRandom: seededUlidRandom(7),
        logger: createLogger({ sink: () => {} }),
      });
      expect(server.clock.nowIso()).toBe(FROZEN_ISO);

      const api = createApiClient(server.url, { userId: ADMIN.id, origin: TEST_ORIGIN });
      await sleep(20);
      const created = await api.create('widgets', { code: 'CLK2', name: 'Frozen widget' });
      expect(created.status).toBe(201);
      expect(created.body.data.createdAtIso).toBe(FROZEN_ISO);
      expect(created.body.data.updatedAtIso).toBe(FROZEN_ISO);
    } finally {
      if (server) await server.close();
      await temp.cleanup();
      if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = savedNodeEnv;
    }
  });
});

describe('the demo clock switch', () => {
  const FROZEN = '2026-10-08T16:00:00.000Z';
  const configWith = (env) => loadConfig({ DL_DATA_PATH: UNUSED_DATA_PATH, DL_ALLOW_CLOCK_OFFSET: '1', DL_CLOCK_FROZEN_ISO: FROZEN, ...env });

  // @spec DATA-JOB-042
  it('is on only with demo mode, a loopback host and an honored frozen instant', () => {
    expect(configWith({ DL_DEMO_MODE: '1' }).demoClock).toBe(true);
    expect(configWith({ DL_DEMO_MODE: '1', DL_HOST: 'localhost' }).demoClock).toBe(true);
    expect(configWith({}).demoClock).toBe(false);
    expect(configWith({ DL_DEMO_MODE: '1', DL_HOST: '0.0.0.0' }).demoClock).toBe(false);
    expect(configWith({ DL_DEMO_MODE: '1', DL_CLOCK_FROZEN_ISO: undefined }).demoClock).toBe(false);
    expect(loadConfig({ DL_DATA_PATH: UNUSED_DATA_PATH, DL_DEMO_MODE: '1', DL_CLOCK_FROZEN_ISO: FROZEN, NODE_ENV: 'development' }).demoClock).toBe(false);
  });
});
