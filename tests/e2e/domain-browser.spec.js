// The browser half of the shared domain module's packaging and determinism
// rules (data-platform design, Shared Domain Module: "one ESM module imported
// by Vite in the browser and by Node on the server", purity rule 5 "the same
// inputs give the same outputs in browser and server").
//
// The Node half lives in tests/domain/purity.test.js (plain-Node import of
// every file) and tests/domain/determinism.test.js (goldens under two host
// time zones). This file loads the same files through the Groundline Vite dev
// server in Chromium:
//   - every code file under src/domain imports in the page through its
//     root-absolute /src/domain/... path, with the same export names a plain
//     Node import gives (DATA-DOMAIN-001);
//   - computeGoldens (tests/helpers/domain-goldens.js), run in the page on the
//     modules Vite serves, returns exactly GOLDEN and exactly what the Node
//     process returns, with the browser in two time zones (DATA-DOMAIN-008).
//
// Test data only: no record holds PHI.
// @spec DATA-DOMAIN-001, DATA-DOMAIN-008
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { expect, test } from '@playwright/test';

import { computeGoldens, GOLDEN, MODULE_FILES } from '../helpers/domain-goldens.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DOMAIN_DIR = path.join(ROOT, 'src', 'domain');

/** Every .js file under src/domain, as paths relative to src/domain with forward slashes, sorted. */
function domainFiles(dir = DOMAIN_DIR) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...domainFiles(full));
    else if (name.endsWith('.js')) out.push(path.relative(DOMAIN_DIR, full).split(path.sep).join('/'));
  }
  return out.sort();
}

/**
 * Runs `fn(arg)` in the page. A cold Vite dev server may reload the page once
 * while it optimizes a newly seen dependency (zod), which destroys the
 * execution context; the call is then made again on the reloaded page.
 */
async function evaluateSettled(page, fn, arg) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await page.evaluate(fn, arg);
    } catch (error) {
      const reloaded = /Execution context was destroyed|navigation|Target closed/i.test(String(error?.message ?? error));
      if (!reloaded || attempt >= 3) throw error;
      await page.waitForLoadState('load');
    }
  }
}

/** Imports the given src/domain files in the page through the Vite dev server. */
function importInPage(page, rels) {
  return evaluateSettled(page, async (files) => {
    const imported = [];
    const failed = [];
    for (const rel of files) {
      try {
        const mod = await import(`/src/domain/${rel}`);
        imported.push({ file: rel, exports: Object.keys(mod).sort() });
      } catch (error) {
        failed.push({ file: rel, message: String((error && error.message) || error) });
      }
    }
    return { imported, failed };
  }, rels);
}

test.describe('the shared domain module in the browser (DATA-DOMAIN-001)', () => {
  // @spec DATA-DOMAIN-001
  test('Vite serves every src/domain file to the browser, which imports it with the same exports as Node', async ({ page }) => {
    const files = domainFiles();
    expect(files).toEqual(expect.arrayContaining(['capabilities.js', 'scoring.js', 'classification.js', 'businessHours.js', 'calendars.js', 'schemas/master-data.js']));

    await page.goto('/');
    const { imported, failed } = await importInPage(page, files);

    expect(failed).toEqual([]);
    expect(imported.map((entry) => entry.file)).toEqual(files);
    expect(imported.filter((entry) => entry.exports.length === 0).map((entry) => entry.file)).toEqual([]);

    // The same module: the browser sees exactly the export names a plain Node
    // import of the same file gives.
    for (const { file, exports } of imported) {
      const nodeModule = await import(pathToFileURL(path.join(DOMAIN_DIR, file)).href);
      expect(exports, file).toEqual(Object.keys(nodeModule).sort());
    }
  });
});

for (const timezoneId of ['Asia/Karachi', 'America/Los_Angeles']) {
  test.describe(`golden values in Chromium with the browser in ${timezoneId} (DATA-DOMAIN-008)`, () => {
    test.use({ timezoneId });

    // @spec DATA-DOMAIN-008
    test('computeGoldens on the modules Vite serves returns GOLDEN, the same values as in Node', async ({ page }) => {
      await page.goto('/');
      // Imports the four modules through Vite into the page, then runs
      // computeGoldens on them; both steps run again if Vite reloaded the
      // page in between.
      let inBrowser = null;
      for (let attempt = 1; inBrowser === null; attempt += 1) {
        const zone = await evaluateSettled(page, async (files) => {
          const modules = {};
          for (const [name, file] of Object.entries(files)) modules[name] = await import(`/src/domain/${file}`);
          globalThis.__groundlineDomain = modules;
          return Intl.DateTimeFormat().resolvedOptions().timeZone;
        }, MODULE_FILES);
        expect(zone).toBe(timezoneId);
        try {
          inBrowser = await page.evaluate(computeGoldens);
        } catch (error) {
          if (attempt >= 3) throw error;
          await page.waitForLoadState('load');
        }
      }
      const { hostOffsetMinutes: _offset, hostTimeZone, ...browserValues } = inBrowser;
      expect(hostTimeZone).toBe(timezoneId);
      expect(browserValues).toEqual(GOLDEN);

      const nodeModules = {};
      for (const [name, file] of Object.entries(MODULE_FILES)) {
        nodeModules[name] = await import(pathToFileURL(path.join(DOMAIN_DIR, file)).href);
      }
      const { hostOffsetMinutes: _nodeOffset, hostTimeZone: _nodeZone, ...nodeValues } = JSON.parse(JSON.stringify(await computeGoldens(nodeModules)));
      expect(browserValues).toEqual(nodeValues);
    });
  });
}
