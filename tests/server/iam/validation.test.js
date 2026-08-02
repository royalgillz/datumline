// @vitest-environment node
// IAM's credential checks in DATA's validation severity table (sub-slice 2b;
// identity-access design: Credentials Store > Startup validation; Code
// modules `server/iam/validation.js`; data-platform design: Component
// registration `platform.validation`, Module contracts > Validation
// findings, Validation severity; Module Map `server/repo/validate-store.js`
// runValidation).
//
// IAM registers its checks through platform.validation and reads the
// credentials file only through context.readSiblingFile("credentials.json"):
//   - a missing file while the store holds users, and a file that does not
//     parse or fails the schema, are `blocking`; the missing-file message is
//     "No credential file at <path>. Stop the server, then copy the newest
//     credential backup (<file>) into place, or run `npm run iam:admin` to
//     create a new credential file." and the parse or schema message names
//     the file and the newest credential backup that parses;
//   - a user without a credentials entry, and a credentials, identity or
//     token entry whose userId has no user (an orphan), are `warning`;
//   - in `strict` mode (the seed's final validation and store:restore) every
//     finding is blocking.
//
// The checks run through DATA's runValidation over a registry assembled the
// way createServer assembles it (createRegistry({ config, fs }) and
// register(registry.forComponent(key))) with the `data` component, the real
// IAM component and the stub MDATA sibling. The config's storeDir is a fresh
// temporary directory, so the path and the backups the messages name are
// the test's own.
//
// Findings are told apart by `owner: 'IAM'` (runValidation stamps each
// finding with the registering owner and severity). A finding names a user
// or orphan by its user ID somewhere in the finding (`id`, `message` or
// `details`); messages are PHI-free, so no email appears in any finding.
// Test data only: every value below is fictional.

