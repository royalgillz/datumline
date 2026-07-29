// Shared domain module packaging and purity (data-platform design, Shared
// Domain Module: purity rules 1 to 5, "enforced by lint configuration and a
// Node import test"; Module Map, Shared domain module files).
//
// What this file checks, rule by rule:
//   - packaging (DATA-DOMAIN-001): every code file under src/domain is a .js
//     ES module that a plain Node process imports through its relative path,
//     and the server imports the module through relative paths;
//   - no React, DOM, window, fetch, fs or environment access (DATA-DOMAIN-002);
//   - no argument-less new Date(), no Date.now(), no Math.random()
//     (DATA-DOMAIN-003), so time arrives only as an explicit `now`
//     (DATA-DOMAIN-004) and IDs and random choices only from the caller
//     (DATA-DOMAIN-005);
//   - no presentation: no Tailwind class strings, colour literals or icons
//     (DATA-DOMAIN-006);
//   - relative specifiers ending in .js and no `@/` alias (DATA-DOMAIN-007);
//   - the ESLint flat-config block for src/domain enforces the rules, and the
//     Node import test above is the second half of DATA-DOMAIN-010.
//
// The static checks run on each file with comments removed. Identifier
// checks also ignore string and template text; presentation checks read the
// string and template text. The scanner keeps every character's offset, so a
// finding names its file and line.
//
// Contract assumptions, each read in one place:
//   - addBusinessHours(startIso, hours, calendar, now): the caller's current
//     time is the fourth argument (SLA design, Business-hour arithmetic;
//     SLA-HOURS-016); the result is an ISO string, a Date or epoch ms (the
//     design does not fix the type), normalized by asIso below.
//   - calendarSnapshot has the shape of SLA-ATTEMPT-007.
//   - buildConfigSnapshot(draftConfig, organizationName, takenAtIso)
//     (MDATA-SNAP-001) with the draft configuration of the master-data design.
//   - eslint.config.js at the repository root is an ESLint flat config.
//
// Test data only: no record holds PHI.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { builtinModules } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DOMAIN_DIR = path.join(ROOT, 'src', 'domain');
const SERVER_DIR = path.join(ROOT, 'server');

// ---------------------------------------------------------------------------
// Source scanner: comments blanked; strings and regex literals blanked in
// `code` and kept in `noComments`; string and template text collected.

const REGEX_PRECEDERS = new Set(['(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^']);
const REGEX_WORDS = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'new', 'delete', 'void', 'throw', 'instanceof', 'yield', 'await']);

/**
 * @param {string} source
 * @returns {{ code: string, noComments: string, strings: { value: string, index: number }[] }}
 */
function scanSource(source) {
  const n = source.length;
  let code = '';
  let noComments = '';
  const strings = [];
  const templateStack = [];
  let i = 0;
  const blank = (text) => text.replace(/[^\n]/g, ' ');
  const emit = (codeText, keptText) => {
    code += codeText;
    noComments += keptText;
  };
  function regexAllowed() {
    const trimmed = code.replace(/\s+$/, '');
    if (trimmed === '') return true;
    const last = trimmed[trimmed.length - 1];
    if (/[\w$]/.test(last)) return REGEX_WORDS.has(/[\w$]+$/.exec(trimmed)[0]);
    return REGEX_PRECEDERS.has(last);
  }
  function readTemplateText() {
    const start = i;
    let text = '';
    while (i < n) {
      const c = source[i];
      if (c === '\\') {
        text += source.slice(i, i + 2);
        emit(blank(source.slice(i, i + 2)), source.slice(i, i + 2));
        i += 2;
        continue;
      }
      if (c === '`') {
        emit('`', '`');
        i += 1;
        strings.push({ value: text, index: start });
        return;
      }
      if (c === '$' && source[i + 1] === '{') {
        emit('${', '${');
        i += 2;
        strings.push({ value: text, index: start });
        templateStack.push({ depth: 0 });
        return;
      }
      text += c;
      emit(c === '\n' ? '\n' : ' ', c);
      i += 1;
    }
    strings.push({ value: text, index: start });
  }
  while (i < n) {
    const c = source[i];
    const d = source[i + 1];
    if (c === '/' && d === '/') {
      const end = source.indexOf('\n', i);
      const stop = end === -1 ? n : end;
      const text = blank(source.slice(i, stop));
      emit(text, text);
      i = stop;
      continue;
    }
    if (c === '/' && d === '*') {
      const end = source.indexOf('*/', i + 2);
      const stop = end === -1 ? n : end + 2;
      const text = blank(source.slice(i, stop));
      emit(text, text);
      i = stop;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      let value = '';
      while (j < n && source[j] !== c && source[j] !== '\n') {
        if (source[j] === '\\') {
          value += source.slice(j, j + 2);
          j += 2;
        } else {
          value += source[j];
          j += 1;
        }
      }
      emit(c + blank(source.slice(i + 1, j)) + (j < n ? c : ''), source.slice(i, Math.min(j + 1, n)));
      strings.push({ value, index: i });
      i = j + 1;
      continue;
    }
    if (c === '`') {
      emit('`', '`');
      i += 1;
      readTemplateText();
      continue;
    }
    if (c === '/' && regexAllowed()) {
      let j = i + 1;
      let inClass = false;
      while (j < n && source[j] !== '\n') {
        const r = source[j];
        if (r === '\\') {
          j += 2;
          continue;
        }
        if (r === '[') inClass = true;
        else if (r === ']') inClass = false;
        else if (r === '/' && !inClass) break;
        j += 1;
      }
      j += 1;
      while (j < n && /[a-z]/i.test(source[j])) j += 1;
      const raw = source.slice(i, j);
      emit(blank(raw), raw);
      i = j;
      continue;
    }
    if (templateStack.length > 0) {
      const top = templateStack[templateStack.length - 1];
      if (c === '{') top.depth += 1;
      if (c === '}') {
        if (top.depth === 0) {
          templateStack.pop();
          emit('}', '}');
          i += 1;
          readTemplateText();
          continue;
        }
        top.depth -= 1;
      }
    }
    emit(c, c);
    i += 1;
  }
  return { code, noComments, strings };
}

