// The ONE `Omega` runtime every extension context exports: each context module
// exports a ready-made instance as its default and the class as the named `Omega`.
// Two classes carry the seven contexts, omega.js (background, content, offscreen)
// and page-context.js (the page contexts, on @omega.js/client), both taking their
// members from contextMembers(). Loaded for real where Node can load it, under a
// `chrome.runtime` seam (utils/chrome-runtime.js); the page contexts only load in
// a browser, so those are pinned by source.

const path = require('path');
const fs = require('fs');
const http = require('http');
const { pathToFileURL } = require('url');
const assert = require('node:assert/strict');
const { describe, test, steps, withEnv, captureConsole } = require('@omega.js/extension/test');
const { User } = require('../../dist/vendor/account/index.js');
const { RUNTIME, withRuntime, importWithRuntime } = require('../../dist/test/utils/chrome-runtime.js');

const SRC = path.join(__dirname, '..', '..', 'dist');
const read = (...segments) => fs.readFileSync(path.join(SRC, ...segments), 'utf8');
const url = (...segments) => pathToFileURL(path.join(SRC, ...segments)).href;

const PAGE_CONTEXTS = ['popup', 'options', 'sidepanel', 'page'];
const BASE_CONTEXTS = ['background', 'content', 'offscreen'];
const ALL_CONTEXTS = [...BASE_CONTEXTS, ...PAGE_CONTEXTS];

// Import background.js with the worker's globals present: `importScripts` (its
// line one loads /build.js) and `self` (the listeners it adds at load). Its
// instance reads `config` from the build snapshot as it is constructed.
async function importBackground(config) {
  global.importScripts = () => {};
  global.self = { addEventListener: () => {} };
  globalThis.OMEGA_BUILD_JSON = { config };
  try {
    return await importWithRuntime('background.js');
  } finally {
    delete global.importScripts;
    delete global.self;
    delete globalThis.OMEGA_BUILD_JSON;
  }
}

// A background instance of the test's own, built the way the module builds its one
async function newBackground(config) {
  const { Omega } = await importBackground(config);
  globalThis.OMEGA_BUILD_JSON = { config };
  try {
    return withRuntime(() => new Omega());
  } finally {
    delete globalThis.OMEGA_BUILD_JSON;
  }
}

// A testing build's background, its API on the local stack
const TESTING = { environment: 'testing', brand: { url: 'https://playground.omegajs.dev' } };

// A local API that records what reaches it and answers `answer`
async function startApi(answer = { ok: true }) {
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
  await new Promise((resolve) => server.listen(0, resolve));
  return { port: server.address().port, received, close: () => new Promise((resolve) => server.close(resolve)) };
}

// A signed-in page's account: the stored document with an active paid plan
const IDENTITY = { uid: 'user-1', email: 'one@example.com', displayName: 'One', photoURL: 'https://example.com/one.png', emailVerified: true };
const DOCUMENT = { subscription: { product: { id: 'premium' }, status: 'active' } };

