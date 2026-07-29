// Determinism of the shared domain module (data-platform design, Shared
// Domain Module, purity rule 5: "the same inputs give the same outputs in
// browser and server").
//
// The browser and the server differ in the host's time zone, so the golden
// values below are computed in fresh Node processes started with TZ=UTC and
// TZ=Asia/Karachi (UTC+5, no DST), and once more in the test process; every
// run must return exactly the same values. The goldens cover the functions
// whose results are stored: computeWeightedScore (EVAL), classifyScore
// (MDATA), addBusinessHours across both 2026 US DST changes (SLA) and
// usFederalHolidays(2026) (SLA).
//
// computeGoldens, GOLDEN and their contract assumptions live in
// tests/helpers/domain-goldens.js, shared with the browser half in
// tests/e2e/domain-browser.spec.js.
//
// Test data only: no record holds PHI.

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { beforeAll, describe, expect, it } from 'vitest';

import { computeGoldens, GOLDEN, MODULE_FILES } from '../helpers/domain-goldens.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DOMAIN_DIR = path.join(ROOT, 'src', 'domain');

/** Runs computeGoldens in a fresh Node process with the given TZ. */
function goldensInNode(tz) {
  const urls = Object.fromEntries(
    Object.entries(MODULE_FILES).map(([name, file]) => [name, pathToFileURL(path.join(DOMAIN_DIR, file)).href]),
  );
  const script = `
    const urls = JSON.parse(process.argv[1]);
    const m = {};
    for (const [name, url] of Object.entries(urls)) m[name] = await import(url);
    const computeGoldens = ${computeGoldens.toString()};
    process.stdout.write(JSON.stringify(await computeGoldens(m)));
  `;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script, JSON.stringify(urls)], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, TZ: tz, NODE_OPTIONS: '' },
    timeout: 60000,
  });
  if (run.status !== 0) throw new Error(`Node exited ${run.status} under TZ=${tz}: ${run.stderr}`);
  return JSON.parse(run.stdout);
}

async function goldensInProcess() {
  const m = {};
  for (const [name, file] of Object.entries(MODULE_FILES)) {
    m[name] = await import(pathToFileURL(path.join(DOMAIN_DIR, file)).href);
  }
  return JSON.parse(JSON.stringify(await computeGoldens(m)));
}

function withoutHost(result) {
  const { hostOffsetMinutes: _offset, hostTimeZone: _zone, ...rest } = result;
  return rest;
}

const HOSTS = [
  { tz: 'UTC', offsetMinutes: 0 },
  { tz: 'Asia/Karachi', offsetMinutes: -300 },
];

const RESULTS = {};

beforeAll(() => {
  for (const { tz } of HOSTS) RESULTS[tz] = goldensInNode(tz);
}, 60000);

describe.each(HOSTS)('golden values in Node under TZ=$tz (DATA-DOMAIN-008)', ({ tz, offsetMinutes }) => {
  // @spec DATA-DOMAIN-008
  it('runs in a host whose time zone really is the one requested', () => {
    expect(RESULTS[tz].hostTimeZone).toBe(tz);
    expect(RESULTS[tz].hostOffsetMinutes).toBe(offsetMinutes);
  });

  // @spec DATA-DOMAIN-008
  it('computeWeightedScore returns 60, 78, 100, 73.2 and a null all-N/A score', () => {
    expect(RESULTS[tz].scores).toEqual(GOLDEN.scores);
  });

  // @spec DATA-DOMAIN-008
  it('classifyScore returns the same band keys on both sides of every default cutoff', () => {
    expect(RESULTS[tz].classes).toEqual(GOLDEN.classes);
  });

  // @spec DATA-DOMAIN-008
  it('addBusinessHours returns the same deadlines across the 2026-03-08 and 2026-11-01 DST changes and in Karachi', () => {
    expect(RESULTS[tz].deadlines).toEqual(GOLDEN.deadlines);
  });

  // @spec DATA-DOMAIN-008
  it('usFederalHolidays(2026) returns the eleven observed dates, Independence Day observed on Friday 2026-07-03', () => {
    expect(RESULTS[tz].holidays2026).toEqual(GOLDEN.holidays2026);
  });
});

describe('the same values in every host (DATA-DOMAIN-008)', () => {
  // @spec DATA-DOMAIN-008
  it('returns identical results under TZ=UTC, TZ=Asia/Karachi and in the test process', async () => {
    const inProcess = withoutHost(await goldensInProcess());
    expect(withoutHost(RESULTS.UTC)).toEqual(withoutHost(RESULTS['Asia/Karachi']));
    expect(inProcess).toEqual(withoutHost(RESULTS.UTC));
    expect(inProcess).toEqual(GOLDEN);
  });
});
