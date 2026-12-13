// Build-layer tests for the `mgr cdp` toolkit (src/commands/cdp.js + cdp/).
// The IO surface (live CDP endpoint, screencapture, osascript) only exists
// with a running consumer app, so this covers the pure parts: target
// matching, config resolvers, dispatch, and that every module loads cleanly;
// the client's crash handling runs against a stub page socket.

const http = require('http');
const path = require('path');
const assert = require('node:assert/strict');
const { describe, test, steps, withEnv } = require('@omega.js/desktop/test');

const COMMANDS_DIR = path.join(__dirname, '..', '..', '..', 'dist', 'commands');

// A page target's socket that answers every command but an evaluate, and
// reports the target crashed instead: Chrome's only word for a dead renderer.
class CrashingSocket {
  constructor(url) {
    this.url = url;
    this.listeners = {};
    setImmediate(() => this.fire('open', {}));
  }

  reply({ id, method }) {
    return method === 'Runtime.evaluate'
      ? { method: 'Inspector.targetCrashed', params: {} }
      : { id, result: {} };
  }

  addEventListener(type, listener) {
    (this.listeners[type] = this.listeners[type] || []).push(listener);
  }

  removeEventListener(type, listener) {
    this.listeners[type] = (this.listeners[type] || []).filter((each) => each !== listener);
  }

  fire(type, event) {
    if (this[`on${type}`]) this[`on${type}`](event);
    for (const listener of this.listeners[type] || []) listener(event);
  }

  send(data) {
    const reply = this.reply(JSON.parse(data));
    setImmediate(() => this.fire('message', { data: JSON.stringify(reply) }));
  }

  close() {
    setImmediate(() => this.fire('close', {}));
  }
}

// A page socket that records every command it receives, in order: an evaluate
// answers a promise's handle, and `answers` names the reply to each other method.
function heldPromiseSocket(received, answers) {
  return class extends CrashingSocket {
    reply(message) {
      received.push({ method: message.method, params: message.params });
      if (message.method === 'Runtime.evaluate') {
        return { id: message.id, result: { result: { type: 'object', subtype: 'promise', objectId: 'promise-1' } } };
      }
      return { id: message.id, ...(answers[message.method] || { result: {} }) };
    }
  };
}

