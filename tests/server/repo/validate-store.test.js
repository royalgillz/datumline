// @vitest-environment node
// Startup validation: the refused V1.103 and archive paths, schemaVersion
// checks with no migration at startup, structural findings that block,
// warnings that degrade, the one validation severity table with
// check(document, context) and context.readSiblingFile, and a running server
// that never reloads its store from disk.
//
// Module contracts this file relies on (data-platform design, Module Map):
//   - runValidation(document, registry, { mode, readSiblingFile }) passes
//     readSiblingFile to each check's context, may resolve asynchronously,
//     and returns findings that carry the registered `code`;
//   - a finding about a record names the record's ID, and a finding about a
//     missing key names that key;
//   - GET /api/admin/health returns the panel either bare or under `data`.

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createManualClock } from '../../../server/clock.js';
import { loadConfig } from '../../../server/config.js';
import { createLogger } from '../../../server/logger.js';
import { createRegistry } from '../../../server/registry.js';
import { emptyDocument } from '../../../server/repo/memory-store.js';
import { CURRENT_SCHEMA_VERSION, MIGRATIONS } from '../../../server/repo/migrations/index.js';
import { olderSchemaMessage, runValidation, structuralFindings } from '../../../server/repo/validate-store.js';
import { createServer } from '../../../server/server.js';
import { createFaultyFs } from '../../helpers/server/faulty-fs.js';
import { createFixtureComponent, createStubIam, createStubNotify, FIXTURE_OWNER } from '../../helpers/server/fixture-component.js';
import { buildDocument, buildWidget, corruptDocument, resetBuilderIds, TEST_STORE_EPOCH } from '../../helpers/server/record-builders.js';
import { seededUlidRandom } from '../../helpers/server/seeded-random.js';
import { listBackups, makeTempStoreDir, readStoreFile, readStoreText, writeStoreFile } from '../../helpers/server/temp-store.js';
import { closeAllTestServers, dataComponent, startTestServer } from '../../helpers/server/test-server.js';
import { START_ISO, TEST_TIMINGS } from '../../helpers/server/timings.js';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const V1103_STORE = join(REPO_ROOT, 'server', 'data.json');
const ARCHIVE_STORE = join(REPO_ROOT, 'server', 'archive', 'data-v1.103.json');
const SYSTEM = Object.freeze({ actor: { system: true, jobName: null }, source: 'system', requestId: null });
const SIBLINGS_OK = Object.freeze({ 'fixture.json': { ok: true } });

const temps = [];

beforeEach(() => {
  resetBuilderIds();
});

afterEach(async () => {
  await closeAllTestServers();
  while (temps.length > 0) await temps.pop().cleanup();
});

function buildRegistry({ fixtureOptions, extra = [] } = {}) {
  const registry = createRegistry();
  const fixture = createFixtureComponent(fixtureOptions);
  for (const component of [dataComponent, fixture, ...extra]) component.register(registry);
  return { registry, fixture };
}

async function validate(document, { mode = 'startup', siblings = SIBLINGS_OK, fixtureOptions, extra } = {}) {
  const { registry } = buildRegistry({ fixtureOptions, extra });
  const readSiblingFile = (name) => (name in siblings ? structuredClone(siblings[name]) : null);
  return runValidation(document, registry, { mode, readSiblingFile });
}