describe('Omega: one instance per context, the context members, auth.user a User', () => {
  const step = steps();

  test('content and offscreen export their instance as default and its class as the named Omega', step(async () => {
    const base = await importWithRuntime('omega.js');

    for (const name of ['content', 'offscreen']) {
      const mod = await importWithRuntime(`${name}.js`);
      assert.ok(mod.default instanceof mod.Omega);
      assert.ok(mod.default instanceof base.Omega);
      assert.strictEqual(mod.default.context, name);
    }
  }));

  test('every context module exports ONE instance and its class (source pin)', step(() => {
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
  }));

  test('contextMembers(name) builds context, extension, logger and messenger for all seven contexts', step(async () => {
    const { contextMembers } = await importWithRuntime('omega.js');

    for (const name of ALL_CONTEXTS) {
      const members = contextMembers(name);
      assert.deepStrictEqual(Object.keys(members).sort(), ['context', 'extension', 'logger', 'messenger']);
      assert.strictEqual(members.context, name);
      assert.strictEqual(members.logger.name, name);
      assert.strictEqual(members.messenger.sender, name);
      // Compared by shape: an earlier suite's cache sweep may have reloaded
      // the helper, and the lib bound the first stub at its one ESM load
      assert.deepStrictEqual(Object.keys(members.extension.runtime).sort(), Object.keys(RUNTIME).sort());
    }
  }));

  test('the base class carries config, version, the env helpers and getApiUrl, and initialize() settles ready', step(async () => {
    const { Omega } = await importWithRuntime('omega.js');

    globalThis.OMEGA_BUILD_JSON = { config: { environment: 'production', brand: { url: 'https://playground.omegajs.dev' } } };
    let omega;
    try {
      omega = withRuntime(() => new Omega('offscreen'));
    } finally {
      delete globalThis.OMEGA_BUILD_JSON;
    }

    assert.strictEqual(omega.messenger.sender, 'offscreen');
    assert.strictEqual(omega.version, '1.2.3');
    assert.strictEqual(omega.config.brand.url, 'https://playground.omegajs.dev');

    // No process env in a packed extension: the baked word answers
    withEnv({ OMEGA_ENVIRONMENT: undefined }, () => {
      assert.strictEqual(omega.getEnvironment(), 'production');
      assert.strictEqual(omega.isProduction(), true);
      assert.strictEqual(omega.getApiUrl(), 'https://api.playground.omegajs.dev');
    });

    assert.strictEqual(await omega.initialize(), omega);
    assert.strictEqual(await omega.ready, omega);
  }));

  test('a page context\'s auth is the client\'s Auth plus openPage(), and auth.user is a User', step(async () => {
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
  }));

  test('background auth.user is a signed-out User until a page pushes its account, then plan reads from it', step(async () => {
    const { Omega } = await importWithRuntime('omega.js');
    const { BackgroundAuth } = await importWithRuntime('lib', 'background-auth.js');
    const { syncWithBackground } = await import(url('lib', 'auth-helpers.js'));

    const auth = new BackgroundAuth(withRuntime(() => new Omega('background')));
    assert.strictEqual(auth.user.constructor.name, 'User');
    assert.strictEqual(auth.user.authenticated, false);
    assert.strictEqual(auth.user.plan, 'basic');

    // What a signed-in page pushes, captured off the real sync
    const pageUser = new User(DOCUMENT, IDENTITY);
    let pushed = null;
    await syncWithBackground({
      request: async () => {},
      auth: { listen: (options, callback) => callback({ user: pageUser, denied: false }) },
      messenger: { send: async (message) => { pushed = message; return { needsSync: false }; } },
    });
    assert.strictEqual(pushed.destination, 'background');
    assert.strictEqual(pushed.command, 'omega:syncAuth');
    assert.deepStrictEqual(pushed.payload, { ...IDENTITY, document: pageUser.toJSON() });

    // The worker's session, signed in as the same uid. This is the one
    // seam: a real signed-in worker session needs the auth emulator, which
    // the e2e-extension lane drives.
    auth._firebaseAuth = { currentUser: { uid: IDENTITY.uid, email: IDENTITY.email } };

    const heard = [];
    auth.listen((state) => heard.push(state.user));

    assert.deepStrictEqual(await auth.handleSyncAuth(pushed.payload), { needsSync: false });
    assert.strictEqual(auth.user.constructor.name, 'User');
    assert.strictEqual(auth.user.uid, 'user-1');
    assert.strictEqual(auth.user.plan, 'premium');
    assert.strictEqual(auth.user.profile.displayName, 'One');
    assert.deepStrictEqual(auth.user.toJSON(), pageUser.toJSON());
    assert.strictEqual(heard[heard.length - 1], auth.user);

    // The session ends: the account goes with it
    auth.handleAuthStateChange(null);
    assert.strictEqual(auth.user.authenticated, false);
    assert.strictEqual(auth.user.plan, 'basic');
  }));

  test('background lands nothing from a page whose uid is not its session\'s', step(async () => {
    const { Omega } = await importWithRuntime('omega.js');
    const { BackgroundAuth } = await importWithRuntime('lib', 'background-auth.js');

    const auth = new BackgroundAuth(withRuntime(() => new Omega('background')));
    auth._firebaseAuth = { currentUser: null };

    const response = await auth.handleSyncAuth({ ...IDENTITY, document: DOCUMENT });

    assert.deepStrictEqual(response, { needsSync: true, signOut: true });
    assert.strictEqual(auth.user.authenticated, false);
    assert.strictEqual(auth.user.plan, 'basic');
  }));

  // Desktop main's shape: `omega.auth.getIdToken()` is the session's token,
  // and the instance fetches with it
  test('background\'s omega.request posts with the token omega.auth.getIdToken returns; signed out, getIdToken is null', step(async () => {
    const api = await startApi();
    try {
      const { default: omega } = await importBackground(TESTING);

      // The worker's session. The one seam: a real signed-in worker
      // session needs the auth emulator, which the e2e-extension lane drives.
      omega.auth._firebaseAuth = { currentUser: { getIdToken: async () => 'token-1' } };
      assert.strictEqual(await omega.auth.getIdToken(), 'token-1');

      // The API base is read as the call starts: the local stack, here this server
      const vars = { OMEGA_ENVIRONMENT: 'testing', OMEGA_HTTPS_PORT: undefined, OMEGA_HOSTING_PORT: String(api.port) };
      let call;
      withEnv(vars, () => { call = omega.request('/notes', { method: 'POST', body: { text: 'hi' } }); });
      const answer = await call;

      assert.deepStrictEqual(answer, { ok: true });
      assert.deepStrictEqual(api.received, [{ method: 'POST', url: '/notes', authorization: 'Bearer token-1', body: '{"text":"hi"}' }]);

      omega.auth._firebaseAuth = { currentUser: null };
      assert.strictEqual(await omega.auth.getIdToken(), null);
      omega.auth._firebaseAuth = null;
      assert.strictEqual(await omega.auth.getIdToken(), null);
    } finally {
      await api.close();
    }
  }));

  // Background's own sign-in, a restored session or the website's token, lands
  // its account. The one seam: the worker's session, since a real signed-in
  // one needs the auth emulator, which the e2e-extension lane drives.
  test('background lands its signed-in session\'s account: the stored document, the identity alone on a failed read, nothing once the session moved on', step(async () => {
    const api = await startApi({ user: DOCUMENT });
    const down = await startApi();
    await down.close();
    const session = { ...IDENTITY, getIdToken: async () => 'token-1' };

    // The API base is read as the call starts: the local stack, here `port`
    const land = async (port, currentUser) => {
      const omega = await newBackground(TESTING);
      omega.auth._firebaseAuth = { currentUser };
      let call;
      withEnv({ OMEGA_ENVIRONMENT: 'testing', OMEGA_HTTPS_PORT: undefined, OMEGA_HOSTING_PORT: String(port) }, () => {
        call = omega.auth.landAccount(session);
      });
      await call;
      return omega.auth.user;
    };

    try {
      const stored = await land(api.port, session);
      assert.deepStrictEqual(api.received, [{ method: 'GET', url: '/omega/user', authorization: 'Bearer token-1', body: '' }]);
      assert.strictEqual(stored.uid, 'user-1');
      assert.strictEqual(stored.plan, 'premium');
      assert.strictEqual(stored.profile.displayName, 'One');

      const identity = await land(down.port, session);
      assert.strictEqual(identity.authenticated, true);
      assert.strictEqual(identity.uid, 'user-1');
      assert.strictEqual(identity.plan, 'basic');

      const movedOn = await land(api.port, { uid: 'user-2', getIdToken: async () => 'token-2' });
      assert.strictEqual(movedOn.authenticated, false);
    } finally {
      await api.close();
    }
  }));

  // The user may close the auth tab before the sign-in closes it. The one
  // seam: the browser's tabs API, which Node lacks.
  test('background still reactivates the source tab when the auth tab is already gone', step(async () => {
    const { Omega } = await importWithRuntime('omega.js');
    const { BackgroundAuth } = await importWithRuntime('lib', 'background-auth.js');

    const omega = withRuntime(() => new Omega('background'));
    const auth = new BackgroundAuth(omega);
    const updated = [];
    omega.extension = {
      tabs: {
        remove: async (id) => { throw new Error(`No tab with id: ${id}.`); },
        update: async (id, properties) => { updated.push([id, properties]); },
      },
    };

    await auth.closeAuthTab(7, 3);

    assert.deepStrictEqual(updated, [[3, { active: true }]]);
  }));

  // Only Chrome's gone-tab error is the expected case; any other failure is reported as an error.
  test('closing the auth tabs logs a gone tab and reports any other failure as an error', step(async (t) => {
    const { Omega } = await importWithRuntime('omega.js');
    const { BackgroundAuth } = await importWithRuntime('lib', 'background-auth.js');

    const omega = withRuntime(() => new Omega('background'));
    const auth = new BackgroundAuth(omega);
    omega.extension = {
      tabs: {
        remove: async (id) => { throw new Error(`No tab with id: ${id}.`); },
        update: async () => { throw new Error('Tabs cannot be edited right now (user may be dragging a tab).'); },
      },
    };
    const lines = captureConsole(t, ['log', 'error'], { raw: true });

    await auth.closeAuthTab(7, 3);

    assert.ok(lines.log.some((args) => args.includes(7)), `the gone auth tab is logged: ${JSON.stringify(lines)}`);
    assert.ok(!lines.error.some((args) => args.includes(7)), `the gone auth tab is no error: ${JSON.stringify(lines.error)}`);
    assert.ok(lines.error.some((args) => args.includes(3) && args.some((arg) => String(arg).includes('Tabs cannot be edited'))), `the source tab's other failure is an error: ${JSON.stringify(lines.error)}`);
  }));

  test('the boot restore and the website token sign-in both land through landAccount, and the sign-in closes its tabs (source pin)', step(() => {
    const source = read('lib', 'background-auth.js');
    const body = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));
    assert.match(body('async restoreSession(', 'getFirebaseAuth() {'), /await this\.landAccount\(firebaseUser\);/);
    assert.match(body('async handleAuthToken(', 'async broadcastAuthToken('), /this\.omega\.messenger\.holdUntil\(this\.landAccount\(user\)\);/);
    assert.match(body('async handleAuthToken(', 'async closeAuthTab('), /await this\.closeAuthTab\(tabId, authSourceTabId\);/);
  }));

  test('background builds its auth and its messenger like every context (source pin)', step(() => {
    const source = read('background.js');
    assert.strictEqual(source.includes("super('background');"), true);
    assert.strictEqual(source.includes('this.auth = new BackgroundAuth(this);'), true);
    // Retired with the move: the stub, the dead library slots, the second logger
    assert.strictEqual(source.includes('initializeFirebase'), false);
    assert.strictEqual(source.includes('libraries'), false);
    assert.strictEqual(source.includes('authLogger'), false);
  }));

  // `.` is the build-time entry; each context imports its instance by subpath
  test('the package root exports { version, build, require } and nothing else', step(() => {
    const root = require('@omega.js/extension');
    assert.deepStrictEqual(Object.keys(root).sort(), ['build', 'require', 'version']);
    assert.strictEqual(root.version, require(path.join(SRC, '..', 'package.json')).version);
    // Compared by shape: an earlier suite may have reloaded the build module
    assert.deepStrictEqual(Object.keys(root.build).sort(), Object.keys(require(path.join(SRC, 'build.js'))).sort());
  }));
});
