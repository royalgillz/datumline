// @vitest-environment node
//
// The API server's keep-alive (data-platform design, Decisions row "Dev proxy connections"):
// the server keeps an idle keep-alive connection for 30 s, so the development proxy agent,
// which closes an idle connection after 4 s, always closes first, even while its process runs
// seconds late under load. Node's default 5 s left a one-second margin, and a full browser run
// saw the server close first and the proxy answer 502. Test data only.
// Vitest project 'api' (node environment).

import http from 'node:http';

import { afterEach, describe, expect, it } from 'vitest';

import { KEEP_ALIVE_TIMEOUT_MS } from '../../../server/server.js';
import { closeAllTestServers, startTestServer } from '../../helpers/server/test-server.js';

afterEach(async () => {
  await closeAllTestServers();
});

/** GET path on the agent; resolves with the status and the socket the request went out on. */
function get(url, path, agent) {
  return new Promise((resolve, reject) => {
    const req = http.get(`${url}${path}`, { agent }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode, socket: req.socket }));
    });
    req.on('error', reject);
  });
}

describe('API server keep-alive', () => {
  // @spec DATA-BUILD-027
  it('keeps an idle keep-alive connection open past 5 s, so a second request reuses it', async () => {
    const server = await startTestServer();
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    try {
      const first = await get(server.url, '/api/health', agent);
      expect(first.status).toBe(200);
      // Past Node's default 5 s keep-alive, which would have closed the idle connection by now.
      await new Promise((resolve) => setTimeout(resolve, 6000));
      const second = await get(server.url, '/api/health', agent);
      expect(second.status).toBe(200);
      expect(second.socket).toBe(first.socket);
    } finally {
      agent.destroy();
    }
  }, 20_000);

  // @spec DATA-BUILD-026, DATA-BUILD-027
  it('keeps idle connections 30 s, well past the development proxy agent idle timeout', async () => {
    expect(KEEP_ALIVE_TIMEOUT_MS).toBe(30000);
    const web = (await import('../../../vite.web.config.js')).default;
    const config = typeof web === 'function' ? await web({ command: 'serve', mode: 'development' }) : web;
    const timeout = config.server.proxy['/api'].agent.options.timeout;
    expect(timeout).toBe(4000);
    expect(timeout).toBeLessThanOrEqual(KEEP_ALIVE_TIMEOUT_MS - 10_000);
  });
});
