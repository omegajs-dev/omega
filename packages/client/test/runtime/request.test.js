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
const { errorWithCode } = require('../../src/modules/error-with-code.js');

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

// A server that takes each request and answers none until `answer(body)`: `{ url, asked, answer }`,
// `asked` the path of each request.
async function slowServer(t) {
  const asked = [];
  const { promise, resolve: answer } = Promise.withResolvers();
  const url = await serve(t, async (req, res) => {
    asked.push(req.url);
    res.end(await promise);
  });
  return { url, asked, answer };
}

// A server whose answer stops halfway: its `url`, the `deps` of a call that watches for the headers,
// and `isAnswered()`, which fails until they are there and the body is being read.
async function halfAnswer(t) {
  let answered = false;
  const url = await serve(t, (req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain', 'omega-properties': '{}' });
    res.write('partial');
  });
  return {
    url,
    deps: { onProperties: () => { answered = true; } },
    isAnswered: () => assert.ok(answered, 'the headers arrived, and the body is being read'),
  };
}

// How a surface gets its token when a slow server stands in for the sign-in server.
const tokenOf = ({ url }) => () => fetch(`${url}/token`).then((said) => said.text());

// What a person is shown when a call fails before a whole answer arrived, and its code.
const TOO_LONG = { code: 'timeout', message: 'The server took too long to answer. Try again.' };
const UNREACHED = { code: 'network', message: 'We could not reach the server. Check your connection and try again.' };

// The time limit a case gives its call, in ms, and one far behind the end the case is about.
const LIMIT = 200;
const FAR_LIMIT = 10_000;

