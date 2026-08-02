// The evaluation list scenario (sub-slice 3a, area A4): a small store of
// evaluations in two programs for the GET /api/evaluations tests under
// tests/api/evaluations/ (list-read.test.js and list-visibility.test.js).
//
// It runs over eval-pipeline-server.js (preparePipelineStore, itself over
// eval-test-server.js prepareEvalStore: the EVAL_MASTER rubrics, programs
// HAVEN and OTHER, flags and Care Navigators made through the real MDATA
// API, and the PIPELINE_ACCOUNTS users) and takes every evaluation to its
// state through the real actions (driveTo), one minute apart on the manual
// clock that starts at EVAL_START_ISO (Tuesday 2026-10-06, 10:00 in New
// York).
//
// The records, by key (HAVEN unless noted; author qas, reviewer qaLead, coach
// opsPersonnel unless noted; content from havenContent: score 96.0
// meets_standard, Care Navigator Avery Haven, Inbound call, encounter
// 2026-10-02T09:30, no flags, its own fictional MRN):
//   draftLive          draft with an encounter (open qas_submission attempt)
//   draftNoEncounter   draft without an encounter (no attempt)
//   draftTwin          draft without an encounter, created at the same clock
//                      instant as draftNoEncounter (equal updatedAtIso)
//   draftDeleted       draft soft-deleted by its QAS (deleteDraft)
//   draftQas2          draft authored by qas2
//   submittedTop       submitted; every rubric rated 5 (score 100.0),
//                      encounter 2026-10-01T10:00
//   submittedRedFlag   submitted; RF-02 selected (effectiveSeverity high,
//                      classification meets_standard); Blake Both; Outbound
//                      follow-up; encounter 2026-09-30T22:30 New York, which
//                      is 2026-10-01T02:30Z (date key 2026-09-30 in its frozen
//                      timezone, 2026-10-01 in UTC)
//   submittedCritical  submitted; every rubric rated 2 (score 40.0,
//                      critical); CF-01 selected; Jordan Lee (jordanA); Warm
//                      transfer; encounter 2026-09-15T11:00
//   returned           returned to qas; the rework working copy then names
//                      Jordan Lee (jordanB) while the latest version keeps
//                      Avery Haven
//   returnedToQas2     returned with nextStageOwnerUserId qas2 (authoring
//                      QAS qas, assigned QAS qas2)
//   assignedOps        assigned_ops to opsPersonnel
//   coachingDelivered  coaching_delivered by opsPersonnel
//   closedAccepted     closed, coaching_accepted on opsPersonnel's response
//   closedNotEscalated closed, not_escalated (never assigned to Operations)
//   movedToOps2        coaching_delivered by opsPersonnel, then returnCoaching
//                      with nextStageOwnerUserId ops2 (back in assigned_ops
//                      with assignedOpsUserId ops2; opsAssigneeUserIds holds
//                      both)
//   otherSubmitted     OTHER program, authored by outsider, submitted
//
// startEvalListScenario resolves to { h, fixture, ids, ACC, listAs,
// listAllAs, idsOf, stored, mrnOf, reload, close }:
//   - listAs(key, query) sends GET /api/evaluations as the account (query is
//     a plain object; arrays are joined with commas, '' is sent as an empty
//     value, null and undefined are left out) and resolves to the raw
//     response { status, headers, body, text };
//   - listAllAs(key, query, { limit }) follows meta.nextCursor from the first
//     page to the last and resolves to { rows, pages } (pages are the raw
//     responses, each checked to answer 200);
//   - idsOf(res) is the row IDs of a list response, in order;
//   - stored(key) is the committed record of a scenario key; mrnOf(key) its
//     stored full MRN;
//   - reload(edit) restarts the server on its committed store after
//     edit(document) (reloadPipelineServer) and replaces `h`.
//
// Test data only: every name, email and MRN is fictional.

