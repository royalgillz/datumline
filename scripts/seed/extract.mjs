// `npm run seed:extract`: the V1.103 archive and the master-data extraction
// (data-platform design: Starting Data: Archive and Seed > Archive of the
// V1.103 store, Master-data extraction; Module Map > Scripts
// `scripts/seed/extract.mjs`; slice 2 decisions F2 and F5).
//
// extract({ archiveDir, out, fs }) reads only the two archive files in
// archiveDir, which version control holds (the switch deleted the V1.103
// files they copy), and writes the proposed `haven-config.json` to `out`
// (2-space JSON) for the reviewer. It never creates, writes or changes the
// mode of an archive file; a missing one stops it before anything is
// written, naming each missing path and the git restore. It resolves to
// `{ config }`.
//
// The extraction normalizes the archived configuration to the shared
// conventions: the HAVEN program (code as ID) with its rubrics, weights,
// bands, proposed encounter types and calendar timezone; rubrics L1 to L10;
// the three Haven flags with kind and severity keys; the SLA calendar and
// allowances under SLA's keys; Haven's breach categories with `Other` as the
// `kind: "other"` category; the organization section (the archived timezone,
// MDATA's defaults for name, endorsement line and support contact, F5); and
// the six test accounts with their archived hashes. It carries no
// evaluation, patient or Care Navigator data and no V1.103 record ID.
//
// CLI: `node scripts/seed/extract.mjs` runs it on the repository paths and
// exits 1 with the error message on failure.
// Test data only: the archive holds test accounts and synthetic records.
// @spec DATA-ARCHIVE-001, DATA-ARCHIVE-002, DATA-ARCHIVE-003, DATA-ARCHIVE-004, DATA-ARCHIVE-006, DATA-EXTRACT-001, DATA-EXTRACT-002, DATA-EXTRACT-003, DATA-EXTRACT-004, DATA-EXTRACT-005, DATA-EXTRACT-006, DATA-EXTRACT-008, DATA-EXTRACT-009, DATA-EXTRACT-010, DATA-EXTRACT-011, DATA-EXTRACT-012, DATA-EXTRACT-013, DATA-EXTRACT-014

import * as nodeFs from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ORGANIZATION_DEFAULTS } from '../../src/domain/schemas/master-data.js';

/** The archive file names. */
export const ARCHIVE_DATA_NAME = 'data-v1.103.json';
export const ARCHIVE_USERS_NAME = 'test-users-v1.103.json';

const PROGRAM_CODE = 'HAVEN';

const ROLE_KEYS_BY_LABEL = Object.freeze({
  Administrator: 'administrator',
  QAS: 'qas',
  'QA Lead': 'qa_lead',
  'Operational Personnel': 'ops_personnel',
  'Operational Lead': 'ops_lead',
  'Program Director': 'program_director',
});

const SEVERITY_KEYS_BY_LABEL = Object.freeze({
  Critical: 'critical',
  High: 'high',
  Medium: 'medium',
  'Meets Standard': 'meets_standard',
});

