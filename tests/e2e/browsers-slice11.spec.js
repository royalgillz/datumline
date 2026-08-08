// The WebKit and Firefox passes over the slice-11 screens (build slice 11,
// sub-slice 11b, area B14; decision G287). The engines are the Firefox and
// WebKit builds Playwright already installed for earlier slices (Firefox 157,
// WebKit 27.2), so the pass needs no browser install.
//
// UI-DS-BUILD-014 names the supported browsers: current Chrome and Edge
// (Chromium, the suite's own project, which runs crawl-slice11.spec.js),
// Safari 16.4 and later (WebKit) and Firefox 128 and later. In each engine,
// at or above those versions, signed in through the real sign-in screen
// (helpers/sessions.js), the slice-11 crawl runs for the QA Lead and the
// Administrator: the Reports list, the seeded report pages (latest version
// and version 1, at 1280 and 390 px), the builder with its preview, and the
// export dialogs on a report page and a drill page, with one h1 on each
// screen and no console error or page error. The crawl sends no write.
//
// The suite's Chromium project connects to the one shared Chromium browser
// server, so each test launches its own WebKit or Firefox browser through
// Playwright's browser types and closes it at the end, as
// browsers-slice3.spec.js to browsers-slice6.spec.js do. A missing engine
// fails the launch, which is the intended signal.
//
// DATA-BUILD-011 is a close-only citation (G256). Test data only: the
// accounts are the fictional ones in START-HERE.txt.
import { expect, firefox, test, webkit } from '@playwright/test';

import { closeOverlays, openVisit, seededDefinitions, slice11Visits } from './helpers/report-flow.js';
import { signInAs } from './helpers/sessions.js';

const ENGINES = Object.freeze([
  // WebKit's version is the Safari release it tracks.
  { name: 'webkit', type: webkit, minimum: [16, 4] },
  { name: 'firefox', type: firefox, minimum: [128, 0] },
]);

/** Whether a "major.minor..." version string is at least [major, minor]. */
function atLeast(version, [major, minor]) {
  const [a = 0, b = 0] = String(version).split('.').map((part) => Number.parseInt(part, 10));
  return a > major || (a === major && b >= minor);
}

for (const engine of ENGINES) {
  test.describe(`${engine.name} pass: the slice-11 screens`, () => {
    // @spec UI-DS-BUILD-014, DATA-BUILD-011
    test(`the QA Lead and the Administrator open the report screens and export dialogs in ${engine.name} with no console error`, async () => {
      test.setTimeout(600_000);
      const browser = await engine.type.launch();
      try {
        expect(atLeast(browser.version(), engine.minimum), `${engine.name} ${browser.version()} is at least ${engine.minimum.join('.')}`).toBe(true);
        const admin = await signInAs(browser, 'administrator');
        const seeded = await seededDefinitions(admin.page.request);
        const lead = await signInAs(browser, 'qa_lead');
        for (const [role, session] of [['qa_lead', lead], ['administrator', admin]]) {
          // The signed-out session check before sign-in answers 401, which WebKit logs; watch the screens only.
          const visits = slice11Visits(role, seeded).filter((v) => v.dialog !== 'export' || v.hash.startsWith('#/reports'));
          for (const visit of visits) {
            const label = `${engine.name} ${role} ${visit.viewport.width}px ${visit.hash}${visit.drillFrom ? ' > drill' : ''}${visit.dialog ? ` + ${visit.dialog} dialog` : ''}`;
            await closeOverlays(session.page);
            session.watch.reset();
            await openVisit(session.page, visit);
            expect.soft(await session.page.locator('h1').count(), `${label}: exactly one h1`).toBe(1);
            expect.soft([...session.watch.consoleErrors], `${label}: console errors`).toEqual([]);
          }
        }
      } finally {
        await browser.close();
      }
    });
  });
}
