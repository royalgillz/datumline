// The Playwright test seam for page loads (data-platform design, Test seams:
// Browser tests): the global setup launches one Chromium browser server and
// every worker connects to it, so a run with two workers drives one Chromium
// process holding one browser context per test instead of one Chromium
// process per worker. On the development machine, two or more Chromium
// processes loading pages at once stall loopback connections for 10 s steps,
// which showed up as page-load timeouts in the crawl and the gallery tests.
// @spec DATA-SEAM-016
import { test, expect } from '@playwright/test';

test.describe('shared browser', () => {
  // @spec DATA-SEAM-016
  test('every worker connects to the one Chromium browser server the global setup launched', async ({ browser, page }, testInfo) => {
    const endpoint = process.env.GL_PW_BROWSER_WS_ENDPOINT;
    expect(endpoint, 'the global setup publishes the browser server endpoint').toMatch(/^ws:\/\/127\.0\.0\.1:\d+\//);
    expect(testInfo.project.use.connectOptions?.wsEndpoint).toBe(endpoint);
    expect(browser.isConnected()).toBe(true);
    expect(browser.browserType().name()).toBe('chromium');

    // Each test gets its own context in that browser: during a test, the worker's connection holds that one context only.
    expect(browser.contexts()).toHaveLength(1);
    expect(browser.contexts()[0]).toBe(page.context());
    await page.goto('/');
    expect(await page.evaluate(() => navigator.userAgent)).toMatch(/Chrome\//);
  });
});

test.describe('a browser context per test', () => {
  // Serial, so both tests run in one worker on one connection.
  test.describe.configure({ mode: 'serial' });
  let firstContext = null;

  // @spec DATA-SEAM-016
  test('the first test holds its own context', async ({ browser, page }) => {
    firstContext = page.context();
    expect(browser.contexts()).toHaveLength(1);
    expect(browser.contexts()[0]).toBe(firstContext);
  });

  // @spec DATA-SEAM-016
  test('the next test in the same worker gets a new context, and the first one is closed', async ({ browser, page }) => {
    expect(firstContext).not.toBeNull();
    expect(page.context()).not.toBe(firstContext);
    expect(browser.contexts()).toHaveLength(1);
    expect(browser.contexts()[0]).toBe(page.context());
  });
});
