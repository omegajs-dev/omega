/**
 * The tools a handler-loading case reads: a scratch tree of real handler
 * files, the outcome a promise settled with, and one real request served by a
 * handler on a local server.
 * (Underscore-prefixed: the runner skips _ files in discovery.)
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/**
 * A scratch tree of real files, removed once the case settles.
 * @param {Function} after - The case's teardown registrar.
 * @param {Object<string, string>} files - Source by path relative to the tree.
 * @returns {string} The tree's real path (an ES module's import.meta.dirname is resolved through links, macOS /var).
 */
function scratch(after, files) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'omega-backend-handlers-')));

  for (const [relative, source] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, relative)), { recursive: true });
    fs.writeFileSync(path.join(dir, relative), source);
  }

  after(() => fs.rmSync(dir, { recursive: true, force: true }));

  return dir;
}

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
 * One request served by `handle` on a local express app (a JSON body parsed as
 * Cloud Functions does), answered and closed.
 * @param {Function} handle - `(req, res) => ...`, the app's one handler.
 * @param {string|{ path: string, method?: string, body?: *, headers?: object }} request - A path, or the request; a body is sent as JSON.
 * @returns {Promise<{ status: number, text: string }>} The answer.
 */
async function serveOnce(handle, request) {
  const { path: urlPath, method = 'GET', body, headers = {} } = typeof request === 'string' ? { path: request } : request;
  const express = require('express');
  const app = express();

  app.use(express.json());
  app.use((req, res) => handle(req, res));

  const server = await new Promise((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });

  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${urlPath}`, body === undefined
      ? { method, headers }
      : { method, headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

    return { status: response.status, text: await response.text() };
  } finally {
    server.close();
  }
}

module.exports = { scratch, settle, serveOnce };
