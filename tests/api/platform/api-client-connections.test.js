// @vitest-environment node
//
// The API test client's connections (data-platform design, Test seams: API
// test client; DATA-SEAM-015): each request gets a connection of its own,
// sent with `Connection: keep-alive`, and the client closes that connection
// once the response has ended, so the server never closes a connection right
// after writing a response. On the development machine a server-closed
// connection sometimes loses the tail of a response over 64 KB and is reset
// after about 19 s.
//
// The server here is a plain node:http server, so the test sees the
// connection exactly as the client leaves it. Test data only.
// Vitest project 'api' (node environment).

import http from 'node:http';
import net from 'node:net';

import { afterEach, describe, expect, it } from 'vitest';

import { createApiClient, sendRequest } from '../../helpers/server/api-client.js';

const LARGE_BODY = JSON.stringify({ data: 'x'.repeat(200_000) });

let server = null;
let rawServer = null;

afterEach(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    server = null;
  }
  if (rawServer) {
    await new Promise((resolve) => rawServer.close(resolve));
    rawServer = null;
  }
});

/** Starts a server answering every request with `body`; records each request and how its socket ended. */
async function startServer(body = '{"ok":true}') {
  const seen = [];
  server = http.createServer((req, res) => {
    const entry = { connection: req.headers.connection, socket: req.socket, clientEnded: false, serverEnded: false };
    req.socket.once('end', () => {
      entry.clientEnded = true;
    });
    seen.push(entry);
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Length', Buffer.byteLength(body));
    res.end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, seen };
}

describe('API test client connections', () => {
  // @spec DATA-SEAM-015
  it('sends each request on its own connection with Connection: keep-alive and closes it after the response', async () => {
    const { url, seen } = await startServer();
    const client = createApiClient(url, { userId: 'USR-TEST' });

    const first = await client.get('/a');
    const second = await client.post('/b', { value: 1 });

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(seen.map((s) => s.connection)).toEqual(['keep-alive', 'keep-alive']);
    expect(seen[0].socket).not.toBe(seen[1].socket);
    // The server keeps each connection open after its response; the client closes it.
    expect(first.headers.connection).toBe('keep-alive');
    await expect.poll(() => seen.map((s) => s.clientEnded), { timeout: 2_000 }).toEqual([true, true]);
  });

  // @spec DATA-SEAM-015
  it('closes the connection itself when the response fails, while the server keeps it open', async () => {
    // A raw socket server that answers with a malformed chunked body and never closes its side.
    const seen = [];
    rawServer = net.createServer((socket) => {
      const entry = { clientEnded: false };
      seen.push(entry);
      socket.on('error', () => {});
      socket.on('end', () => {
        entry.clientEnded = true;
        socket.destroy();
      });
      socket.once('data', () => {
        socket.write('HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\nzz\r\n');
      });
    });
    await new Promise((resolve) => rawServer.listen(0, '127.0.0.1', resolve));

    await expect(sendRequest(`http://127.0.0.1:${rawServer.address().port}`, 'GET', '/broken')).rejects.toThrow();
    expect(seen).toHaveLength(1);
    await expect.poll(() => seen[0].clientEnded, { timeout: 2_000 }).toBe(true);
  });

  // @spec DATA-SEAM-015
  it('receives every byte of responses larger than 64 KB, one after another', async () => {
    const { url } = await startServer(LARGE_BODY);

    for (let i = 0; i < 40; i += 1) {
      const res = await sendRequest(url, 'GET', '/large');
      expect(res.status).toBe(200);
      expect(res.text.length).toBe(LARGE_BODY.length);
    }
  }, 60_000);
});
