// @vitest-environment node
//
// API tests for the case display label on the server read models that name a
// recurrence case (build slice 8, sub-slice 8, area A8; decision G180): the
// My Work `WorkItem.title` of a recurrence_case item and the `label` of a
// recurrence_case result of POST /api/search/queries/records.
//
// Staged under tests/_pending/slice8/api/work-items/; the sub-slice 8
// pre-flight moves it to tests/api/work-items/, so the relative imports below
// are written for that final place.
//
// Expected behavior comes from decision G180 in
// docs/research/slice8/decisions-8.md: a case is named on screen by its
// display label "{Care Navigator current name} · {flag code}", with
// " · {program code}" added when the reader holds more than one program (the
// identity key is unique per program); a read model that names a case uses
// the same rule as UI-DS `caseLabel` (My Work title, search label); the stored
// `RC-<ULID>` appears only on the case page metadata line. The pre-flight
// rewords UI-WORK-API-011 and the work-queues row "WorkItem field defaults"
// (markers kept) and the search label; the citations below are those IDs.
//
// Server: work-test-server.js startWorkServer (the production assembly plus
// `work`, which serves both `myWork` and `records`), because the case-state
// server of recur-case-states.js (startCaseServer) does not assemble `work`.
// The case is built through real actions as in
// tests/server/work/my-work-sources.test.js: RF-03 on Avery Haven, validated
// by the QA Lead (two occurrences: Targeted Coaching; three: Formal
// Retraining, a routing tier), then Log action and Route as the QA Lead.
// `multi` is an Operational Lead in HAVEN and OTHER, the one reader here who
// holds more than one program; every other account holds HAVEN only, except
// the Administrator, who holds no program list (only the label prefix is
// asserted for that reader).
//
// Not covered here: the item sources and verbs
// (tests/server/work/my-work-sources.test.js), the client rows
// (tests/unit/work/my-work-recurrence-rows.test.jsx), the reporting labels
// (tests/api/reports/case-labels.test.js).
//
// Vitest project 'api'. Test data only: every name, email and MRN is fictional.

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { CASE_NOTES, caseActionOk } from '../../helpers/server/notif-work-items.js';
import { encounterLocal, mrn, submitWithFlags, validate } from '../../helpers/server/recur-scenarios.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';
import { itemsWith, MINUTE_MS, prepareWorkStore, startWorkServer } from '../../helpers/server/work-test-server.js';

const SETUP_MS = 180_000;
const TEST_MS = 120_000;
const FLAG = 'RF-03';
const RENAMED = 'Avery Renamed-Haven';

let prepared;
let h = null;

beforeAll(async () => {
  prepared = await prepareWorkStore();
}, SETUP_MS);

afterEach(async () => {
  if (h) await h.close();
  h = null;
});

afterAll(async () => {
  await closeAllTestServers();
});

async function start() {
  h = await startWorkServer({ document: prepared.document, fixture: prepared.fixture });
  return h;
}

/** `count` validated RF-03 evaluations on Avery Haven; resolves to the committed case. */
async function caseWith(count) {
  for (let n = 0; n < count; n += 1) {
    h.advance(MINUTE_MS);
    const submitted = await submitWithFlags(await h.as('qas'), h.fixture, { mrn: mrn(n), encounterLocal: encounterLocal(n), flags: [FLAG] });
    h.advance(MINUTE_MS);
    await validate(h, submitted.id);
  }
  const avery = h.fixture.careNavigators.avery.id;
  const record = h.records('recurrenceCases').find((c) => c.programCode === 'HAVEN' && c.careNavigatorId === avery && c.flagCode === FLAG);
  if (!record) throw new Error(`No ${FLAG} case on Avery Haven after ${count} validated evaluations.`);
  return record;
}

/** The Care Navigator's current master-data name. */
function currentName(careNavigatorId) {
  return h.records('careNavigators').find((cn) => cn.id === careNavigatorId).name;
}

