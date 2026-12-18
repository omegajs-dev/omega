/**
 * request tests: `createRequest` is wiring over the deps a surface hands it, so
 * the cases run it in Node against a real server of their own. The one that needs
 * the client itself runs in a page. The real-wire proof (live emulator, real
 * backend) is the root auth-token suite (test/e2e/auth-token.serial.test.js).
 */
const assert = require('node:assert/strict');
const http = require('node:http');
const { text } = require('node:stream/consumers');
const { describe, test, before, freePort, clientPage, PAGE_CONFIG, SPAWN_TIMEOUT } = require('../lib/door.js');

// A real server `answer` handles, closed with every connection when the case ends: its url.
async function serve(t, answer) {
  const server = http.createServer(answer);
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => { server.close(resolve); });
  });
  return `http://127.0.0.1:${server.address().port}`;
}

// An API that answers each request with the next of `answers` (an empty 200 once they run out)
// and keeps what it was sent: `{ url, calls }`, each call `{ method, path, headers, body }`.
async function api(t, answers = []) {
  const calls = [];
  const queue = [...answers];
  const url = await serve(t, async (req, res) => {
    calls.push({ method: req.method, path: req.url, headers: req.headers, body: await text(req) });
    const { status = 200, headers = {}, json, text: body = '' } = queue.shift() || {};
    res.writeHead(status, { ...(json === undefined ? {} : { 'content-type': 'application/json' }), ...headers });
    res.end(json === undefined ? body : JSON.stringify(json));
  });
  return { url, calls };
}

