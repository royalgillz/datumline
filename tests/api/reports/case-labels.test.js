// @vitest-environment node
//
// API tests for the case display label on the reporting surfaces (build slice
// 8, sub-slice 8, area A8; decisions G180 and G196): a recurrence case named
// by the reporting queries carries `label` next to `id` on the leadership
// summary strip's Needs attention items, on the drill-down case rows
// (`caseRow`) and on the Care Navigator profile's Flags and recurrence cases.
// `id` stays for the record link and the tie-break order.
//
// Staged under tests/_pending/slice8/api/reports/; the sub-slice 8 pre-flight
// moves it to tests/api/reports/, so the relative imports below are written
// for that final place.
//
// Expected behavior comes from decisions G180 and G196 in
// docs/research/slice8/decisions-8.md: the label is "{Care Navigator current
// name} · {flag code}", with " · {program code}" added when the reader holds
// more than one program; reporting's API Summary shapes gain `label` on the
// Needs attention recurrence item, `caseRow` and the profile cases, under two
// new RPT specs written in the pre-flight (their IDs join the @spec lines
// marked "pre-flight" below). The [x] specs cited are the surfaces' current
// specs, whose shapes and order this test re-checks unchanged.
//
// Server: tests/helpers/server/rpt-test-server.js startRptServer over
// fullSeed() at the seed anchor (Thursday 2026-10-08, 12:00 in New York). The
// seeded store holds one program (HAVEN), routed cases, and more than five
// Needs attention candidates; at the anchor the Program Director's top five
// include a routed recurrence case (priority 4). Every seeded account holds
// one program or, for the Administrator, none, so no label here carries a
// program code. A Care Navigator rename is a store edit through
// `server.commit` (the current master-data name changes, no case changes).
//
// Not covered here: the screens (tests/unit/insights/case-labels.test.jsx),
// the My Work and search labels (tests/api/work-items/case-item-label.test.js).
//
// Vitest project 'api'. Test data only: the seeded store and its accounts are synthetic.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { drillBodyFor, startRptServer } from '../../helpers/server/rpt-test-server.js';
import { SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const TEST_MS = 120_000;
const RENAMED = 'Renamed Test Navigator';

let server;

beforeAll(async () => {
  server = await startRptServer();
}, SEED_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await closeAllTestServers();
});

const cases = () => server.records('recurrenceCases');
const caseById = (id) => cases().find((c) => c.id === id);
const nameOf = (careNavigatorId) => server.records('careNavigators').find((cn) => cn.id === careNavigatorId).name;
/** The G180 label of a stored case for a one-program reader. */
const labelOf = (record) => `${nameOf(record.careNavigatorId)} · ${record.flagCode}`;

async function bundleAs(roleKey, body) {
  const res = await server.queryAs(roleKey, 'insights', body);
  if (res.status !== 200) throw new Error(`insights ${body.page} as ${roleKey} answered ${res.status}: ${res.text}`);
  return res.body.data;
}

async function profileAs(roleKey, body) {
  const res = await server.queryAs(roleKey, 'careNavigatorProfile', body);
  if (res.status !== 200) throw new Error(`careNavigatorProfile as ${roleKey} answered ${res.status}: ${res.text}`);
  return res.body.data;
}

/** Every population row of queue.recurrence_routed as a role. */
async function routedCaseRows(roleKey) {
  const body = await server.figuresAs(roleKey, { metrics: [{ key: 'queue.recurrence_routed', params: {} }] });
  return (await server.drillAllAs(roleKey, drillBodyFor(body, body.data.values[0], 'population'))).rows;
}

