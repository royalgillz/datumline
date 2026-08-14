// @vitest-environment node
//
// Seed tests for the report definition seed steps (sub-slice 11a, area A14;
// decisions G275 and G297 of docs/research/slice11/decisions-11.md). The
// default plan (scripts/seed/plan.js buildPlan at PRNG seed 20261008 over the
// committed haven-config.json) is read as data, and the default full seed
// (seed-runner.js fullSeed(): the real generator, the production component
// list) is read as a store.
//
// Expected behavior comes from:
//   - docs/intent/reporting/reporting-design.md, Starting Data (RPT
//     contributes seed plan steps that create report definitions through the
//     real actions: one published for each audience role, one archived, and
//     one published definition with unpublished working-draft changes; the
//     steps join the plan in slice 11 with the definition handlers), Report
//     definition record (`publishedVersions[]` with `catalogVersion` and
//     `publishedByUserId`; derived `latestPublishedVersion` and
//     `hasUnpublishedChanges`), Lifecycle (create, update, publish, archive and
//     their `report_definition.*` audit codes) and Interfaces (no notification
//     type for reports);
//   - docs/intent/data-platform/data-platform-design.md, Seed generator (each
//     step `{ slice, atIso, actorRole, collection, name, targetRef, input,
//     expect }`, request ID `seed-<planVersion>-<stepNumber>`, the plan holds
//     only steps whose actions exist, the store.seeded event after the final
//     validation);
//   - G275: the RPT steps are appended after the last existing step (after
//     the slice-10 missing-owner story), act as the seeded Administrator,
//     run before the anchor, and PLAN_VERSION goes up by one; the NOTIF,
//     RECUR and SLA collections equal the previous plan's;
//   - G297: the report steps queue no notification.
//
// Pre-flight marker: PLAN_VERSION_BEFORE_SLICE_11 is the PLAN_VERSION slice
// 10 leaves (G243 bumps it from 1); re-read scripts/seed/plan.js after slice
// 10 closes and correct the constant if another slice changed it.
//
// "The previous plan" is built as the current plan with the report steps
// left out (the steps are appended, so every earlier step keeps its number
// and input); that run goes through the generator's `buildPlan` seam. IDs a
// job draws after the report steps may differ between the two runs, so the
// comparison is over counts and states, never record IDs.
//
// Final location: tests/server/seed/report-definition-steps.test.js (imports
// below are relative to that location).
//
// Test data only: the seeded store is synthetic. Vitest project 'server'.

import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createRegistry } from '../../../server/registry.js';
import { localDateOf } from '../../../src/domain/dates.js';
import { CATALOG_VERSION } from '../../../src/domain/metrics/catalog.js';
import { deriveDefinitionState } from '../../../src/domain/metrics/report.js';
import { PLAN_VERSION, buildPlan } from '../../../scripts/seed/plan.js';
import { createPrng } from '../../../scripts/seed/prng.js';

import { evaluationStatusCounts, governanceOutcomes, recurrenceTierStatusHistogram } from '../../helpers/server/seed-a5-determinism.js';
import { eventsOf, stepNumberOf, userByEmail } from '../../helpers/server/seed-history-queries.js';
import { ANCHOR_ISO, HAVEN_CONFIG_PATH, SEED_DEFAULT, SEED_HOOK_TIMEOUT_MS, fullSeed, runSeed, seedComponents } from '../../helpers/server/seed-runner.js';

/** The PLAN_VERSION after slice 10 (G243); re-check in the 11a pre-flight. */
const PLAN_VERSION_BEFORE_SLICE_11 = 2;

const COLLECTION = 'reportDefinitions';
const ENTITY_TYPE = 'report_definition';
const AUDIENCE_ROLE_KEYS = Object.freeze(['qa_lead', 'ops_lead', 'program_director']);
/** The lifecycle actions the seed replays, keyed by the audit code each writes. */
const STEP_NAME_OF_ACTION = Object.freeze({
  'report_definition.created': 'create',
  'report_definition.updated': 'update',
  'report_definition.published': 'publish',
  'report_definition.archived': 'archive',
});

