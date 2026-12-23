// The ONE `Omega` runtime every extension context exports: each context module
// exports a ready-made instance as its default and the class as the named `Omega`.
// Two classes carry the seven contexts, omega.js (background, content, offscreen)
// and page-context.js (the page contexts, on @omega.js/client), both taking their
// members from contextMembers(). The cases run in the real worker and real pages of
// a scratch build; a Firebase session alone is staged, since a real signed-in one
// needs the auth emulator, which the e2e-extension lane drives.

const path = require('path');
const fs = require('fs');
const http = require('http');
const { pathToFileURL } = require('url');
const assert = require('node:assert/strict');
const { describe, test, before, after } = require('@omega.js/extension/test');
const { chromeMissing } = require('../../../dist/vendor/devkit/test/browser.js');
const { omegaExtension, PAGES } = require('../../lib/_omega-extension.js');

const SRC = path.join(__dirname, '..', '..', '..', 'dist');
const read = (...segments) => fs.readFileSync(path.join(SRC, ...segments), 'utf8');
const url = (...segments) => pathToFileURL(path.join(SRC, ...segments)).href;

const PAGE_CONTEXTS = ['popup', 'options', 'sidepanel', 'page'];
const BASE_CONTEXTS = ['background', 'content', 'offscreen'];
const ALL_CONTEXTS = [...BASE_CONTEXTS, ...PAGE_CONTEXTS];

// A testing build's background config, its API on the local stack's `hosting` port
function testingConfig(hosting) {
  return { environment: 'testing', brand: { url: 'https://playground.omegajs.dev' }, dev: { ports: { hosting } } };
}

// A local API that records what reaches it and answers `answer`, until case `t` ends
async function startApi(t, answer = { ok: true }) {
  const received = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      received.push({ method: req.method, url: req.url, authorization: req.headers.authorization, body });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(answer));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const close = () => new Promise((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });
  t.after(close);
  return { port: server.address().port, received, close };
}

// A signed-in page's account: the stored document with an active paid plan
const IDENTITY = { uid: 'user-1', email: 'one@example.com', displayName: 'One', photoURL: 'https://example.com/one.png', emailVerified: true };
const DOCUMENT = { subscription: { product: { id: 'premium' }, status: 'active' } };