import fsPromises, { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import bcrypt from 'bcryptjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createIamComponent } from '../../../server/components/iam.js';
import { loadConfig } from '../../../server/config.js';
import { createRegistry } from '../../../server/registry.js';
import { runValidation } from '../../../server/repo/validate-store.js';

import { createStubMdata, iamTestEnv } from '../../helpers/server/iam-test-server.js';
import { buildDocument, sha256Hex, TEST_USER } from '../../helpers/server/record-builders.js';
import { testUlid } from '../../helpers/server/seeded-random.js';
import { makeTempStoreDir } from '../../helpers/server/temp-store.js';
import { dataComponent } from '../../helpers/server/test-server.js';
import { START_ISO } from '../../helpers/server/timings.js';

const ADMIN = TEST_USER.admin;
const QAS = TEST_USER.qas;
const ORPHAN_ID = TEST_USER.director.id;
const HASH = bcrypt.hashSync('Fictional-Validation-Pass', 4);
const EMAILS = Object.freeze({ [ADMIN.id]: 'admin@test.local', [QAS.id]: 'qas@test.local' });
const BACKUP_NAME = 'credentials-20261005T130000Z-interval.json';

let temp;

beforeEach(async () => {
  temp = await makeTempStoreDir({ prefix: 'groundline-iam-validation-' });
});

afterEach(async () => {
  await temp.cleanup();
});

function storedUser(user) {
  return {
    id: user.id,
    version: 1,
    createdAtIso: START_ISO,
    createdByUserId: null,
    updatedAtIso: START_ISO,
    updatedByUserId: null,
    name: user.name,
    email: EMAILS[user.id],
    role: user.role,
    programCodes: [...user.programCodes],
    status: 'active',
    deactivation: null,
    credentialState: { hasPassword: true, linkedProviders: [], pendingLink: null },
  };
}

function storeWith(users) {
  const programs = [{ id: 'HAVEN', version: 1, createdAtIso: START_ISO, createdByUserId: null, updatedAtIso: START_ISO, updatedByUserId: null, name: 'Haven', status: 'active' }];
  return buildDocument({ users: users.map(storedUser), programs }, { fixtureCollections: false });
}

function consistentCredentials(users = [ADMIN, QAS]) {
  return {
    schemaVersion: 1,
    credentials: users.map((u) => ({ userId: u.id, passwordHash: HASH, passwordSetAtIso: START_ISO, sessionEpoch: 1 })),
    identities: [],
    tokens: [],
    signIns: [],
  };
}

function withOrphans(doc) {
  const next = structuredClone(doc);
  next.credentials.push({ userId: ORPHAN_ID, passwordHash: HASH, passwordSetAtIso: START_ISO, sessionEpoch: 1 });
  next.identities.push({
    id: `IDN-${testUlid(41)}`,
    userId: ORPHAN_ID,
    provider: 'oidc-test',
    issuer: 'https://idp.test.local',
    tenantId: null,
    subject: 'sub-fictional-orphan',
    emailAtLink: 'orphan@test.local',
    linkedAtIso: START_ISO,
    linkedByUserId: ADMIN.id,
  });
  next.tokens.push({
    id: `TKN-${testUlid(42)}`,
    tokenHash: sha256Hex('fictional-orphan-token'),
    userId: ORPHAN_ID,
    purpose: 'reset',
    issuedAtIso: START_ISO,
    issuedByUserId: ADMIN.id,
    expiresAtIso: '2026-10-08T14:00:00.000Z',
    usedAtIso: null,
    revokedAtIso: null,
  });
  return next;
}

function buildRegistry() {
  const base = loadConfig({ NODE_ENV: 'test', GL_DATA_PATH: temp.dataPath, GL_HOST: '127.0.0.1', GL_PORT: '0', GL_JOBS: 'off' });
  const config = Object.freeze({ ...base, dataPath: temp.dataPath, storeDir: temp.dir, host: '127.0.0.1', port: 0, jobsEnabled: false, nodeEnv: 'test' });
  const registry = createRegistry({ config, fs: fsPromises });
  for (const component of [dataComponent, createIamComponent({ env: iamTestEnv(), fs: fsPromises }), createStubMdata()]) {
    component.register(registry.forComponent(component.key));
  }
  return registry;
}

/** A readSiblingFile stub: `content` is a document, null (missing) or an Error (rejects). */
function siblingReader(content) {
  const calls = [];
  async function readSiblingFile(name) {
    calls.push(name);
    if (name !== 'credentials.json') return null;
    if (content instanceof Error) throw content;
    return content === null ? null : structuredClone(content);
  }
  readSiblingFile.calls = calls;
  return readSiblingFile;
}

async function iamFindings(document, readSiblingFile, mode = 'startup') {
  const result = await runValidation(document, buildRegistry(), { mode, readSiblingFile });
  return {
    blocking: result.blocking.filter((f) => f.owner === 'IAM'),
    warnings: result.warnings.filter((f) => f.owner === 'IAM'),
    all: result,
  };
}

async function writeCredentialBackup(name, content) {
  const dir = join(temp.dir, 'backups');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, name), typeof content === 'string' ? content : JSON.stringify(content), 'utf8');
}

function mentions(finding, text) {
  return JSON.stringify(finding).includes(text);
}

describe('registration', () => {
  // @spec IAM-BOOT-006
  it('registers IAM checks in the severity table with a blocking and a warning severity', () => {
    const iam = buildRegistry().validations().filter((v) => v.owner === 'IAM');
    expect(iam.length).toBeGreaterThanOrEqual(2);
    const severities = new Set(iam.map((v) => v.startupSeverity));
    expect(severities).toEqual(new Set(['blocking', 'warning']));
    for (const entry of iam) expect(typeof entry.check).toBe('function');
  });

  // @spec IAM-BOOT-006
  it('reads the credentials file through context.readSiblingFile("credentials.json") and finds nothing in a consistent pair', async () => {
    const reader = siblingReader(consistentCredentials());
    const { blocking, warnings } = await iamFindings(storeWith([ADMIN, QAS]), reader);
    expect(reader.calls).toContain('credentials.json');
    expect(blocking).toEqual([]);
    expect(warnings).toEqual([]);
  });
});