const ms = (iso) => Date.parse(iso);
const sortedCountsOf = (names) => Object.fromEntries([...new Set(names)].sort().map((name) => [name, names.filter((n) => n === name).length]));

let steps;
let reportSteps;
let doc;
let adminId;
let definitions;

function definitionEvents(id) {
  return (doc.auditEvents ?? []).filter((e) => e.entityType === ENTITY_TYPE && e.entityId === id);
}

function latestVersion(record) {
  const versions = record.publishedVersions ?? [];
  return versions.length === 0 ? null : versions.reduce((a, b) => (b.publishedVersion > a.publishedVersion ? b : a));
}

function isDirty(record) {
  const latest = latestVersion(record);
  return latest !== null && !isDeepStrictEqual(record.workingDraft, latest.content);
}

function productionRegistry() {
  const registry = createRegistry();
  for (const component of seedComponents()) component.register(registry.forComponent(component.key));
  return registry;
}

beforeAll(async () => {
  steps = buildPlan(createPrng(SEED_DEFAULT), JSON.parse(readFileSync(HAVEN_CONFIG_PATH, 'utf8')));
  reportSteps = steps.map((step, index) => ({ step, stepNumber: index + 1 })).filter(({ step }) => step.collection === COLLECTION);
  doc = (await fullSeed()).document;
  adminId = userByEmail(doc, 'admin@test.local').id;
  definitions = doc[COLLECTION] ?? [];
}, SEED_HOOK_TIMEOUT_MS);

describe('the report seed steps in the plan (G275)', () => {
  // @spec DATA-SEED-055
  it('bumps PLAN_VERSION by one over the slice-10 plan and records it in the store origin', () => {
    expect(PLAN_VERSION).toBe(PLAN_VERSION_BEFORE_SLICE_11 + 1);
    expect(doc.meta.origin.planVersion).toBe(PLAN_VERSION);
  });

  // @spec RPT-SEED-001, DATA-SEED-055
  it('replays create, update, publish and archive on reportDefinitions as slice-11 steps of the seeded Administrator, each a registered action', () => {
    expect(reportSteps.length).toBeGreaterThan(0);
    const registry = productionRegistry();
    for (const { step, stepNumber } of reportSteps) {
      expect(step, `step ${stepNumber}`).toMatchObject({ slice: 11, actorRole: 'administrator', collection: COLLECTION });
      expect(Object.values(STEP_NAME_OF_ACTION)).toContain(step.name);
      expect(step.expect, `step ${stepNumber} declares its outcome`).not.toBeNull();
      const registration = registry.actionFor(COLLECTION, step.name);
      expect(typeof registration?.handler, `${COLLECTION}.${step.name}`).toBe('function');
    }
    expect([...new Set(reportSteps.map(({ step }) => step.name))].sort()).toEqual(['archive', 'create', 'publish', 'update']);
  });

  // @spec RPT-SEED-001, RPT-SEED-007
  it('appends the report steps after the last existing step, in time order, all before the anchor', () => {
    const firstReport = reportSteps[0].stepNumber;
    expect(reportSteps.map(({ stepNumber }) => stepNumber)).toEqual(
      Array.from({ length: reportSteps.length }, (_, i) => firstReport + i),
    );
    // Only the closing read of the notification history follows them (NOTIF-SEED-004).
    const after = steps.slice(reportSteps.at(-1).stepNumber);
    expect(after.map((step) => `${step.collection}.${step.name}`)).toEqual(Array.from({ length: 6 }, () => 'notifications.markAllRead'));
    const lastEarlier = steps[firstReport - 2];
    expect(lastEarlier.collection).not.toBe(COLLECTION);
    let previous = ms(lastEarlier.atIso);
    for (const { step } of reportSteps) {
      expect(ms(step.atIso)).toBeGreaterThanOrEqual(previous);
      previous = ms(step.atIso);
    }
    expect(previous).toBeLessThan(ms(ANCHOR_ISO));
  });
});

