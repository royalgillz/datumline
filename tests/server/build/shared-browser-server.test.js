// @vitest-environment node
//
// The Playwright shared browser server (data-platform design, Test seams:
// Browser tests; DATA-SEAM-016): the global setup launches one Chromium
// browser server on 127.0.0.1, publishes its endpoint in
// GL_PW_BROWSER_WS_ENDPOINT, and the teardown it returns closes it. The
// worker side (use.connectOptions, one context per test) is checked in
// tests/e2e/shared-browser.spec.js. Vitest project 'server'.

import { afterEach, describe, expect, it } from 'vitest';
import { chromium } from '@playwright/test';

import { launchSharedBrowser } from '../../e2e/global-setup.js';

const saved = process.env.GL_PW_BROWSER_WS_ENDPOINT;

afterEach(() => {
  if (saved === undefined) delete process.env.GL_PW_BROWSER_WS_ENDPOINT;
  else process.env.GL_PW_BROWSER_WS_ENDPOINT = saved;
});

describe('shared Playwright browser server', () => {
  // @spec DATA-SEAM-016
  it('launches one Chromium server on 127.0.0.1, publishes its endpoint, and the teardown closes it', async () => {
    delete process.env.GL_PW_BROWSER_WS_ENDPOINT;
    const teardown = await launchSharedBrowser();
    const endpoint = process.env.GL_PW_BROWSER_WS_ENDPOINT;
    try {
      expect(endpoint).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\//);
      const browser = await chromium.connect(endpoint);
      expect(browser.isConnected()).toBe(true);
      expect(browser.browserType().name()).toBe('chromium');
      await browser.close();
    } finally {
      await teardown();
    }
    await expect(chromium.connect(endpoint, { timeout: 5_000 })).rejects.toThrow();
  }, 60_000);
});