import {
  driveTo,
  expectOk,
  havenContent,
  MINUTE_MS,
  PIPELINE_ACCOUNTS,
  preparePipelineStore,
  reloadPipelineServer,
  startPipelineServer,
  TEXTS,
} from './eval-pipeline-server.js';
import { rated } from './eval-scenarios.js';

export const ACC = PIPELINE_ACCOUNTS;

/** The encounter wall-clock times the scenario sets (America/New_York). */
export const LIST_ENCOUNTERS = Object.freeze({
  default: '2026-10-02T09:30',
  submittedTop: '2026-10-01T10:00',
  submittedRedFlag: '2026-09-30T22:30',
  submittedCritical: '2026-09-15T11:00',
});

/** The rework edit's Care Navigator key (EVAL_MASTER) on `returned`. */
export const REWORK_CARE_NAVIGATOR = 'jordanB';

/** Every scenario key, in creation order. */
export const LIST_KEYS = Object.freeze([
  'draftLive',
  'draftNoEncounter',
  'draftTwin',
  'draftDeleted',
  'draftQas2',
  'submittedTop',
  'submittedRedFlag',
  'submittedCritical',
  'returned',
  'returnedToQas2',
  'assignedOps',
  'coachingDelivered',
  'closedAccepted',
  'closedNotEscalated',
  'movedToOps2',
  'otherSubmitted',
]);

/** The scenario keys that are drafts (live or deleted). */
export const DRAFT_KEYS = Object.freeze(['draftLive', 'draftNoEncounter', 'draftTwin', 'draftDeleted', 'draftQas2']);

function noEncounterContent(fixture) {
  const content = havenContent(fixture);
  delete content.encounterLocal;
  return content;
}

async function build(h, fixture) {
  const ids = {};

  ids.draftLive = (await driveTo(h, fixture, 'draft')).id;

  // The twin is created at the same clock instant: no advance between the two creates.
  h.advance(MINUTE_MS);
  ids.draftNoEncounter = expectOk(
    await h.create('qas', { programCode: 'HAVEN', content: noEncounterContent(fixture) }),
    'Creating a draft without an encounter',
    201,
  ).id;
  ids.draftTwin = expectOk(
    await h.create('qas', { programCode: 'HAVEN', content: noEncounterContent(fixture) }),
    'Creating the twin draft without an encounter',
    201,
  ).id;

  ids.draftDeleted = (await driveTo(h, fixture, 'draft')).id;
  h.advance(MINUTE_MS);
  expectOk(await h.act('qas', ids.draftDeleted, 'deleteDraft', {}), 'Deleting a draft');

  ids.draftQas2 = (await driveTo(h, fixture, 'draft', { authorKey: 'qas2' })).id;

  ids.submittedTop = (
    await driveTo(h, fixture, 'submitted', {
      content: havenContent(fixture, {
        encounterLocal: LIST_ENCOUNTERS.submittedTop,
        results: {
          L1: rated(5, 'Verified identity with two identifiers before discussing benefits.'),
          L2: rated(5, 'Asked open questions and confirmed the main need.'),
          L3: rated(5, 'Summarized next steps and repeated the callback window.'),
        },
      }),
    })
  ).id;

  ids.submittedRedFlag = (
    await driveTo(h, fixture, 'submitted', {
      content: havenContent(fixture, {
        careNavigatorId: fixture.careNavigators.blake.id,
        encounterTypeId: fixture.encounterTypes.outbound.id,
        encounterLocal: LIST_ENCOUNTERS.submittedRedFlag,
        flags: { 'RF-02': { evidenceTimestamp: '03:10', comment: 'Referred the caller to the wrong service line.' } },
      }),
    })
  ).id;

  ids.submittedCritical = (
    await driveTo(h, fixture, 'submitted', {
      content: havenContent(fixture, {
        careNavigatorId: fixture.careNavigators.jordanA.id,
        encounterTypeId: fixture.encounterTypes.transfer.id,
        encounterLocal: LIST_ENCOUNTERS.submittedCritical,
        results: {
          L1: rated(2, 'Skipped the second identifier before discussing the account.'),
          L2: rated(2, 'Did not ask about the reason for the call.'),
          L3: rated(2, 'Ended the call without stating next steps.'),
        },
        flags: { 'CF-01': { evidenceTimestamp: '00:45', comment: 'Discussed account details before verifying identity.' } },
      }),
    })
  ).id;

  ids.returned = (await driveTo(h, fixture, 'returned')).id;
  h.advance(MINUTE_MS);
  expectOk(
    await h.act('qas', ids.returned, 'update', { content: { careNavigatorId: fixture.careNavigators[REWORK_CARE_NAVIGATOR].id } }),
    'Saving the rework with another Care Navigator',
  );

  ids.returnedToQas2 = (await driveTo(h, fixture, 'returned', { nextQasKey: 'qas2' })).id;
  ids.assignedOps = (await driveTo(h, fixture, 'assigned_ops')).id;
  ids.coachingDelivered = (await driveTo(h, fixture, 'coaching_delivered')).id;
  ids.closedAccepted = (await driveTo(h, fixture, 'closed_coaching_accepted')).id;
  ids.closedNotEscalated = (await driveTo(h, fixture, 'closed_not_escalated')).id;

  ids.movedToOps2 = (await driveTo(h, fixture, 'coaching_delivered')).id;
  h.advance(MINUTE_MS);
  expectOk(
    await h.act('qaLead', ids.movedToOps2, 'returnCoaching', {
      reason: TEXTS.coachingReturnReason,
      nextStageOwnerUserId: ACC.ops2.id,
    }),
    'Returning coaching to ops2',
  );

  ids.otherSubmitted = (await driveTo(h, fixture, 'submitted', { authorKey: 'outsider', programCode: 'OTHER' })).id;

  h.advance(MINUTE_MS);
  return ids;
}

