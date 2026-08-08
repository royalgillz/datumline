// @vitest-environment node
//
// Seed and extraction checks carried over from sub-slice 2h (the "any time"
// rows of docs/research/slice2/2h-coherence.md), closed in sub-slice 11a,
// area A14. Each adds the fixture or assertion the 2h coherence pass found
// missing; the behavior itself is unchanged.
//
// Expected behavior comes from docs/intent/data-platform/data-platform-design.md:
//   - Document layout: a new store (seed generator, `emptyDocument`) is
//     created holding the `settings` singleton (ID `settings`, version 1) with
//     no section saved (DATA-STORE-027);
//   - Master-data extraction: Haven's encounter type list proposed from the
//     distinct `encounterType` values, case, spacing and punctuation variants
//     folded into one entry labelled by its most frequent written form, the
//     first seen on a tie (DATA-EXTRACT-006);
//   - Seed generator step 1: insert the seeded Administrator, then apply the
//     reviewed organization settings (`name`, `endorsementLine`,
//     `supportContact`, `timezone` from haven-config.json) through MDATA's
//     `updateOrganization` action as that Administrator (DATA-SEED-010;
//     docs/intent/master-data/master-data-design.md Starting Data,
//     MDATA-SEED-005);
//   - Seed generator, comments and evidence: seeded comments and evidence text
//     come from the fixed phrase bank in scripts/seed/phrases.js, which holds
//     no names (DATA-SEED-034).
//
// The organization case needs a config whose organization differs from
// ORGANIZATION_DEFAULTS (the committed haven-config.json equals them). The
// generator reads haven-config.json through its `fs` seam, so the test passes
// an adapter that answers that one read with an edited copy and delegates
// every other call to node:fs/promises.
//
// The phrase-bank case covers the text outside evaluation content
// (tests/server/seed/history-evaluations.test.js covers content): QA Lead
// comments and instructions, coaching notes, corrective action and expected
// improvement, coaching return reasons, reopen and correction reasons, breach
// explanations, recurrence case, resolve and completion evidence notes,
// governance request and decision reasons, and audit reasons. It skips the
// subtrees that echo record values (`content`, `changes`, `changedPaths`),
// entries a component writes itself (`type: "system"` recurrence log
// entries, EVAL's QAS_DELETE_REASON) and enum codes.
//
// Final location: tests/server/seed/seed-fixtures-slice11.test.js (imports
// below are relative to that location).
//
// Test data only: every organization value and encounter label below is
// fictional. Vitest project 'server'.

import * as nodeFs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { emptyDocument } from '../../../server/repo/memory-store.js';
import { ORGANIZATION_DEFAULTS } from '../../../src/domain/schemas/master-data.js';
import { QAS_DELETE_REASON } from '../../../src/domain/workflow.js';
import { extract } from '../../../scripts/seed/extract.mjs';
import { PHRASES } from '../../../scripts/seed/phrases.js';
import { buildPlan } from '../../../scripts/seed/plan.js';
import { createPrng } from '../../../scripts/seed/prng.js';

import { nameIn, phraseBank, seedNames } from '../../helpers/server/seed-a6-history.js';
import { encounterTypeLabels, makeSeedArchiveTree, readJson, writeArchive } from '../../helpers/server/seed-archive-fixtures.js';
import { eventsOf, userByEmail } from '../../helpers/server/seed-history-queries.js';
import {
  fullSeed,
  HAVEN_CONFIG_PATH,
  masterSeed,
  runSeed,
  SEED_DEFAULT,
  SEED_HOOK_TIMEOUT_MS,
  SEED_TEST_TIMEOUT_MS,
  WINDOW_START_ISO,
} from '../../helpers/server/seed-runner.js';

/** Free-text fields a seed step fills (data-platform design, Seed generator). */
const FREE_TEXT_KEYS = new Set([
  'comment', 'note', 'notes', 'reason', 'instructions', 'explanation', 'correctiveAction',
  'expectedImprovement', 'otherReason', 'requestReason', 'returnReason', 'endedReason',
]);
/** Subtrees that echo record values rather than hold seeded text. */
const ECHO_KEYS = new Set(['content', 'changes', 'changedPaths']);
const ENUM_CODE_RE = /^[a-z][a-z0-9_]*$/;