describe('Needs attention: a recurrence case item carries its label', () => {
  // @spec RPT-BRIEF-008
  // @spec RPT-DRILL-037
  it('labels each recurrence case item "{current name} · {flag code}" on the Overview and keeps id and href', async () => {
    for (const roleKey of ['program_director', 'administrator']) {
      const data = await bundleAs(roleKey, { page: 'overview', preset: 'last_30_days' });
      const items = data.summaryStrip.needsAttention.items;
      const caseItems = items.filter((i) => i.entityType === 'recurrenceCase');
      expect(caseItems.length, `${roleKey} overview: a routed case is in the top five at the anchor`).toBeGreaterThan(0);
      for (const item of caseItems) {
        const record = caseById(item.id);
        expect(record, item.id).toBeTruthy();
        expect(item.label, item.id).toBe(labelOf(record));
        expect(item.href).toBe(`#/recurrence/${item.id}`);
      }
    }
  }, TEST_MS);

  // The weekly brief names no Care Navigator (RPT-BRIEF-013, reporting Decisions row "Case naming on the weekly brief"):
  // its case items keep id and href and carry no label.
  // @spec RPT-BRIEF-008, RPT-BRIEF-013
  it('leaves the label out of the weekly brief case items, which keep id and href', async () => {
    for (const roleKey of ['program_director', 'administrator']) {
      const data = await bundleAs(roleKey, { page: 'brief' });
      const caseItems = data.summaryStrip.needsAttention.items.filter((i) => i.entityType === 'recurrenceCase');
      expect(caseItems.length, `${roleKey} brief: a routed case is in the top five at the anchor`).toBeGreaterThan(0);
      for (const item of caseItems) {
        expect(caseById(item.id), item.id).toBeTruthy();
        expect(item, item.id).not.toHaveProperty('label');
        expect(item.href).toBe(`#/recurrence/${item.id}`);
        expect(JSON.stringify(item)).not.toContain(nameOf(caseById(item.id).careNavigatorId));
      }
    }
  }, TEST_MS);
});

describe('Drill-down: a case row carries its label', () => {
  // @spec RPT-DRILL-015, RPT-WORK-020
  // @spec RPT-DRILL-037
  it('labels every queue.recurrence_routed case row for each reporting reader, keeping rowType and id', async () => {
    for (const roleKey of ['qa_lead', 'ops_lead', 'program_director', 'administrator']) {
      const rows = await routedCaseRows(roleKey);
      expect(rows.length, `${roleKey}: the seeded store has routed cases`).toBeGreaterThan(0);
      for (const row of rows) {
        expect(row.rowType).toBe('case');
        const record = caseById(row.id);
        expect(record, row.id).toBeTruthy();
        expect(row.label, `${roleKey} ${row.id}`).toBe(labelOf(record));
      }
    }
  }, TEST_MS);
});

describe('Care Navigator profile: each case carries its label', () => {
  // @spec RPT-PROFILE-008
  // @spec RPT-PROFILE-020
  it('labels every Flags and recurrence case of the profile, keeping id, flagCode, requiredActionKey and status', async () => {
    const careNavigatorId = cases().find((c) => !c.deleted).careNavigatorId;
    const profile = await profileAs('qa_lead', { careNavigatorId, fromDate: '2026-07-01', toDate: '2026-10-08' });
    const listed = profile.flagsAndRecurrence.cases;
    expect(listed.length).toBeGreaterThan(0);
    for (const item of listed) {
      const record = caseById(item.id);
      expect(item).toMatchObject({ flagCode: record.flagCode, requiredActionKey: record.requiredActionKey, status: record.status });
      expect(item.label, item.id).toBe(labelOf(record));
    }
  }, TEST_MS);
});

describe("the label follows the Care Navigator's current name", () => {
  // @spec RPT-PROFILE-008, RPT-DRILL-015
  // @spec RPT-DRILL-037, RPT-PROFILE-020
  it('renames a Care Navigator and reads the new name on the case row and the profile cases', async () => {
    const rows = await routedCaseRows('program_director');
    const record = caseById(rows[0].id);
    await server.commit(async (tx) => {
      const current = await tx.get('careNavigators', record.careNavigatorId);
      await tx.update('careNavigators', record.careNavigatorId, { ...structuredClone(current), name: RENAMED });
    });
    const expected = `${RENAMED} · ${record.flagCode}`;

    const row = (await routedCaseRows('program_director')).find((r) => r.id === record.id);
    expect(row.label).toBe(expected);
    const profile = await profileAs('program_director', { careNavigatorId: record.careNavigatorId, fromDate: '2026-07-01', toDate: '2026-10-08' });
    expect(profile.flagsAndRecurrence.cases.find((c) => c.id === record.id).label).toBe(expected);
  }, TEST_MS);
});