/** The row IDs of a list response, in order. */
export function idsOf(res) {
  return (res.body?.data ?? []).map((row) => row.id);
}

/**
 * Prepares the store, starts the server and builds the scenario.
 * @returns {Promise<object>}
 */
export async function startEvalListScenario() {
  const prepared = await preparePipelineStore();
  const fixture = prepared.fixture;
  const scenario = {
    h: await startPipelineServer({ document: prepared.document }),
    fixture,
    ACC,
    ids: null,
  };
  try {
    scenario.ids = Object.freeze(await build(scenario.h, fixture));
  } catch (error) {
    await scenario.h.close().catch(() => {});
    throw error;
  }

  scenario.listAs = async (key, query = {}) => (await scenario.h.as(key)).get('/api/evaluations', { query });

  scenario.listAllAs = async (key, query = {}, { limit = 3 } = {}) => {
    const pages = [];
    const rows = [];
    let cursor = null;
    for (let i = 0; i < 100; i += 1) {
      const res = await scenario.listAs(key, { ...query, limit, ...(cursor ? { cursor } : {}) });
      if (res.status !== 200) throw new Error(`Listing page ${i + 1} as ${key} answered ${res.status}: ${res.text}`);
      pages.push(res);
      rows.push(...res.body.data);
      cursor = res.body.meta.nextCursor;
      if (cursor === null) return { rows, pages };
    }
    throw new Error('listAllAs: more than 100 pages.');
  };

  scenario.idsOf = idsOf;
  scenario.stored = (key) => scenario.h.evaluation(scenario.ids[key]);
  scenario.mrnOf = (key) => scenario.stored(key).content.mrn;

  scenario.reload = async (edit) => {
    const { server } = await reloadPipelineServer(scenario.h, { edit });
    scenario.h = server;
    return server;
  };

  scenario.close = () => scenario.h.close();
  return scenario;
}