describe('Omega in the real contexts: one instance per context, the context members, auth.user a User', { skip: chromeMissing(__dirname) }, () => {
  let extension;
  before(async () => { extension = await omegaExtension(); });
  after(() => extension?.close());

  test('each of the seven contexts is one instance of its named class, carrying its context, extension, logger and messenger', async (t) => {
    const facts = () => ({
      own: omega instanceof Omega,
      context: omega.context,
      logger: omega.logger.tag,
      sender: omega.messenger.sender,
      runtime: omega.extension.runtime.id === chrome.runtime.id,
      version: omega.version,
    });
    const seen = [await extension.inWorker(facts)];
    for (const name of PAGES) seen.push(await (await extension.openPage(t, name)).run(facts));

    assert.deepStrictEqual(seen, ['background', ...PAGES].map((name) => ({
      own: true, context: name, logger: `[@omega.js/extension:${name}]`, sender: name, runtime: true, version: '1.2.3',
    })));
    assert.deepStrictEqual(['background', ...PAGES].sort(), [...ALL_CONTEXTS].sort());
  });

  test('the base class carries config, the env helpers and getApiUrl, and initialize() settles ready', async (t) => {
    const page = await extension.openPage(t, 'offscreen');
    const value = await page.run(async () => {
      const baked = omega.config.brand.id;
      omega.config = { environment: 'production', brand: { url: 'https://playground.omegajs.dev' } };
      return {
        baked,
        environment: omega.getEnvironment(),
        production: omega.isProduction(),
        api: omega.getApiUrl(),
        initialized: await omega.initialize() === omega,
        ready: await omega.ready === omega,
      };
    });

    assert.deepStrictEqual(value, {
      baked: 'scratch', environment: 'production', production: true, api: 'https://api.playground.omegajs.dev', initialized: true, ready: true,
    });
  });

  test('background auth.user is a signed-out User until a page pushes its account, then plan reads from it', async (t) => {
    const api = await startApi(t);
    const popup = await extension.openPage(t, 'popup');
    const userFacts = () => {
      const { user } = omega.auth;
      const { displayName, photoURL, emailVerified } = user.profile;
      return { authenticated: user.authenticated, plan: user.plan, identity: { uid: user.uid, email: user.email, displayName, photoURL, emailVerified }, document: user.toJSON() };
    };

    const signedOut = await extension.inWorker((uid) => {
      globalThis.landed = [];
      globalThis.pushed = [];
      omega.auth.listen(({ user }) => landed.push(user));
      omega.messenger.onMessage(({ command, payload }) => { if (command === 'omega:syncAuth') pushed.push(payload); });
      omega.auth._firebaseAuth = { currentUser: { uid } };
      return { authenticated: omega.auth.user.authenticated, plan: omega.auth.user.plan };
    }, IDENTITY.uid);

    // The page's own boot, its session staged signed in: the push is the real sync's.
    const pageDocument = await popup.run(async (hosting, document, identity) => {
      window.OMEGA_BUILD_JSON.config.dev = { ports: { hosting } };
      const user = new omega.auth.user.constructor(document, identity);
      omega.auth.listen = (options, callback) => (callback || options)({ user, denied: false });
      await omega.initialize();
      return user.toJSON();
    }, api.port, DOCUMENT, IDENTITY);
    const landed = await extension.inWorker(userFacts);

    assert.deepStrictEqual(signedOut, { authenticated: false, plan: 'basic' });
    assert.deepStrictEqual(await extension.inWorker(() => globalThis.pushed), [{ ...IDENTITY, document: pageDocument }]);
    assert.deepStrictEqual(landed, { authenticated: true, plan: 'premium', identity: IDENTITY, document: pageDocument });
    assert.strictEqual(await extension.inWorker(() => globalThis.landed.at(-1) === omega.auth.user), true);

    // The session ends: the account goes with it
    const { authenticated, plan } = await extension.inWorker(`() => { omega.auth.handleAuthStateChange(null); return (${userFacts})(); }`);
    assert.deepStrictEqual({ authenticated, plan }, { authenticated: false, plan: 'basic' });
  });

  test('background lands nothing from a page whose uid is not its session\'s', async (t) => {
    const popup = await extension.openPage(t, 'popup');
    await extension.inWorker(() => { omega.auth._firebaseAuth = { currentUser: null }; });

    const answer = await popup.run((payload) => omega.messenger.send({ destination: 'background', command: 'omega:syncAuth', payload }), { ...IDENTITY, document: DOCUMENT });

    assert.deepStrictEqual(answer, { needsSync: true, signOut: true });
    const user = await extension.inWorker(() => ({ authenticated: omega.auth.user.authenticated, plan: omega.auth.user.plan }));
    assert.deepStrictEqual(user, { authenticated: false, plan: 'basic' });
  });

  // Desktop main's shape: `omega.auth.getIdToken()` is the session's token,
  // and the instance fetches with it
  test('background\'s omega.request posts with the token omega.auth.getIdToken returns; signed out, getIdToken is null', async (t) => {
    const api = await startApi(t);
    const value = await extension.inWorker(async (config) => {
      const own = new Omega();
      own.config = config;
      own.auth._firebaseAuth = { currentUser: { getIdToken: async () => 'token-1' } };
      const signedIn = await own.auth.getIdToken();
      const answer = await own.request('/notes', { method: 'POST', body: { text: 'hi' } });
      own.auth._firebaseAuth = { currentUser: null };
      const signedOut = await own.auth.getIdToken();
      own.auth._firebaseAuth = null;
      return { signedIn, answer, signedOut, unbuilt: await own.auth.getIdToken() };
    }, testingConfig(api.port));

    assert.deepStrictEqual(value, { signedIn: 'token-1', answer: { ok: true }, signedOut: null, unbuilt: null });
    assert.deepStrictEqual(api.received, [{ method: 'POST', url: '/notes', authorization: 'Bearer token-1', body: '{"text":"hi"}' }]);
  });

  // Background's own sign-in, a restored session or the website's token, lands its account.
  test('background lands its signed-in session\'s account: the stored document, the identity alone on a failed read, nothing once the session moved on', async (t) => {
    const api = await startApi(t, { user: DOCUMENT });
    const down = await startApi(t);
    await down.close();

    const land = (port, movedTo = null) => extension.inWorker(async (config, identity, uid) => {
      const own = new Omega();
      own.config = config;
      const session = { ...identity, getIdToken: async () => 'token-1' };
      own.auth._firebaseAuth = { currentUser: uid ? { uid, getIdToken: async () => 'token-2' } : session };
      await own.auth.landAccount(session);
      const { user } = own.auth;
      return { authenticated: user.authenticated, uid: user.uid, plan: user.plan, displayName: user.profile.displayName };
    }, testingConfig(port), IDENTITY, movedTo);

    assert.deepStrictEqual(await land(api.port), { authenticated: true, uid: 'user-1', plan: 'premium', displayName: 'One' });
    assert.deepStrictEqual(api.received, [{ method: 'GET', url: '/omega/user', authorization: 'Bearer token-1', body: '' }]);

    const identity = await land(down.port);
    assert.deepStrictEqual({ ...identity, displayName: undefined }, { authenticated: true, uid: 'user-1', plan: 'basic', displayName: undefined });

    assert.strictEqual((await land(api.port, 'user-2')).authenticated, false);
  });

  // A tab of the browser's own, already closed, and a real one to go back to.
  async function tabs(t) {
    const source = await (await extension.openPage(t, 'options')).run(async () => (await chrome.tabs.getCurrent()).id);
    const gone = await extension.inWorker(async () => {
      const { id } = await chrome.tabs.create({ url: chrome.runtime.getURL('options.html') });
      await chrome.tabs.remove(id);
      return id;
    });
    await extension.openPage(t, 'popup');   // the front tab, so the source is not active yet
    return { source, gone };
  }

  // The user may close the auth tab before the sign-in closes it.
  test('background still reactivates the source tab when the auth tab is already gone, which it logs as no error', async (t) => {
    const { source, gone } = await tabs(t);
    const value = await extension.inWorker(async (goneId, sourceId) => {
      const active = async () => (await chrome.tabs.get(sourceId)).active;
      const lines = { log: [], error: [] };
      const auth = new omega.auth.constructor(omega);
      // A logger's methods only read, so the case hands this auth one of its own.
      const keep = (level) => (...args) => lines[level].push(args.map(String));
      auth.logger = { ...auth.logger, log: keep('log'), error: keep('error') };
      const before = await active();
      await auth.closeAuthTab(goneId, sourceId);
      return { before, after: await active(), lines };
    }, gone, source);

    assert.deepStrictEqual([value.before, value.after], [false, true]);
    assert.ok(value.lines.log.some((args) => args.includes(String(gone))), `the gone auth tab is logged: ${JSON.stringify(value.lines)}`);
    assert.deepStrictEqual(value.lines.error, []);
  });

  // Only Chrome's gone-tab error is the expected case. The other failure is one a person
  // causes, dragging a tab as the sign-in lands, so that one answer is staged.
  test('any other failure to go back to the source tab is reported as an error', async (t) => {
    const { source, gone } = await tabs(t);
    const errors = await extension.inWorker(async (goneId, sourceId) => {
      const tabsApi = {
        remove: (id) => chrome.tabs.remove(id),
        update: async () => { throw new Error('Tabs cannot be edited right now (user may be dragging a tab).'); },
      };
      const auth = new omega.auth.constructor(Object.assign(Object.create(omega), { extension: { tabs: tabsApi } }));
      const lines = [];
      auth.logger = { ...auth.logger, error: (...args) => lines.push(args.map(String)) };
      await auth.closeAuthTab(goneId, sourceId);
      return lines;
    }, gone, source);

    assert.strictEqual(errors.length, 1);
    assert.ok(errors[0].includes(String(source)), JSON.stringify(errors));
    assert.ok(errors[0].some((arg) => arg.includes('Tabs cannot be edited')), JSON.stringify(errors));
  });
});