const BAND_KEYS = Object.freeze({ meets: 'meets_standard', meets_standard: 'meets_standard', medium: 'medium', high: 'high', critical: 'critical' });
const FLAG_KINDS_BY_LABEL = Object.freeze({ 'Red Flag': 'red_flag', 'Critical Failure': 'critical_failure' });
const WEEKDAY_KEYS = Object.freeze(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']);

async function exists(fs, path) {
  try {
    await fs.access(path);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

/** Folds an encounter type label: case, spacing and punctuation removed. */
function foldLabel(value) {
  return String(value).toLowerCase().replace(/[^a-z0-9]/g, '');
}

// The owner's answer: Follow, Follow Up and F/U are one follow-up type (DATA-EXTRACT-017).
const SAME_TYPE = Object.freeze({ follow: 'followup', fu: 'followup' });

/**
 * The proposed encounter type list: Haven evaluations' distinct values,
 * folded so case, spacing and punctuation variants become one entry, each
 * labelled with its most frequent written form (first seen on a tie).
 * @spec DATA-EXTRACT-006, DATA-EXTRACT-017
 */
function proposedEncounterTypes(evaluations) {
  const groups = new Map();
  for (const evaluation of evaluations) {
    if (evaluation?.programCode !== PROGRAM_CODE || typeof evaluation.encounterType !== 'string') continue;
    const written = evaluation.encounterType.trim().replace(/\s+/g, ' ');
    const folded = foldLabel(written);
    if (folded === '') continue;
    const key = SAME_TYPE[folded] ?? folded;
    if (!groups.has(key)) groups.set(key, new Map());
    const counts = groups.get(key);
    counts.set(written, (counts.get(written) ?? 0) + 1);
  }
  return [...groups.values()].map((counts) => {
    let best = null;
    for (const [label, n] of counts) if (best === null || n > best.n) best = { label, n };
    return { label: best.label };
  });
}

function severityKey(label) {
  const key = SEVERITY_KEYS_BY_LABEL[label] ?? String(label).toLowerCase();
  return key;
}

function allowancesOf(archived) {
  const out = {};
  for (const [stage, value] of Object.entries(archived ?? {})) {
    out[stage] = value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([label, hours]) => [severityKey(label), hours])) : value;
  }
  return out;
}

/**
 * The proposed haven-config.json from the archived store and test accounts.
 * @param {object} data the archived V1.103 store
 * @param {object[]} accounts the archived test accounts `[{ email, passwordHash }]`
 */
// @spec DATA-EXTRACT-002, DATA-EXTRACT-003, DATA-EXTRACT-004, DATA-EXTRACT-005, DATA-EXTRACT-006, DATA-EXTRACT-008, DATA-EXTRACT-009, DATA-EXTRACT-010, DATA-EXTRACT-011, DATA-EXTRACT-012
export function extractConfig(data, accounts) {
  const program = (data.programs ?? []).find((p) => p.code === PROGRAM_CODE);
  if (!program) throw new Error(`The archive holds no ${PROGRAM_CODE} program.`);
  const sla = (data.programSlaConfigs ?? []).find((c) => c.programCode === PROGRAM_CODE);
  if (!sla) throw new Error(`The archive holds no SLA configuration for ${PROGRAM_CODE}.`);

  const rubricByCode = new Map((data.rubrics ?? []).map((r) => [r.code, r]));
  const rubricCodes = program.rubricCodes ?? [];
  const rubrics = rubricCodes.map((code) => {
    const rubric = rubricByCode.get(code);
    if (!rubric) throw new Error(`The archive names rubric ${code} on ${PROGRAM_CODE} but holds no such rubric.`);
    return { code, name: rubric.name, description: rubric.description ?? '' };
  });

  const flagByCode = new Map((data.flags ?? []).map((f) => [f.code, f]));
  const flags = (program.flagCodes ?? []).map((code) => {
    const flag = flagByCode.get(code);
    if (!flag) throw new Error(`The archive names flag ${code} on ${PROGRAM_CODE} but holds no such flag.`);
    return {
      code,
      name: flag.name,
      description: flag.description || flag.name,
      kind: FLAG_KINDS_BY_LABEL[flag.type] ?? String(flag.type).toLowerCase().replace(/\s+/g, '_'),
      severity: severityKey(flag.severity),
    };
  });

  const timezone = sla.timezone;
  const hashByEmail = new Map(accounts.map((a) => [String(a.email).toLowerCase(), a.passwordHash]));
  const users = (data.users ?? [])
    .filter((user) => hashByEmail.has(String(user.email).toLowerCase()))
    .map((user) => {
      const role = ROLE_KEYS_BY_LABEL[user.role];
      if (!role) throw new Error(`The archived account ${user.email} has the unknown role ${user.role}.`);
      return {
        email: String(user.email).toLowerCase(),
        name: user.name,
        role,
        programCodes: role === 'administrator' ? [] : [PROGRAM_CODE],
        passwordHash: hashByEmail.get(String(user.email).toLowerCase()),
      };
    });

  return {
    program: {
      code: PROGRAM_CODE,
      name: program.name,
      description: program.description ?? '',
      timezone,
      rubrics: rubricCodes.map((code) => ({ code, weight: Number(program.rubricWeights?.[code]) })),
      classificationBands: (program.classificationThresholds ?? []).map((band) => ({ key: BAND_KEYS[band.key] ?? band.key, minScore: Number(band.min) })),
      encounterTypes: proposedEncounterTypes(data.evaluations ?? []),
    },
    rubrics,
    flags,
    sla: {
      timezone,
      businessStartLocal: sla.businessStart,
      businessEndLocal: sla.businessEnd,
      workingDays: (sla.workingDays ?? []).map((day) => (typeof day === 'number' ? WEEKDAY_KEYS[day % 7] : day)),
      allowancesBusinessHours: allowancesOf(sla.allowancesBusinessHours),
    },
    breachCategories: (data.breachCategories ?? [])
      .filter((c) => c.programCode === PROGRAM_CODE)
      .map((c) => ({ label: c.label, kind: c.mandatory === true || c.label === 'Other' ? 'other' : 'standard' })),
    organization: {
      name: ORGANIZATION_DEFAULTS.name,
      endorsementLine: ORGANIZATION_DEFAULTS.endorsementLine,
      supportContact: ORGANIZATION_DEFAULTS.supportContact,
      timezone: data.settings?.timezone ?? ORGANIZATION_DEFAULTS.timezone,
    },
    users,
  };
}

/**
 * Reads the archive and writes the proposed haven-config.json.
 * @param {{ archiveDir: string, out: string, fs?: object }} options
 * @returns {Promise<{ config: object }>}
 */
// @spec DATA-ARCHIVE-001, DATA-ARCHIVE-002, DATA-ARCHIVE-003, DATA-ARCHIVE-004, DATA-ARCHIVE-006, DATA-EXTRACT-001
export async function extract({ archiveDir, out, fs = nodeFs } = {}) {
  for (const [name, value] of Object.entries({ archiveDir, out })) {
    if (typeof value !== 'string' || value.length === 0) throw new TypeError(`extract needs ${name}.`);
  }
  const archiveData = join(archiveDir, ARCHIVE_DATA_NAME);
  const archiveUsers = join(archiveDir, ARCHIVE_USERS_NAME);
  const missing = [];
  for (const file of [archiveData, archiveUsers]) if (!(await exists(fs, file))) missing.push(file);
  if (missing.length > 0) {
    const one = missing.length === 1;
    throw new Error(
      `The archive file${one ? '' : 's'} ${missing.join(' and ')} ${one ? 'is' : 'are'} missing. Restore ${one ? 'it' : 'them'} from version control with \`git checkout -- server/archive/\`, then run the command again.`,
    );
  }

  const data = JSON.parse(await fs.readFile(archiveData, 'utf8'));
  const accounts = JSON.parse(await fs.readFile(archiveUsers, 'utf8'));
  const config = extractConfig(data, Array.isArray(accounts) ? accounts : (accounts.users ?? []));
  await fs.mkdir(dirname(out), { recursive: true });
  await fs.writeFile(out, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  return { config };
}

// --- CLI -------------------------------------------------------------------------------------

/**
 * The repository paths `npm run seed:extract` passes to extract.
 * @param {string} root the repository root
 */
// @spec DATA-ARCHIVE-001, DATA-EXTRACT-001
export function repositoryExtractOptions(root) {
  return {
    archiveDir: join(root, 'server', 'archive'),
    out: join(root, 'scripts', 'seed', 'haven-config.json'),
  };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
  extract(repositoryExtractOptions(root)).then(
    () => {
      console.log('Read the archive and wrote scripts/seed/haven-config.json for review.');
    },
    (error) => {
      console.error(String(error?.message ?? error));
      process.exitCode = 1;
    },
  );
}