/** Fictional organization settings, every field different from ORGANIZATION_DEFAULTS. */
const FIXTURE_ORGANIZATION = Object.freeze({
  name: 'Seed Fixture Health Network',
  endorsementLine: 'SEED FIXTURE CALL REVIEW',
  supportContact: 'Support desk, extension 4410',
  timezone: 'America/Chicago',
});

const samePath = (a, b) => {
  const left = resolve(String(a));
  const right = resolve(String(b));
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
};

/**
 * Every seeded free text of `value` as `{ path, value }`: strings under a
 * FREE_TEXT_KEYS key, outside the ECHO_KEYS subtrees and `type: "system"`
 * entries, that are not enum codes or EVAL's own deletion reason.
 */
function seededTexts(value, path = '', out = []) {
  if (Array.isArray(value)) {
    value.forEach((item, i) => seededTexts(item, path === '' ? String(i) : `${path}.${i}`, out));
    return out;
  }
  if (value === null || typeof value !== 'object' || value.type === 'system') return out;
  for (const [key, child] of Object.entries(value)) {
    if (ECHO_KEYS.has(key)) continue;
    const at = path === '' ? key : `${path}.${key}`;
    if (FREE_TEXT_KEYS.has(key) && typeof child === 'string') {
      if (child.length > 0 && !ENUM_CODE_RE.test(child) && child !== QAS_DELETE_REASON) out.push({ path: at, value: child });
    } else {
      seededTexts(child, at, out);
    }
  }
  return out;
}

describe('the settings singleton of a seeded store', () => {
  // @spec DATA-STORE-027
  it('is the emptyDocument singleton (ID settings, version 1, no section saved) changed only by the organization update', async () => {
    const doc = (await masterSeed()).document;
    const fresh = emptyDocument({ storeEpoch: doc.meta.storeEpoch, nowIso: WINDOW_START_ISO }).settings[0];
    expect(fresh.version).toBe(1);

    expect(doc.settings).toHaveLength(1);
    const [settings] = doc.settings;
    expect(settings).toMatchObject({ id: 'settings', createdAtIso: fresh.createdAtIso, createdByUserId: fresh.createdByUserId });

    const settingsEvents = (doc.auditEvents ?? []).filter((e) => e.entityType === 'settings');
    expect(settingsEvents.map((e) => e.action)).toEqual(['settings.organization_updated']);
    expect(settings.version).toBe(fresh.version + settingsEvents.length);
    // The organization section was not saved before the update: every change starts from null.
    expect(settingsEvents[0].changes.length).toBeGreaterThan(0);
    expect(settingsEvents[0].changes.every((c) => c.from === null)).toBe(true);
    // No section other than the one the update saved.
    const sections = Object.keys(settings).filter((key) => !Object.hasOwn(fresh, key));
    expect(sections).toEqual(['organization']);
  }, SEED_HOOK_TIMEOUT_MS);
});

describe('the organization settings applied by the seed', () => {
  // @spec DATA-SEED-010, MDATA-SEED-005
  it(
    'applies the reviewed organization section from haven-config.json, not the defaults, right after the Administrator insert',
    async () => {
      for (const field of Object.keys(FIXTURE_ORGANIZATION)) expect(FIXTURE_ORGANIZATION[field]).not.toBe(ORGANIZATION_DEFAULTS[field]);
      const config = JSON.parse(readFileSync(HAVEN_CONFIG_PATH, 'utf8'));
      const edited = JSON.stringify({ ...config, organization: { ...FIXTURE_ORGANIZATION } }, null, 2);
      let configReads = 0;
      const fs = {
        ...nodeFs,
        async readFile(path, ...rest) {
          if (samePath(path, HAVEN_CONFIG_PATH)) {
            configReads += 1;
            return edited;
          }
          return nodeFs.readFile(path, ...rest);
        },
      };

      const run = await runSeed({ masterOnly: true, fs });
      try {
        expect(configReads).toBeGreaterThan(0);
        const doc = run.document;
        expect(doc.settings[0].organization).toEqual(FIXTURE_ORGANIZATION);

        const admin = userByEmail(doc, 'admin@test.local');
        expect(doc.auditEvents[0]).toMatchObject({ action: 'user.created', entityId: admin.id, actorUserId: null, source: 'seed' });
        const updated = eventsOf(doc, 'settings.organization_updated');
        expect(updated).toHaveLength(1);
        expect(doc.auditEvents.indexOf(updated[0])).toBe(1);
        expect(updated[0]).toMatchObject({ actorUserId: admin.id, actorRole: 'administrator', entityId: 'settings', source: 'seed' });
        const to = Object.fromEntries(updated[0].changes.map((c) => [c.field, c.to]));
        expect(to).toEqual(Object.fromEntries(Object.entries(FIXTURE_ORGANIZATION).map(([k, v]) => [`organization.${k}`, v])));
        expect(doc.auditEvents.findIndex((e) => e.action === 'rubric.created')).toBeGreaterThan(1);
      } finally {
        await run.cleanup();
      }
    },
    SEED_TEST_TIMEOUT_MS,
  );
});

