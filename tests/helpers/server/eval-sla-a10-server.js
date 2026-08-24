// In-process server and workflow steps for the SLA effects of the
// evaluation actions (sub-slice 2e, area A10: tests/api/evaluations/
// sla-stages.test.js, sla-restore.test.js, sla-reassign.test.js,
// pre-action-activations.test.js and tests/server/eval/no-job-writes.test.js).
//
// It builds on the staged review server (eval-review-server.js), which
// prepares one store document through the real MDATA API (HAVEN with rubrics
// weighted 60 and 40 and one encounter type, OTHER, the flags RF-04 high and
// CF-01 critical offered on HAVEN, the Care Navigators "Test Navigator Avery"
// in HAVEN and "Test Navigator Quinn" in OTHER, SLA's default calendar,
// configuration and breach categories from initializeProgramSla) and starts a
// server with the data component, the real IAM, MDATA, SLA and EVAL
// components, a stub RECUR and the stub NOTIF, scheduling off
// (`DL_JOBS=off`), and the manual clock at Monday 2026-10-05 11:00 in New
// York (REVIEW_START_ISO, 15:00Z). Every move of the clock drops the
// sessions, so each account signs in again at the new time.
//
// startA10Server adds:
//   - at(localNy): moves the clock to a New York wall-clock time (EDT, UTC-4
//     on every date these tests use);
//   - createDraft: POST /api/evaluations as a QAS without `submit`, with
//     every rubric rated 5 and an overall comment, so the draft can be
//     submitted later; `encounter: false` leaves `encounterLocal` out (no
//     SLA attempt), `severity: 'high'` selects RF-04;
//   - step(key, id, name, inputs): an evaluation action with `baseVersion`
//     from the stored record that must answer 200;
//   - reassign(key, id, body): POST .../actions/reassignSlaOwner with the
//     stored `baseVersion` and the open attempt unless the body names others;
//   - scheduleBreachCategoryChange and scheduleSlaConfigChange: an
//     Administrator's direct governance item with a future `activationLocal`
//     (status `scheduled`; SLA design, Breach Category Governance and SLA
//     Configuration Governance, Request bodies);
//   - storeEdit(collection, id, mutate): a system transaction changing one
//     stored record, for states no slice-2 action produces (a moved
//     `programSlaConfigs.revision`);
//   - lookups of stored attempts, categories, governance items and audit
//     events.
//
// The HAVEN calendar is 09:00 to 18:00, Monday to Friday, America/New_York,
// with Monday 2026-10-12 (Columbus Day) a holiday. Default allowances:
// qas_submission, qas_rework, ops_coaching and qa_lead_verification 9;
// qa_lead_review critical 2, high 9, medium 18, meets_standard 18; alert
// policy dueSoonRemainingFraction 0.5, follow-up one business day (9 hours).
//
// Test data only: every name, email and MRN is fictional.
// @spec DATA-SEAM-001, DATA-SEAM-002, DATA-SEAM-003

import { createCareNavigator } from './mdata-store-setup.js';
import { prepareReviewStore, REVIEW_ACCOUNTS, REVIEW_START_ISO, startReviewServer, SYSTEM_TX } from './eval-review-server.js';

export { prepareReviewStore as prepareA10Store };

/** Every stored account (the review accounts), keyed by `key`. */
export const A10_ACCOUNTS = REVIEW_ACCOUNTS;

/** The clock of every server at start: Monday 2026-10-05, 11:00 in New York. */
export const A10_START_ISO = REVIEW_START_ISO;

/** The encounter every built evaluation names: Friday 2026-10-02 09:30 in New York. */
export const ENCOUNTER_LOCAL = '2026-10-02T09:30';

export const OVERALL_COMMENT = 'A clear call with a complete needs assessment.';
export const RETURN_REASON = 'Ratings on the needs assessment need evidence from the call.';
export const REOPEN_REASON = 'Reopened after a calibration review of this call.';
export const RETURN_COACHING_REASON = 'The corrective action does not cover the verification step.';
export const CLOSE_COMMENT = 'Meets the standard; no follow-up is needed.';
export const INSTRUCTIONS = 'Coach on the safety screening script before the next shift.';
export const REASSIGN_REASON = 'Covering for a planned absence this week.';
export const DELETE_REASON = 'Duplicate draft created by mistake today.';
export const CORRECTION_REASON = 'The call log shows a different time for this call.';
export const BREACH_EXPLANATION = 'The audit queue was overloaded after the outage.';
export const REQUEST_REASON = 'Align the pilot configuration with the new staffing rota.';

