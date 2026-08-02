// @vitest-environment node
//
// `npm run store:restore` reconciles IAM's credentials file with the
// restored users (sub-slice 2h, area A7): each restored user's
// credentialState comes from credentials.json, every session is revoked,
// entries of users absent from the restored store are removed, the strict
// validation reads the reconciled credentials document, and the console
// (the `log` seam) lists the users whose status or credential state
// changed.
//
// Expected behavior comes from
// docs/intent/data-platform/data-platform-design.md (Backups: the second
// store:restore list, "IAM's credentials.json is not part of a backup and is
// kept, then reconciled"; Validation severity: `context.readSiblingFile`
// returns the file "as that script is about to write it" in store:restore,
// and IAM's orphan check is a startup warning, blocking for restore) and
// docs/intent/identity-access/identity-access-design.md (Store restore;
// Credentials Store file layout and `sessionEpoch`; Startup validation: the
// orphan row; Sessions: sessions.json).
//
// The scenario is restore-fixtures.js prepareStandardRestore (see its
// header): A status change, C credential change, D created after the
// backup, B unchanged with a signIns entry, sessions for B and D.
//
// Test data only. Vitest project 'server' (node environment).

import { existsSync } from 'node:fs';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createManualClock } from '../../../server/clock.js';
import { PRODUCTION_COMPONENTS } from '../../../server/components/index.js';
import { restoreStore } from '../../../scripts/store-restore.mjs';
import { seedProbeComponent } from '../../helpers/server/seed-runner.js';

import {
  ACCOUNTS,
  captureLog,
  cleanupRestoreCases,
  NEWCOMER,
  prepareStandardRestore,
  productionRegistry,
  readJson,
  RESTORE_HOOK_TIMEOUT_MS,
  RESTORE_ISO,
  seededUser,
  strictValidation,
} from '../../helpers/server/restore-fixtures.js';

let prepared;
let credentialsBefore;
let validationBefore;
let restored;
let credentialsAfter;
let lines;
let probe;

beforeAll(async () => {
  prepared = await prepareStandardRestore();
  credentialsBefore = JSON.parse(prepared.before.credentials);
  // The un-reconciled credentials file beside the store, validated with the
  // backup document as it stands: D's entries are orphans.
  validationBefore = await strictValidation(prepared.backupDocument, prepared.dir, productionRegistry());
  const capture = captureLog();
  lines = capture.lines;
  // A probe check records what context.readSiblingFile gives it during the restore's validation.
  probe = seedProbeComponent({ onCheck: async (document, context) => context.readSiblingFile('credentials.json') });
  await restoreStore({
    file: prepared.backupPath,
    storeDir: prepared.storeDir,
    clock: createManualClock(RESTORE_ISO),
    log: capture.log,
    components: [...PRODUCTION_COMPONENTS, probe],
  });
  restored = await readJson(prepared.dataPath);
  credentialsAfter = await readJson(prepared.credentialsPath);
}, RESTORE_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await cleanupRestoreCases();
});

function entriesOf(credentials, userId) {
  return {
    credentials: credentials.credentials.filter((e) => e.userId === userId),
    identities: credentials.identities.filter((e) => e.userId === userId),
    tokens: credentials.tokens.filter((e) => e.userId === userId),
    signIns: credentials.signIns.filter((e) => e.userId === userId),
  };
}

describe('credentialState from credentials.json', () => {
  // @spec DATA-BACKUP-015, IAM-STORE-020
  it('restores C with hasPassword true: the backup said false, credentials.json holds C\'s hash', () => {
    const c = prepared.ids.c;
    expect(prepared.backupDocument.users.find((u) => u.id === c).credentialState.hasPassword).toBe(false);
    const hash = credentialsBefore.credentials.find((e) => e.userId === c).passwordHash;
    expect(hash).toMatch(/^\$2[ab]\$10\$/);

    expect(restored.users.find((u) => u.id === c).credentialState).toEqual({ hasPassword: true, linkedProviders: [], pendingLink: null });
  });

  // @spec DATA-BACKUP-015, IAM-STORE-020
  it('sets every restored user\'s credentialState from the kept file: all six seeded accounts read hasPassword true', () => {
    expect(restored.users).toHaveLength(6);
    for (const user of restored.users) {
      expect(user.credentialState).toEqual({ hasPassword: true, linkedProviders: [], pendingLink: null });
    }
  });

  // @spec IAM-STORE-020
  it('keeps the other fields of the restored users as the backup holds them: A stays inactive', () => {
    const a = restored.users.find((u) => u.id === prepared.ids.a);
    expect(a.status).toBe('inactive');
    expect(a.deactivation).toEqual(prepared.backupDocument.users.find((u) => u.id === prepared.ids.a).deactivation);
  });
});

describe('session revocation', () => {
  // @spec DATA-BACKUP-018, IAM-STORE-020
  it('adds 1 to every kept user\'s sessionEpoch', () => {
    for (const user of restored.users) {
      const was = credentialsBefore.credentials.find((e) => e.userId === user.id).sessionEpoch;
      const now = credentialsAfter.credentials.find((e) => e.userId === user.id).sessionEpoch;
      expect(now).toBe(was + 1);
    }
    expect(credentialsBefore.credentials.find((e) => e.userId === prepared.ids.b).sessionEpoch).toBe(1);
    expect(credentialsAfter.credentials.find((e) => e.userId === prepared.ids.b).sessionEpoch).toBe(2);
  });

  // @spec DATA-BACKUP-018, IAM-STORE-020
  it('removes sessions.json', () => {
    expect(prepared.before.sessions).not.toBeNull();
    expect(Object.keys(JSON.parse(prepared.before.sessions).sessions)).toHaveLength(2);
    expect(existsSync(prepared.sessionsPath)).toBe(false);
  });
});