function textOf(value) {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function stripBackticks(text) {
  return textOf(text).replaceAll('`', '');
}

async function healthOf(server) {
  return (await server.api.get('/api/health')).body;
}

async function adminHealth(server) {
  const res = await server.api.get('/api/admin/health');
  expect(res.status).toBe(200);
  return res.body?.data ?? res.body;
}

/** A component whose validation check records how it was called. */
function probeComponent(seen, { severity = 'warning', file = 'probe.json' } = {}) {
  return {
    key: 'probe',
    register(platform) {
      platform.validation({
        code: 'PROBE_SIBLING_FILE',
        owner: FIXTURE_OWNER,
        startupSeverity: severity,
        async check(document, context) {
          const content = await context.readSiblingFile(file);
          seen.push({
            storeEpoch: document?.meta?.storeEpoch ?? null,
            widgetIds: (document?.widgets ?? []).map((w) => w.id),
            content: content ?? null,
          });
          return content?.ok === true ? [] : [{ message: 'probe.json reports a problem.', details: { file } }];
        },
      });
    },
  };
}

const BLOCKING_KINDS = [
  ['duplicateIds', (doc) => doc.widgets[0].id],
  ['badIdFormat', () => 'WID-not-a-ulid'],
  ['missingCollection', () => 'idempotencyRecords'],
  ['badEnvelope', (doc) => doc.widgets[0].id],
  ['noEpoch', () => 'storeEpoch'],
];

describe('validation severity table', () => {
  // @spec DATA-START-015
  it('holds DATA checks and component checks, each with a startup severity of blocking or warning', () => {
    const { registry } = buildRegistry({ fixtureOptions: { validationSeverity: 'blocking' } });
    const table = registry.validations();
    expect(table.some((entry) => entry.owner === 'DATA')).toBe(true);
    expect(table).toContainEqual(
      expect.objectContaining({ code: 'FIXTURE_SIBLING_FILE', owner: FIXTURE_OWNER, startupSeverity: 'blocking' }),
    );
    for (const entry of table) {
      expect(['blocking', 'warning']).toContain(entry.startupSeverity);
      expect(typeof entry.check).toBe('function');
    }
  });

  // @spec DATA-START-015
  it('rejects a registration whose startup severity is neither blocking nor warning', () => {
    const registry = createRegistry();
    expect(() =>
      registry.validation({ code: 'PROBE_BAD_SEVERITY', owner: FIXTURE_OWNER, check: () => [], startupSeverity: 'fatal' }),
    ).toThrow();
  });

  // @spec DATA-START-015
  it('treats a warning finding as blocking in strict mode', async () => {
    const result = await validate(buildDocument(), { mode: 'strict', siblings: { 'fixture.json': { ok: false } } });
    expect(result.blocking).toContainEqual(expect.objectContaining({ code: 'FIXTURE_SIBLING_FILE' }));
    expect(result.warnings).toEqual([]);
  });

  // @spec DATA-START-007
  it('finds nothing in a valid store', async () => {
    const doc = buildDocument({ widgets: [buildWidget(), buildWidget()] });
    const { registry } = buildRegistry();
    expect(await structuralFindings(doc, registry)).toEqual([]);
    const result = await validate(doc);
    expect(result.blocking).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  // @spec DATA-START-007
  it.each(BLOCKING_KINDS)('reports %s as a blocking structural finding', async (kind, mentionOf) => {
    const doc = corruptDocument(kind);
    const mention = mentionOf(doc);
    const { registry } = buildRegistry();
    const structural = await structuralFindings(doc, registry);
    expect(structural.length).toBeGreaterThan(0);
    expect(JSON.stringify(structural)).toContain(mention);

    const result = await validate(doc);
    expect(result.blocking.length).toBeGreaterThan(0);
    expect(JSON.stringify(result.blocking)).toContain(mention);
  });

  // @spec DATA-START-009
  it.each([
    ['danglingRef', (doc) => doc.widgets[0].parentWidgetId],
    ['unknownKey', () => 'legacyNotes'],
  ])('reports %s only as a warning', async (kind, mentionOf) => {
    const doc = corruptDocument(kind);
    const result = await validate(doc);
    expect(result.blocking).toEqual([]);
    expect(result.warnings.length).toBeGreaterThan(0);
    expect(JSON.stringify(result.warnings)).toContain(mentionOf(doc));
  });

  // @spec DATA-START-016
  it('puts a finding registered as blocking in blocking at startup', async () => {
    const result = await validate(buildDocument(), {
      fixtureOptions: { validationSeverity: 'blocking' },
      siblings: { 'fixture.json': { ok: false } },
    });
    expect(result.blocking).toContainEqual(
      expect.objectContaining({ code: 'FIXTURE_SIBLING_FILE', message: 'fixture.json reports a problem.' }),
    );
    expect(result.warnings).toEqual([]);
  });

  // @spec DATA-START-017
  it('puts a finding registered as warning in warnings at startup', async () => {
    const result = await validate(buildDocument(), {
      fixtureOptions: { validationSeverity: 'warning' },
      siblings: { 'fixture.json': { ok: false } },
    });
    expect(result.blocking).toEqual([]);
    expect(result.warnings).toContainEqual(
      expect.objectContaining({ code: 'FIXTURE_SIBLING_FILE', message: 'fixture.json reports a problem.' }),
    );
  });

  // @spec DATA-START-019
  it('calls each check as check(document, context) with context.readSiblingFile', async () => {
    const seen = [];
    const widget = buildWidget();
    const doc = buildDocument({ widgets: [widget] });
    const result = await validate(doc, {
      extra: [probeComponent(seen)],
      siblings: { 'fixture.json': { ok: true }, 'probe.json': { ok: true, marker: 'given to the check' } },
    });
    expect(seen).toEqual([{ storeEpoch: TEST_STORE_EPOCH, widgetIds: [widget.id], content: { ok: true, marker: 'given to the check' } }]);
    expect(result.blocking).toEqual([]);
    expect(result.warnings).toEqual([]);
  });
});

describe('refused store paths', () => {
  // @spec DATA-START-001
  it.each([
    ['the V1.103 store', V1103_STORE],
    ['the V1.103 store through a non-normalized path', `${join(REPO_ROOT, 'server', 'store')}${sep}..${sep}data.json`],
    ['the archived V1.103 store', ARCHIVE_STORE],
    ['any file under server/archive', join(REPO_ROOT, 'server', 'archive', 'nested', 'copy.json')],
  ])('loadConfig refuses %s', (_label, path) => {
    expect(() => loadConfig({ GL_DATA_PATH: path })).toThrow();
  });

  // @spec DATA-START-001
  it('createServer refuses the V1.103 store before opening any file', async () => {
    const temp = await makeTempStoreDir();
    temps.push(temp);
    const lockPath = `${V1103_STORE}.lock`;
    const lockExisted = existsSync(lockPath);
    const before = existsSync(V1103_STORE) ? await readFile(V1103_STORE, 'utf8') : null;
    const base = loadConfig({ NODE_ENV: 'test', GL_DATA_PATH: temp.dataPath, GL_HOST: '127.0.0.1', GL_PORT: '0', GL_JOBS: 'off' });
    const config = Object.freeze({ ...base, dataPath: V1103_STORE, storeDir: dirname(V1103_STORE), host: '127.0.0.1', port: 0, jobsEnabled: false, nodeEnv: 'test' });
    const fs = createFaultyFs();
    const iam = createStubIam();
    const notify = createStubNotify();
    const fixture = createFixtureComponent();
    let server = null;
    let error = null;
    try {
      server = await createServer({
        config,
        components: [dataComponent, iam.component, notify.component, fixture],
        clock: createManualClock(START_ISO),
        timings: TEST_TIMINGS,
        fs,
        ulidRandom: seededUlidRandom(1),
        logger: createLogger({ sink: () => {} }),
      });
    } catch (caught) {
      error = caught;
    } finally {
      if (server) await server.close();
    }
    const lockCreated = !lockExisted && existsSync(lockPath);
    expect(error).toBeInstanceOf(Error);
    expect(fs.calls).toEqual([]);
    expect(lockCreated).toBe(false);
    if (before !== null) expect(await readFile(V1103_STORE, 'utf8')).toBe(before);
  });
});

describe('schemaVersion at startup', () => {
  // @spec DATA-MIGRATE-002
  it('stays at schemaVersion 2 (slice 11, G274) with no migration steps before the switch', () => {
    expect(CURRENT_SCHEMA_VERSION).toBe(2);
    expect(MIGRATIONS).toEqual([]);
    expect(emptyDocument({ storeEpoch: TEST_STORE_EPOCH, nowIso: START_ISO }).schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
  });

  // @spec DATA-START-005
  it('enters unavailable mode for a schemaVersion older than the baseline and names the re-seed command', async () => {
    const server = await startTestServer({ store: corruptDocument('oldSchema') });
    const health = await healthOf(server);
    expect(health.status).toBe('unavailable');
    expect(stripBackticks(health.reason)).toContain('Stop the server, then run npm run seed -- --force');
  });

  // @spec DATA-START-014
  it('does not migrate an older store at startup: the file, its migrations and the backups stay untouched', async () => {
    const doc = corruptDocument('oldSchema');
    const server = await startTestServer({ store: doc });
    const before = JSON.stringify(doc, null, 2);
    const health = await healthOf(server);
    expect(health.status).toBe('unavailable');
    expect(stripBackticks(health.reason)).toContain('npm run seed -- --force');

    expect(await readStoreText(server.dataPath)).toBe(before);
    const onDisk = await readStoreFile(server.dataPath);
    expect(onDisk.schemaVersion).toBe(CURRENT_SCHEMA_VERSION - 1);
    expect(onDisk.migrations).toEqual([]);
    expect(await listBackups(server.dir)).toEqual([]);
  });

  // @spec DATA-START-005, DATA-START-014
  it('names npm run store:migrate for an older store at or above the baseline and the re-seed command below it', () => {
    expect(stripBackticks(olderSchemaMessage(CURRENT_SCHEMA_VERSION - 1))).toContain('Stop the server, then run npm run seed -- --force');
    expect(stripBackticks(olderSchemaMessage(1, 2))).toContain('Stop the server, then run npm run seed -- --force');
    for (const [version, baseline] of [[2, 2], [3, 2]]) {
      const message = stripBackticks(olderSchemaMessage(version, baseline));
      expect(message, `schemaVersion ${version}`).toContain('Stop the server, then run npm run store:migrate');
      expect(message, `schemaVersion ${version}`).not.toContain('seed');
    }
  });

  // @spec DATA-START-006
  it('enters unavailable mode for a newer schemaVersion', async () => {
    const server = await startTestServer({ store: corruptDocument('newSchema') });
    const health = await healthOf(server);
    expect(health.status).toBe('unavailable');
    expect(textOf(health.reason)).toContain('Data was written by a newer Groundline');
  });
});

describe('structural findings at startup', () => {
  // @spec DATA-START-007
  it.each(BLOCKING_KINDS)('enters unavailable mode for %s and lists the problem', async (kind, mentionOf) => {
    const doc = corruptDocument(kind);
    const server = await startTestServer({ store: doc });
    const health = await healthOf(server);
    expect(health.status).toBe('unavailable');
    expect(textOf(health.reason)).toContain(mentionOf(doc));
  });

  // @spec DATA-START-007
  it('lists only the first 20 problems', async () => {
    const widgets = Array.from({ length: 25 }, (_, i) => buildWidget({ id: `WID-BAD${String(i + 1).padStart(2, '0')}` }));
    const server = await startTestServer({ store: buildDocument({ widgets }) });
    const health = await healthOf(server);
    expect(health.status).toBe('unavailable');
    const reason = textOf(health.reason);
    expect(reason).toContain('WID-BAD01');
    expect(reason).not.toContain('WID-BAD21');
    expect(reason).not.toContain('WID-BAD25');
  });

  // @spec DATA-START-009
  it.each([
    ['danglingRef', (doc) => doc.widgets[0].parentWidgetId],
    ['unknownKey', () => 'legacyNotes'],
  ])('starts available with health degraded and lists the %s warning', async (kind, mentionOf) => {
    const doc = corruptDocument(kind);
    const server = await startTestServer({ store: doc });
    expect((await healthOf(server)).status).toBe('degraded');
    const panel = await adminHealth(server);
    expect(panel.store.validation.warnings.length).toBeGreaterThan(0);
    expect(JSON.stringify(panel.store.validation.warnings)).toContain(mentionOf(doc));
    const res = await server.api.create('widgets', { code: 'W900', name: 'Still writable' });
    expect(res.status).toBe(201);
  });
});

describe('component checks at startup', () => {
  // @spec DATA-START-016
  it('enters unavailable mode and lists a finding registered as blocking', async () => {
    const server = await startTestServer({
      fixtureOptions: { validationSeverity: 'blocking' },
      siblingFiles: { 'fixture.json': { ok: false } },
    });
    const health = await healthOf(server);
    expect(health.status).toBe('unavailable');
    expect(textOf(health.reason)).toContain('fixture.json reports a problem.');
    const res = await server.api.create('widgets', { code: 'W901', name: 'Refused' });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('STORE_UNAVAILABLE');
  });

  // @spec DATA-START-017
  it('starts available with health degraded and lists a finding registered as warning', async () => {
    const server = await startTestServer({
      fixtureOptions: { validationSeverity: 'warning' },
      siblingFiles: { 'fixture.json': { ok: false } },
    });
    expect((await healthOf(server)).status).toBe('degraded');
    const panel = await adminHealth(server);
    expect(JSON.stringify(panel.store.validation.warnings)).toContain('fixture.json reports a problem.');
    const res = await server.api.create('widgets', { code: 'W902', name: 'Allowed' });
    expect(res.status).toBe(201);
  });

  // @spec DATA-START-017
  it('reports ok when the warning-registered check finds nothing', async () => {
    const server = await startTestServer({ siblingFiles: { 'fixture.json': { ok: true } } });
    expect((await healthOf(server)).status).toBe('ok');
    expect((await adminHealth(server)).store.validation.warnings).toEqual([]);
  });

  // @spec DATA-START-019
  it('reads the sibling file from disk at server startup and passes the store document', async () => {
    const seen = [];
    const iam = createStubIam();
    const notify = createStubNotify();
    const fixture = createFixtureComponent();
    const widget = buildWidget();
    await startTestServer({
      iam,
      notify,
      fixture,
      components: [dataComponent, iam.component, notify.component, fixture, probeComponent(seen)],
      store: buildDocument({ widgets: [widget] }),
      siblingFiles: { 'fixture.json': { ok: true }, 'probe.json': { ok: true, marker: 'read from disk' } },
    });
    expect(seen.length).toBeGreaterThanOrEqual(1);
    expect(seen[0]).toEqual({ storeEpoch: TEST_STORE_EPOCH, widgetIds: [widget.id], content: { ok: true, marker: 'read from disk' } });
  });

  // @spec DATA-START-019
  it('shows the fixture check what the sibling file on disk says', async () => {
    const missing = await startTestServer({ siblingFiles: { 'fixture.json': null } });
    expect((await healthOf(missing)).status).toBe('degraded');
    expect(JSON.stringify((await adminHealth(missing)).store.validation.warnings)).toMatch(/fixture\.json (is missing|could not be read)\./);
    await missing.close();

    const broken = await startTestServer({ siblingFiles: { 'fixture.json': { ok: false } } });
    expect(JSON.stringify((await adminHealth(broken)).store.validation.warnings)).toContain('fixture.json reports a problem.');
  });
});

describe('running server', () => {
  // @spec DATA-START-013
  it('never reloads the store from disk while running', async () => {
    const kept = buildWidget();
    const server = await startTestServer({ store: buildDocument({ widgets: [kept] }) });
    const rev0 = server.repo.storeRev();
    const outside = buildWidget();
    await writeStoreFile(server.dataPath, buildDocument({ storeRev: 99, widgets: [kept, outside] }));

    expect(server.repo.get('widgets', outside.id)).toBeNull();
    expect(server.repo.get('widgets', kept.id)).not.toBeNull();

    await server.repo.transact(async (tx) => {
      const id = await tx.allocateId('GAD');
      await tx.insert('gadgets', { id, name: 'Written from memory', widgetId: null });
      await tx.appendAudit({ action: 'gadget.created', entityType: 'gadget', entityId: id, programCode: null, details: {} });
    }, SYSTEM);

    const onDisk = await readStoreFile(server.dataPath);
    expect(onDisk.widgets.map((w) => w.id)).toEqual([kept.id]);
    expect(onDisk.storeRev).toBe(rev0 + 1);
    expect(onDisk.gadgets).toHaveLength(1);
    expect(server.repo.get('widgets', outside.id)).toBeNull();
  });
});
