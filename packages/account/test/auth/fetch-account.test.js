/**
 * fetchAccount(request): the read of the signed-in person's account that the desktop's main process and
 * the extension's worker share. `request` is a target's own `omega.request`: here the real one over a
 * server on this machine, the ten seconds it waits on a clock of the case's.
 */
const assert = require('node:assert/strict');
const http = require('node:http');
const { describe, test, SPAWN_TIMEOUT } = require('@omega.js/devkit/test');

const { createRequest } = require('../../../client/src/modules/request.js');
const { fetchAccount } = require('../../src/index.js');

const DOCUMENT = { subscription: { product: { id: 'pro' }, status: 'active' }, notes: { created: 3 } };

/**
 * A backend of the case's own, and the request of a target that is signed in to it.
 * @param {object} t - The case.
 * @param {{status?: number, type?: string, body?: string, isSilent?: boolean}} answer - What it says to everything; `isSilent`: nothing, ever.
 * @param {function(string): Promise<string>} [getIdToken] - The target's token, asked for with this server's address.
 * @returns {Promise<{request: Function, asked: string[], close: Function}>} `asked` is each call it got.
 */
async function backend(t, { status = 200, type = 'application/json', body = '', isSilent = false }, getIdToken = async () => 'token-1') {
  const asked = [];
  const server = http.createServer(({ method, url, headers }, response) => {
    asked.push(`${method} ${url} ${headers.authorization}`);
    if (isSilent) return;
    response.writeHead(status, { 'content-type': type });
    response.end(body);
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const address = `http://127.0.0.1:${server.address().port}`;
  const close = () => new Promise((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });
  t.after(close);

  return { request: createRequest({ getApiUrl: () => address, getIdToken: () => getIdToken(address) }), asked, close };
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

  // Whoever asks for the account waits for this read, and the token it goes out with is part of the wait.
  for (const [named, getIdToken] of [
    ['a backend that never answers', async () => 'token-1'],
    ['a sign-in server that never answers', (url) => fetch(`${url}/token`).then((said) => said.text())],
  ]) {
    test(`${named} is a read that failed after ten seconds, and not before, its line in the request's own words`, async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const turn = () => new Promise((resolve) => { setImmediate(resolve); });
      const { request, asked } = await backend(t, { isSilent: true }, getIdToken);
      const lines = [];
      let read = null;
      fetchAccount(request, { logger: { error: (...line) => lines.push(line.join(' ')) } }).then((answer) => { read = answer; });
      await t.waitFor(() => assert.strictEqual(asked.length, 1), { timeout: SPAWN_TIMEOUT });

      t.mock.timers.tick(9999);
      await turn();
      assert.strictEqual(read, null);

      t.mock.timers.tick(1);
      await turn();
      assert.deepStrictEqual(read, { failed: true });
      assert.deepStrictEqual(lines, ['The account could not be read: The server took too long to answer. Try again.']);
    });
  }
});
