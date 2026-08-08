// @vitest-environment node
//
// The organization name in export output and export refusals (sub-slice
// 11a, area A13): every server message of the export path that names the
// organization takes it from `settings.organization.name`, so after the
// Administrator renames the organization the export metadata names the new
// name, the export audit event's metadata names it, and neither the
// metadata nor the `EXPORT_TOO_LARGE` and export 403 messages carry the
// previous or the default organization name.
//
// This file sits beside tests/server/mdata/no-hardcoded-organization.test.js
// (the source scan, unchanged) and covers the export messages that arrive in
// slice 11.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md
// (Organization settings: "Server messages use settings.organization.name;
// no organization name is hard-coded"; Write Actions: updateOrganization),
// docs/intent/reporting/reporting-design.md (CSV Export: Export requests,
// Writer > Metadata "product and organization name") and
// docs/research/slice11/decisions-11.md (G265 export routes, G276
// PRODUCT_NAME).
//
// Contract this file fixes where the designs leave the shape open:
//   - the server is the seeded assembly (seeded-server.js over fullSeed())
//     with WORK and RPT, RPT registered as `register(platform, {
//     exportLimitRows })`: the export service option that lowers the 50,000
//     row limit for tests (server/services/reports/exports.js), so
//     `EXPORT_TOO_LARGE` is reached without a 50,000-row store;
//   - the metadata block is the `Field,Value` rows before the first empty
//     line of `data.csv` (after the byte-order mark);
//   - the export audit event's `details.metadata` is an object whose leaf
//     values include the organization name.
//
// Final location: tests/server/mdata/organization-in-exports.test.js
// (imports below are relative to that location).
//
// Test data only: every organization name is fictional and the seeded store
// is synthetic.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { register as registerRpt } from '../../../server/components/rpt.js';
import { ORGANIZATION_DEFAULTS } from '../../../src/domain/schemas/master-data.js';

import { workComponent } from '../../helpers/server/rpt-test-server.js';
import { fullSeed, SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { startSeededAppServer } from '../../helpers/server/seeded-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const NEW_NAME = 'Northwind Care Collective';
const EXPORT_LIMIT_ROWS = 2;
const PROGRAM = 'HAVEN';

let server;
let previousName;
const clients = {};

async function clientFor(roleKey) {
  if (!clients[roleKey]) clients[roleKey] = (await server.signInAs(roleKey)).client;
  return clients[roleKey];
}

async function exportAs(roleKey, kind, body) {
  return (await clientFor(roleKey)).post(`/api/exports/${kind}`, body, { idempotencyKey: null });
}

/** The `Field,Value` block of a CSV file: the lines before the first empty line. */
function metadataBlock(csv) {
  const lines = csv.replace(/^﻿/, '').split('\r\n');
  const end = lines.indexOf('');
  return end === -1 ? [] : lines.slice(0, end);
}

function leavesOf(value, out = []) {
  if (Array.isArray(value)) value.forEach((item) => leavesOf(item, out));
  else if (value && typeof value === 'object') Object.values(value).forEach((inner) => leavesOf(inner, out));
  else if (value !== null && value !== undefined) out.push(value);
  return out;
}

const textLeaves = (value) => leavesOf(value).filter((leaf) => typeof leaf === 'string');

/** Organization names the export path must not use once NEW_NAME is saved. */
const staleNames = () => [...new Set([previousName, ORGANIZATION_DEFAULTS.name])].filter((name) => name && name !== NEW_NAME);

beforeAll(async () => {
  server = await startSeededAppServer({
    run: await fullSeed(),
    extra: [workComponent, { key: 'rpt', register: (platform) => registerRpt(platform, { exportLimitRows: EXPORT_LIMIT_ROWS }) }],
  });
  const settings = server.repo.get('settings', 'settings');
  const organization = { ...ORGANIZATION_DEFAULTS, ...settings.organization };
  previousName = organization.name;
  const admin = await clientFor('administrator');
  const saved = await admin.action('settings', 'settings', 'updateOrganization', {
    baseVersion: settings.version,
    organization: { ...organization, name: NEW_NAME },
  });
  if (saved.status !== 200) throw new Error(`updateOrganization answered ${saved.status}: ${saved.text}`);
}, SEED_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await closeAllTestServers();
});

describe('the organization name in exports comes from settings', () => {
  // @spec MDATA-ORG-011
  it('names the saved organization in the file metadata and the audit metadata, never the previous or default name', async () => {
    const id = server.records('evaluations').find((evaluation) => !evaluation.deleted).id;
    const before = server.records('auditEvents').length;
    const res = await exportAs('qa_lead', 'evaluations', { kind: 'ids', ids: [id] });
    expect(res.status, res.text).toBe(200);

    const block = metadataBlock(res.body.data.csv);
    expect(block[0]).toBe('Field,Value');
    expect(block.some((line) => line.includes(NEW_NAME))).toBe(true);
    for (const stale of staleNames()) expect(block.join('\n')).not.toContain(stale);

    const event = server
      .records('auditEvents')
      .slice(before)
      .find((written) => written.action === 'export.generated');
    expect(event).toBeDefined();
    const leaves = textLeaves(event.details.metadata);
    expect(leaves.some((leaf) => leaf.includes(NEW_NAME))).toBe(true);
    for (const stale of staleNames()) expect(leaves.some((leaf) => leaf.includes(stale))).toBe(false);
  });

  // @spec MDATA-ORG-011
  it('names no previous or default organization in the EXPORT_TOO_LARGE message', async () => {
    const res = await exportAs('qa_lead', 'evaluations', { kind: 'filter', filter: { programCode: [PROGRAM] }, sort: 'evaluationNumber' });
    expect(res.status, res.text).toBe(422);
    expect(res.body.error.code).toBe('EXPORT_TOO_LARGE');
    expect(res.body.error.details.limitRows).toBe(EXPORT_LIMIT_ROWS);
    expect(res.body.error.details.rowCount).toBeGreaterThan(EXPORT_LIMIT_ROWS);
    for (const stale of staleNames()) expect(res.body.error.message).not.toContain(stale);
  });

  // @spec MDATA-ORG-011
  it('names no previous or default organization in the export 403 messages', async () => {
    const refusals = [
      ['qas', 'evaluations', { kind: 'filter', filter: { programCode: [PROGRAM] }, sort: 'evaluationNumber' }],
      ['ops_personnel', 'sla-attempts', { programCodes: [PROGRAM] }],
      ['qa_lead', 'evaluations', { kind: 'filter', filter: { programCode: [PROGRAM] }, sort: 'evaluationNumber', identifiers: 'full', reason: 'Reconciling the quarterly payer audit request.' }],
    ];
    for (const [roleKey, kind, body] of refusals) {
      const res = await exportAs(roleKey, kind, body);
      expect(res.status, `${roleKey} ${kind}: ${res.text}`).toBe(403);
      for (const stale of staleNames()) expect(res.body.error.message, `${roleKey} ${kind}`).not.toContain(stale);
    }
  });
});
