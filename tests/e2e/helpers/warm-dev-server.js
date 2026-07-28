// Playwright global setup: warms the Groundline dev server before the test
// workers start. Playwright starts the webServer first, then this setup.
//
// A cold Vite dev server holds the requests for optimized dependencies until
// its first crawl of the import graph settles. When every worker opens a page
// at once against a cold server, those held requests can outlast the 30 s test
// timeout, and page.goto fails with a timeout or a detached frame instead of
// the assertion the test is about. One sequential pass over the entry and the
// development routes lets the crawl finish first. Failures here are logged,
// never thrown: the tests themselves report a server that cannot serve.
// @spec UI-DS-BUILD-026
import { chromium } from '@playwright/test';

const WARM_ROUTES = ['/', '/#/dev/gallery', '/#/dev/shell?role=administrator'];
const WARM_TIMEOUT_MS = 120000;

export default async function warmDevServer(config) {
  const baseURL = config.projects[0]?.use?.baseURL ?? 'http://localhost:5174';
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    for (const route of WARM_ROUTES) {
      try {
        await page.goto(new URL(route, baseURL).href, { timeout: WARM_TIMEOUT_MS });
        await page.waitForLoadState('networkidle', { timeout: WARM_TIMEOUT_MS });
      } catch (error) {
        console.warn(`[warm-dev-server] ${route}: ${String(error.message).split('\n')[0]}`);
      }
    }
  } finally {
    await browser.close();
  }
}
