/**
 * fetchAccount(request): the read of the signed-in person's account that the desktop's main process and
 * the extension's worker share. `request` is a target's own `omega.request`: here the real one over a
 * server on this machine, but for the wait, where a stand-in keeps its one promise on a clock of the case's.
 */
const assert = require('node:assert/strict');
const http = require('node:http');
const { describe, test } = require('@omega.js/devkit/test');

const { createRequest } = require('../../../client/src/modules/request.js');
const { fetchAccount } = require('../../src/index.js');

const DOCUMENT = { subscription: { product: { id: 'pro' }, status: 'active' }, notes: { created: 3 } };

/**
 * A backend of the case's own, and the request of a target that is signed in to it.
 * @param {object} t - The case.
 * @param {{status?: number, type?: string, body?: string}} answer - What it says to everything.
 * @returns {Promise<{request: Function, asked: string[], close: Function}>} `asked` is each call it got.
 */
async function backend(t, { status = 200, type = 'application/json', body = '' }) {
  const asked = [];
  const server = http.createServer(({ method, url, headers }, response) => {
    asked.push(`${method} ${url} ${headers.authorization}`);
    response.writeHead(status, { 'content-type': type });
    response.end(body);
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const { port } = server.address();
  const close = () => new Promise((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });
  t.after(close);

  return { request: createRequest({ getApiUrl: () => `http://127.0.0.1:${port}`, getIdToken: async () => 'token-1' }), asked, close };
}

describe('fetch-account', () => {
  test('the account is the record the backend holds, read once, as the person who is signed in', async (t) => {
    const { request, asked } = await backend(t, { body: JSON.stringify({ user: DOCUMENT }) });

    assert.deepStrictEqual(await fetchAccount(request), { document: DOCUMENT });
    assert.deepStrictEqual(asked, ['GET /omega/user Bearer token-1']);
  });

  for (const [named, answer] of [
    // It can come of a token that could not be made, so it says nothing of the account
    ['a refusal', { status: 401, type: 'text/plain', body: 'Authentication required' }],
    ['a backend that broke', { status: 500, type: 'text/plain', body: 'Internal error' }],
    // The sign-in page of a hotel's network answers every address, and would land as an empty account
    ['a page that is no account', { type: 'text/html', body: '<p>Welcome to our network</p>' }],
  ]) {
    test(`${named} is a read that failed`, async (t) => {
      const { request, asked } = await backend(t, answer);

      assert.deepStrictEqual(await fetchAccount(request), { failed: true });
      assert.strictEqual(asked.length, 1, 'the premise: it was asked');
    });
  }

  test('a backend that cannot be reached is a read that failed', async (t) => {
    const { request, close } = await backend(t, {});
    await close();

    assert.deepStrictEqual(await fetchAccount(request), { failed: true });
  });

  test('a backend that never answers is a read that failed after ten seconds, and not before', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const turn = () => new Promise((resolve) => { setImmediate(resolve); });
    // `omega.request` gives an attempt up after the `timeout` it was asked with, and waits on without one
    const request = (path, { timeout } = {}) => new Promise((resolve, reject) => {
      if (timeout) setTimeout(() => reject(Object.assign(new Error('no answer'), { code: 'timeout' })), timeout);
    });
    let read = null;
    fetchAccount(request).then((answer) => { read = answer; });
    await turn();

    t.mock.timers.tick(9999);
    await turn();
    assert.strictEqual(read, null);

    t.mock.timers.tick(1);
    await turn();
    assert.deepStrictEqual(read, { failed: true });
  });
});