describe('blocking file checks', () => {
  // @spec IAM-BOOT-001, IAM-BOOT-006, DATA-START-018
  it('blocks a missing file while the store holds users, with the designed message naming the path and the newest backup', async () => {
    await writeCredentialBackup('credentials-20261005T120000Z-startup.json', consistentCredentials());
    await writeCredentialBackup(BACKUP_NAME, consistentCredentials());
    const { blocking, warnings } = await iamFindings(storeWith([ADMIN, QAS]), siblingReader(null));

    expect(blocking).toHaveLength(1);
    expect(blocking[0].severity).toBe('blocking');
    expect(blocking[0].message).toBe(
      `No credential file at ${join(temp.dir, 'credentials.json')}. Stop the server, then copy the newest credential backup (${BACKUP_NAME}) into place, or run \`npm run iam:admin\` to create a new credential file.`,
    );
    expect(warnings).toEqual([]);
  });

  // @spec IAM-BOOT-001
  it('raises nothing for a missing file while the store holds no users', async () => {
    const { blocking, warnings } = await iamFindings(storeWith([]), siblingReader(null));
    expect(blocking).toEqual([]);
    expect(warnings).toEqual([]);
  });

  // @spec IAM-BOOT-002, IAM-BOOT-006, DATA-START-018
  it('blocks a file that does not parse, naming credentials.json and the newest credential backup that parses', async () => {
    await writeCredentialBackup('credentials-20261005T120000Z-startup.json', consistentCredentials());
    await writeCredentialBackup(BACKUP_NAME, consistentCredentials());
    await writeCredentialBackup('credentials-20261005T133000Z-interval.json', '{ "schemaVersion": 1, "credentials": [');
    const { blocking } = await iamFindings(storeWith([ADMIN, QAS]), siblingReader(new SyntaxError('Unexpected end of JSON input')));

    expect(blocking).toHaveLength(1);
    expect(blocking[0].message).toContain('credentials.json');
    expect(blocking[0].message).toContain(BACKUP_NAME);
    expect(blocking[0].message).not.toContain('credentials-20261005T133000Z-interval.json');
  });

  // @spec IAM-BOOT-002, IAM-CRED-001
  it('blocks a file that fails the schema (a token ID that is not TKN-<ULID>)', async () => {
    await writeCredentialBackup(BACKUP_NAME, consistentCredentials());
    const broken = withOrphans(consistentCredentials());
    broken.tokens[0].id = 'TKN-42';
    broken.tokens[0].userId = ADMIN.id;
    const { blocking } = await iamFindings(storeWith([ADMIN, QAS]), siblingReader(broken));
    expect(blocking.length).toBeGreaterThanOrEqual(1);
    expect(blocking.some((f) => f.message.includes('credentials.json') && f.message.includes(BACKUP_NAME))).toBe(true);
  });
});

describe('entry checks', () => {
  // @spec IAM-BOOT-003, IAM-BOOT-006, DATA-START-018
  it('warns, without blocking, about a user with no credentials entry and names that user', async () => {
    const { blocking, warnings } = await iamFindings(storeWith([ADMIN, QAS]), siblingReader(consistentCredentials([ADMIN])));
    expect(blocking).toEqual([]);
    expect(warnings.length).toBeGreaterThanOrEqual(1);
    expect(warnings.every((f) => f.severity === 'warning')).toBe(true);
    expect(warnings.some((f) => mentions(f, QAS.id))).toBe(true);
    expect(warnings.some((f) => mentions(f, ADMIN.id))).toBe(false);
    for (const f of warnings) expect(JSON.stringify(f)).not.toContain('@test.local');
  });

  // @spec IAM-BOOT-004, IAM-BOOT-006, DATA-START-018
  it('warns, without blocking, about orphan credentials, identity and token entries and names the orphan user ID', async () => {
    const { blocking, warnings } = await iamFindings(storeWith([ADMIN, QAS]), siblingReader(withOrphans(consistentCredentials())));
    expect(blocking).toEqual([]);
    expect(warnings.length).toBeGreaterThanOrEqual(1);
    expect(warnings.some((f) => mentions(f, ORPHAN_ID))).toBe(true);
    for (const f of warnings) expect(JSON.stringify(f)).not.toContain('@test.local');
  });

  // @spec IAM-BOOT-006
  it('treats every IAM finding as blocking in strict mode', async () => {
    const credentials = withOrphans(consistentCredentials([ADMIN]));
    const { blocking, warnings } = await iamFindings(storeWith([ADMIN, QAS]), siblingReader(credentials), 'strict');
    expect(warnings).toEqual([]);
    expect(blocking.length).toBeGreaterThanOrEqual(2);
    expect(blocking.every((f) => f.severity === 'blocking')).toBe(true);
    expect(blocking.some((f) => mentions(f, QAS.id))).toBe(true);
    expect(blocking.some((f) => mentions(f, ORPHAN_ID))).toBe(true);
  });
});
