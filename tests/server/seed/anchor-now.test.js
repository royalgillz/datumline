// @vitest-environment node
// Seed tests (sub-slice 2h, area A5): `--anchor now` (data-platform design,
// Starting Data: Archive and Seed > Seed generator, input table and
// Determinism: "`--anchor now` keeps the same content shifted in time, for
// live demos").
//
// generate({ anchorIso: 'now' }) anchors the seeded history at the real
// instant of the run: meta.origin.anchorIso lies within the real clock
// readings around the call, no recorded instant is later than it, and the
// simulated clock starts 13 weeks before it. The content is the same as the
// default-anchor store's, compared as the final evaluation status counts and
// the recurrence case histogram by required tier and status (a shifted
// calendar changes record IDs and times, never the story).
//
// The default-anchor store is fullSeed() (the cached default full store).
//
// Test data only: the seeded stores are synthetic.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  ANCHOR_ISO,
  SEED_DEFAULT,
  SEED_HOOK_TIMEOUT_MS,
  WINDOW_MS,
  fullSeed,
} from '../../helpers/server/seed-runner.js';
import {
  evaluationStatusCounts,
  governanceOutcomes,
  instantViolations,
  recurrenceTierStatusHistogram,
  timedSeed,
} from '../../helpers/server/seed-a5-determinism.js';

describe('seed generator with anchorIso "now"', () => {
  let standard;
  let now;
  let anchorMs;

  beforeAll(async () => {
    standard = await fullSeed();
    now = await timedSeed({ anchorIso: 'now' });
    anchorMs = Date.parse(now.document.meta.origin.anchorIso);
  }, 2 * SEED_HOOK_TIMEOUT_MS);

  afterAll(async () => {
    await now?.cleanup();
  }, SEED_HOOK_TIMEOUT_MS);

  // @spec DATA-SEED-030
  it('succeeds and records a seed origin whose anchorIso is a UTC instant', () => {
    expect(now.document.schemaVersion).toBe(standard.document.schemaVersion);
    expect(now.document.meta.origin).toMatchObject({ kind: 'seed', seed: SEED_DEFAULT });
    expect(now.document.meta.origin.planVersion).toBe(standard.document.meta.origin.planVersion);
    const { anchorIso } = now.document.meta.origin;
    expect(typeof anchorIso).toBe('string');
    expect(anchorIso.endsWith('Z')).toBe(true);
    expect(Number.isFinite(anchorMs)).toBe(true);
    expect(anchorMs).not.toBe(Date.parse(ANCHOR_ISO));
  });

  // @spec DATA-SEED-030
  it('sets meta.origin.anchorIso to the real instant of the call', () => {
    // An anchor stored to the whole second may drop up to 999 ms of the start reading.
    const lowerMs = Math.floor(now.realBeforeMs / 1000) * 1000;
    expect(anchorMs).toBeGreaterThanOrEqual(lowerMs);
    expect(anchorMs).toBeLessThanOrEqual(now.realAfterMs);
  });

  // @spec DATA-SEED-030
  it('keeps every recorded instant of data.json between the anchor minus 13 weeks and the anchor', () => {
    const anchorIso = new Date(anchorMs).toISOString();
    const startIso = new Date(anchorMs - WINDOW_MS).toISOString();
    const { recorded, violations } = instantViolations(now.document, { startIso, endIso: anchorIso });
    expect(violations).toEqual([]);
    expect(recorded).toBeGreaterThan(1000);
    expect(Date.parse(now.document.meta.lastCommitAtIso)).toBeLessThanOrEqual(anchorMs);
    const latestAudit = Math.max(...now.document.auditEvents.map((event) => Date.parse(event.atIso)));
    expect(latestAudit).toBeLessThanOrEqual(anchorMs);
  });

  // @spec DATA-SEED-030
  it('keeps every instant of credentials.json no later than the anchor', () => {
    const anchorIso = new Date(anchorMs).toISOString();
    const startIso = new Date(anchorMs - WINDOW_MS).toISOString();
    const { checked, violations } = instantViolations(JSON.parse(now.credentialsText), { startIso, endIso: anchorIso });
    expect(violations).toEqual([]);
    expect(checked).toBeGreaterThanOrEqual(6);
  });

  // @spec DATA-SEED-030
  it('ends with the same evaluation status counts as the default-anchor store', () => {
    const expected = evaluationStatusCounts(standard.document);
    expect(Object.values(expected).reduce((sum, n) => sum + n, 0)).toBeGreaterThan(100);
    expect(evaluationStatusCounts(now.document)).toEqual(expected);
  });

  // @spec DATA-SEED-030
  it('ends with the same recurrence cases by required tier and status as the default-anchor store', () => {
    const expected = recurrenceTierStatusHistogram(standard.document);
    expect(Object.keys(expected).length).toBeGreaterThan(1);
    expect(recurrenceTierStatusHistogram(now.document)).toEqual(expected);
  });

  // @spec DATA-SEED-030
  it('ends with the same governance outcomes as the default-anchor store', () => {
    const expected = governanceOutcomes(standard.document);
    expect(expected).toEqual({
      slaConfigurationRequests: {
        'calendar|activated|direct': 1,
        'calendar|activated|governed': 1,
        'sla_config|pending_approval|governed': 1,
        'sla_config|rejected|governed': 1,
      },
      breachCategoryChangeSets: { 'activated|direct': 1, 'activated|governed': 1 },
      slaConfigurationHistory: { 'breach_categories|breachCategoryChangeSets': 2, 'calendar|slaConfigurationRequests': 2 },
    });
    expect(governanceOutcomes(now.document)).toEqual(expected);
  });
});