describe('the proposed encounter types', () => {
  let tree = null;

  afterEach(async () => {
    if (tree) await tree.cleanup();
    tree = null;
  });

  // @spec DATA-EXTRACT-006
  it('labels a folded entry with its most frequent written form when that form is not the first seen', async () => {
    tree = await makeSeedArchiveTree();
    await writeArchive(tree, {
      data: (doc) => {
        const base = doc.evaluations.find((e) => e.programCode === 'HAVEN');
        const haven = (id, encounterType) => ({ ...base, id, encounterType });
        return {
          ...doc,
          evaluations: [
            ...doc.evaluations.filter((e) => e.programCode !== 'HAVEN'),
            haven('EV-9201', 'Intake visit'),
            haven('EV-9202', 'phone check'),
            haven('EV-9203', 'INTAKE VISIT'),
            haven('EV-9204', 'Intake-Visit'),
            haven('EV-9205', 'INTAKE VISIT'),
            haven('EV-9206', 'Phone Check'),
            haven('EV-9207', 'INTAKE VISIT'),
            haven('EV-9208', 'Phone Check'),
          ],
        };
      },
    });

    await extract(tree.extractOptions);

    expect(encounterTypeLabels(await readJson(tree.configPath))).toEqual(['INTAKE VISIT', 'Phone Check']);
  });
});

describe('seeded comments and evidence text outside evaluation content', () => {
  let doc;
  let bank;
  let names;

  beforeAll(async () => {
    doc = (await fullSeed()).document;
    bank = phraseBank();
    names = seedNames();
  }, SEED_HOOK_TIMEOUT_MS);

  // @spec DATA-SEED-034
  it('gives every plan step a comment, note, reason or evidence text from the phrase bank', () => {
    const steps = buildPlan(createPrng(SEED_DEFAULT), JSON.parse(readFileSync(HAVEN_CONFIG_PATH, 'utf8')));
    const texts = steps.flatMap((step, index) => seededTexts(step.input).map((t) => ({ step: index + 1, action: `${step.collection}.${step.name}`, ...t })));
    expect(texts.length).toBeGreaterThan(100);
    expect(texts.filter((t) => !bank.has(t.value))).toEqual([]);
  });

  // @spec DATA-SEED-034
  it('stores only phrase-bank text, holding no name, in every seeded comment, note, reason and evidence note', () => {
    const offBank = [];
    const named = [];
    let checked = 0;
    for (const [collection, records] of Object.entries(doc)) {
      if (!Array.isArray(records)) continue;
      for (const { path, value } of seededTexts(records, collection)) {
        checked += 1;
        if (!bank.has(value)) offBank.push({ path, value });
        const name = nameIn(value, names);
        if (name !== null) named.push({ path, name });
      }
    }
    expect(checked).toBeGreaterThan(300);
    expect(offBank).toEqual([]);
    expect(named).toEqual([]);
  });

  // @spec DATA-SEED-034
  it('logs the completion evidence on a recurrence case from PHRASES.evidenceNote', () => {
    const evidence = (doc.recurrenceCases ?? []).flatMap((c) => (c.actionLog ?? []).filter((entry) => entry.type === 'completion_evidence'));
    expect(evidence.length).toBeGreaterThan(0);
    const evidenceNotes = new Set(Object.values(PHRASES.evidenceNote));
    for (const entry of evidence) expect(evidenceNotes.has(entry.note), entry.note).toBe(true);
  });
});