/** Coaching inputs of submitCoaching (EVAL design, Coaching Loop). */
export function coachingFields(coachingDeliveredDate) {
  return {
    notes: 'Reviewed the call opening with the navigator and practised the greeting.',
    correctiveAction: 'Use the two-identifier verification script on every call.',
    coachingDeliveredDate,
  };
}

/** A New York wall-clock time "YYYY-MM-DDTHH:MM" (EDT, UTC-4) as an ISO instant. */
export function nyIso(localNy) {
  return new Date(Date.parse(`${localNy}:00.000Z`) + 4 * 60 * 60 * 1000).toISOString();
}

/** The current ownership entry of an attempt (releasedAtIso null), or null. */
export function currentEntryOf(attempt) {
  return (attempt?.ownershipHistory ?? []).find((entry) => entry.releasedAtIso === null) ?? null;
}

/** The open attempt of an evaluation record (closedAtIso null), or null. */
export function openAttemptIn(record) {
  return (record?.slaAttempts ?? []).find((attempt) => attempt.closedAtIso === null) ?? null;
}

function dataOf(res, status, what) {
  if (res.status !== status) throw new Error(`${what} answered ${res.status}, expected ${status}: ${res.text}`);
  return res.body.data;
}

/**
 * Starts a server on a copy of the prepared review store.
 * @param {{ clockIso?: string }} [opts]
 */