describe('request', () => {
  let createRequest;
  let mergeUsageIntoBindings;
  let WAKEUP_ROUTE;

  before(async () => {
    ({ createRequest, mergeUsageIntoBindings, WAKEUP_ROUTE } = await import('../../src/modules/request.js'));
  });

  // A call on a clock that stands still until the case moves it, so no limit and no wait of the call's
  // ends by itself. `now()` is what it has ended with by now, its error or `{ data }`, null while it is open.
  function callOnClock(t, url, options, deps) {
    t.mock.timers.enable({ apis: ['setTimeout'] });

    let end = null;
    const request = createRequest({ getApiUrl: () => url, getIdToken: () => null, ...deps });
    const ended = request('/never', options).then((data) => ({ data }), (error) => error);
    ended.then((what) => { end = what; });

    async function now() {
      await new Promise((resolve) => { setImmediate(resolve); });
      return end;
    }

    // What it ends with at its limit, `spent` of which is gone, and not a millisecond before.
    async function atLimit(spent = 0) {
      t.mock.timers.tick(LIMIT - spent - 1);
      assert.strictEqual(await now(), null, 'the call is still open before its limit');
      t.mock.timers.tick(1);
      const what = await now();
      assert.notStrictEqual(what, null, 'the limit ended the call');
      return what;
    }

    return { ended, now, atLimit };
  }

  // The browsers of omega's floor that have no AbortSignal.timeout: this one, for the rest of the case.
  function withoutNativeTimeout(t) {
    const native = AbortSignal.timeout;
    t.after(() => { AbortSignal.timeout = native; });
    delete AbortSignal.timeout;
  }

  // A caller that can stop its call, and the reason it does so with.
  function caller() {
    const stop = new AbortController();
    const reason = new Error('the page moved on');
    return { signal: stop.signal, reason, cancel: () => stop.abort(reason) };
  }

  test('Request Module > should require getApiUrl and getIdToken deps', () => {
    assert.throws(() => createRequest({}), { message: /getApiUrl and getIdToken/ });
  });

  test('Request Module > should default to POST when a body is present (GET with a body is a guaranteed fetch TypeError)', async (t) => {
    const { url, calls } = await api(t);
    const request = createRequest({ getApiUrl: () => url, getIdToken: () => null });

    await request('/omega/marketing/contacts', { auth: false, body: { email: 'a@b.co' } });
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

  for (const [named, options] of [['', {}], [' with tries: 3, and is not tried again', { tries: 3 }]]) {
    test(`Request Module > a call whose person has changed rejects with that error and sends nothing${named}`, async (t) => {
      const { url, calls } = await api(t);
      const changed = errorWithCode('Somebody else is signed in now', 'person-changed');
      let asked = 0;
      const request = createRequest({ getApiUrl: () => url, getIdToken: async () => { asked += 1; throw changed; } });

      assert.strictEqual(await request('/omega/user/subscription', options).catch((e) => e), changed);
      assert.deepStrictEqual(calls, []);
      assert.strictEqual(asked, 1);
    });
  }

  test('Request Module > a call that names its person asks for the token of that person, and one that names nobody for nobody\'s', async (t) => {
    const { url } = await api(t);
    const asked = [];
    const request = createRequest({ getApiUrl: () => url, getIdToken: (isFresh, uid) => { asked.push([isFresh, uid ?? null]); return null; } });

    await request('/omega/user/subscription', { uid: 'ada' });
    await request('/omega/user/subscription', { uid: 'ada', freshToken: false });
    await request('/omega/user/subscription');

    assert.deepStrictEqual(asked, [[true, 'ada'], [false, 'ada'], [true, null]]);
  });

  for (const [named, options] of [['', {}], [', with a limit too', { timeout: FAR_LIMIT }]]) {
    test(`Request Module > should send without Authorization when the token could not be fetched${named}`, async (t) => {
      const { url, calls } = await api(t);
      const request = createRequest({
        getApiUrl: () => url,
        getIdToken: async () => { throw errorWithCode('Firebase: Error (auth/network-request-failed).', 'auth/network-request-failed'); },
      });

      await request('/omega/public', options);
      assert.deepStrictEqual(calls.map(({ headers }) => headers.authorization ?? null), [null]);
    });
  }

  // ---- The limit and the sign-in token --------------------------------------

  for (const [named, options, prepare] of [
    ['', {}, () => {}],
    [', in a browser with no AbortSignal.timeout too', {}, withoutNativeTimeout],
    [', with tries: 3 too', { tries: 3 }, () => {}],
  ]) {
    test(`Request Module > a sign-in server that never answers ends the call at its one limit, asked once and with nothing sent${named}`, async (t) => {
      prepare(t);
      const { url, calls } = await api(t);
      const signIn = await slowServer(t);
      const call = callOnClock(t, url, { ...options, timeout: LIMIT }, { getIdToken: tokenOf(signIn) });
      await t.waitFor(() => assert.strictEqual(signIn.asked.length, 1, 'the token was asked for'), { timeout: SPAWN_TIMEOUT });

      const error = await call.atLimit();

      assert.deepStrictEqual({ code: error.code, message: error.message }, TOO_LONG);
      assert.strictEqual(error.cause.name, 'TimeoutError');
      assert.deepStrictEqual(calls, []);
      assert.strictEqual(signIn.asked.length, 1);
    });
  }

  test('Request Module > a token that took half the limit leaves the API the other half', async (t) => {
    const server = await slowServer(t);
    const signIn = await slowServer(t);
    const call = callOnClock(t, server.url, { timeout: LIMIT }, { getIdToken: tokenOf(signIn) });
    await t.waitFor(() => assert.strictEqual(signIn.asked.length, 1, 'the token was asked for'), { timeout: SPAWN_TIMEOUT });

    t.mock.timers.tick(LIMIT / 2);
    signIn.answer('id-token-123');
    await t.waitFor(() => assert.strictEqual(server.asked.length, 1, 'the call went out'), { timeout: SPAWN_TIMEOUT });
    const error = await call.atLimit(LIMIT / 2);

    assert.deepStrictEqual({ code: error.code, message: error.message }, TOO_LONG);
  });

  for (const [named, options, takes] of [
    ['a token that comes at the last moment of the limit', { timeout: LIMIT }, LIMIT - 1],
    ['a token that takes an hour, for a call with no limit,', {}, 60 * 60 * 1000],
  ]) {
    test(`Request Module > ${named} is waited for, and the call goes out with it`, async (t) => {
      const { url, calls } = await api(t);
      const signIn = await slowServer(t);
      const call = callOnClock(t, url, options, { getIdToken: tokenOf(signIn) });
      await t.waitFor(() => assert.strictEqual(signIn.asked.length, 1, 'the token was asked for'), { timeout: SPAWN_TIMEOUT });

      t.mock.timers.tick(takes);
      assert.strictEqual(await call.now(), null, 'the call waits for its token');
      signIn.answer('id-token-123');
      await call.ended;

      assert.deepStrictEqual(calls.map(({ headers }) => headers.authorization), ['Bearer id-token-123']);
    });
  }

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

  // Each surface's `request` is made here, so none of them checks for a backend itself.
  test('Request Module > wakeup: a brand with no backend sends none and needs no address for one, and every other request goes', async (t) => {
    const { url, calls } = await api(t);
    const request = createRequest({
      getApiUrl: () => { throw new Error('must not be called'); },
      getIdToken: () => null,
      hasBackend: () => false,
    });

    await request(WAKEUP_ROUTE, { wakeup: true });
    await request(`${url}/omega/health`, { wakeup: true });
    // It goes last, so its answer says a ping before it is in
    await request(`${url}/after`, { auth: false });

    assert.deepStrictEqual(calls.map(({ path }) => path), ['/after']);
  });

  test('Request Module > wakeup: a dead network resolves instead of throwing', async () => {
    const dead = `http://127.0.0.1:${await freePort()}`;
    const request = createRequest({ getApiUrl: () => dead, getIdToken: () => null });

    await assert.rejects(request('/omega/payments/intent', { auth: false }), { code: 'network' }, 'nothing listens there');
    await request('/omega/payments/intent', { wakeup: true });
    // The refusal arrives after the call has returned, and an unhandled one fails the file.
    await assert.rejects(fetch(dead));
  });

  // The browser's own error stays on `cause`, for a log.
  for (const [named, options] of [['', {}], [', beside a signal nobody aborts too', { signal: new AbortController().signal }]]) {
    test(`Request Module > a server that never answers fails as a timeout in plain words, the browser's error its cause${named}`, async (t) => {
      const url = await serve(t, () => {});
      const request = createRequest({ getApiUrl: () => url, getIdToken: () => null });

      const error = await request('/silent', { ...options, auth: false, timeout: LIMIT }).catch((e) => e);

      assert.deepStrictEqual({ code: error.code, message: error.message }, TOO_LONG);
      assert.strictEqual(error.cause.name, 'TimeoutError');
    });
  }

  for (const [kind, type, part] of [['JSON', 'application/json', '{"a":'], ['text', 'text/plain', 'partial']]) {
    test(`Request Module > a ${kind} answer that stops halfway fails as a timeout, never as an answer`, async (t) => {
      const url = await serve(t, (req, res) => {
        res.writeHead(200, { 'content-type': type });
        res.write(part);
      });
      const request = createRequest({ getApiUrl: () => url, getIdToken: () => null });

      await assert.rejects(request('/half', { auth: false, timeout: LIMIT }), TOO_LONG);
    });
  }

  test('Request Module > an address where no server listens fails as a network error in plain words, the browser\'s error its cause', async () => {
    const dead = `http://127.0.0.1:${await freePort()}`;
    const request = createRequest({ getApiUrl: () => dead, getIdToken: () => null });

    const error = await request('/omega/health', { auth: false }).catch((e) => e);

    assert.deepStrictEqual({ code: error.code, message: error.message }, UNREACHED);
    assert.ok(error.cause instanceof Error, 'the browser\'s error is kept');
  });

  test('Request Module > a JSON answer whose connection breaks halfway fails as a network error, never as an answer', async (t) => {
    const url = await serve(t, (req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.write('{"a":', () => res.destroy());
    });
    const request = createRequest({ getApiUrl: () => url, getIdToken: () => null });

    await assert.rejects(request('/broken', { auth: false }), UNREACHED);
  });

  test('Request Module > a second try whose server answers succeeds', async (t) => {
    let calls = 0;
    const url = await serve(t, (req, res) => {
      calls += 1;
      if (calls === 1) return res.destroy();
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end('{"ok":true}');
    });
    const request = createRequest({ getApiUrl: () => url, getIdToken: () => null });

    assert.deepStrictEqual(await request('/omega/health', { auth: false, tries: 2 }), { ok: true });
  });

  test('Request Module > a whole answer that says it is JSON and is not answers null', async (t) => {
    const { url } = await api(t, [{ headers: { 'content-type': 'application/json' }, text: 'not json' }]);
    const request = createRequest({ getApiUrl: () => url, getIdToken: () => null });

    assert.strictEqual(await request('/omega/health', { auth: false }), null);
  });

  // ---- The caller's own stop ------------------------------------------------

  for (const [named, options] of [
    ['', {}],
    [', beside a limit too', { timeout: FAR_LIMIT }],
    [', with tries: 3 too', { tries: 3 }],
    [', with tries: 3 and beside a limit too', { tries: 3, timeout: FAR_LIMIT }],
  ]) {
    test(`Request Module > a call its caller stops ends at once with the caller's own error, and is not tried again${named}`, async (t) => {
      const server = await slowServer(t);
      const { signal, reason, cancel } = caller();
      const call = callOnClock(t, server.url, { ...options, auth: false, signal });
      await t.waitFor(() => assert.strictEqual(server.asked.length, 1, 'the request reached the server'), { timeout: SPAWN_TIMEOUT });

      cancel();

      assert.strictEqual(await call.now(), reason);
      assert.strictEqual(server.asked.length, 1);
    });
  }

  test('Request Module > a call its caller stops halfway through the answer ends at once with the caller\'s own error, beside a limit too', async (t) => {
    const { url, deps, isAnswered } = await halfAnswer(t);
    const { signal, reason, cancel } = caller();
    const call = callOnClock(t, url, { auth: false, signal, timeout: FAR_LIMIT }, deps);
    await t.waitFor(isAnswered, { timeout: SPAWN_TIMEOUT });

    cancel();

    assert.strictEqual(await call.now(), reason);
  });

  // The browser names the end of both limits alike, a TimeoutError, so only what came first tells them apart.
  test('Request Module > a caller\'s signal that is a limit of its own and comes first ends the call with its own reason, never omega\'s', async (t) => {
    const server = await slowServer(t);
    const signal = AbortSignal.timeout(LIMIT);
    const call = callOnClock(t, server.url, { auth: false, signal, timeout: FAR_LIMIT });

    await t.waitFor(() => assert.ok(signal.aborted, 'the caller\'s limit is over'), { timeout: SPAWN_TIMEOUT });

    assert.strictEqual(await call.now(), signal.reason);
  });

  test('Request Module > a cancel in the wait between two tries ends the call at once, and no other try starts', async (t) => {
    const heard = [];
    const url = await serve(t, (req, res) => {
      heard.push(req.url);
      res.destroy();
    });
    const { signal, reason, cancel } = caller();
    const fetched = t.mock.method(globalThis, 'fetch');
    const call = callOnClock(t, url, { auth: false, signal, tries: 3 });
    await t.waitFor(() => assert.strictEqual(fetched.mock.callCount(), 1), { timeout: SPAWN_TIMEOUT });
    await assert.rejects(fetched.mock.calls[0].result);
    assert.strictEqual(await call.now(), null, 'the next try is still to come');

    cancel();

    assert.strictEqual(await call.now(), reason);
    assert.strictEqual(heard.length, 1);
  });

  test('Request Module > a signal aborted before the call ends it with its reason, and nothing is sent, beside a limit too', async (t) => {
    const { url, calls } = await api(t);
    const { signal, reason, cancel } = caller();
    const request = createRequest({ getApiUrl: () => url, getIdToken: () => null });

    cancel();

    assert.strictEqual(await request('/omega/health', { signal, timeout: FAR_LIMIT }).catch((e) => e), reason);
    assert.deepStrictEqual(calls, []);
  });

  test('Request Module > a cancel while the sign-in token is on its way ends the call at once, and nothing is sent', async (t) => {
    const { url, calls } = await api(t);
    const signIn = await slowServer(t);
    const { signal, reason, cancel } = caller();
    const call = callOnClock(t, url, { signal }, { getIdToken: tokenOf(signIn) });
    await t.waitFor(() => assert.strictEqual(signIn.asked.length, 1, 'the token was asked for'), { timeout: SPAWN_TIMEOUT });

    cancel();

    assert.strictEqual(await call.now(), reason);
    assert.deepStrictEqual(calls, []);
  });

  // A call no browser can make is a mistake in the code around it, never a server that was not reached.
  const MISTAKES = {
    'a header value outside Latin-1': ['/omega/health', { headers: { 'x-name': 'Łódź' } }],
    'a mistyped address': ['htp//brand.test/omega/health', {}],
    'a GET with a body': ['/omega/health', { method: 'GET', body: { a: 1 } }],
  };
  for (const [what, [address, options]] of Object.entries(MISTAKES)) {
    test(`Request Module > ${what} throws the browser's own error as it is, with no second try`, async (t) => {
      const { url, calls } = await api(t);
      const fetched = t.mock.method(globalThis, 'fetch');
      const request = createRequest({ getApiUrl: () => url, getIdToken: () => null });

      const error = await request(address, { ...options, auth: false, tries: 2 }).catch((e) => e);

      assert.deepStrictEqual([error.name, error.code], ['TypeError', undefined], error.message);
      assert.notStrictEqual(error.message, UNREACHED.message);
      assert.ok(fetched.mock.callCount() < 2, 'it was not tried again');
      assert.deepStrictEqual(calls, [], 'nothing was sent');
    });
  }

  test('Request Module > a browser with no AbortSignal.timeout still aborts a timed-out request at its limit', async (t) => {
    withoutNativeTimeout(t);
    const server = await slowServer(t);
    const call = callOnClock(t, server.url, { auth: false, timeout: LIMIT });
    await t.waitFor(() => assert.strictEqual(server.asked.length, 1, 'the request reached the server'), { timeout: SPAWN_TIMEOUT });

    const error = await call.atLimit();

    assert.deepStrictEqual({ code: error.code, message: error.message }, TOO_LONG);
    assert.strictEqual(error.cause.name, 'TimeoutError');
  });

  test('Request Module > a browser with no AbortSignal.timeout still aborts a body that never finishes at its limit', async (t) => {
    // Only the signal still armed through the body read can end the request.
    withoutNativeTimeout(t);
    const { url, deps, isAnswered } = await halfAnswer(t);
    const call = callOnClock(t, url, { auth: false, timeout: LIMIT }, deps);
    await t.waitFor(isAnswered, { timeout: SPAWN_TIMEOUT });

    const error = await call.atLimit();

    assert.deepStrictEqual({ code: error.code, message: error.message }, TOO_LONG);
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

  test('Request Module > a refused call rejects with its status, its body and its properties', async (t) => {
    const { url } = await api(t, [
      { status: 403, headers: { 'omega-properties': JSON.stringify({ code: 403 }) }, json: { message: 'Not yours', field: 'id' } },
    ]);
    const request = createRequest({ getApiUrl: () => url, getIdToken: () => 'tok' });

    await assert.rejects(request('/omega/user/thing'), {
      message: 'Not yours',
      code: 403,
      data: { message: 'Not yours', field: 'id' },
      properties: { code: 403 },
    });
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
        cloud: { config: { projectId: 'omegajs-playground' } },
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