/** Renames a Care Navigator in a system transaction (a store edit: the current name changes, no case changes). */
async function rename(careNavigatorId, name) {
  await h.repo.transact(
    async (tx) => {
      const current = await tx.get('careNavigators', careNavigatorId);
      await tx.update('careNavigators', careNavigatorId, { ...structuredClone(current), name });
    },
    { source: 'system', actor: { system: true, jobName: null }, requestId: null },
  );
}

/** The one My Work item of an account about the case with the verb. */
async function caseItem(key, caseId, verb) {
  const found = itemsWith(await h.itemsFor(key), { entityId: caseId, verb });
  expect(found, `${key} ${verb} ${caseId}`).toHaveLength(1);
  return found[0];
}

/** The recurrence_case search results of an account for `q`. */
async function caseResults(key, q) {
  const res = await (await h.as(key)).query('search', 'records', { q, types: ['recurrence_case'] });
  expect(res.status, res.text).toBe(200);
  return res.body.data.groups.find((g) => g.type === 'recurrence_case')?.items ?? [];
}

describe('My Work: a recurrence case item is titled by the case label', () => {
  // @spec UI-WORK-API-011, RECUR-UI-021
  it('titles a QA Lead Act on case item "{current name} · {flag code}" and never by the stored case ID', async () => {
    await start();
    const record = await caseWith(2);
    const item = await caseItem('qaLead', record.id, 'act_on_case');
    expect(item.title).toBe(`${currentName(record.careNavigatorId)} · ${FLAG}`);
    expect(item.title).not.toContain(record.id);
    expect(item.entity).toEqual({ type: 'recurrence_case', id: record.id, focus: null });
  }, TEST_MS);

  // @spec UI-WORK-API-011
  it("follows the Care Navigator's current name, not a name recorded when the case opened", async () => {
    await start();
    const record = await caseWith(2);
    await rename(record.careNavigatorId, RENAMED);
    expect((await caseItem('qaLead', record.id, 'act_on_case')).title).toBe(`${RENAMED} · ${FLAG}`);
  }, TEST_MS);

  // @spec UI-WORK-API-011, RECUR-UI-021
  it('adds the program code for a reader holding more than one program, on every role routed case item', async () => {
    await start();
    const record = await caseWith(3);
    await caseActionOk(h, 'qaLead', record.id, 'logAction', { note: CASE_NOTES.action });
    await caseActionOk(h, 'qaLead', record.id, 'route', {});
    const name = currentName(record.careNavigatorId);

    expect((await caseItem('opsLead', record.id, 'log_completion_evidence')).title).toBe(`${name} · ${FLAG}`);
    expect((await caseItem('director', record.id, 'review_routed_case')).title).toBe(`${name} · ${FLAG}`);
    expect((await caseItem('multi', record.id, 'log_completion_evidence')).title).toBe(`${name} · ${FLAG} · HAVEN`);
  }, TEST_MS);
});

describe('Search: a recurrence case result is labelled by the case label', () => {
  // @spec UI-NAV-SEARCH-005
  it('labels the case result by the same rule as My Work, for one-program, several-program and Administrator readers', async () => {
    await start();
    const record = await caseWith(3);
    await caseActionOk(h, 'qaLead', record.id, 'logAction', { note: CASE_NOTES.action });
    await caseActionOk(h, 'qaLead', record.id, 'route', {});
    const name = currentName(record.careNavigatorId);
    const resultFor = async (key) => {
      const found = (await caseResults(key, FLAG)).filter((r) => r.entity.id === record.id);
      expect(found, `${key} finds ${record.id}`).toHaveLength(1);
      return found[0];
    };

    const lead = await resultFor('qaLead');
    expect(lead.entity).toEqual({ type: 'recurrence_case', id: record.id });
    expect(lead.label).toBe(`${name} · ${FLAG}`);
    expect((await resultFor('multi')).label).toBe(`${name} · ${FLAG} · HAVEN`);
    // The Administrator holds no program list; only the label's start is fixed by G180 for that reader.
    expect((await resultFor('admin')).label.startsWith(`${name} · ${FLAG}`)).toBe(true);

    await rename(record.careNavigatorId, RENAMED);
    expect((await resultFor('qaLead')).label).toBe(`${RENAMED} · ${FLAG}`);
  }, TEST_MS);
});
