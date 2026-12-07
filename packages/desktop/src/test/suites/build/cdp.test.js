// Build-layer tests for the `mgr cdp` toolkit (src/commands/cdp.js + cdp/).
// The IO surface (live CDP endpoint, screencapture, osascript) only exists
// with a running consumer app, so this covers the pure parts: target
// matching, config resolvers, dispatch, and that every module loads cleanly;
// the client's crash handling runs against a stub page socket.

const http = require('http');
const path = require('path');
const defineCases = require('@omega.js/devkit/test/define-cases');

const COMMANDS_DIR = path.join(__dirname, '..', '..', '..', 'commands');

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
// `Socket` standing in for the page's WebSocket while `fn` runs.
async function withPageEndpoint(Socket, fn) {
  const server = http.createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify([{ type: 'page', url: 'file:///x/dist/views/main/index.html', webSocketDebuggerUrl: 'ws://127.0.0.1/devtools/page/1' }]));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const saved = { port: process.env.OMEGA_CDP_PORT, WebSocket: globalThis.WebSocket };
  process.env.OMEGA_CDP_PORT = String(server.address().port);
  globalThis.WebSocket = Socket;
  try {
    return await fn();
  } finally {
    globalThis.WebSocket = saved.WebSocket;
    if (saved.port === undefined) delete process.env.OMEGA_CDP_PORT;
    else process.env.OMEGA_CDP_PORT = saved.port;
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

module.exports = defineCases({
  type: 'suite',
  layer: 'build',
  description: 'mgr cdp — CLI toolkit pure parts',
  tests: [
    {
      name: 'pickTarget matches page targets by URL substring',
      run: (ctx) => {
        const client = require(path.join(COMMANDS_DIR, 'cdp', 'client.js'));

        ctx.expect(client.pickTarget(PAGES, client.MAIN_VIEW).url).toBe('file:///x/dist/views/main/index.html');
        ctx.expect(client.pickTarget(PAGES, 'app://overlay').url).toBe('app://overlay/');
        ctx.expect(client.pickTarget(PAGES, 'example.com').url).toBe('https://example.com/');
      },
    },
    {
      name: 'pickTarget returns null for no match, empty matcher, and non-page targets',
      run: (ctx) => {
        const client = require(path.join(COMMANDS_DIR, 'cdp', 'client.js'));

        ctx.expect(client.pickTarget(PAGES, 'app://nope')).toBe(null);
        ctx.expect(client.pickTarget(PAGES, '')).toBe(null);
        ctx.expect(client.pickTarget([{ type: 'other', url: 'app://x/' }], 'app://x')).toBe(null);
      },
    },
    {
      name: 'appNames: Electron always; productName appended when configured',
      run: (ctx) => {
        const client = require(path.join(COMMANDS_DIR, 'cdp', 'client.js'));

        ctx.expect(client.appNames({})).toEqual(['Electron']);
        ctx.expect(client.appNames(null)).toEqual(['Electron']);
        ctx.expect(client.appNames({ app: { productName: 'Somiibo' } })).toEqual(['Electron', 'Somiibo']);
      },
    },
    {
      name: 'readyMatcher: main view by default, config cdp.readySignal wins',
      run: (ctx) => {
        const client = require(path.join(COMMANDS_DIR, 'cdp', 'client.js'));

        ctx.expect(client.readyMatcher({})).toBe(client.MAIN_VIEW);
        ctx.expect(client.readyMatcher(null)).toBe(client.MAIN_VIEW);
        ctx.expect(client.readyMatcher({ cdp: { readySignal: 'app://overlay' } })).toBe('app://overlay');
      },
    },
    {
      name: 'dispatcher rejects missing and unknown subcommands',
      run: async (ctx) => {
        const dispatch = require(path.join(COMMANDS_DIR, 'cdp.js'));

        let missing = null;
        await dispatch({ _: ['cdp'] }).catch((error) => { missing = error; });
        ctx.expect(missing && missing.message).toBe('Missing cdp subcommand');

        let unknown = null;
        await dispatch({ _: ['cdp', 'bogus'] }).catch((error) => { unknown = error; });
        ctx.expect(unknown && unknown.message).toBe('Unknown cdp subcommand "bogus"');
      },
    },
    {
      name: 'every subcommand module loads and exports a handler function',
      run: (ctx) => {
        for (const sub of ['status', 'eval', 'shot', 'capture', 'theme', 'relaunch', 'quit']) {
          const handler = require(path.join(COMMANDS_DIR, 'cdp', `${sub}.js`));
          ctx.expect(typeof handler).toBe('function');
        }
        const quit = require(path.join(COMMANDS_DIR, 'cdp', 'quit.js'));
        ctx.expect(typeof quit.quitAndDrain).toBe('function');
      },
    },
    {
      name: 'evaluate rejects as soon as the target crashes, and its command timer is cleared',
      run: async (ctx) => {
        const clientPath = require.resolve(path.join(COMMANDS_DIR, 'cdp', 'client.js'));
        const client = require(clientPath);

        // Every timer the client itself sets, until it fires or is cleared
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
          await withPageEndpoint(CrashingSocket, () => client.evaluate(client.MAIN_VIEW, '1 + 1').catch((error) => { failure = error; }));
        } finally {
          globalThis.setTimeout = saved.setTimeout;
          globalThis.clearTimeout = saved.clearTimeout;
        }

        ctx.expect(failure && failure.message).toMatch(/crash/i);
        ctx.expect(pending.size).toBe(0);
      },
    },
    {
      name: 'evaluate of a promise sends the text as given, awaits the promise by its handle, then releases it',
      run: async (ctx) => {
        const client = require(path.join(COMMANDS_DIR, 'cdp', 'client.js'));
        const received = [];

        const answer = await withPageEndpoint(heldPromiseSocket(received, { 'Runtime.awaitPromise': ANSWER }), () => client.evaluate(client.MAIN_VIEW, EXPRESSION));

        ctx.expect(answer).toBe(42);
        const held = received.filter((message) => message.method.startsWith('Runtime.'));
        ctx.expect(held.map((message) => message.method)).toEqual(['Runtime.evaluate', 'Runtime.awaitPromise', 'Runtime.releaseObject']);
        ctx.expect(held[0].params.expression).toBe(EXPRESSION);
        ctx.expect(held[0].params.awaitPromise).toBeFalsy();
        ctx.expect(held[1].params.promiseObjectId).toBe('promise-1');
        ctx.expect(held[2].params.objectId).toBe('promise-1');
      },
    },
    {
      name: 'evaluate releases the promise handle after a failed await, and rejects',
      run: async (ctx) => {
        const client = require(path.join(COMMANDS_DIR, 'cdp', 'client.js'));
        const received = [];

        let failure = null;
        await withPageEndpoint(heldPromiseSocket(received, { 'Runtime.awaitPromise': FAILED }), () => client.evaluate(client.MAIN_VIEW, EXPRESSION).catch((error) => { failure = error; }));

        ctx.expect(failure).toBeInstanceOf(Error);
        const held = received.filter((message) => message.method.startsWith('Runtime.'));
        ctx.expect(held.map((message) => message.method)).toEqual(['Runtime.evaluate', 'Runtime.awaitPromise', 'Runtime.releaseObject']);
        ctx.expect(held[2].params.objectId).toBe('promise-1');
      },
    },
    {
      name: 'evaluate keeps the awaited answer when releasing the handle fails',
      run: async (ctx) => {
        const client = require(path.join(COMMANDS_DIR, 'cdp', 'client.js'));
        const received = [];
        const answers = { 'Runtime.awaitPromise': ANSWER, 'Runtime.releaseObject': FAILED };

        const answer = await withPageEndpoint(heldPromiseSocket(received, answers), () => client.evaluate(client.MAIN_VIEW, EXPRESSION));

        ctx.expect(answer).toBe(42);
        ctx.expect(received.map((message) => message.method)).toContain('Runtime.releaseObject');
      },
    },
  ],
});