describe('entries of users absent from the restored store', () => {
  // @spec DATA-BACKUP-019, IAM-STORE-020
  it('removes D\'s credential, identity, token and sign-in entries', () => {
    const d = NEWCOMER.id;
    const was = entriesOf(credentialsBefore, d);
    expect([was.credentials.length, was.identities.length, was.tokens.length, was.signIns.length]).toEqual([1, 1, 1, 1]);
    expect(restored.users.find((u) => u.id === d)).toBeUndefined();

    expect(entriesOf(credentialsAfter, d)).toEqual({ credentials: [], identities: [], tokens: [], signIns: [] });
    expect(JSON.stringify(credentialsAfter)).not.toContain(NEWCOMER.identityId);
    expect(JSON.stringify(credentialsAfter)).not.toContain(NEWCOMER.tokenId);
  });

  // @spec DATA-BACKUP-019
  it('keeps every restored user\'s entries: six credentials and B\'s sign-in, unchanged', () => {
    expect(credentialsAfter.credentials.map((e) => e.userId).sort()).toEqual(restored.users.map((u) => u.id).sort());
    expect(entriesOf(credentialsAfter, prepared.ids.b).signIns).toEqual(entriesOf(credentialsBefore, prepared.ids.b).signIns);
    expect(credentialsAfter.signIns).toEqual([{ userId: prepared.ids.b, lastSignInAtIso: '2026-10-09T13:00:00.000Z', lastProvider: 'local' }]);
    expect(credentialsAfter.schemaVersion).toBe(1);
  });
});

describe('validation reads the reconciled credentials', () => {
  // @spec IAM-STORE-021, DATA-BACKUP-012, DATA-START-019
  it('restores although the credentials file on disk had orphans, which strict validation would block', () => {
    const orphanFindings = validationBefore.blocking.filter((f) => f.code === 'IAM_CREDENTIALS_ORPHAN');
    expect(orphanFindings.length).toBeGreaterThan(0);
    expect(JSON.stringify(orphanFindings)).toContain(NEWCOMER.id);

    // The restore resolved and wrote the restored store, so its strict
    // validation saw credentials without D's entries.
    expect(restored.meta.storeEpoch).not.toBe(prepared.currentDocument.meta.storeEpoch);
    expect(restored.auditEvents.at(-1).action).toBe('store.restored');
  });

  // @spec DATA-START-019, IAM-STORE-021
  it("gives a validation check, through context.readSiblingFile, the reconciled credentials it is about to write, not the file on disk", () => {
    expect(probe.observations).toHaveLength(1);
    expect(probe.observations[0]).toEqual(credentialsAfter);
    expect(probe.observations[0]).not.toEqual(credentialsBefore);
    expect(JSON.stringify(credentialsBefore)).toContain(NEWCOMER.id);
    expect(JSON.stringify(probe.observations[0])).not.toContain(NEWCOMER.id);
  });

  // @spec IAM-STORE-021
  it('leaves a store and credentials file that pass strict validation together', async () => {
    const { blocking } = await strictValidation(restored, prepared.dir, productionRegistry());
    expect(blocking).toEqual([]);
  });
});

describe('the console lists the changed users', () => {
  // @spec DATA-BACKUP-020, IAM-STORE-020
  it('prints one line naming A and its status change, and one naming C and its credential change', () => {
    const aLines = lines.filter((line) => line.includes(prepared.ids.a));
    const cLines = lines.filter((line) => line.includes(prepared.ids.c));
    expect(aLines).toHaveLength(1);
    expect(cLines).toHaveLength(1);
    expect(aLines[0]).toContain('inactive');
    expect(aLines[0]).toMatch(/\bactive\b/);
    expect(cLines[0]).toMatch(/credential|password/i);
  });

  // D lost access: the restored store no longer holds D, so the event and the
  // console list D with `after: null`, beside A and C.
  // @spec DATA-BACKUP-016, DATA-BACKUP-020
  it('lists D, absent from the restored store, as a user who lost access, in the event and on one console line', () => {
    const changed = restored.auditEvents.at(-1).details.changedUsers;
    expect(changed.map((c) => c.userId).sort()).toEqual([prepared.ids.a, prepared.ids.c, NEWCOMER.id].sort());
    expect(changed.find((c) => c.userId === NEWCOMER.id)).toEqual({
      userId: NEWCOMER.id,
      before: { status: 'active', credentialState: { hasPassword: true, linkedProviders: [NEWCOMER.provider], pendingLink: null } },
      after: null,
    });
    expect(changed.find((c) => c.userId === prepared.ids.a)).toMatchObject({ before: { status: 'active' }, after: { status: 'inactive' } });
    expect(lines.filter((line) => line.includes(NEWCOMER.id))).toHaveLength(1);
  });

  // @spec DATA-BACKUP-020
  it('prints no line for an account whose status and credential state did not change', () => {
    for (const email of [ACCOUNTS.admin.email, ACCOUNTS.qas.email, ACCOUNTS.opsLead.email, ACCOUNTS.director.email]) {
      const id = seededUser(restored, email).id;
      expect(lines.filter((line) => line.includes(id))).toEqual([]);
    }
  });
});
