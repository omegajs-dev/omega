// Build-layer tests for the `mgr cdp` toolkit (src/commands/cdp.js + cdp/).
// screencapture, osascript and the relaunch only exist with a running consumer
// app, so the first suite covers the pure parts: target matching, config
// resolvers, dispatch, and that every module loads cleanly. The client's evaluate
// runs on a real Chrome's DevTools endpoint, the wire a running app answers on.

const path = require('path');
const { pathToFileURL } = require('url');
const assert = require('node:assert/strict');
const { describe, test, steps, before, after, ownEnv, writeTree, SPAWN_TIMEOUT } = require('@omega.js/desktop/test');
const { launchBrowser, closeChrome, chromeMissing } = require('../../../dist/vendor/devkit/test/browser.js');

const COMMANDS_DIR = path.join(__dirname, '..', '..', '..', 'dist', 'commands');

const EXPRESSION = 'const n = 40;\nnew Promise((resolve) => setTimeout(() => resolve(n + 2), 5))';
// A promise the page never settles, the flag saying the page has made it.
const NEVER = 'window.waiting = true;\nnew Promise(() => {})';

// For the rest of case `t`, the client's real page socket, noting each command it
// sends. `rewrite` changes one command on its way to Chrome, for a reply Chrome
// never gives to what the client sends.
function tapSocket(t, rewrite = (message) => message) {
  const sent = [];
  const { WebSocket } = globalThis;
  t.mock.property(globalThis, 'WebSocket', class extends WebSocket {
    send(data) {
      const message = JSON.parse(data);
      sent.push(message);
      super.send(JSON.stringify(rewrite(message)));
    }
  });
  return () => sent.filter((message) => message.method.startsWith('Runtime.'));
}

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

});

describe('mgr cdp: evaluate on a real page', { skip: chromeMissing(__dirname) }, () => {
  const clientPath = require.resolve(path.join(COMMANDS_DIR, 'cdp', 'client.js'));
  const client = require(clientPath);
  let browser;

  before(async () => { browser = await launchBrowser({ from: __dirname }); });
  after(() => closeChrome(browser));

  // A page of case `t`'s own, at a main view's path: the matcher that picks it and
  // the env naming Chrome's DevTools port.
  async function openView(t) {
    const dir = writeTree({ 'views/main/index.html': '<!doctype html><title>main</title>' }, 'desktop-cdp-');
    const page = await browser.newPage();
    // A page its case crashed has nothing left to close.
    t.after(() => page.close().catch(() => {}));
    await page.goto(pathToFileURL(path.join(dir, 'views', 'main', 'index.html')).href);
    return { page, matcher: `${path.basename(dir)}${client.MAIN_VIEW}`, env: ownEnv({ OMEGA_CDP_PORT: new URL(browser.wsEndpoint()).port }) };
  }

  test('evaluate rejects as soon as the target crashes, and its command timer is cleared', async (t) => {
    const { page, matcher, env } = await openView(t);

    // Every timer the client itself sets, until it fires or is cleared. Swapped
    // by hand around the one call; every other timer passes through uncounted.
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

    let failure;
    try {
      const evaluating = client.evaluate(matcher, NEVER, { env }).then(() => null, (error) => error);
      await page.waitForFunction('window.waiting');
      const session = await page.createCDPSession();
      session.send('Page.crash').catch(() => {});   // a dead renderer answers nothing
      failure = await evaluating;
    } finally {
      globalThis.setTimeout = saved.setTimeout;
      globalThis.clearTimeout = saved.clearTimeout;
    }

    assert.match(failure?.message, /crash/i);
    assert.strictEqual(pending.size, 0);
  });

  test('evaluate of a promise sends the text as given, awaits the promise by its handle, then releases it', async (t) => {
    const { matcher, env } = await openView(t);
    const sent = tapSocket(t);

    assert.strictEqual(await client.evaluate(matcher, EXPRESSION, { env }), 42);

    const [evaluated, awaited, released] = sent();
    assert.deepStrictEqual(sent().map((message) => message.method), ['Runtime.evaluate', 'Runtime.awaitPromise', 'Runtime.releaseObject']);
    assert.strictEqual(evaluated.params.expression, EXPRESSION);
    assert.ok(!evaluated.params.awaitPromise);
    assert.strictEqual(typeof awaited.params.promiseObjectId, 'string');
    assert.strictEqual(released.params.objectId, awaited.params.promiseObjectId);
  });

  // The page goes away under the await, which Chrome answers with an error of its own.
  test('evaluate releases the promise handle after a failed await, and rejects', async (t) => {
    const { page, matcher, env } = await openView(t);
    const sent = tapSocket(t);

    const evaluating = client.evaluate(matcher, NEVER, { env }).then(() => null, (error) => error);
    await t.waitFor(() => assert.ok(sent().some((message) => message.method === 'Runtime.awaitPromise')), { timeout: SPAWN_TIMEOUT });
    await page.goto('about:blank');

    assert.match((await evaluating)?.message, /^Runtime\.awaitPromise failed in file:/);
    const [, awaited, released] = sent();
    assert.deepStrictEqual(sent().map((message) => message.method), ['Runtime.evaluate', 'Runtime.awaitPromise', 'Runtime.releaseObject']);
    assert.strictEqual(released.params.objectId, awaited.params.promiseObjectId);
  });

  // Chrome refuses no release the client can send, so this one loses its handle on the way.
  test('evaluate keeps the awaited answer when releasing the handle fails', async (t) => {
    const { matcher, env } = await openView(t);
    const sent = tapSocket(t, (message) => (message.method === 'Runtime.releaseObject' ? { ...message, params: {} } : message));

    assert.strictEqual(await client.evaluate(matcher, EXPRESSION, { env }), 42);
    assert.strictEqual(sent().at(-1).method, 'Runtime.releaseObject');
  });
});
