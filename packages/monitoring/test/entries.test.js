/**
 * Entry tests: the platform wrappers.
 *
 * The load-bearing one: when the config says off, the SDK is never require()d
 * at all. That is the standard @omega.js/desktop set (a brand with no DSN must
 * not pay for a dependency it never uses), and it is checked against the real
 * require cache, not a stub.
 */
const assert = require('node:assert/strict');
const { once } = require('node:events');
const http = require('node:http');
const { Worker } = require('node:worker_threads');
const { describe, test, applyEnv, ownEnv, captureConsole, silenceConsole, stubModule } = require('@omega.js/devkit/test');

const node = require('../src/node.js');
const main = require('../src/main.js');
const renderer = require('../src/renderer.js');
const preload = require('../src/preload.js');
const { CUT_TRACE, sentTrace } = require('./lib/trace.js');

const DSN = 'https://key@o1.ingest.sentry.io/1';

// Every variable the gates read.
const SWITCHES = ['OMEGA_SENTRY_ENABLED', 'OMEGA_SENTRY_FORCE', 'OMEGA_ENVIRONMENT'];

// This process is a development run, so a read that misses the env it was handed shows.
applyEnv({ OMEGA_SENTRY_ENABLED: undefined, OMEGA_SENTRY_FORCE: undefined, OMEGA_ENVIRONMENT: 'development' });

// A packaged production artifact: nothing kills reporting, and its process
// names no environment, so the gates read the environment the BUILD baked
// into the host's config the way a renderer bundle does.
const PACKAGED = {
  config:     { environment: 'production', brand: { id: 'paperloom' }, monitoring: { providers: { sentry: { dsn: DSN } } } },
  getVersion: () => '1.4.2',
};

function sentryModulesLoaded() {
  return Object.keys(require.cache).filter((file) => file.includes(`${require('node:path').sep}@sentry${require('node:path').sep}`));
}

// What <entry> hands the electron SDK for the packaged host. The SDK is the ONE
// thing stubbed here: booting @sentry/electron in a bare Node process (no app,
// no ipc) would take the run down. The gates, the identity read and the tag
// are the real code path.
function packagedInit(t, entry) {
  const stubbed = {};
  const undos = ['@sentry/electron/main', '@sentry/electron/renderer']
    .map((request) => stubModule(require.resolve(request), { init: (options) => { stubbed.init = options; } }));

  try {
    // The disabled-reason log lines these entries print.
    silenceConsole(t);
    entry.initialize(PACKAGED, { env: ownEnv(SWITCHES) });
    return stubbed.init;
  } finally {
    entry.shutdown();
    undos.forEach((undo) => undo());
  }
}

// ─── A real report, over HTTP ─────────────────────────────────────────────────

// What a host names as private, each with a value of its own
const PRIVATE = {
  authorization: 'Bearer made-up-bearer',
  'omega-admin-key': 'made-up-admin-key',
  cookie: '__session=made-up-session',
  'omega-edge-key': 'made-up-edge-key',
};

// What the visitor asks for, a person's own words behind the question mark
const ASKED = '/omega/user?email=ada@brand.test';

// A visitor by each kind of address, and what the host says of both, joined to a colon too, beside
// what only looks like one
const VISITORS = ['203.0.113.7', '2001:db8:1:2::3'];
const SAID = `No answer for ${VISITORS[0]} on 1.2.3, nor for ${VISITORS[1]}. ip:${VISITORS[0]}:5123 ip:${VISITORS[1]}, Chrome/143.0.0.0 in google::firestore at 12:34:56`;
const SENT = 'No answer for *** on 1.2.3, nor for ***. ip:***:5123 ip:***, Chrome/143.0.0.0 in google::firestore at 12:34:56';

// The world outside the host, on a thread of its own: the SDK traces every server and every call of
// the thread it runs on, its own posts included. It says the port it takes reports on, then answers
// each message with all that was posted so far, once it has made the visit the message asks for.
const OUTSIDE = `
const http = require('node:http');
const { parentPort } = require('node:worker_threads');
const { gunzipSync } = require('node:zlib');

const posted = [];
const server = http.createServer((request, response) => {
  const chunks = [];
  request.on('data', (chunk) => chunks.push(chunk));
  request.on('end', () => {
    const bytes = Buffer.concat(chunks);
    posted.push((request.headers['content-encoding'] === 'gzip' ? gunzipSync(bytes) : bytes).toString());
    response.end('{}');
  });
});
server.listen(0, '127.0.0.1', () => parentPort.postMessage(server.address().port));

parentPort.on('message', async ({ visit, headers }) => {
  if (visit) await (await fetch(visit, { headers })).text();
  parentPort.postMessage(posted);
});
`;