describe('the seeded report definitions', () => {
  // @spec DATA-SEED-055
  it('holds the five definitions RPT lists: four published and one archived, none deleted and none a draft', () => {
    expect(definitions).toHaveLength(5);
    expect(definitions.filter((d) => d.deleted)).toEqual([]);
    expect(definitions.map((d) => d.status).sort()).toEqual(['archived', 'published', 'published', 'published', 'published']);
  });

  // @spec DATA-SEED-055
  it('holds exactly the definitions of the RPT Starting Data table, in their end states', () => {
    const timezone = doc.settings[0].organization.timezone;
    expect(typeof timezone).toBe('string');
    const anchorDate = localDateOf(ANCHOR_ISO, timezone);
    const minus91 = new Date(Date.parse(`${anchorDate}T00:00:00Z`) - 91 * 24 * 3600 * 1000).toISOString().slice(0, 10);
    const m = (key, params = {}) => ({ key, params });
    const relative = (preset) => ({ kind: 'relative', preset });
    // The reporting design, Starting Data: name, audience, grouping, metrics, chart, period, end state.
    const table = [
      ['Weekly quality trend', 'qa_lead', 'week', [m('quality.evaluations'), m('quality.avg_score')], 'line', relative('previous_quarter'), 'published'],
      ['Monthly review and coaching', 'ops_lead', 'month', [m('review.decisions'), m('review.return_rate'), m('coaching.first_pass_acceptance')], 'bar', relative('previous_quarter'), 'published'],
      ['Program quality and SLA summary', 'program_director', 'none', [m('quality.evaluations'), m('quality.meets_rate'), m('sla.finalized_compliance')], 'metric_cards', relative('last_30_days'), 'published'],
      ['Critical findings by encounter type', 'ops_lead', 'encounter_type', [m('quality.evaluations'), m('quality.classification_mix', { classification: 'critical' })], 'table', { kind: 'fixed', fromDate: minus91, toDate: anchorDate }, 'archived'],
      ['Submissions and returns by QAS', 'qa_lead', 'qas', [m('evaluations.submitted'), m('review.return_rate')], 'table', relative('last_30_days'), 'published'],
    ];
    expect(definitions.map((d) => latestVersion(d).content.name).sort()).toEqual(table.map(([name]) => name).sort());
    for (const [name, audience, groupBy, metrics, chartType, period, status] of table) {
      const record = definitions.find((d) => latestVersion(d).content.name === name);
      expect(record.status, name).toBe(status);
      expect(record.publishedVersions, name).toHaveLength(1);
      const published = latestVersion(record).content;
      expect({ audience: published.audience, groupBy: published.groupBy, metrics: published.metrics, chartType: published.chartType }, name).toEqual({ audience, groupBy, metrics, chartType });
      expect(published.filters, name).toMatchObject({ programCodes: ['HAVEN'], period });
    }

    // The one definition updated after its publish: a median time to first submission and a longer description, left unpublished.
    const dirty = definitions.find((d) => latestVersion(d).content.name === 'Submissions and returns by QAS');
    const published = latestVersion(dirty).content;
    expect(dirty.workingDraft.metrics).toEqual([...published.metrics, m('submission.time_to_submit', { statistic: 'median' })]);
    expect(published.metrics.some((metric) => metric.key === 'submission.time_to_submit')).toBe(false);
    expect(dirty.workingDraft.description.length).toBeGreaterThan(published.description.length);
    expect({ ...dirty.workingDraft, metrics: null, description: null }).toEqual({ ...published, metrics: null, description: null });
    for (const record of definitions.filter((d) => d !== dirty)) expect(record.workingDraft, latestVersion(record).content.name).toEqual(latestVersion(record).content);
  });

  // @spec DATA-SEED-055
  it('plans 12 report steps two minutes apart, every later step naming its target through { reportDefinition: key }, in a plan of 669 steps', () => {
    // 663 steps, then the six closing history reads (NOTIF-SEED-004).
    expect(steps).toHaveLength(669);
    expect(reportSteps).toHaveLength(12);
    expect(sortedCountsOf(reportSteps.map(({ step }) => step.name))).toEqual({ archive: 1, create: 5, publish: 5, update: 1 });
    for (let i = 1; i < reportSteps.length; i += 1) {
      expect(ms(reportSteps[i].step.atIso) - ms(reportSteps[i - 1].step.atIso), `step ${reportSteps[i].stepNumber}`).toBe(2 * 60 * 1000);
    }
    for (const { step, stepNumber } of reportSteps.filter(({ step }) => step.name !== 'create')) {
      expect(Object.keys(step.targetRef), `step ${stepNumber}`).toEqual(['reportDefinition']);
      expect(typeof step.targetRef.reportDefinition, `step ${stepNumber}`).toBe('string');
    }
  });

  // @spec RPT-SEED-001
  it('writes every definition through the real actions: each report_definition event comes from a report step as the Administrator, before store.seeded', () => {
    const events = eventsOf(doc, 'report_definition.');
    expect(events.length).toBeGreaterThanOrEqual(definitions.length * 2);
    const seededAt = eventsOf(doc, 'store.seeded');
    expect(seededAt).toHaveLength(1);
    const all = doc.auditEvents;
    const wrong = [];
    for (const event of events) {
      const n = stepNumberOf(event.requestId, PLAN_VERSION);
      const step = n === null ? null : steps[n - 1];
      const expectedName = STEP_NAME_OF_ACTION[event.action];
      if (!step || step.collection !== COLLECTION || step.name !== expectedName) wrong.push({ id: event.id, action: event.action, requestId: event.requestId });
      expect(event).toMatchObject({ entityType: ENTITY_TYPE, actorUserId: adminId, actorRole: 'administrator', source: 'seed' });
      expect(ms(event.atIso)).toBeLessThan(ms(ANCHOR_ISO));
      expect(all.indexOf(event)).toBeLessThan(all.indexOf(seededAt[0]));
    }
    expect(wrong).toEqual([]);
    for (const record of definitions) {
      const actions = definitionEvents(record.id).map((e) => e.action);
      expect(actions[0], record.id).toBe('report_definition.created');
      expect(actions).toContain('report_definition.published');
    }
  });

  // @spec RPT-SEED-001
  it('stamps each definition and published version with the Administrator and the catalog version of the publish action', () => {
    for (const record of definitions) {
      expect(record.id).toMatch(/^RPD-[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
      expect(record.createdByUserId).toBe(adminId);
      expect(record.updatedByUserId).toBe(adminId);
      expect(record.publishedVersions.length).toBeGreaterThan(0);
      record.publishedVersions.forEach((version, index) => {
        expect(version.id).toMatch(/^RPV-[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
        expect(version).toMatchObject({ publishedVersion: index + 1, catalogVersion: CATALOG_VERSION, publishedByUserId: adminId });
      });
    }
  });

  // @spec RPT-SEED-002
  it.each(AUDIENCE_ROLE_KEYS)('holds one published definition for the %s with no unpublished changes', (role) => {
    const clean = definitions.filter((d) => d.status === 'published' && latestVersion(d)?.content.audience === role && !isDirty(d));
    expect(clean).toHaveLength(1);
    expect(deriveDefinitionState(clean[0])).toMatchObject({ latestPublishedVersion: latestVersion(clean[0]).publishedVersion, hasUnpublishedChanges: false });
  });

  // @spec RPT-SEED-003
  it('holds one archived definition, archived after its last publish', () => {
    const archived = definitions.filter((d) => d.status === 'archived');
    expect(archived).toHaveLength(1);
    const [record] = archived;
    expect(AUDIENCE_ROLE_KEYS).toContain(latestVersion(record).content.audience);
    const actions = definitionEvents(record.id).map((e) => e.action);
    expect(actions.lastIndexOf('report_definition.archived')).toBeGreaterThan(actions.lastIndexOf('report_definition.published'));
    expect(actions.at(-1)).toBe('report_definition.archived');
  });

  // @spec RPT-SEED-004
  it('holds one published definition whose working draft was updated after its last publish', () => {
    const dirty = definitions.filter((d) => d.status === 'published' && isDirty(d));
    expect(dirty).toHaveLength(1);
    const [record] = dirty;
    expect(deriveDefinitionState(record)).toMatchObject({ latestPublishedVersion: latestVersion(record).publishedVersion, hasUnpublishedChanges: true });
    const actions = definitionEvents(record.id).map((e) => e.action);
    expect(actions.lastIndexOf('report_definition.updated')).toBeGreaterThan(actions.lastIndexOf('report_definition.published'));
  });
});

/** Counts and states of the NOTIF, RECUR and SLA collections, free of record IDs drawn after the report steps. */
function sortedCounts(keys) {
  const counts = {};
  for (const key of [...keys].sort()) counts[key] = (counts[key] ?? 0) + 1;
  return counts;
}

function stateSummary(store) {
  const list = (name) => store[name] ?? [];
  const attempts = list('evaluations').flatMap((e) => e.slaAttempts ?? []);
  return {
    notifications: sortedCounts(list('notifications').map((n) => [n.type, n.recipientUserId, n.createdAtIso, n.workClosedAtIso, n.workClosedReason, n.readAtIso].join('|'))),
    notificationLedger: sortedCounts(list('notificationLedger').map((r) => [r.type, r.outcome, r.recipientUserId, r.createdAtIso].join('|'))),
    outbox: list('outbox').length,
    recurrenceCases: recurrenceTierStatusHistogram(store),
    recurrencePolicies: list('recurrencePolicies').map((p) => `${p.programCode}|${p.version}`).sort(),
    governance: governanceOutcomes(store),
    programCalendars: list('programCalendars').map((c) => `${c.programCode}|${c.version}`).sort(),
    programSlaConfigs: list('programSlaConfigs').map((c) => `${c.programCode}|${c.version}`).sort(),
    breachCategories: sortedCounts(list('breachCategories').map((c) => `${c.label}|${c.active}|${c.kind}`)),
    slaOwnerEpisodes: sortedCounts(list('slaOwnerEpisodes').map((e) => [e.missingOwnerSinceIso, e.endedAtIso, e.endReason].join('|'))),
    slaAttempts: sortedCounts(attempts.map((a) => [a.stageType, a.startedAtIso, a.closedAtIso, a.outcome, a.breachDocumentationStatus].join('|'))),
    evaluations: evaluationStatusCounts(store),
  };
}

describe('the rest of the seeded store (G275, G297)', () => {
  let previous;

  beforeAll(async () => {
    previous = await runSeed({
      buildPlan: (prng, config) => buildPlan(prng, config).filter((step) => step.collection !== COLLECTION),
    });
  }, SEED_HOOK_TIMEOUT_MS);

  afterAll(async () => {
    if (previous) await previous.cleanup();
  });

  // @spec RPT-SEED-001, RPT-SEED-006
  it('queues no notification from a report step', () => {
    const reportRequestIds = new Set(reportSteps.map(({ stepNumber }) => `seed-${PLAN_VERSION}-${stepNumber}`));
    const fromReports = [...(doc.notifications ?? []), ...(doc.notificationLedger ?? []), ...(doc.outbox ?? [])]
      .filter((row) => reportRequestIds.has(row.sourceRequestId) || reportRequestIds.has(row.requestId));
    expect(fromReports).toEqual([]);
    expect(previous.document[COLLECTION] ?? []).toEqual([]);
  });

  // @spec RPT-SEED-001, RPT-SEED-007, DATA-SEED-055
  it('leaves the NOTIF, RECUR and SLA collections with the counts and states of the plan without the report steps', () => {
    const before = stateSummary(previous.document);
    expect(Object.keys(before.notifications).length).toBeGreaterThan(0);
    expect(Object.keys(before.recurrenceCases).length).toBeGreaterThan(0);
    expect(Object.keys(before.slaAttempts).length).toBeGreaterThan(0);
    expect(stateSummary(doc)).toEqual(before);
  });
});