export async function startA10Server(opts = {}) {
  const server = await startReviewServer(opts);
  let mrnSeq = 0;

  const extra = {
    accounts: A10_ACCOUNTS,

    /** Moves the clock to a New York wall-clock time and drops every session. */
    at(localNy) {
      server.setClock(nyIso(localNy));
      return server.clock.nowIso();
    },

    /** A deep copy of the stored evaluation record. */
    stored(id) {
      const record = server.record(id);
      return record ? structuredClone(record) : null;
    },

    /** A deep copy of the stored slaAttempts[] of an evaluation. */
    attempts(id) {
      return structuredClone(server.record(id)?.slaAttempts ?? []);
    },

    /** The draft configuration of a program as a QAS reads it. */
    async draftConfig(programCode = 'HAVEN', key = 'qas') {
      const client = await server.clientFor(key);
      return dataOf(await client.query('programs', 'draftConfig', { programCode }), 200, `Draft configuration of ${programCode}`);
    },

    /**
     * Submittable HAVEN content: every rubric rated 5, an overall comment, a
     * unique fictional MRN, RF-04 selected for `severity: 'high'`.
     */
    async content({ severity = 'meets_standard', encounter = true, encounterLocal = ENCOUNTER_LOCAL, key = 'qas' } = {}) {
      const config = await extra.draftConfig('HAVEN', key);
      mrnSeq += 1;
      const content = {
        careNavigatorId: config.careNavigators[0].careNavigatorId,
        mrn: `TEST-A10-${String(mrnSeq).padStart(4, '0')}`,
        encounterTypeId: config.encounterTypes[0].encounterTypeId,
        results: Object.fromEntries(config.rubrics.map((r) => [r.code, { rating: 5 }])),
        flags: severity === 'high' ? { 'RF-04': { evidenceTimestamp: '04:35', comment: 'The safety screening question was skipped.' } } : {},
        overallComment: OVERALL_COMMENT,
      };
      if (encounter) content.encounterLocal = encounterLocal;
      return content;
    },

    /** POST /api/evaluations without submit as a QAS; resolves to the stored record. */
    async createDraft({ key = 'qas', severity = 'meets_standard', encounter = true } = {}) {
      const client = await server.clientFor(key);
      const body = { programCode: 'HAVEN', content: await extra.content({ severity, encounter, key }) };
      const created = dataOf(await client.create('evaluations', body), 201, 'Creating a draft evaluation');
      return extra.stored(created.id);
    },

    /** POST /api/evaluations with submit: true as a QAS; resolves to the stored record. */
    async createSubmitted({ key = 'qas', severity = 'meets_standard' } = {}) {
      const record = await server.submitEvaluation({ qasKey: key, severity });
      return structuredClone(record);
    },

    /** The current configRevision of HAVEN (for a first submission). */
    async configRevision(key = 'qas') {
      return (await extra.draftConfig('HAVEN', key)).configRevision;
    },

    /**
     * An evaluation action as an account with `baseVersion` from the stored
     * record; throws unless it answers 200. Resolves to { res, record }.
     */
    async step(key, id, name, inputs = {}, opts) {
      const res = await server.act(key, id, name, { baseVersion: server.versionOf(id), ...inputs }, opts);
      if (res.status !== 200) throw new Error(`${name} on ${id} as ${key} answered ${res.status}: ${res.text}`);
      return { res, record: extra.stored(id) };
    },

    /**
     * POST /api/evaluations/:id/actions/reassignSlaOwner as an account. The
     * body defaults to the stored `baseVersion`, the open attempt's ID and
     * REASSIGN_REASON; keys given in `body` replace them (undefined drops one).
     */
    async reassign(key, id, body = {}, opts) {
      const stored = server.record(id);
      const full = {
        baseVersion: stored?.version ?? 1,
        attemptId: openAttemptIn(stored)?.id ?? null,
        reason: REASSIGN_REASON,
        ...body,
      };
      for (const k of Object.keys(full)) if (full[k] === undefined) delete full[k];
      return server.act(key, id, 'reassignSlaOwner', full, opts);
    },

    /** The stored breach categories of HAVEN, in `order`. */
    categories(programCode = 'HAVEN') {
      return server.repo
        .list('breachCategories', {})
        .filter((c) => c.programCode === programCode)
        .sort((a, b) => a.order - b.order);
    },

    /** The stored HAVEN breach category with a label. */
    category(label, programCode = 'HAVEN') {
      const found = extra.categories(programCode).find((c) => c.label === label);
      if (!found) throw new Error(`No ${programCode} breach category labelled ${label}.`);
      return found;
    },

    /** Valid breach documentation naming the category with a label. */
    breachWith(label) {
      return { breachCategoryId: extra.category(label).id, explanation: BREACH_EXPLANATION };
    },

    /** The stored programSlaConfigs record of a program. */
    slaConfig(programCode = 'HAVEN') {
      return server.repo.list('programSlaConfigs', {}).find((c) => c.programCode === programCode);
    },

    /** The stored programCalendars record of a program. */
    calendar(programCode = 'HAVEN') {
      return server.repo.list('programCalendars', {}).find((c) => c.programCode === programCode);
    },

    /** The stored change set with an ID. */
    changeSet(id) {
      return server.repo.list('breachCategoryChangeSets', {}).find((c) => c.id === id);
    },

    /** The stored SLA configuration request with an ID. */
    configRequest(id) {
      return server.repo.list('slaConfigurationRequests', {}).find((r) => r.id === id);
    },

    /** Every stored audit event with an action (and entity, when given), in stored order. */
    auditWith(action, entityId) {
      return server.repo
        .list('auditEvents', {})
        .filter((e) => e.action === action && (entityId === undefined || e.entityId === entityId));
    },

    /**
     * An Administrator's direct breach category change set with a future
     * activation; resolves to the created change set (201 expected).
     */
    async scheduleBreachCategoryChange({ operations, activationLocal, programCode = 'HAVEN' }) {
      const admin = await server.clientFor('admin');
      const baseCategoriesRevision = extra.slaConfig(programCode).breachCategoriesRevision;
      const res = await admin.create('breachCategoryChangeSets', {
        programCode,
        baseCategoriesRevision,
        operations,
        requestReason: REQUEST_REASON,
        activationLocal,
      });
      return dataOf(res, 201, 'Scheduling a breach category change set');
    },

    /**
     * An Administrator's direct `sla_config` request with a future
     * activation, the live value with dotted paths replaced (for example
     * `{ 'allowancesBusinessHours.qas_submission': 4 }`); resolves to the
     * created request (201 expected).
     */
    async scheduleSlaConfigChange({ changes, activationLocal, programCode = 'HAVEN' }) {
      const admin = await server.clientFor('admin');
      const live = extra.slaConfig(programCode);
      const proposedValue = {
        allowancesBusinessHours: structuredClone(live.allowancesBusinessHours),
        alertPolicy: structuredClone(live.alertPolicy),
      };
      for (const [path, value] of Object.entries(changes)) {
        const keys = path.split('.');
        let target = proposedValue;
        for (const k of keys.slice(0, -1)) target = target[k];
        target[keys[keys.length - 1]] = value;
      }
      const res = await admin.create('slaConfigurationRequests', {
        programCode,
        subject: 'sla_config',
        baseRevision: live.revision,
        proposedValue,
        requestReason: REQUEST_REASON,
        activationLocal,
      });
      return dataOf(res, 201, 'Scheduling an SLA configuration request');
    },

    /** Changes one stored record in a system transaction (a store edit no slice-2 action makes). */
    async storeEdit(collection, id, mutate) {
      await server.repo.transact(async (tx) => {
        const current = await tx.get(collection, id);
        if (!current) throw new Error(`No ${collection} record ${id} in the store.`);
        await tx.update(collection, id, mutate(structuredClone(current)));
      }, SYSTEM_TX);
    },

    /** Creates an active HAVEN Care Navigator through the MDATA API as the Administrator. */
    async createHavenCareNavigator(name) {
      return createCareNavigator(await server.clientFor('admin'), { name, programCodes: ['HAVEN'] });
    },
  };

  return Object.assign(server, extra);
}