function lineOf(source, index) {
  return source.slice(0, index).split('\n').length;
}

/** Static import, re-export and literal dynamic import specifiers, with offsets. */
function specifiersOf(noComments) {
  const found = [];
  const patterns = [
    /\bimport\s+(?:[\w$*{}\s,]+?\s+from\s+)?(['"])([^'"\n]+)\1/g,
    /\bexport\s+(?:\*(?:\s+as\s+[\w$]+)?|\{[^}]*\})\s+from\s+(['"])([^'"\n]+)\1/g,
    /\bimport\s*\(\s*(['"`])([^'"`\n]+)\1\s*\)/g,
  ];
  for (const re of patterns) {
    for (const m of noComments.matchAll(re)) found.push({ specifier: m[2], index: m.index });
  }
  return found.sort((a, b) => a.index - b.index);
}

function walkFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walkFiles(full) : [full];
  });
}

const CODE_EXT_RE = /\.(?:js|mjs|cjs|jsx|ts|tsx|mts|cts)$/;

function toPosix(p) {
  return p.split(path.sep).join('/');
}

/** Every code file under src/domain, scanned once. */
function loadDomainFiles() {
  return walkFiles(DOMAIN_DIR)
    .filter((file) => CODE_EXT_RE.test(file))
    .sort()
    .map((file) => {
      const source = readFileSync(file, 'utf8');
      return { file, rel: toPosix(path.relative(ROOT, file)), source, ...scanSource(source) };
    });
}

/**
 * Findings of `patterns` over one channel of every domain file.
 * @param {ReturnType<typeof loadDomainFiles>} files
 * @param {RegExp[]} patterns global regexes
 * @param {'code' | 'noComments'} channel
 */
function findInCode(files, patterns, channel = 'code') {
  const findings = [];
  for (const f of files) {
    for (const re of patterns) {
      for (const m of f[channel].matchAll(re)) {
        findings.push(`${f.rel}:${lineOf(f.source, m.index)}: ${m[0].trim()}`);
      }
    }
  }
  return findings;
}

/** Findings of `patterns` over the string and template text of every domain file. */
function findInStrings(files, patterns) {
  const findings = [];
  for (const f of files) {
    for (const s of f.strings) {
      for (const re of patterns) {
        const m = re.exec(s.value);
        if (m) findings.push(`${f.rel}:${lineOf(f.source, s.index)}: ${JSON.stringify(s.value)}`);
      }
    }
  }
  return findings;
}

const NODE_BUILTINS = new Set(builtinModules.flatMap((name) => [name, `node:${name}`]));

let DOMAIN_FILES = [];

beforeAll(() => {
  DOMAIN_FILES = loadDomainFiles();
});

// ---------------------------------------------------------------------------
// Fixtures for the runtime checks (DATA-DOMAIN-004, DATA-DOMAIN-005)

const NOW_ISO = '2026-10-09T12:00:00.000Z';

const NY_CALENDAR = Object.freeze({
  calendarId: 'CAL-01JA4M2Q7X9K3T5V8B0C6D1E40',
  revision: 1,
  timezone: 'America/New_York',
  businessStartLocal: '09:00',
  businessEndLocal: '18:00',
  workingDays: ['mon', 'tue', 'wed', 'thu', 'fri'],
  holidays: [],
});

const DRAFT_CONFIG = Object.freeze({
  programCode: 'HAVEN',
  programName: 'Haven',
  programStatus: 'active',
  programRevision: 3,
  complete: true,
  configRevision: 'cfg-0123456789abcdef',
  rubrics: [
    {
      rubricId: 'RUB-01JA4M2Q7X9K3T5V8B0C6D1E30',
      code: 'L1',
      name: 'Greeting and verification',
      description: 'Opens the call and verifies identity.',
      category: 'Communication',
      weight: 60,
      ratingGuidance: 'Rate the opening against the script.',
      naCriteria: 'Never N/A.',
      revision: 2,
    },
    {
      rubricId: 'RUB-01JA4M2Q7X9K3T5V8B0C6D1E31',
      code: 'L2',
      name: 'Care plan follow-up',
      description: 'Confirms the next step of the care plan.',
      category: 'Navigation',
      weight: 40,
      ratingGuidance: 'Rate the follow-up.',
      naCriteria: 'N/A when no care plan exists.',
      revision: 1,
    },
  ],
  classificationBands: [
    { key: 'meets_standard', minScore: 85 },
    { key: 'medium', minScore: 75 },
    { key: 'high', minScore: 65 },
    { key: 'critical', minScore: 0 },
  ],
  offeredFlags: [
    {
      flagId: 'FLG-01JA4M2Q7X9K3T5V8B0C6D1E32',
      code: 'RF-04',
      kind: 'red_flag',
      name: 'Missed verification step',
      description: 'A verification step was skipped.',
      severity: 'medium',
      relatedRubricCode: 'L1',
      revision: 1,
    },
  ],
  careNavigators: [{ careNavigatorId: 'CN-01JA4M2Q7X9K3T5V8B0C6D1E33', name: 'Test Navigator One' }],
  encounterTypes: [{ encounterTypeId: 'ENT-01JA4M2Q7X9K3T5V8B0C6D1E34', label: 'Outbound call' }],
});

const TAKEN_AT_ISO = '2026-10-05T14:03:27.123Z';

/** Two system times far apart: a module reading the ambient clock gives different results. */
const SYSTEM_TIMES = Object.freeze(['2001-03-04T05:06:07.000Z', '2031-12-30T23:59:59.000Z']);

const ID_SHAPE_RE = /^(?:[A-Z]+-[0-7][0-9A-HJKMNP-TV-Z]{25}|EV-[1-9][0-9]*)$/;

function asIso(value) {
  if (typeof value === 'string') return value;
  return new Date(value).toISOString();
}

function stringsIn(value, out = new Set()) {
  if (typeof value === 'string') out.add(value);
  else if (value && typeof value === 'object') for (const child of Object.values(value)) stringsIn(child, out);
  return out;
}

/** Runs fn once under each system time with only Date faked; returns the results. */
function underSystemTimes(fn) {
  const results = [];
  for (const iso of SYSTEM_TIMES) {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(iso));
    try {
      results.push(fn());
    } finally {
      vi.useRealTimers();
    }
  }
  return results;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------

describe('packaging as one ESM module (DATA-DOMAIN-001)', () => {
  // @spec DATA-DOMAIN-001
  it('holds code files under src/domain only as .js files, including the files slice 2 already ships', () => {
    const all = walkFiles(DOMAIN_DIR).filter((file) => CODE_EXT_RE.test(file)).map((file) => toPosix(path.relative(DOMAIN_DIR, file)));
    expect(all.filter((rel) => !rel.endsWith('.js'))).toEqual([]);
    expect(all).toEqual(expect.arrayContaining(['ids.js', 'capabilities.js', 'schemas/validate.js', 'schemas/envelope.js']));
  });

  // @spec DATA-DOMAIN-001
  it('uses ES module syntax only: no require, module.exports or exports assignments', () => {
    const findings = findInCode(DOMAIN_FILES, [
      /(?<![.\w$])require\s*\(/g,
      /\bmodule\s*\.\s*exports\b/g,
      /(?<![.\w$])exports\s*\.\s*[\w$]+\s*=/g,
      /\b__dirname\b|\b__filename\b/g,
    ]);
    expect(findings).toEqual([]);
  });

  // @spec DATA-DOMAIN-001
  it('resolves every relative import to an existing file inside src/domain', () => {
    const findings = [];
    for (const f of DOMAIN_FILES) {
      for (const { specifier, index } of specifiersOf(f.noComments)) {
        if (!specifier.startsWith('.')) continue;
        const target = path.resolve(path.dirname(f.file), specifier);
        const inside = !path.relative(DOMAIN_DIR, target).startsWith('..');
        if (!inside || !existsSync(target) || !statSync(target).isFile()) {
          findings.push(`${f.rel}:${lineOf(f.source, index)}: ${specifier}`);
        }
      }
    }
    expect(findings).toEqual([]);
  });

  // @spec DATA-DOMAIN-001, DATA-DOMAIN-007
  it('is imported by the server through relative paths ending in .js, never through the @/ alias', () => {
    const serverFiles = walkFiles(SERVER_DIR).filter(
      (file) => /\.(?:js|mjs)$/.test(file) && !toPosix(path.relative(SERVER_DIR, file)).startsWith('archive/'),
    );
    const domainImports = [];
    const findings = [];
    for (const file of serverFiles) {
      const source = readFileSync(file, 'utf8');
      const { noComments } = scanSource(source);
      for (const { specifier, index } of specifiersOf(noComments)) {
        const where = `${toPosix(path.relative(ROOT, file))}:${lineOf(source, index)}: ${specifier}`;
        if (specifier.startsWith('@/')) {
          findings.push(where);
          continue;
        }
        if (!specifier.startsWith('.')) continue;
        const target = path.resolve(path.dirname(file), specifier);
        if (path.relative(DOMAIN_DIR, target).startsWith('..')) continue;
        domainImports.push(where);
        if (!specifier.endsWith('.js') || !existsSync(target)) findings.push(where);
      }
    }
    expect(findings).toEqual([]);
    // Sub-slice 2a already imports src/domain/ids.js and the schema wrapper.
    expect(domainImports.length).toBeGreaterThan(0);
  });

  // The browser half, statically: the Groundline client modules Vite bundles
  // (src/app, src/shell, src/ui; the V1.103 files are not client modules of
  // Groundline) reach src/domain only through relative specifiers ending in
  // .js that resolve to an existing domain file. The Playwright test
  // tests/e2e/domain-browser.spec.js imports every domain file in Chromium.
  // @spec DATA-DOMAIN-001, DATA-DOMAIN-007
  it('is imported by the client modules Vite bundles through relative paths ending in .js, never through the @/ alias', () => {
    const clientDirs = ['app', 'shell', 'ui'].map((dir) => path.join(ROOT, 'src', dir));
    const clientFiles = clientDirs.flatMap((dir) => walkFiles(dir)).filter((file) => /\.(?:js|jsx|mjs)$/.test(file));
    expect(clientFiles.length).toBeGreaterThan(0);
    const domainImports = [];
    const findings = [];
    for (const file of clientFiles) {
      const source = readFileSync(file, 'utf8');
      const { noComments } = scanSource(source);
      for (const { specifier, index } of specifiersOf(noComments)) {
        const where = `${toPosix(path.relative(ROOT, file))}:${lineOf(source, index)}: ${specifier}`;
        if (specifier.startsWith('@/domain') || specifier.startsWith('/src/domain')) {
          findings.push(where);
          continue;
        }
        if (!specifier.startsWith('.')) continue;
        const target = path.resolve(path.dirname(file), specifier);
        if (path.relative(DOMAIN_DIR, target).startsWith('..')) continue;
        domainImports.push(where);
        if (!specifier.endsWith('.js') || !existsSync(target) || !statSync(target).isFile()) findings.push(where);
      }
    }
    expect(findings).toEqual([]);
    // The shell's route table and navigation already import capabilities.js.
    expect(domainImports.map((where) => where.split(':')[0])).toEqual(expect.arrayContaining(['src/shell/routes.js', 'src/shell/nav.js']));
    // Scanning every client file takes about 6 s alone, beyond the 5 s default; the time limit changes no assertion.
  }, 60_000);
});

describe('Node import test (DATA-DOMAIN-001, DATA-DOMAIN-010)', () => {
  /**
   * Imports every domain file in a fresh Node process (no Vite, no alias),
   * with traps on the ambient clock, randomness, DOM and network globals and
   * the environment, installed after zod is loaded.
   */
  function importInNode(files) {
    // Each trap records an access only when the nearest calling frame outside
    // this script and Node's internals is a src/domain file, so reads made by
    // Node's module loader or by zod are not attributed to the domain module.
    const script = `
      await import('zod');
      const domainHref = decodeURI(process.argv[2]);
      const ambient = [];
      function record(what) {
        const frames = String(new Error().stack).split('\\n').slice(2);
        const caller = frames.find((line) => !line.includes('[eval') && !line.includes('node:')) || '';
        if (decodeURI(caller).includes(domainHref)) ambient.push(what + ' ' + caller.trim());
      }
      const RealDate = Date;
      const realRandom = Math.random;
      class TrapDate extends RealDate {
        constructor(...args) {
          if (args.length === 0) record('new Date()');
          super(...args);
        }
        static now() {
          record('Date.now()');
          return RealDate.now();
        }
      }
      globalThis.Date = TrapDate;
      Math.random = () => {
        record('Math.random()');
        return realRandom();
      };
      const savedGlobals = {};
      for (const name of ['window', 'document', 'fetch', 'localStorage', 'sessionStorage', 'navigator', 'XMLHttpRequest']) {
        const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
        if (descriptor && !descriptor.configurable) continue;
        savedGlobals[name] = descriptor;
        Object.defineProperty(globalThis, name, {
          configurable: true,
          get() {
            record(name);
            if (!descriptor) return undefined;
            return descriptor.get ? descriptor.get.call(globalThis) : descriptor.value;
          },
        });
      }
      const realEnv = process.env;
      process.env = new Proxy(realEnv, { get(target, key) { record('process.env.' + String(key)); return target[key]; } });
      const files = JSON.parse(process.argv[1]);
      const imported = [];
      const failed = [];
      for (const f of files) {
        try {
          const mod = await import(f.url);
          imported.push({ file: f.rel, exports: Object.keys(mod).sort() });
        } catch (error) {
          failed.push({ file: f.rel, message: String((error && error.message) || error) });
        }
      }
      process.env = realEnv;
      globalThis.Date = RealDate;
      Math.random = realRandom;
      for (const [name, descriptor] of Object.entries(savedGlobals)) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else delete globalThis[name];
      }
      process.stdout.write(JSON.stringify({ imported, failed, ambient }));
    `;
    const payload = JSON.stringify(files.map((f) => ({ rel: f.rel, url: pathToFileURL(f.file).href })));
    const domainHref = `${pathToFileURL(DOMAIN_DIR).href}/`;
    return spawnSync(process.execPath, ['--input-type=module', '-e', script, payload, domainHref], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, NODE_OPTIONS: '' },
      timeout: 60000,
    });
  }

  let nodeRun = null;
  function nodeImportRun() {
    nodeRun ??= importInNode(DOMAIN_FILES);
    return nodeRun;
  }

  // @spec DATA-DOMAIN-001, DATA-DOMAIN-010
  it('imports every file under src/domain in plain Node through its relative path, with at least one export each', () => {
    const run = nodeImportRun();
    expect(run.status, run.stderr).toBe(0);
    const result = JSON.parse(run.stdout);
    expect(result.failed).toEqual([]);
    expect(result.imported.map((entry) => entry.file)).toEqual(DOMAIN_FILES.map((f) => f.rel));
    expect(result.imported.filter((entry) => entry.exports.length === 0).map((entry) => entry.file)).toEqual([]);
  });

  // @spec DATA-DOMAIN-002, DATA-DOMAIN-003, DATA-DOMAIN-010
  it('touches no ambient clock, randomness, DOM, network or environment while loading', () => {
    const run = nodeImportRun();
    expect(run.status, run.stderr).toBe(0);
    expect(JSON.parse(run.stdout).ambient).toEqual([]);
  });

  // The 2c addendum adds src/domain/snippets.js (Module Map, Shared domain
  // module files: snippets.js, MDATA, "2c addendum, built before 2e").
  // @spec DATA-DOMAIN-001, DATA-DOMAIN-019
  it('includes the sub-slice 2c files of the module map, so the Node import test loads them', () => {
    const rels = DOMAIN_FILES.map((f) => f.rel);
    expect(rels).toEqual(
      expect.arrayContaining([
        'src/domain/constants.js',
        'src/domain/dates.js',
        'src/domain/businessHours.js',
        'src/domain/calendars.js',
        'src/domain/sla.js',
        'src/domain/scoring.js',
        'src/domain/classification.js',
        'src/domain/configSnapshot.js',
        'src/domain/schemas/master-data.js',
        'src/domain/snippets.js',
      ]),
    );
  });
});

describe('no React, DOM, window, fetch, fs or environment access (DATA-DOMAIN-002)', () => {
  // @spec DATA-DOMAIN-002
  it('imports no React package and no Node built-in module (node:fs included)', () => {
    const findings = [];
    for (const f of DOMAIN_FILES) {
      for (const { specifier, index } of specifiersOf(f.noComments)) {
        const reactLike = /^(?:react|react-dom|preact)(?:\/|$)/.test(specifier) || /^@?react[-/]/.test(specifier);
        const builtin = NODE_BUILTINS.has(specifier) || specifier.startsWith('node:') || /^fs(?:\/|$)/.test(specifier);
        if (reactLike || builtin) findings.push(`${f.rel}:${lineOf(f.source, index)}: ${specifier}`);
      }
    }
    expect(findings).toEqual([]);
  });

  // @spec DATA-DOMAIN-002
  it('uses no window, DOM document, fetch, storage or other browser and network globals', () => {
    const findings = findInCode(DOMAIN_FILES, [
      /(?<![.\w$])window\s*[.[]/g,
      /\btypeof\s+(?:window|document|navigator|fetch)\b/g,
      /\bglobalThis\s*\.\s*(?:window|document|fetch|navigator|localStorage|sessionStorage)\b/g,
      /(?<![.\w$])document\s*\.\s*(?:getElement\w*|querySelector\w*|createElement|createTextNode|body|head|cookie|addEventListener|removeEventListener|documentElement|title|location|activeElement|defaultView|hidden|visibilityState)\b/g,
      /(?<![.\w$])fetch\s*\(/g,
      /(?<![.\w$])(?:XMLHttpRequest|EventSource|WebSocket|localStorage|sessionStorage|indexedDB|requestAnimationFrame)\b/g,
      /(?<![.\w$])navigator\s*\.\s*(?:userAgent|language|languages|onLine|clipboard|sendBeacon|serviceWorker|geolocation)\b/g,
      /\bReact\s*\./g,
      /<\/?[A-Z][\w.]*[\s/>]/g,
    ]);
    expect(findings).toEqual([]);
  });

  // @spec DATA-DOMAIN-002
  it('reads no environment: no process.env, process.argv, process.cwd or import.meta.env', () => {
    const findings = findInCode(DOMAIN_FILES, [
      /(?<![.\w$])process\s*\.\s*(?:env|argv|cwd|platform|versions|exit)\b/g,
      /(?<![.\w$])process\s*\[/g,
      /\bimport\s*\.\s*meta\s*\.\s*env\b/g,
    ]);
    expect(findings).toEqual([]);
  });
});

describe('no ambient clock or randomness (DATA-DOMAIN-003, DATA-DOMAIN-004, DATA-DOMAIN-005)', () => {
  // @spec DATA-DOMAIN-003
  it('calls no argument-less new Date(), no Date() and no Date.now()', () => {
    const findings = findInCode(DOMAIN_FILES, [
      /\bnew\s+Date\s*\(\s*\)/g,
      /\bnew\s+Date\b(?!\s*\()/g,
      /(?<!new\s+)(?<![.\w$])Date\s*\(/g,
      /\bDate\s*\.\s*now\b/g,
      /\bperformance\s*\.\s*now\b/g,
    ]);
    expect(findings).toEqual([]);
  });

  // @spec DATA-DOMAIN-003
  it('calls no Math.random()', () => {
    expect(findInCode(DOMAIN_FILES, [/\bMath\s*\.\s*random\b/g, /\bMath\s*\[\s*['"]random['"]\s*\]/g], 'noComments')).toEqual([]);
  });

  // @spec DATA-DOMAIN-005
  it('generates no IDs or random values of its own: no crypto.randomUUID or getRandomValues', () => {
    const findings = findInCode(DOMAIN_FILES, [/\bcrypto\s*\.\s*(?:randomUUID|getRandomValues|randomBytes|randomInt)\b/g, /\b(?:randomUUID|getRandomValues)\s*\(/g]);
    expect(findings).toEqual([]);
  });

  // @spec DATA-DOMAIN-004
  it('addBusinessHours returns the same deadline under two different system times, taking the current time only from its argument', async () => {
    const { addBusinessHours } = await import('../../src/domain/businessHours.js');
    // Monday 2026-09-28 10:00 New York (14:00Z) plus 3 business hours is 13:00 local (17:00Z).
    const results = underSystemTimes(() => asIso(addBusinessHours('2026-09-28T14:00:00.000Z', 3, NY_CALENDAR, NOW_ISO)));
    expect(results).toEqual(['2026-09-28T17:00:00.000Z', '2026-09-28T17:00:00.000Z']);
  });

  // @spec DATA-DOMAIN-004, DATA-DOMAIN-005
  it('buildConfigSnapshot returns the same snapshot under two different system times and stores takenAtIso verbatim', async () => {
    const { buildConfigSnapshot } = await import('../../src/domain/configSnapshot.js');
    const [first, second] = underSystemTimes(() => buildConfigSnapshot(structuredClone(DRAFT_CONFIG), 'CARE NETWORK', TAKEN_AT_ISO));
    expect(second).toEqual(first);
    expect(first.takenAtIso).toBe(TAKEN_AT_ISO);
    expect(first.configRevision).toBe('cfg-0123456789abcdef');
    expect(first.organizationName).toBe('CARE NETWORK');
  });

  // @spec DATA-DOMAIN-005
  it('buildConfigSnapshot generates no ID and draws no randomness: every ID in the result comes from its input', async () => {
    const { buildConfigSnapshot } = await import('../../src/domain/configSnapshot.js');
    const random = vi.spyOn(Math, 'random');
    const uuid = vi.spyOn(globalThis.crypto, 'randomUUID');
    const bytes = vi.spyOn(globalThis.crypto, 'getRandomValues');
    const input = structuredClone(DRAFT_CONFIG);
    const snapshot = buildConfigSnapshot(input, 'CARE NETWORK', TAKEN_AT_ISO);
    expect(random).not.toHaveBeenCalled();
    expect(uuid).not.toHaveBeenCalled();
    expect(bytes).not.toHaveBeenCalled();
    expect(snapshot).not.toHaveProperty('id');
    const inputStrings = stringsIn(input);
    const generated = [...stringsIn(snapshot)].filter((value) => ID_SHAPE_RE.test(value) && !inputStrings.has(value));
    expect(generated).toEqual([]);
    expect(snapshot.rubrics.map((r) => r.rubricId)).toEqual(['RUB-01JA4M2Q7X9K3T5V8B0C6D1E30', 'RUB-01JA4M2Q7X9K3T5V8B0C6D1E31']);
    expect(snapshot.offeredFlags.map((f) => f.flagId)).toEqual(['FLG-01JA4M2Q7X9K3T5V8B0C6D1E32']);
  });

  // @spec DATA-DOMAIN-004
  it.each([
    ['before the deadline', '2026-10-05T21:00:00.000Z'],
    ['after the deadline', '2026-10-07T15:00:00.000Z'],
  ])('every now-taking export gives the same answer for now as an ISO string and as epoch ms (%s)', async (_label, nowIso) => {
    const { addBusinessHours, businessHoursBetween } = await import('../../src/domain/businessHours.js');
    const sla = await import('../../src/domain/sla.js');
    const { buildOpenAttempt } = await import('../helpers/server/sla-close-fixtures.js');
    const attempt = buildOpenAttempt();
    const nowMs = Date.parse(nowIso);
    const answers = (now) => ({
      addBusinessHours: asIso(addBusinessHours('2026-09-28T14:00:00.000Z', 3, NY_CALENDAR, now)),
      businessHoursBetween: businessHoursBetween('2026-09-28T14:00:00.000Z', '2026-09-29T14:00:00.000Z', NY_CALENDAR, now),
      slaAttemptOutcome: sla.slaAttemptOutcome(attempt, now),
      attemptLiveState: sla.attemptLiveState(attempt, now),
      attemptElapsedBusinessHours: sla.attemptElapsedBusinessHours(attempt, now),
      isCountedForCompliance: sla.isCountedForCompliance(attempt, [attempt], now),
    });
    expect(answers(nowMs)).toEqual(answers(nowIso));
  });

  // @spec DATA-DOMAIN-005
  it('addBusinessHours draws no randomness', async () => {
    const { addBusinessHours } = await import('../../src/domain/businessHours.js');
    const random = vi.spyOn(Math, 'random');
    const bytes = vi.spyOn(globalThis.crypto, 'getRandomValues');
    asIso(addBusinessHours('2026-09-28T14:00:00.000Z', 12, NY_CALENDAR, NOW_ISO));
    expect(random).not.toHaveBeenCalled();
    expect(bytes).not.toHaveBeenCalled();
  });
});

describe('no presentation (DATA-DOMAIN-006)', () => {
  const COLOR_UTILITY = /(?:^|\s)(?:[a-z]+:)*(?:bg|text|border|ring|fill|stroke|from|via|to|outline|divide|accent|caret|decoration|shadow|placeholder)-(?:[a-z]+-)?(?:50|[1-9]00|950|white|black|transparent|current)(?:\/\d+)?(?=\s|$)/;
  const LAYOUT_UTILITY = /(?:^|\s)(?:[a-z]+:)*(?:rounded-(?:none|sm|md|lg|xl|2xl|3xl|full)|font-(?:thin|light|normal|medium|semibold|bold|extrabold)|text-(?:xs|sm|base|lg|xl|[2-9]xl)|p[xytrbl]?-\d+(?:\.5)?|m[xytrbl]?-\d+(?:\.5)?|gap-\d+|space-[xy]-\d+|[wh]-\d+(?:\.5)?|inline-flex|items-center|justify-(?:between|center|end|start)|ring-\d|border-[trblxy]?-?\d)(?=\s|$)/;

  // @spec DATA-DOMAIN-006
  it('holds no Tailwind class strings', () => {
    expect(findInStrings(DOMAIN_FILES, [COLOR_UTILITY, LAYOUT_UTILITY])).toEqual([]);
  });

  // @spec DATA-DOMAIN-006
  it('holds no colour values: no hex colours, rgb(), hsl(), oklch() or CSS custom properties', () => {
    const findings = findInStrings(DOMAIN_FILES, [
      /(?:^|[\s:(,])#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})(?![0-9a-zA-Z])/,
      /\b(?:rgba?|hsla?|oklch|oklab|lab|lch|color-mix)\s*\(/i,
      /\bvar\(\s*--/,
    ]);
    expect(findings).toEqual([]);
  });

  // @spec DATA-DOMAIN-006
  it('imports no icons or images and declares no tone, dot or className styling keys', () => {
    const importFindings = [];
    for (const f of DOMAIN_FILES) {
      for (const { specifier, index } of specifiersOf(f.noComments)) {
        if (/lucide|icon|@radix-ui|\.(?:svg|png|jpe?g|gif|webp|css)$/i.test(specifier)) {
          importFindings.push(`${f.rel}:${lineOf(f.source, index)}: ${specifier}`);
        }
      }
    }
    expect(importFindings).toEqual([]);
    expect(findInCode(DOMAIN_FILES, [/(?<![.\w$])(?:tone|dot|className|toneClass|dotClass|colorClass|icon)\s*:/g])).toEqual([]);
  });
});

describe('import specifiers (DATA-DOMAIN-007)', () => {
  // @spec DATA-DOMAIN-007
  it('uses only relative specifiers ending in .js, apart from the zod package', () => {
    const findings = [];
    for (const f of DOMAIN_FILES) {
      for (const { specifier, index } of specifiersOf(f.noComments)) {
        const relativeJs = /^\.\.?\//.test(specifier) && specifier.endsWith('.js');
        if (!relativeJs && specifier !== 'zod') findings.push(`${f.rel}:${lineOf(f.source, index)}: ${specifier}`);
      }
    }
    expect(findings).toEqual([]);
  });

  // @spec DATA-DOMAIN-007
  it('never uses the @/ alias and never imports through a computed specifier', () => {
    const aliasFindings = [];
    for (const f of DOMAIN_FILES) {
      for (const { specifier, index } of specifiersOf(f.noComments)) {
        if (specifier.startsWith('@/')) aliasFindings.push(`${f.rel}:${lineOf(f.source, index)}: ${specifier}`);
      }
    }
    expect(aliasFindings).toEqual([]);
    expect(findInCode(DOMAIN_FILES, [/\bimport\s*\(\s*(?!['"])/g])).toEqual([]);
  });
});

describe('lint enforcement (DATA-DOMAIN-010)', () => {
  const ESLINT_CONFIG = path.join(ROOT, 'eslint.config.js');

  async function domainBlock() {
    expect(existsSync(ESLINT_CONFIG), 'eslint.config.js at the repository root').toBe(true);
    const mod = await import(pathToFileURL(ESLINT_CONFIG).href);
    const config = await mod.default;
    const blocks = Array.isArray(config) ? config.flat(Infinity) : [config];
    return blocks.find(
      (block) =>
        block &&
        Array.isArray(block.files) &&
        block.files.flat().some((glob) => typeof glob === 'string' && glob.replace(/^\.\//, '').startsWith('src/domain')),
    );
  }

  function severityOf(entry) {
    const level = Array.isArray(entry) ? entry[0] : entry;
    return level === 2 || level === 'error' ? 'error' : String(level);
  }

  // @spec DATA-DOMAIN-010
  it('declares a flat-config block for src/domain whose restriction rules are errors and name every forbidden pattern', async () => {
    const block = await domainBlock();
    expect(block, 'a config block whose files glob starts with src/domain').toBeTruthy();
    const restrictionRules = Object.entries(block.rules ?? {}).filter(([name]) => name.startsWith('no-restricted-'));
    expect(restrictionRules.length).toBeGreaterThan(0);
    for (const [name, entry] of restrictionRules) expect([name, severityOf(entry)]).toEqual([name, 'error']);
    const text = JSON.stringify(restrictionRules);
    for (const needle of ['react', 'fs', 'window', 'document', 'fetch', 'process', 'Date', 'now', 'random', '@/']) {
      expect(text.includes(needle), `the src/domain restrictions mention ${needle}`).toBe(true);
    }
  });

  const PROBES = [
    ['a React import', "import React from 'react';\nexport const r = React;\n"],
    ['a node:fs import', "import { readFileSync } from 'node:fs';\nexport const r = readFileSync;\n"],
    ['window access', 'export const w = () => window.location.href;\n'],
    ['document access', 'export const d = () => document.title;\n'],
    ['a fetch call', 'export const f = (url) => fetch(url);\n'],
    ['process.env access', 'export const e = () => process.env.NODE_ENV;\n'],
    ['an argument-less new Date()', 'export const t = () => new Date();\n'],
    ['Date.now()', 'export const t = () => Date.now();\n'],
    ['Math.random()', 'export const r = () => Math.random();\n'],
    ['the @/ alias', "import { isProgramCode } from '@/domain/ids.js';\nexport const p = isProgramCode;\n"],
  ];

  let eslint = null;
  // ESLint's cold import and first lint can exceed the 5 s default under full-suite load; the timeout changes no assertion.
  const ESLINT_PROBE_TIMEOUT_MS = 30_000;

  async function lintDomainText(text) {
    if (!eslint) {
      const { ESLint } = await import('eslint');
      eslint = new ESLint({ cwd: ROOT });
    }
    const [result] = await eslint.lintText(text, { filePath: path.join(DOMAIN_DIR, '__purity_probe__.js') });
    return result.messages;
  }

  // @spec DATA-DOMAIN-010
  it.each(PROBES)('reports an error for %s in a src/domain file', async (_label, text) => {
    const messages = await lintDomainText(text);
    expect(messages.filter((m) => m.fatal)).toEqual([]);
    expect(messages.filter((m) => m.severity === 2).length).toBeGreaterThan(0);
  }, ESLINT_PROBE_TIMEOUT_MS);

  // @spec DATA-DOMAIN-010, DATA-DOMAIN-004
  it('reports no error for a function that receives the current time as its argument', async () => {
    const messages = await lintDomainText('export function at(now) {\n  return new Date(now).toISOString();\n}\n');
    expect(messages.filter((m) => m.severity === 2)).toEqual([]);
  }, ESLINT_PROBE_TIMEOUT_MS);

  // @spec DATA-DOMAIN-010
  it('the src/domain files themselves pass that lint configuration with no error', async () => {
    if (!eslint) {
      const { ESLint } = await import('eslint');
      eslint = new ESLint({ cwd: ROOT });
    }
    const results = await eslint.lintFiles(['src/domain/**/*.js']);
    expect(results.length).toBeGreaterThan(0);
    const errors = results.flatMap((r) => r.messages.filter((m) => m.severity === 2 || m.fatal).map((m) => `${path.relative(ROOT, r.filePath)}:${m.line} ${m.ruleId ?? ''} ${m.message}`));
    expect(errors).toEqual([]);
  }, 120_000);

  // @spec DATA-DOMAIN-010
  it('the purity scanner of this file sees code through comments, strings, templates and regex literals', () => {
    const sample = [
      "const a = '// Date.now() in a string';",
      '// Date.now() in a comment',
      "const r = /['\"]/g; const b = x / 2;",
      "const s = `text ${ { k: '#ffffff' }.k } more`;",
      'Date.now();',
    ].join('\n');
    const scanned = scanSource(sample);
    expect(scanned.code.length).toBe(sample.length);
    expect([...scanned.code.matchAll(/\bDate\s*\.\s*now\b/g)].map((m) => lineOf(sample, m.index))).toEqual([5]);
    expect(scanned.strings.map((s) => s.value)).toEqual(['// Date.now() in a string', 'text ', '#ffffff', ' more']);
  });
});