describe('request', () => {
  let createRequest;
  let mergeUsageIntoBindings;
  let WAKEUP_ROUTE;

  before(async () => {
    ({ createRequest, mergeUsageIntoBindings, WAKEUP_ROUTE } = await import('../../src/modules/request.js'));
  });

  // What a request ends with at its own limit, in a browser with no AbortSignal.timeout: on a clock
  // the case moves, once `pending` holds, so it is still open at the last millisecond before the limit.
  async function abortedAtLimit(t, url, { pending, onProperties }) {
    const limit = 200;
    const native = AbortSignal.timeout;
    t.after(() => { AbortSignal.timeout = native; });
    delete AbortSignal.timeout;
    t.mock.timers.enable({ apis: ['setTimeout'] });

    let ended = null;
    const request = createRequest({ getApiUrl: () => 'unused', getIdToken: () => null, onProperties });
    request(url, { auth: false, timeout: limit }).then(() => { ended = new Error('RESOLVED'); }, (error) => { ended = error; });
    await t.waitFor(pending, { timeout: SPAWN_TIMEOUT });

    t.mock.timers.tick(limit - 1);
    await new Promise((resolve) => { setImmediate(resolve); });
    assert.strictEqual(ended, null, 'the request is still open before its limit');
    t.mock.timers.tick(1);
    await t.waitFor(() => assert.notStrictEqual(ended, null, 'the limit ended the request'), { timeout: SPAWN_TIMEOUT });
    return ended;
  }

  test('Request Module > should require getApiUrl and getIdToken deps', () => {
    assert.throws(() => createRequest({}), { message: /getApiUrl and getIdToken/ });
  });

  test('Request Module > should default to POST when a body is present (GET with a body is a guaranteed fetch TypeError)', async (t) => {
    const { url, calls } = await api(t);
    const request = createRequest({ getApiUrl: () => url, getIdToken: () => null });

    await request('/omega/marketing/contact', { auth: false, body: { email: 'a@b.co' } });
    await request('/omega/verts/serve', { auth: false });

    assert.strictEqual(calls[0].method, 'POST', 'body and no method infers POST');
    assert.strictEqual(calls[0].body, '{"email":"a@b.co"}');
    assert.strictEqual(calls[1].method, 'GET', 'no body stays GET');
  });

  test('Request Module > should resolve route-relative paths through getApiUrl and attach a Bearer token', async (t) => {
    const { url, calls } = await api(t, [{ json: { token: 'abc' } }]);
    const request = createRequest({ getApiUrl: () => url, getIdToken: () => 'id-token-123' });

    const data = await request('/omega/user/token', { method: 'POST', body: {} });

    const [{ path, headers, body }] = calls;
    assert.strictEqual(path, '/omega/user/token');
    assert.strictEqual(headers.authorization, 'Bearer id-token-123');
    assert.strictEqual(headers['content-type'], 'application/json');
    assert.strictEqual(body, '{}');
    assert.strictEqual(data.token, 'abc');
  });

  test('Request Module > should pass absolute urls through untouched', async (t) => {
    const { url, calls } = await api(t);
    const request = createRequest({
      getApiUrl: () => { throw new Error('must not be called'); },
      getIdToken: () => null,
    });

    await request(`${url}/thing`, { auth: false });
    assert.strictEqual(calls[0].path, '/thing');
  });

  test('Request Module > should skip Authorization with auth: false', async (t) => {
    const { url, calls } = await api(t);
    const request = createRequest({
      getApiUrl: () => url,
      getIdToken: () => { throw new Error('must not be called'); },
    });

    await request('/omega/verts/serve', { auth: false });
    assert.strictEqual(calls[0].headers.authorization, undefined);
  });

  test('Request Module > should send without Authorization when signed out (getIdToken null)', async (t) => {
    const { url, calls } = await api(t);
    const request = createRequest({ getApiUrl: () => url, getIdToken: () => null });

    await request('/omega/public');
    assert.strictEqual(calls[0].headers.authorization, undefined);
  });

  test('Request Module > wakeup: the ping carries the param, skips the token, and never awaits a body', async (t) => {
    const { url, calls } = await api(t, [{ json: { wakeup: true } }]);
    let tokenAsked = false;
    const request = createRequest({
      getApiUrl: () => url,
      getIdToken: () => { tokenAsked = true; return 'id-token-123'; },
    });

    const answer = await request('/omega/payments/intent', { wakeup: true });
    assert.strictEqual(answer, undefined, 'nothing is read back: the caller is not waiting on an answer');

    await t.waitFor(() => assert.strictEqual(calls.length, 1), { timeout: SPAWN_TIMEOUT });
    assert.strictEqual(calls[0].path, '/omega/payments/intent?wakeup=true', 'the param the backend middleware reads rides the url');
    assert.strictEqual(calls[0].method, 'GET', 'a wakeup is a GET');
    assert.strictEqual(tokenAsked, false, 'the middleware answers a wakeup before it authenticates, so no token is minted for it');
  });

  test('Request Module > wakeup: the ONE route every surface pings is exported here, route-relative', async (t) => {
    // Every surface names this constant, never a route of its own. It stays
    // route-relative so each resolves it through its own getApiUrl: an absolute
    // url here would ping ONE brand's backend from every install.
    const { url, calls } = await api(t);
    const request = createRequest({ getApiUrl: () => url, getIdToken: () => null });

    assert.strictEqual(WAKEUP_ROUTE.startsWith('/'), true, 'route-relative, never a host');

    await request(WAKEUP_ROUTE, { wakeup: true });

    await t.waitFor(() => assert.strictEqual(calls.length, 1), { timeout: SPAWN_TIMEOUT });
    assert.strictEqual(calls[0].path, `${WAKEUP_ROUTE}?wakeup=true`, 'it resolves through the caller\'s own api url');
  });

  test('Request Module > wakeup: an existing query string keeps its params', async (t) => {
    const { url, calls } = await api(t);
    const request = createRequest({ getApiUrl: () => url, getIdToken: () => null });

    await request(`${url}/omega/payments/intent?product=premium`, { wakeup: true });

    await t.waitFor(() => assert.strictEqual(calls.length, 1), { timeout: SPAWN_TIMEOUT });
    assert.strictEqual(calls[0].path, '/omega/payments/intent?product=premium&wakeup=true');
  });

  test('Request Module > wakeup: a dead network resolves instead of throwing', async () => {
    const dead = `http://127.0.0.1:${await freePort()}`;
    const request = createRequest({ getApiUrl: () => dead, getIdToken: () => null });

    await assert.rejects(request('/omega/payments/intent', { auth: false }), { message: 'fetch failed' }, 'nothing listens there');
    await request('/omega/payments/intent', { wakeup: true });
    // The refusal arrives after the call has returned, and an unhandled one fails the file.
    await assert.rejects(fetch(dead));
  });

  test('Request Module > a browser with no AbortSignal.timeout still aborts a timed-out request at its limit', async (t) => {
    // A real server that takes the request and never answers it.
    const received = [];
    const url = await serve(t, (req) => { received.push(req.url); });

    const error = await abortedAtLimit(t, `${url}/never`, {
      pending: () => assert.deepStrictEqual(received, ['/never'], 'the request reached the server'),
    });

    assert.deepStrictEqual([error.name, error.code, error.message], ['TimeoutError', 'TIMEOUT', 'The server took too long to answer. Try again.']);
  });

  test('Request Module > a browser with no AbortSignal.timeout still aborts a body that never finishes at its limit', async (t) => {
    // Headers at once, then a body that never ends: the fetch resolves, and
    // only the signal still armed through the body read can end the request.
    const url = await serve(t, (req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain', 'omega-properties': '{}' });
      res.write('partial');
    });
    let answered = false;

    const error = await abortedAtLimit(t, `${url}/never`, {
      onProperties: () => { answered = true; },
      pending: () => assert.strictEqual(answered, true, 'the headers arrived, and the body is being read'),
    });

    assert.deepStrictEqual([error.name, error.code, error.message], ['TimeoutError', 'TIMEOUT', 'The server took too long to answer. Try again.']);
  });

  test('Request Module > a native AbortSignal.timeout also throws the plain timeout error', async (t) => {
    const url = await serve(t, () => {});
    const request = createRequest({ getApiUrl: () => url, getIdToken: () => null });

    const error = await request(`${url}/never`, { auth: false, timeout: 50 }).then(
      () => { throw new Error('expected rejection'); },
      (e) => e
    );

    assert.ok(error instanceof Error);
    assert.deepStrictEqual([error.name, error.code, error.message], ['TimeoutError', 'TIMEOUT', 'The server took too long to answer. Try again.']);
  });

  test('Request Module > should throw on non-ok responses with code, message, and data attached', async (t) => {
    const { url } = await api(t, [{ status: 401, json: { message: 'Unauthorized caller' } }]);
    const request = createRequest({ getApiUrl: () => url, getIdToken: () => 'tok' });

    const error = await request('/omega/user/token', { method: 'POST' }).catch((e) => e);
    assert.ok(error instanceof Error);
    assert.strictEqual(error.message, 'Unauthorized caller');
    assert.strictEqual(error.code, 401);
    assert.strictEqual(error.data.message, 'Unauthorized caller');
  });

  test('Request Module > should probe the session on a 401 and still reject the request', async (t) => {
    const { url } = await api(t, [
      { status: 401, json: { message: 'Unauthorized caller' } },
      { status: 401, text: 'nope' },
      { status: 403, text: 'forbidden' },
    ]);
    const probes = [];
    const request = createRequest({
      getApiUrl: () => url,
      getIdToken: () => 'tok',
      // The probe rejecting must never become the caller's failure
      onUnauthorized: () => { probes.push('probe'); return Promise.reject(new Error('probe blew up')); },
    });

    const error = await request('/omega/user/token', { method: 'POST' }).catch((e) => e);
    assert.strictEqual(probes.length, 1, 'a 401 is a moment of doubt');
    assert.strictEqual(error.code, 401, 'and the caller still gets its error, unchanged');

    // A public route's 401 is not this user's session: nothing was sent for it
    await assert.rejects(request('/omega/verts/serve', { auth: false }), { code: 401 });
    assert.strictEqual(probes.length, 1, 'auth: false never probes');

    await assert.rejects(request('/omega/user/thing'), { code: 403 });
    assert.strictEqual(probes.length, 1, 'a 403 is an authorization answer, not a dead session');
  });

  test('Request Module > should parse omega-properties and call onProperties on success AND error', async (t) => {
    const properties = { code: 200, usage: { current: { credits: { monthly: 5 } }, limits: { credits: 100 } } };
    const { url } = await api(t, [
      { headers: { 'omega-properties': JSON.stringify(properties) }, json: {} },
      { status: 429, headers: { 'omega-properties': JSON.stringify({ code: 429 }) }, text: 'limit' },
    ]);
    const seen = [];
    const request = createRequest({ getApiUrl: () => url, getIdToken: () => 'tok', onProperties: (p) => seen.push(p) });

    await request('/omega/a');
    await assert.rejects(request('/omega/b'), { code: 429 });

    assert.strictEqual(seen.length, 2);
    assert.strictEqual(seen[0].usage.current.credits.monthly, 5);
    assert.strictEqual(seen[1].code, 429);
  });

  test('Request Module > should return the complete shape with output: complete', async (t) => {
    const { url } = await api(t, [{ status: 201, json: { id: 'x' } }]);
    const request = createRequest({ getApiUrl: () => url, getIdToken: () => 'tok' });

    const complete = await request('/omega/things', { method: 'POST', output: 'complete' });
    assert.strictEqual(complete.status, 201);
    assert.strictEqual(complete.ok, true);
    assert.strictEqual(complete.data.id, 'x');
  });

  test('Request Module > mergeUsageIntoBindings should merge current + limits into the usage key', () => {
    const context = { usage: { credits: { monthly: 2, daily: 1, limit: 50 } } };
    const updates = [];
    const bindings = { getContext: () => context, update: (data) => updates.push(data) };

    mergeUsageIntoBindings(bindings, {
      usage: { current: { credits: { monthly: 6 } }, limits: { credits: 100 } },
    });

    assert.strictEqual(updates.length, 1);
    assert.deepStrictEqual(updates[0].usage.credits, { monthly: 6, daily: 1, limit: 100 });
  });

  test('Request Module > mergeUsageIntoBindings should no-op without usage counters', () => {
    const updates = [];
    const bindings = { getContext: () => ({}), update: (data) => updates.push(data) };

    mergeUsageIntoBindings(bindings, null);
    mergeUsageIntoBindings(bindings, { usage: { current: {} } });

    assert.strictEqual(updates.length, 0);
  });

  test('Request Module > mergeUsageIntoBindings should keep the seeded limit when the payload omits a feature limit', () => {
    const context = { usage: { credits: { monthly: 2, limit: 50 } } };
    const updates = [];
    const bindings = { getContext: () => context, update: (data) => updates.push(data) };

    mergeUsageIntoBindings(bindings, {
      usage: { current: { credits: { monthly: 6 } }, limits: {} },
    });

    assert.deepStrictEqual(updates[0].usage.credits, { monthly: 6, limit: 50 });

    // An explicit server limit of 0 still wins (?? keeps 0, only null/undefined fall back)
    mergeUsageIntoBindings(bindings, {
      usage: { current: { credits: { monthly: 6 } }, limits: { credits: 0 } },
    });
    assert.strictEqual(updates[1].usage.credits.limit, 0);
  });

  test('Request Module > a default Pages brand composes a route under its omega_api Cloud Functions address, its usage landing in the bindings', async () => {
    const { call, requests } = await clientPage({
      html: '<i data-omega-bind="usage.credits.monthly"></i>',
      routes: {
        '/omega_api/omega/health': {
          json: { status: 'ok' },
          headers: { 'omega-properties': JSON.stringify({ usage: { current: { credits: { monthly: 6 } }, limits: { credits: 100 } } }) },
        },
      },
      config: {
        ...PAGE_CONFIG,
        brand: { ...PAGE_CONFIG.brand, url: 'https://ian.github.io/site' },
        firebase: { app: { enabled: false, config: { projectId: 'omegajs-playground' } } },
      },
    });

    const seen = await call(async ({ omega }) => ({
      data: await omega.request('/omega/health', { auth: false }),
      bound: document.querySelector('i').textContent,
    }));

    assert.deepStrictEqual(seen, { data: { status: 'ok' }, bound: '6' });
    assert.strictEqual(requests()[0].url, 'https://us-central1-omegajs-playground.cloudfunctions.net/omega_api/omega/health');
  });
});
