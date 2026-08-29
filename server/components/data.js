// The `data` component: DATA's own part of the assembly, contributed through
// register(platform) like every other component (data-platform design:
// Module Map, Component registration).
//
// It registers DATA's ID prefixes and collections (auditEvents,
// idempotencyRecords, migrations), DATA's jobs (store.backup,
// idempotency.prune), DATA's routes (health, live, jobs, bootstrap, audit
// events) and DATA's checks in
// the validation severity table, one entry per structural finding code with
// its startup severity. Nothing DATA owns is assembled outside this module:
// the repository knows only registered collections, and runValidation takes
// every severity from the registered table. It reaches IAM's and NOTIF's
// functions only through platform.use, so an assembly without IAM and NOTIF,
// or stubs for them, fails at startup; the assembly reads them back through
// the `data.platform` function it provides.

import { auditEventSchema, idempotencyRecordSchema } from '../../src/domain/schemas/envelope.js';
import { idempotencyPruneJob, storeBackupJob } from '../jobs/platform-jobs.js';
import { structuralFindings } from '../repo/validate-store.js';
import { auditRoutes } from '../routes/audit.js';
import { routes as bootstrapRoutes } from '../routes/bootstrap.js';
import { routes as eventsRoutes } from '../routes/events.js';
import { adminRoutes as healthAdminRoutes, publicRoutes as healthPublicRoutes } from '../routes/health.js';
import { routes as demoClockRoutes } from '../routes/demo-clock.js';
import { routes as jobsRoutes } from '../routes/jobs.js';

/** The IAM functions the data component uses (DATA-SEAM-012). */
export const IAM_FUNCTIONS = Object.freeze(['sessionMiddleware', 'canSee', 'canPerform', 'project', 'scopeFilter', 'userById', 'buildActor']);

/**
 * DATA's structural checks in the validation severity table (Startup
 * validation and unavailable mode): the rows that end in Unavailable are
 * blocking, dangling references and unknown extra keys are warnings.
 */
export const DATA_VALIDATION_SEVERITIES = Object.freeze({
  DATA_SCHEMA_VERSION: 'blocking',
  DATA_STORE_SHAPE: 'blocking',
  DATA_MISSING_COLLECTION: 'blocking',
  DATA_DUPLICATE_ID: 'blocking',
  DATA_INVALID_ID: 'blocking',
  DATA_INVALID_ENVELOPE: 'blocking',
  DATA_DANGLING_REFERENCE: 'warning',
  DATA_UNKNOWN_KEY: 'warning',
});

/** The designed defaults the jobs use when the registry carries no config. */
const DEFAULT_JOB_CONFIG = Object.freeze({ backupIntervalMin: 10, backupKeep: 50, storeDir: null });

/**
 * @param {ReturnType<typeof import('../registry.js').createRegistry>} platform
 */
// @spec DATA-SEAM-007, DATA-SEAM-012, DATA-START-015, DATA-STORE-008, DATA-JOB-026, DATA-JOB-027
export function register(platform) {
  const iam = Object.freeze(Object.fromEntries(IAM_FUNCTIONS.map((name) => [name, platform.use(`iam.${name}`)])));
  const notify = platform.use('notif.notify');

  platform.prefix('AUD', { owner: 'DATA', record: 'Audit event' });
  platform.prefix('IDK', { owner: 'DATA', record: 'Idempotency record' });

  // DATA's own collections are append-only and carry their own fields instead
  // of the record envelope (an audit event has atIso, an idempotency record
  // createdAtIso).
  const appendOnlyEntry = { softDelete: false, appendOnly: true, envelope: false, appendOnlyArrays: [], immutableElements: {}, references: {}, reads: false };
  platform.collection('auditEvents', { ...appendOnlyEntry, owner: 'DATA', schema: auditEventSchema, idKind: 'AUD', naturalKeys: [], timeField: 'atIso' });
  platform.collection('idempotencyRecords', {
    ...appendOnlyEntry,
    owner: 'DATA',
    schema: idempotencyRecordSchema,
    idKind: 'IDK',
    naturalKeys: [['userId', 'key']],
  });
  // One entry per applied migration step, keyed by the step's id.
  platform.collection('migrations', { ...appendOnlyEntry, owner: 'DATA', schema: null, idKind: null, naturalKeys: [] });

  const config = platform.config ?? DEFAULT_JOB_CONFIG;
  // The backup hooks are read at each run: components registered after DATA
  // (IAM's credential backup) register theirs later in the assembly.
  platform.job(storeBackupJob(config, { ...(platform.fs ? { fs: platform.fs } : {}), backupHooks: () => platform.backupHooks() }));
  platform.job(idempotencyPruneJob());

  platform.routes(healthPublicRoutes, { public: true });
  platform.routes(healthAdminRoutes, { public: false });
  platform.routes(eventsRoutes, { public: false });
  platform.routes(jobsRoutes, { public: false });
  platform.routes(demoClockRoutes, { public: false });
  // @spec DATA-ROUTE-001: GET /api/bootstrap, behind the session.
  platform.routes(bootstrapRoutes, { public: false });
  // @spec DATA-AUDIT-019, DATA-AUDIT-020: GET /api/audit-events, behind the session, scoped by IAM's canSee.
  platform.routes((router, services) => auditRoutes(router, services, { canSee: iam.canSee }), { public: false });

  // DATA's structural checks, one validation entry per finding code. The
  // structural pass runs once per document and each entry takes its code's
  // findings.
  const passes = new WeakMap();
  const findingsOf = (document) => {
    if (document === null || typeof document !== 'object') return structuralFindings(document, platform);
    if (!passes.has(document)) passes.set(document, structuralFindings(document, platform));
    return passes.get(document);
  };
  for (const [code, startupSeverity] of Object.entries(DATA_VALIDATION_SEVERITIES)) {
    platform.validation({
      code,
      owner: 'DATA',
      startupSeverity,
      check: async (document) => (await findingsOf(document)).filter((finding) => finding.code === code),
    });
  }

  platform.provide('data.platform', () => ({ iam, notify }));
}