/** Send <message> to the outside, and answer what was posted there by then. */
async function ask(outside, message) {
  const answered = once(outside, 'message');
  outside.postMessage(message);
  const [posted] = await answered;

  return posted;
}

/**
 * One request to a host that reports through the real SDK with every trace sampled, whose route
 * fails: what the SDK posted of it.
 * @returns {Promise<Array<{ type: string, body: object, text: string }>>} Each post: its kind
 *   (`event`, `transaction`), what it holds, and its whole text as it was sent
 */
async function postedOfOneRequest() {
  const outside = new Worker(OUTSIDE, { eval: true });
  const [port] = await once(outside, 'message');
  const Sentry = node.initialize({
    config: { providers: { sentry: { dsn: `http://key@127.0.0.1:${port}/1`, tracesSampleRate: 1 } } },
    release: { id: 'paperloom', version: '1.4.2' },
    isProduction: true,
    env: ownEnv({ OMEGA_SENTRY_ENABLED: undefined, OMEGA_SENTRY_FORCE: undefined, OMEGA_ENVIRONMENT: 'production' }),
    privateHeaders: Object.keys(PRIVATE),
  });
  const ended = Promise.withResolvers();
  const host = http.createServer((request, response) => {
    // The trace ends as the answer closes, and the SDK hears that first
    response.once('close', ended.resolve);
    console.warn(SAID);
    Sentry.getActiveSpan().setAttribute('fixture.said', SAID);
    Sentry.captureException(new Error(SAID));
    response.end();
  });

  try {
    host.listen(0, '127.0.0.1');
    await once(host, 'listening');
    await ask(outside, { visit: `http://127.0.0.1:${host.address().port}${ASKED}`, headers: { ...PRIVATE, 'x-fixture': 'kept', 'x-forwarded-for': VISITORS[0] } });
    await ended.promise;
    assert.strictEqual(await Sentry.flush(), true, 'all of it went out');

    // An envelope is a line of JSON for its header, then one for an item's header and one for the item
    return (await ask(outside, {})).map((text) => {
      const [, { type }, body] = text.split('\n').filter(Boolean).map((line) => JSON.parse(line));

      return { type, body, text };
    });
  } finally {
    host.close();
    host.closeAllConnections();
    await Sentry.close();
    await outside.terminate();
  }
}

// One run for every case that reads it: a process keeps the tracer of the first SDK it starts
let posts;
const posted = () => (posts = posts || postedOfOneRequest());

/** The one post of a kind among all. */
function onlyPost(all, kind) {
  const found = all.filter(({ type }) => type === kind);
  assert.strictEqual(found.length, 1, `one ${kind} among: ${all.map(({ type }) => type).join(', ')}`);

  return found[0];
}

/** That the one post of a kind among all holds no private value in its whole text, and no private header or cookie in its request, which kept the other header. */
function assertHoldsNonePrivate(all, kind) {
  const { body, text } = onlyPost(all, kind);
  assert.deepStrictEqual(Object.values(PRIVATE).filter((value) => text.includes(value)), []);
  assert.deepStrictEqual(Object.keys(PRIVATE).filter((name) => name in body.request.headers), []);
  assert.deepStrictEqual(body.request.cookies ?? {}, {});
  assert.strictEqual(body.request.headers['x-fixture'], 'kept', text);
}

