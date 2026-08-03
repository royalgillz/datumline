// Playwright global setup: waits until the Groundline dev server answers on
// http://localhost:5174/, then requests the development routes once (the
// design-system gallery and the shell preview) so Vite's dependency
// optimizer and first transforms finish before the test workers start.
//
// A cold Vite dev server holds module requests while it optimizes
// dependencies; when every worker opens a page at once against it, those
// held requests can outlast a navigation timeout, and the test fails on the
// timeout instead of on the behaviour it checks. Warming failures are logged,
// never thrown: the tests themselves report a server that cannot serve.
// First it prunes .e2e-store/backups to the newest three backups of each file
// and kind, since every run reseeds the disposable store.
// @spec UI-DS-BUILD-026, DATA-SEAM-018
import { chromium } from '@playwright/test';

import { pruneE2eBackups } from './helpers/prune-backups.js';
import warmDevServer from './helpers/warm-dev-server.js';

const BASE_URL = 'http://localhost:5174/';
const E2E_BACKUPS = '.e2e-store/backups';
const READY_TIMEOUT_MS = 120000;
const POLL_INTERVAL_MS = 500;

async function waitForServer(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const response = await fetch(url);
      if (response.ok) return true;
    } catch {
      // not listening yet
    }
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
}

/**
 * Launches the one Chromium browser server every worker connects to
 * (playwright.config.js `use.connectOptions`), publishes its endpoint in
 * GL_PW_BROWSER_WS_ENDPOINT, which the workers inherit, and returns the
 * teardown that closes it.
 * @spec DATA-SEAM-016
 */
export async function launchSharedBrowser() {
  // An IPv4 loopback address: the workers' connections never wait on resolving localhost.
  const server = await chromium.launchServer({ host: '127.0.0.1' });
  process.env.GL_PW_BROWSER_WS_ENDPOINT = server.wsEndpoint();
  return async () => {
    await server.close();
  };
}

export default async function globalSetup(config) {
  // Keeps the newest few backups of the disposable store (DATA-SEAM-018).
  await pruneE2eBackups(E2E_BACKUPS).catch((error) => console.warn(`[global-setup] backup prune failed: ${error.message}`));
  const ready = await waitForServer(BASE_URL, READY_TIMEOUT_MS);
  if (!ready) {
    console.warn(`[global-setup] ${BASE_URL} did not answer within ${READY_TIMEOUT_MS / 1000} s`);
  } else {
    // Loads "/", "#/dev/gallery" and "#/dev/shell?role=administrator" in a
    // browser, one after the other, waiting for the network to go idle.
    await warmDevServer(config);
  }
  return launchSharedBrowser();
}
