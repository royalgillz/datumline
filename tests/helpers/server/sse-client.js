// Server-Sent Events client for live-update tests (GET /api/events).
// Built on node:http so a test can send Last-Event-ID and the stub session
// header, and read every event, including `resync` and `heartbeat`.
// @spec DATA-LIVE-001, DATA-LIVE-002, DATA-LIVE-003, DATA-LIVE-017

import http from 'node:http';

/**
 * Parses SSE text into events. Only complete events (ended by a blank line)
 * are returned. `data` is parsed JSON when it is valid JSON, otherwise the
 * raw string; `event` defaults to "message"; `id` is null when the event has none.
 * @param {string} text
 * @returns {{ id: string | null, event: string, data: any }[]}
 */
export function parseSseChunk(text) {
  return splitSseBuffer(text).events;
}

/**
 * Splits a growing buffer into complete events and the unfinished rest.
 * @param {string} buffer
 */
export function splitSseBuffer(buffer) {
  const normalized = buffer.replace(/\r\n?/g, '\n');
  const blocks = normalized.split('\n\n');
  const rest = blocks.pop();
  const events = [];
  for (const block of blocks) {
    const event = parseBlock(block);
    if (event) events.push(event);
  }
  return { events, rest };
}

function parseBlock(block) {
  let id = null;
  let event = 'message';
  const data = [];
  let sawField = false;
  for (const line of block.split('\n')) {
    if (line === '' || line.startsWith(':')) continue;
    const colon = line.indexOf(':');
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'id') id = value;
    else if (field === 'event') event = value;
    else if (field === 'data') data.push(value);
    else continue;
    sawField = true;
  }
  if (!sawField || data.length === 0) return null;
  const dataText = data.join('\n');
  let parsed = dataText;
  try {
    parsed = JSON.parse(dataText);
  } catch {
    // not JSON: keep the string
  }
  return { id, event, data: parsed };
}

/**
 * Opens an event stream. Resolves when the response headers arrive.
 * A non-stream response (an error envelope) is read in full into response.body.
 * @param {string} url full URL, including ?expectedUserId=
 * @param {{ headers?: object, lastEventId?: string }} [options]
 */
export function openEventStream(url, { headers = {}, lastEventId } = {}) {
  const events = [];
  const waiters = new Set();
  const consumed = new Set();
  let ended = false;
  let endError = null;
  let req;
  let res;

  function settleWaiters() {
    for (const waiter of [...waiters]) {
      const found = waiter.find();
      if (found) {
        waiters.delete(waiter);
        clearTimeout(waiter.timer);
        waiter.resolve(found);
      } else if (ended) {
        waiters.delete(waiter);
        clearTimeout(waiter.timer);
        waiter.reject(endError ?? new Error(`The event stream closed before ${waiter.label}.`));
      }
    }
  }

  function wait(label, find, timeoutMs) {
    const found = find();
    if (found) return Promise.resolve(found);
    if (ended) return Promise.reject(endError ?? new Error(`The event stream closed before ${label}.`));
    return new Promise((resolve, reject) => {
      const waiter = { label, find, resolve, reject, timer: null };
      waiter.timer = setTimeout(() => {
        waiters.delete(waiter);
        reject(new Error(`Timed out after ${timeoutMs} ms waiting for ${label}. Received: ${events.map((e) => e.event).join(', ') || 'nothing'}.`));
      }, timeoutMs);
      waiters.add(waiter);
    });
  }

  /** The next not yet consumed event with this name. */
  function next(name, timeoutMs = 2000) {
    return wait(`event "${name}"`, () => {
      const index = events.findIndex((e, i) => !consumed.has(i) && e.event === name);
      if (index < 0) return null;
      consumed.add(index);
      return events[index];
    }, timeoutMs);
  }

  /** The first event, received so far or later, matching pred (not consumed). */
  function waitFor(pred, timeoutMs = 2000) {
    return wait('a matching event', () => events.find(pred) ?? null, timeoutMs);
  }

  function close() {
    ended = true;
    req?.destroy();
    res?.destroy();
    settleWaiters();
  }

  const requestHeaders = { Accept: 'text/event-stream', ...headers };
  if (lastEventId !== undefined) requestHeaders['Last-Event-ID'] = lastEventId;

  return new Promise((resolve, reject) => {
    req = http.request(new URL(url), { method: 'GET', headers: requestHeaders, agent: false }, (response) => {
      res = response;
      const info = { status: response.statusCode, headers: { ...response.headers }, body: null };
      const isStream = /text\/event-stream/i.test(response.headers['content-type'] ?? '');
      response.setEncoding('utf8');
      if (!isStream) {
        let text = '';
        response.on('data', (chunk) => {
          text += chunk;
        });
        response.on('end', () => {
          try {
            info.body = JSON.parse(text);
          } catch {
            info.body = text;
          }
          ended = true;
          resolve({ response: info, events, next, waitFor, close });
        });
        return;
      }
      let buffer = '';
      response.on('data', (chunk) => {
        buffer += chunk;
        const { events: complete, rest } = splitSseBuffer(buffer);
        buffer = rest;
        events.push(...complete);
        settleWaiters();
      });
      response.on('end', () => {
        ended = true;
        settleWaiters();
      });
      response.on('error', (error) => {
        endError = error;
        ended = true;
        settleWaiters();
      });
      resolve({ response: info, events, next, waitFor, close });
    });
    req.on('error', (error) => {
      if (res) {
        endError = ended ? endError : error;
        ended = true;
        settleWaiters();
        return;
      }
      reject(error);
    });
    req.end();
  });
}