describe('entries', () => {
  test('an off config never loads an SDK: not @sentry/node, not @sentry/electron', (t) => {
    silenceConsole(t);
    assert.deepStrictEqual(sentryModulesLoaded(), [], 'nothing is loaded before the first initialize');

    // A production process: only the off config keeps the SDK out.
    const env = ownEnv({ OMEGA_ENVIRONMENT: 'production' });
    assert.strictEqual(node.initialize({ config: { providers: { sentry: { dsn: '' } } }, isProduction: false, env }), null, 'the node entry hands back no SDK');
    main.initialize({ config: { environment: 'testing', monitoring: { providers: { sentry: { dsn: '' } } } }, getVersion: () => '1.0.0' }, { env });
    preload.initialize({ config: { environment: 'testing', monitoring: { providers: { sentry: { dsn: '' } } } } }, { env });

    assert.strictEqual(main._enabled, false);
    assert.strictEqual(preload._enabled, false);
    assert.deepStrictEqual(sentryModulesLoaded(), [], 'and still nothing is loaded after');
  });

  test('a disabled main captures nothing and throws nothing', (t) => {
    silenceConsole(t);
    main.shutdown();
    main.captureException(new Error('never reported'));
    main.captureMessage('never reported');
    main.setUser({ uid: 'abc' });
    preload.shutdown();
    preload.captureException(new Error('never reported'));
  });

  test('the line a disabled main logs opens with its own tag', (t) => {
    const lines = captureConsole(t, ['log', 'info', 'warn', 'error', 'debug']);
    main.initialize({ config: { environment: 'testing', monitoring: { providers: { sentry: { dsn: '' } } } }, getVersion: () => '1.0.0' }, { env: ownEnv(SWITCHES) });

    assert.strictEqual(lines.length, 1);
    assert.match(lines[0], /^\[@omega\.js\/monitoring:main\] /);
  });

  test('the node entry runs its host gates: a test run reports nothing', (t) => {
    silenceConsole(t);
    const Sentry = node.initialize({
      config: { providers: { sentry: { dsn: DSN } } },
      isProduction: true,
      env: ownEnv({ OMEGA_ENVIRONMENT: 'testing' }),
    });
    assert.strictEqual(Sentry, null);
    assert.deepStrictEqual(sentryModulesLoaded(), [], 'a killed run never loads the SDK either');
  });

  test('an entry answers from the env it is handed, and from the process with none', (t) => {
    silenceConsole(t);
    t.after(() => preload.shutdown());

    preload.initialize(PACKAGED, { env: ownEnv(SWITCHES) });
    assert.strictEqual(preload._enabled, true, 'a packaged run reports');

    preload.initialize(PACKAGED);
    assert.strictEqual(preload._enabled, false, 'this process is a development run');
  });

  test('the package entry resolves to the main-process module outside a renderer', () => {
    assert.strictEqual(require('../src/index.js'), main);
  });

  test('the electron entries tag the release brand.id@version, the one format every target uses', (t) => {
    assert.strictEqual(packagedInit(t, main).release, 'paperloom@1.4.2', 'main tags the app version under the brand id');
    assert.strictEqual(packagedInit(t, renderer).release, 'paperloom@1.4.2', 'the renderer reports the same release as its main process');
  });

  test('a trace of an app\'s main process leaves with each address up to its question mark, and its error report with the whole of it', (t) => {
    const options = packagedInit(t, main);
    assert.deepStrictEqual(sentTrace(options), CUT_TRACE);

    // With no word of the host's on it, the SDK sends an error report as it is
    const { beforeSend = (event) => event } = options;
    assert.strictEqual(beforeSend({ request: { url: `https://api.brand.test${ASKED}` } }, {}).request.url, `https://api.brand.test${ASKED}`);
  });

  // The last five of the file load the real SDK, which the cases above check is never loaded
  test('a node report of a request holds none of the headers the host calls private, and every other one', async (t) => {
    silenceConsole(t);

    assertHoldsNonePrivate(await posted(), 'event');
  });

  test('a node trace of a request holds none of the headers the host calls private, and every other one', async (t) => {
    silenceConsole(t);

    assertHoldsNonePrivate(await posted(), 'transaction');
  });

  test('a node report holds no visitor\'s address, in the error or in the console lines it carries, and a version number stays', async (t) => {
    silenceConsole(t);

    const { body, text } = onlyPost(await posted(), 'event');

    assert.strictEqual(body.exception.values[0].value, SENT);
    assert.deepStrictEqual(body.breadcrumbs.map(({ message }) => message).filter((line) => line?.startsWith('No answer for')), [SENT]);
    assert.deepStrictEqual(VISITORS.filter((address) => text.includes(address)), []);
  });

  test('a node trace holds no visitor\'s address, the one the SDK notes of the request included, and a version number stays', async (t) => {
    silenceConsole(t);

    const { body, text } = onlyPost(await posted(), 'transaction');

    const { data } = body.contexts.trace;
    assert.deepStrictEqual([data['http.client_ip'], data['fixture.said']], ['***', SENT]);
    assert.deepStrictEqual(VISITORS.filter((address) => text.includes(address)), []);
  });

  test('a node trace holds the address of its request up to the question mark, and the error report the whole of it', async (t) => {
    silenceConsole(t);

    const all = await posted();
    const read = (kind) => ['/omega/user', 'ada@brand.test'].filter((part) => decodeURIComponent(onlyPost(all, kind).text).includes(part));
    assert.deepStrictEqual({ trace: read('transaction'), report: read('event') }, { trace: ['/omega/user'], report: ['/omega/user', 'ada@brand.test'] });
  });
});
