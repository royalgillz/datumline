// The transport steps of the request pipeline (data-platform design, Module
// Map: server/http/request-context.js; API Conventions; Check order steps 1
// to 4).
//
//   requestContext()   request ID and the X-Request-Id response header
//   bodyLimit(1 MB)    step 1: 413 PAYLOAD_TOO_LARGE
//   requireJson()      step 2: 415 UNSUPPORTED_MEDIA_TYPE on mutating requests
//   parseJson()        step 3: 400 MALFORMED_REQUEST
//   (origin.js)        step 4: 403 ORIGIN_REJECTED
//
// transportChecks() returns these in check order, so the assembly mounts the
// transport checks in one call before the public routes and the session.

import { webcrypto } from 'node:crypto';

import { createClock } from '../clock.js';
import { createUlid } from '../repo/ulid.js';
import { AppError } from './errors.js';
import { isMutating, originCheck } from './origin.js';

/** The request body limit: 1 MB. */
export const BODY_LIMIT_BYTES = 1024 * 1024;

const CLIENT_REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const BOM = '﻿';

/**
 * Middleware setting req.requestId and the X-Request-Id header: the client's
 * X-Request-Id when it matches ^[A-Za-z0-9._:-]{1,128}$, otherwise a new ULID.
 * @param {{ clock?: { nowMs(): number }, random?: (typedArray: ArrayBufferView) => ArrayBufferView }} [options]
 * @spec DATA-API-024, DATA-API-037, DATA-ERR-008
 */
export function requestContext({ clock, random } = {}) {
  const ulid = createUlid({ random: random ?? ((typedArray) => webcrypto.getRandomValues(typedArray)) });
  // DATA-SEAM-002: the time comes from the server clock (createApp passes it).
  const source = clock ?? createClock({});
  const nowMs = () => source.nowMs();
  return function requestContextMiddleware(req, res, next) {
    const sent = req.headers['x-request-id'];
    const requestId = typeof sent === 'string' && CLIENT_REQUEST_ID.test(sent) ? sent : ulid.next(nowMs());
    req.requestId = requestId;
    res.locals.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);
    next();
  };
}

function hasBody(req) {
  const length = req.headers['content-length'];
  if (length !== undefined) return Number(length) > 0;
  return req.headers['transfer-encoding'] !== undefined;
}

function payloadTooLarge(limitBytes) {
  return new AppError({
    code: 'PAYLOAD_TOO_LARGE',
    status: 413,
    message: 'The request is larger than the 1 MB limit.',
    details: { limitBytes },
  });
}

/**
 * Middleware reading the raw body into req.rawBody (a Buffer, or null when
 * the request has none) and answering 413 PAYLOAD_TOO_LARGE with
 * details.limitBytes for a body over the limit, on every route and method.
 * An oversized body is read to its end and discarded before the response, so
 * the client always receives the error.
 * @param {number} [limitBytes]
 * @spec DATA-ERR-019, DATA-API-031
 */
export function bodyLimit(limitBytes = BODY_LIMIT_BYTES) {
  return function bodyLimitMiddleware(req, res, next) {
    req.rawBody = null;
    if (!hasBody(req)) return next();

    const declared = Number(req.headers['content-length']);
    const chunks = [];
    let received = 0;
    let tooLarge = Number.isFinite(declared) && declared > limitBytes;
    let settled = false;

    function settle(error) {
      if (settled) return;
      settled = true;
      req.removeListener('data', onData);
      req.removeListener('end', onEnd);
      req.removeListener('error', onError);
      if (error) {
        // Keep draining so the socket stays usable for the response.
        req.resume();
        next(error);
        return;
      }
      req.rawBody = Buffer.concat(chunks, received);
      next();
    }
    function onData(chunk) {
      if (tooLarge) return;
      received += chunk.length;
      if (received > limitBytes) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    }
    function onEnd() {
      settle(tooLarge ? payloadTooLarge(limitBytes) : null);
    }
    function onError() {
      settle(new AppError({ code: 'MALFORMED_REQUEST', status: 400, message: 'The request body could not be read.' }));
    }

    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    return undefined;
  };
}

/** The media type of a Content-Type header, lower case, without parameters. */
function mediaTypeOf(contentType) {
  if (typeof contentType !== 'string') return null;
  return contentType.split(';')[0].trim().toLowerCase();
}

/**
 * Middleware answering a mutating request without Content-Type
 * application/json (a charset or other parameter is allowed) with 415
 * UNSUPPORTED_MEDIA_TYPE. GET, HEAD and OPTIONS are not checked.
 * @spec DATA-ERR-020, DATA-ERR-031, DATA-API-026
 */
export function requireJson() {
  return function requireJsonMiddleware(req, res, next) {
    if (!isMutating(req.method)) return next();
    if (mediaTypeOf(req.headers['content-type']) !== 'application/json') {
      return next(
        new AppError({
          code: 'UNSUPPORTED_MEDIA_TYPE',
          status: 415,
          message: 'The request must be sent as JSON with Content-Type application/json.',
        }),
      );
    }
    return next();
  };
}

/**
 * Middleware parsing the body of a mutating request into req.body. A body
 * that is not parseable JSON, or is JSON but not an object, is 400
 * MALFORMED_REQUEST. Requests that are not mutating carry no body
 * (req.body stays undefined).
 * @spec DATA-ERR-009, DATA-API-026
 */
export function parseJson() {
  return function parseJsonMiddleware(req, res, next) {
    if (!isMutating(req.method)) {
      req.body = undefined;
      return next();
    }
    let text = req.rawBody ? req.rawBody.toString('utf8') : '';
    if (text.startsWith(BOM)) text = text.slice(1);
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      return next(malformed());
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return next(malformed());
    req.body = parsed;
    return next();
  };
}

function malformed() {
  return new AppError({
    code: 'MALFORMED_REQUEST',
    status: 400,
    message: 'The request body could not be read as a JSON object.',
  });
}

/**
 * The transport checks in check order (steps 1 to 4), preceded by the
 * request context: request ID, body limit, media type, JSON parse, Origin.
 * @param {{ allowedOrigins: Iterable<string>, limitBytes?: number, clock?: object, random?: Function }} options
 * @returns {Function[]} Express middleware
 * @spec DATA-CHECK-001, DATA-API-038
 */
export function transportChecks({ allowedOrigins, limitBytes = BODY_LIMIT_BYTES, clock, random } = {}) {
  return [requestContext({ clock, random }), bodyLimit(limitBytes), requireJson(), parseJson(), originCheck(allowedOrigins)];
}
