/**
 * The tools a handler-loading case reads: the outcome a promise settled with,
 * and one real request served by a handler on a local server.
 * (Underscore-prefixed: the runner skips _ files in discovery.)
 */

/**
 * What a promise settled with, flattened for assertion.
 * @param {Promise<*>} promise - The call under test.
 * @returns {Promise<{ resolved: * } | { rejected: * }>} Its value, or its rejection.
 */
async function settle(promise) {
  try {
    return { resolved: await promise };
  } catch (e) {
    return { rejected: e };
  }
}

/**
 * One request served by `handle` on a local express app (the body handed over as Cloud
 * Functions does: JSON parsed, anything else as its raw bytes), answered and closed.
 * @param {Function} handle - `(req, res) => ...`, the app's one handler.
 * @param {string|{ path: string, method?: string, body?: *, headers?: object }} request - A path, or the request; a FormData body is sent as multipart, any other as JSON.
 * @returns {Promise<{ status: number, text: string }>} The answer.
 */
async function serveOnce(handle, request) {
  const { path: urlPath, method = 'GET', body, headers = {} } = typeof request === 'string' ? { path: request } : request;
  const express = require('express');
  const app = express();

  app.use(express.json());
  app.use(express.raw({ type: () => true, verify: (req, res, bytes) => { req.rawBody = bytes; } }));
  app.use((req, res) => handle(req, res));

  const server = await new Promise((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });

  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${urlPath}`, body === undefined || body instanceof FormData
      ? { method, headers, body }
      : { method, headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

    return { status: response.status, text: await response.text() };
  } finally {
    server.close();
  }
}

module.exports = { settle, serveOnce };
