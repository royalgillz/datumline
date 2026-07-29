// The Groundline server entry point (data-platform design: Module Map
// `server/main.js`; Test seams "In-process server" and "Shutdown").
//
// main.js only builds createServer's options from the environment: the
// config (loadConfig), the clock (GL_CLOCK_OFFSET_MS and GL_CLOCK_FROZEN_ISO,
// honored under DATA-JOB-014's conditions inside loadConfig), the logger on
// that clock, and the production components. It closes the server on SIGINT
// and SIGTERM.
// @spec DATA-SEAM-001, DATA-SEAM-002, DATA-SEAM-008, DATA-BUILD-001

import { createClock } from './clock.js';
import { PRODUCTION_COMPONENTS } from './components/index.js';
import { loadConfig } from './config.js';
import { createLogger } from './logger.js';
import { createServer } from './server.js';

// Until the configuration is read there is no server clock; a failure that
// early is logged on a clock without offset.
let logger = createLogger({ clock: createClock({}) });

async function main() {
  const config = loadConfig(process.env);
  const clock = createClock({ offsetMs: config.clockOffsetMs, frozenIso: config.clockFrozenIso });
  // DATA-SEAM-002: log lines carry the server clock's time.
  logger = createLogger({ clock });
  const server = await createServer({ config, components: PRODUCTION_COMPONENTS, clock, logger });
  logger.info(`Groundline server listening on ${server.url}.`, { details: { url: server.url, appVersion: config.appVersion } });

  let closing = null;
  function shutdown(signal) {
    if (closing) return closing;
    logger.info(`Received ${signal}. Closing the Groundline server.`, { details: { signal } });
    closing = server
      .close()
      .then(() => {
        process.exitCode = 0;
      })
      .catch((error) => {
        logger.error('The Groundline server did not close cleanly.', { details: { message: String(error?.message ?? error) } });
        process.exitCode = 1;
      });
    return closing;
  }
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((error) => {
  logger.error('The Groundline server could not start.', { details: { message: String(error?.message ?? error) } });
  process.exitCode = 1;
});