describe('Omega: the module shapes', () => {
  test('every context module exports ONE instance and its class (source pin)', () => {
    for (const name of ALL_CONTEXTS) {
      const source = read(`${name}.js`);
      assert.match(source, /^const omega = new Omega\([^)]*\);$/m);
      assert.match(source, /^export default omega;$/m);
      assert.match(source, /^export \{ Omega \};$/m);
    }
    for (const name of PAGE_CONTEXTS) {
      assert.strictEqual(read(`${name}.js`).includes("import { Omega } from './page-context.js';"), true);
    }
    for (const name of BASE_CONTEXTS) {
      assert.strictEqual(read(`${name}.js`).includes('class Omega extends BaseOmega {'), true);
    }
    // The page class is the client's base class, with the context members
    const page = read('page-context.js');
    assert.strictEqual(page.includes("import { Omega as ClientOmega } from '@omega.js/client';"), true);
    assert.strictEqual(page.includes('class Omega extends ClientOmega {'), true);
  });

  test('a page context\'s auth is the client\'s Auth plus openPage(), and auth.user is a User', async () => {
    const { Omega: ClientOmega } = await import('@omega.js/client');
    const { default: Auth } = await import('@omega.js/client/modules/auth.js');
    const { ExtensionAuth } = await import(url('lib', 'extension-auth.js'));

    const auth = new ExtensionAuth(new ClientOmega());

    assert.ok(auth instanceof Auth);
    assert.strictEqual(typeof auth.openPage, 'function');
    assert.strictEqual(auth.user.constructor.name, 'User');
    assert.strictEqual(auth.user.authenticated, false);
    assert.strictEqual(auth.user.plan, 'basic');

    // The page class installs it over the client's Auth
    assert.strictEqual(read('page-context.js').includes('this.auth = new ExtensionAuth(this);'), true);
  });

  test('the boot restore and the website token sign-in both land through landAccount, and the sign-in closes its tabs (source pin)', () => {
    const source = read('lib', 'background-auth.js');
    const body = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));
    assert.match(body('async restoreSession(', 'getFirebaseAuth() {'), /await this\.landAccount\(firebaseUser\);/);
    assert.match(body('async handleAuthToken(', 'async broadcastAuthToken('), /this\.omega\.messenger\.holdUntil\(this\.landAccount\(user\)\);/);
    assert.match(body('async handleAuthToken(', 'async closeAuthTab('), /await this\.closeAuthTab\(tabId, authSourceTabId\);/);
  });

  test('background builds its auth and its messenger like every context (source pin)', () => {
    const source = read('background.js');
    assert.strictEqual(source.includes("super('background');"), true);
    assert.strictEqual(source.includes('this.auth = new BackgroundAuth(this);'), true);
    // No Firebase stub, no library slots, no second logger
    assert.strictEqual(source.includes('initializeFirebase'), false);
    assert.strictEqual(source.includes('libraries'), false);
    assert.strictEqual(source.includes('authLogger'), false);
  });

  // `.` is the build-time entry; each context imports its instance by subpath
  test('the package root exports { version, build, require } and nothing else', () => {
    const root = require('@omega.js/extension');
    assert.deepStrictEqual(Object.keys(root).sort(), ['build', 'require', 'version']);
    assert.strictEqual(root.version, require(path.join(SRC, '..', 'package.json')).version);
    // Compared by shape: the scratch build may have reloaded the build module
    assert.deepStrictEqual(Object.keys(root.build).sort(), Object.keys(require(path.join(SRC, 'build.js'))).sort());
  });
});