// The DevTools endpoint's one page target, on a port the system picks, with
// `Socket` standing in for the page's WebSocket for the rest of case `t`.
async function withPageEndpoint(t, Socket, fn) {
  const server = http.createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify([{ type: 'page', url: 'file:///x/dist/views/main/index.html', webSocketDebuggerUrl: 'ws://127.0.0.1/devtools/page/1' }]));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.mock.property(globalThis, 'WebSocket', Socket);
  try {
    return await withEnv({ OMEGA_CDP_PORT: String(server.address().port) }, fn);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

const EXPRESSION = 'const n = 40;\nnew Promise((resolve) => setTimeout(() => resolve(n + 2), 5))';
const ANSWER = { result: { result: { type: 'number', value: 42 } } };
const FAILED = { error: { code: -32000, message: 'Promise was collected' } };

const PAGES = [
  { type: 'page', url: 'file:///x/dist/views/main/index.html' },
  { type: 'page', url: 'app://overlay/' },
  { type: 'page', url: 'https://example.com/' },
  { type: 'other', url: 'app://overlay/' },
];

describe('mgr cdp: CLI toolkit pure parts', () => {
  const step = steps();

  test('pickTarget matches page targets by URL substring', step(() => {
    const client = require(path.join(COMMANDS_DIR, 'cdp', 'client.js'));

    assert.strictEqual(client.pickTarget(PAGES, client.MAIN_VIEW).url, 'file:///x/dist/views/main/index.html');
    assert.strictEqual(client.pickTarget(PAGES, 'app://overlay').url, 'app://overlay/');
    assert.strictEqual(client.pickTarget(PAGES, 'example.com').url, 'https://example.com/');
  }));

  test('pickTarget returns null for no match, empty matcher, and non-page targets', step(() => {
    const client = require(path.join(COMMANDS_DIR, 'cdp', 'client.js'));

    assert.strictEqual(client.pickTarget(PAGES, 'app://nope'), null);
    assert.strictEqual(client.pickTarget(PAGES, ''), null);
    assert.strictEqual(client.pickTarget([{ type: 'other', url: 'app://x/' }], 'app://x'), null);
  }));

  test('appNames: Electron always; productName appended when configured', step(() => {
    const client = require(path.join(COMMANDS_DIR, 'cdp', 'client.js'));

    assert.deepStrictEqual(client.appNames({}), ['Electron']);
    assert.deepStrictEqual(client.appNames(null), ['Electron']);
    assert.deepStrictEqual(client.appNames({ app: { productName: 'Somiibo' } }), ['Electron', 'Somiibo']);
  }));

  test('readyMatcher: main view by default, config cdp.readySignal wins', step(() => {
    const client = require(path.join(COMMANDS_DIR, 'cdp', 'client.js'));

    assert.strictEqual(client.readyMatcher({}), client.MAIN_VIEW);
    assert.strictEqual(client.readyMatcher(null), client.MAIN_VIEW);
    assert.strictEqual(client.readyMatcher({ cdp: { readySignal: 'app://overlay' } }), 'app://overlay');
  }));

  test('dispatcher rejects missing and unknown subcommands', step(async () => {
    const dispatch = require(path.join(COMMANDS_DIR, 'cdp.js'));

    let missing = null;
    await dispatch({ _: ['cdp'] }).catch((error) => { missing = error; });
    assert.strictEqual(missing && missing.message, 'Missing cdp subcommand');

    let unknown = null;
    await dispatch({ _: ['cdp', 'bogus'] }).catch((error) => { unknown = error; });
    assert.strictEqual(unknown && unknown.message, 'Unknown cdp subcommand "bogus"');
  }));

  test('every subcommand module loads and exports a handler function', step(() => {
    for (const sub of ['status', 'eval', 'shot', 'capture', 'theme', 'relaunch', 'quit']) {
      const handler = require(path.join(COMMANDS_DIR, 'cdp', `${sub}.js`));
      assert.strictEqual(typeof handler, 'function');
    }
    const quit = require(path.join(COMMANDS_DIR, 'cdp', 'quit.js'));
    assert.strictEqual(typeof quit.quitAndDrain, 'function');
  }));

  test('evaluate rejects as soon as the target crashes, and its command timer is cleared', step(async (t) => {
    const clientPath = require.resolve(path.join(COMMANDS_DIR, 'cdp', 'client.js'));
    const client = require(clientPath);

    // Every timer the client itself sets, until it fires or is cleared. Swapped
    // by hand around the one call, so no timer of the runner's passes through it.
    const saved = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
    const pending = new Set();
    globalThis.setTimeout = (fn, ms, ...args) => {
      const handle = saved.setTimeout(() => { pending.delete(handle); fn(...args); }, ms);
      if (new Error().stack.includes(clientPath)) pending.add(handle);
      return handle;
    };
    globalThis.clearTimeout = (handle) => {
      pending.delete(handle);
      saved.clearTimeout(handle);
    };

    let failure = null;
    try {
      await withPageEndpoint(t, CrashingSocket,() => client.evaluate(client.MAIN_VIEW, '1 + 1').catch((error) => { failure = error; }));
    } finally {
      globalThis.setTimeout = saved.setTimeout;
      globalThis.clearTimeout = saved.clearTimeout;
    }

    assert.match(failure && failure.message, /crash/i);
    assert.strictEqual(pending.size, 0);
  }));

  test('evaluate of a promise sends the text as given, awaits the promise by its handle, then releases it', step(async (t) => {
    const client = require(path.join(COMMANDS_DIR, 'cdp', 'client.js'));
    const received = [];

    const answer = await withPageEndpoint(t, heldPromiseSocket(received, { 'Runtime.awaitPromise': ANSWER }), () => client.evaluate(client.MAIN_VIEW, EXPRESSION));

    assert.strictEqual(answer, 42);
    const held = received.filter((message) => message.method.startsWith('Runtime.'));
    assert.deepStrictEqual(held.map((message) => message.method), ['Runtime.evaluate', 'Runtime.awaitPromise', 'Runtime.releaseObject']);
    assert.strictEqual(held[0].params.expression, EXPRESSION);
    assert.ok(!held[0].params.awaitPromise);
    assert.strictEqual(held[1].params.promiseObjectId, 'promise-1');
    assert.strictEqual(held[2].params.objectId, 'promise-1');
  }));

  test('evaluate releases the promise handle after a failed await, and rejects', step(async (t) => {
    const client = require(path.join(COMMANDS_DIR, 'cdp', 'client.js'));
    const received = [];

    let failure = null;
    await withPageEndpoint(t, heldPromiseSocket(received, { 'Runtime.awaitPromise': FAILED }), () => client.evaluate(client.MAIN_VIEW, EXPRESSION).catch((error) => { failure = error; }));

    assert.ok(failure instanceof Error);
    const held = received.filter((message) => message.method.startsWith('Runtime.'));
    assert.deepStrictEqual(held.map((message) => message.method), ['Runtime.evaluate', 'Runtime.awaitPromise', 'Runtime.releaseObject']);
    assert.strictEqual(held[2].params.objectId, 'promise-1');
  }));

  test('evaluate keeps the awaited answer when releasing the handle fails', step(async (t) => {
    const client = require(path.join(COMMANDS_DIR, 'cdp', 'client.js'));
    const received = [];
    const answers = { 'Runtime.awaitPromise': ANSWER, 'Runtime.releaseObject': FAILED };

    const answer = await withPageEndpoint(t, heldPromiseSocket(received, answers), () => client.evaluate(client.MAIN_VIEW, EXPRESSION));

    assert.strictEqual(answer, 42);
    const methods = received.map((message) => message.method);
    assert.ok(methods.includes('Runtime.releaseObject'), `expected ${JSON.stringify(methods)} to include ${JSON.stringify('Runtime.releaseObject')}`);
  }));
});
