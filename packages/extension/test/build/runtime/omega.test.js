// The ONE `Omega` runtime every extension context exports: each context module
// exports a ready-made instance as its default and the class as the named `Omega`.
// Two classes carry the seven contexts, omega.js (background, content, offscreen)
// and page-context.js (the page contexts, on @omega.js/client), both taking their
// members from contextMembers(). The cases run in the real worker and real pages of
// a scratch build; most stage a Firebase session alone, the apiKey cases sign in for real
// against a local server, and the followed account is one of real emulators.

const path = require('path');
const fs = require('fs');
const http = require('http');
const net = require('net');
const assert = require('node:assert/strict');
const { describe, test, before, after, needs, happensWithin, SPAWN_TIMEOUT } = require('@omega.js/extension/test');
const { chromeMissing } = require('../../../dist/vendor/devkit/test/browser.js');
const { startFirebase } = require('../../../dist/vendor/devkit/test/firebase-emulator.js');
const { settledDoc } = require('../../../dist/vendor/devkit/test/settled-doc.js');
const { omegaExtension, bundledTarget, PAGES } = require('../../lib/_omega-extension.js');
const {
  identityServer, signIn, SITE, BRAND, UNASKED, UID, ID_TOKEN, FRESH_TOKEN, RESTORE_CALL, TOKEN_ROUTE,
} = require('../../lib/_identity-server.js');

const SRC = path.join(__dirname, '..', '..', '..', 'dist');
const read = (...segments) => fs.readFileSync(path.join(SRC, ...segments), 'utf8');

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

// What the brand sells, in euros: never the default currency, so a page that reads it is told from one that does not
const PAYMENT = { currency: 'EUR', products: [{ id: 'pro', name: 'Pro', type: 'subscription', unitAmount: { monthly: 999 } }] };

// Runs in a page with no Firebase, which starts with nobody: it starts with <person> in their place.
const startsAs = (person, document) => {
  omega.auth._handleAuthStateChange = async () => { omega.auth.begin(person)({ document }); };
};

describe('Omega in the real contexts: one instance per context, the context members, auth.user a User', { skip: chromeMissing(__dirname) }, () => {
  let extension;
  before(async () => { extension = await omegaExtension({ payment: PAYMENT }); });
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

  test('a popup that has started writes a price in the brand\'s euros and finds a plan, both through omega.payment', async (t) => {
    const api = await startApi(t);
    const popup = await extension.openPage(t, 'popup');
    const value = await popup.run(async (hosting) => {
      window.OMEGA_BUILD_JSON.config.dev = { ports: { hosting } };
      await omega.initialize();
      return { price: omega.payment.formatPrice(999), plan: omega.payment.product('pro').name };
    }, api.port);

    assert.deepStrictEqual(value, { price: '€9.99', plan: 'Pro' });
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
      omega.auth._firebaseAuth = stagedSession({ uid });
      return { authenticated: omega.auth.user.authenticated, plan: omega.auth.user.plan };
    }, IDENTITY.uid);

    // The page's own boot, its session staged signed in: the push is the real sync's.
    await popup.run(startsAs, IDENTITY, DOCUMENT);
    const pageDocument = await popup.run(async (hosting) => {
      window.OMEGA_BUILD_JSON.config.dev = { ports: { hosting } };
      await omega.initialize();
      return omega.auth.user.toJSON();
    }, api.port);
    // The page's start does not wait for its push
    await t.waitFor(async () => assert.strictEqual(await extension.inWorker(() => omega.auth.user.authenticated), true), { timeout: SPAWN_TIMEOUT });
    const landed = await extension.inWorker(userFacts);

    assert.deepStrictEqual(signedOut, { authenticated: false, plan: 'basic' });
    const pushed = await extension.inWorker(() => globalThis.pushed.map(({ uid, email, displayName, photoURL, emailVerified, document }) => (
      { uid, email, displayName, photoURL, emailVerified, document }
    )));
    assert.deepStrictEqual(pushed, [{ ...IDENTITY, document: pageDocument }]);
    assert.deepStrictEqual(landed, { authenticated: true, plan: 'premium', identity: IDENTITY, document: pageDocument });
    assert.strictEqual(await extension.inWorker(() => globalThis.landed.at(-1) === omega.auth.user), true);

    // The session ends: the account goes with it
    await extension.inWorker(async () => { await omega.auth.handleAuthStateChange(null); });
    await t.waitFor(async () => {
      const { authenticated, plan } = await extension.inWorker(userFacts);
      assert.deepStrictEqual({ authenticated, plan }, { authenticated: false, plan: 'basic' });
    }, { timeout: SPAWN_TIMEOUT });
  });

  // The rule is the client's, whose own suites hold each side of it; here, that a page has it
  test('a page sends the one request of its signed-in person by the website\'s rule: at once for one nobody finished, none for one just seen', async (t) => {
    const api = await startApi(t, { agreed: true });
    const seen = Date.now() + 60 * 60 * 1000;
    const accounts = {
      finished: { flags: { signupProcessed: true }, consent: { legal: { status: 'granted' } }, metadata: { updated: { timestamp: new Date(seen).toISOString(), timestampUNIX: Math.floor(seen / 1000) } } },
      unfinished: { flags: { signupProcessed: false }, consent: { legal: { status: 'revoked' } } },
    };
    const sentFor = async (document) => {
      const popup = await extension.openPage(t, 'popup');
      const before = api.received.length;
      await popup.run(async (hosting, stored, identity) => {
        window.OMEGA_BUILD_JSON.config.dev = { ports: { hosting } };
        // What the page asks background as it opens is answered before its session is staged
        const { send } = omega.messenger;
        const synced = new Promise((resolve) => {
          omega.messenger.send = (message) => {
            const answer = send.call(omega.messenger, message);
            if (message.command === 'omega:syncAuth') answer.then(resolve, resolve);
            return answer;
          };
        });
        await omega.initialize();
        await synced;
        // The session is staged, and what its record says with it; what the page makes of them is its own
        const user = { ...identity, providerData: [], metadata: { lastSignInTime: new Date().toUTCString() }, getIdToken: async () => 'page-token' };
        omega._firebaseApp = {};
        omega._firebaseAuth = stagedSession(user);
        omega.auth._followAccount = (uid, land) => {
          queueMicrotask(() => land({ document: stored }));
          return () => {};
        };
        await omega.auth._handleAuthStateChange(user);
      }, api.port, document, IDENTITY);

      return () => api.received.slice(before).filter(({ method }) => method === 'POST');
    };

    const unfinished = await sentFor(accounts.unfinished);
    await t.waitFor(() => assert.ok(unfinished().length > 0), { timeout: SPAWN_TIMEOUT });
    const { url: address, authorization, body } = unfinished()[0];
    assert.deepStrictEqual([address, authorization], ['/omega/user/activity', 'Bearer page-token']);
    assert.ok(JSON.parse(body).context, 'with where they are');

    const finished = await sentFor(accounts.finished);
    assert.strictEqual(await happensWithin(t, () => assert.ok(finished().length > 0), { timeout: 750, interval: 1 }), false);
  });

  test('background lands nothing from a page whose uid is not its session\'s', async (t) => {
    const popup = await extension.openPage(t, 'popup');
    // The pages of the case before have told background of their person
    await extension.inWorker(async () => {
      omega.auth._firebaseAuth = stagedSession(null);
      await omega.auth.handleAuthStateChange(null);
    });

    const { signInWaiting, ...answer } = await popup.run((payload) => omega.messenger.send({ destination: 'background', command: 'omega:syncAuth', payload }), { ...IDENTITY, document: DOCUMENT });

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
      own.auth._firebaseAuth = stagedSession({ getIdToken: async () => 'token-1' });
      const signedIn = await own.auth.getIdToken();
      const answer = await own.request('/notes', { method: 'POST', body: { text: 'hi' } });
      own.auth._firebaseAuth = stagedSession(null);
      const signedOut = await own.auth.getIdToken();
      own.auth._firebaseAuth = null;
      return { signedIn, answer, signedOut, unbuilt: await own.auth.getIdToken() };
    }, testingConfig(api.port));

    assert.deepStrictEqual(value, { signedIn: 'token-1', answer: { ok: true }, signedOut: null, unbuilt: null });
    assert.deepStrictEqual(api.received, [{ method: 'POST', url: '/notes', authorization: 'Bearer token-1', body: '{"text":"hi"}' }]);
  });

  // Background's own sign-in, a restored session or the website's token, lands its account.
  test('background lands its signed-in session\'s account: the stored document, on a failed read what it kept of this person or the identity alone, nothing once the session moved on', async (t) => {
    const api = await startApi(t, { user: DOCUMENT });
    const down = await startApi(t);
    await down.close();

    // Each as a worker of its own, which reads at its start what the one before kept in IndexedDB
    const land = (port, identity, movedTo = null) => extension.inWorker(async (config, person, uid) => {
      const own = new Omega();
      own.config = config;
      await own.auth.loadSaved();
      const session = { ...person, getIdToken: async () => 'token-1' };
      own.auth._firebaseAuth = stagedSession(uid ? { uid, getIdToken: async () => 'token-2' } : session);
      await own.auth.landAccount(session);
      const { user, state } = own.auth;
      return { uid: user.uid, plan: user.plan, displayName: user.profile.displayName, stale: state?.stale ?? null };
    }, testingConfig(port), identity, movedTo);
    const [one, nobodyKept] = [IDENTITY, { ...IDENTITY, uid: 'user-3' }];

    assert.deepStrictEqual(await land(api.port, one), { uid: 'user-1', plan: 'premium', displayName: 'One', stale: false });
    assert.deepStrictEqual(api.received, [{ method: 'GET', url: '/omega/user', authorization: 'Bearer token-1', body: '' }]);

    assert.deepStrictEqual(await land(down.port, one), { uid: 'user-1', plan: 'premium', displayName: 'One', stale: true });
    assert.deepStrictEqual(await land(down.port, nobodyKept), { uid: 'user-3', plan: 'basic', displayName: 'One', stale: true });

    assert.strictEqual((await land(api.port, one, 'user-2')).uid, null);
  });

  test('a person with no name and no picture has the same ones in background as on a page', async (t) => {
    const api = await startApi(t, { user: DOCUMENT });
    const popup = await extension.openPage(t, 'popup');
    const bare = { ...IDENTITY, displayName: null, photoURL: null, providerData: [] };

    const onPage = await popup.run((session) => new omega.auth.user.constructor({}, omega.auth._identity(session)).profile, bare);
    const inBackground = await extension.inWorker(async (config, session) => {
      const own = new Omega();
      own.config = config;
      own.auth._firebaseAuth = stagedSession({ ...session, getIdToken: async () => 'token-1' });
      await own.auth.landAccount(own.auth._firebaseAuth.currentUser);
      return own.auth.user.profile;
    }, testingConfig(api.port), bare);

    assert.strictEqual(inBackground.displayName, 'one');
    assert.strictEqual(new URL(inBackground.photoURL).hostname, 'ui-avatars.com');
    assert.deepStrictEqual(inBackground, onPage);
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

  // Close the sign-in tab and go back, the step `failing` answered as Firefox answers for a tab
  // that is gone, which this Chrome cannot. The other step is Chrome's own.
  const closeInFirefox = (failing, tabId, sourceId) => extension.inWorker(async (step, id, startId) => {
    const lines = { log: [], error: [] };
    const tabsApi = {
      remove: (tab) => chrome.tabs.remove(tab),
      update: (tab, changes) => chrome.tabs.update(tab, changes),
      [step]: async (tab) => { throw new Error(`Invalid tab ID: ${tab}`); },
    };
    const auth = new omega.auth.constructor(Object.assign(Object.create(omega), { extension: { tabs: tabsApi } }));
    const keep = (level) => (...args) => lines[level].push(args.map(String).join(' '));
    auth.logger = { ...auth.logger, log: keep('log'), error: keep('error') };
    await auth.closeAuthTab(id, startId);
    return { lines, startShown: (await chrome.tabs.get(startId)).active };
  }, failing, tabId, sourceId);

  test('a sign-in tab that is gone in Firefox\'s words is one plain log line and no error, and the start tab is opened again', async (t) => {
    const { source, gone } = await tabs(t);

    const { lines, startShown } = await closeInFirefox('remove', gone, source);

    assert.deepStrictEqual(lines.error, []);
    assert.strictEqual(lines.log.filter((line) => line.includes(`Invalid tab ID: ${gone}`)).length, 1, JSON.stringify(lines));
    assert.strictEqual(startShown, true);
  });

  test('a start tab that is gone in Firefox\'s words is one plain log line and no error', async (t) => {
    const { source } = await tabs(t);
    const signInTab = await extension.inWorker(async () => (await chrome.tabs.create({ url: chrome.runtime.getURL('options.html') })).id);

    const { lines } = await closeInFirefox('update', signInTab, source);

    assert.deepStrictEqual(lines.error, []);
    assert.strictEqual(lines.log.filter((line) => line.includes(`Invalid tab ID: ${source}`)).length, 1, JSON.stringify(lines));
  });
});

// omega sets Firebase up only when the config carries an `apiKey`, and a brand without one has
// no account to restore, which is no error. Each background here is started for its config alone.
describe('background follows the apiKey rule', { skip: chromeMissing(__dirname) }, () => {
  const SKIPPED = 'Skipped Firebase: cloud.config has no apiKey';
  const errorsOf = (extension) => extension.workerLines().filter(({ type }) => type === 'error');
  const fromPopup = async (extension, t, message) => (await extension.openPage(t, 'popup'))
    .run((sent) => omega.messenger.send({ destination: 'background', ...sent }), message);
  // What a page context asks as it opens, signed out.
  const askWhoIsSignedIn = (extension, t) => fromPopup(extension, t, { command: 'omega:syncAuth', payload: { uid: null } });

  // What a brand's own background file may do: listen before it starts. `heard` is who each account was, the
  // saved one marked, and `handed` what such a listener reads of it.
  const HEARING = `
globalThis.heard = [];
globalThis.handed = [];
omega.auth.listen(({ user, saved }) => {
  heard.push(saved === true ? 'saved ' + user.uid : user.uid);
  handed.push({ plan: user.plan, key: user.api.privateKey, isSaved: saved === true });
});
omega.initialize();
`;
  // Who each account was that background's listener heard of, once this worker has landed one.
  const heardOnce = async (extension, t) => {
    await t.waitFor(async () => assert.strictEqual(await extension.inWorker(() => omega.auth.state !== null), true), { timeout: SPAWN_TIMEOUT });
    // An answer from background comes after whatever it was doing
    await fromPopup(extension, t, { command: 'nobody-answers' });
    return extension.inWorker(() => heard);
  };

  const WITHOUT = {
    'an empty apiKey': { provider: 'firebase', config: { apiKey: '' } },
    'no cloud.config': undefined,
  };
  for (const [what, cloud] of Object.entries(WITHOUT)) {
    describe(`with ${what}`, () => {
      let extension;
      before(async () => { extension = await omegaExtension({ ...BRAND, cloud, top: HEARING }); });
      after(() => extension?.close());

      test(`a background with ${what} lands the signed-out account, and its listener hears it once`, async (t) => {
        assert.deepStrictEqual(await heardOnce(extension, t), [null]);
      });

      test(`a background with ${what} starts on one plain line and no error`, async (t) => {
        const skipped = () => extension.workerLines().filter(({ text }) => text.includes(SKIPPED));

        await t.waitFor(() => assert.ok(skipped().length > 0, JSON.stringify(extension.workerLines())), { timeout: SPAWN_TIMEOUT });

        assert.strictEqual(skipped().length, 1);
        assert.deepStrictEqual(errorsOf(extension), []);
      });

      test(`a popup that asks a background with ${what} who is signed in is told nobody is, and that is no error`, async (t) => {
        const before = errorsOf(extension).length;

        // Whether a sign-in waits is told beside it (auth/sign-in.test.js)
        const { signInWaiting, ...answer } = await askWhoIsSignedIn(extension, t);

        assert.deepStrictEqual(answer, { needsSync: false });
        assert.deepStrictEqual(errorsOf(extension).slice(before), []);
      });

      test(`a sign-in page of the website is no error to a background with ${what}, and its tab stays`, async (t) => {
        const before = errorsOf(extension).length;

        const page = await extension.visit(t, UNASKED);
        // An answer from background comes after what the page's load made it do
        await fromPopup(extension, t, { command: 'nobody-answers' });

        assert.strictEqual(page.isClosed(), false);
        assert.deepStrictEqual(errorsOf(extension).slice(before), []);
      });
    });
  }

  test('a background whose Firebase fails to start lands the signed-out account, and its listener hears it once', async (t) => {
    // No port is named for the auth emulator a testing build signs in on
    const extension = await omegaExtension({ ...BRAND, ports: {}, top: HEARING });
    t.after(() => extension.close());

    assert.deepStrictEqual(await heardOnce(extension, t), [null]);
  });

  describe('with an apiKey', () => {
    let identity;
    let extension;
    before(async () => {
      identity = await identityServer();
      extension = await omegaExtension({ ...BRAND, ports: identity.ports, top: HEARING });
    });
    after(() => Promise.all([extension?.close(), identity?.close()]));

    // First, before any case has signed somebody in
    test('a background with nobody signed in lands the signed-out account, and its listener hears it once', async (t) => {
      assert.deepStrictEqual(await heardOnce(extension, t), [null]);
    });

    /**
     * Background signed in, stopped and started again, while Google's answer about its saved session is held.
     * @returns {Promise<Function>} Lets that answer go, and settles once the message that woke background has its own.
     */
    async function restoring(t) {
      await signIn(t, extension);
      // The saved copy reaches the disk a moment after the account is there
      await fromPopup(extension, t, { command: 'nobody-answers' });
      await extension.stopWorker(t);
      const answer = identity.hold(RESTORE_CALL);
      t.after(answer);
      const before = identity.asked(RESTORE_CALL).length;

      const woken = askWhoIsSignedIn(extension, t);
      await extension.attachWorker();
      await t.waitFor(() => assert.ok(identity.asked(RESTORE_CALL).length > before, 'background asks about the session it saved'), { timeout: SPAWN_TIMEOUT });
      return async () => {
        answer();
        await woken;
      };
    }

    test('a background that still restores its session holds no account and tells nobody, and its listener hears the saved one and the restored one after it, once each', async (t) => {
      const restored = await restoring(t);

      const meanwhile = await extension.inWorker(() => ({ hasAccount: omega.auth.state !== null, heard }));
      await restored();

      assert.deepStrictEqual(meanwhile, { hasAccount: false, heard: [] });
      assert.deepStrictEqual(await heardOnce(extension, t), [`saved ${UID}`, UID]);
    });

    test('a background that wakes tells its listener the saved plan before the backend has answered, with no API key, and the account of now after it', async (t) => {
      const READ = '/omega/user';
      const KEY = 'key-of-the-case';
      const account = (id) => ({ user: { subscription: { product: { id }, status: 'active' }, api: { clientId: 'client-1', privateKey: KEY } } });
      identity.answers(READ, account('premium'));
      t.after(() => identity.answers(READ, { user: {} }));
      await signIn(t, extension);
      await t.waitFor(async () => assert.strictEqual(await extension.inWorker(() => omega.auth.user.plan), 'premium'), { timeout: SPAWN_TIMEOUT });
      await fromPopup(extension, t, { command: 'nobody-answers' });
      await extension.stopWorker(t);
      const release = identity.hold();
      t.after(release);
      const before = identity.accountReads();

      const woken = askWhoIsSignedIn(extension, t);
      await extension.attachWorker();
      await t.waitFor(() => assert.ok(identity.accountReads() > before, 'background asks for the account'), { timeout: SPAWN_TIMEOUT });
      const meanwhile = await extension.inWorker(() => ({ hasAccount: omega.auth.state !== null, handed }));
      identity.answers(READ, account('max'));
      release();
      await woken;

      const saved = { plan: 'premium', key: null, isSaved: true };
      assert.deepStrictEqual(meanwhile, { hasAccount: false, handed: [saved] });
      assert.deepStrictEqual(await extension.inWorker(() => handed), [saved, { plan: 'max', key: KEY, isSaved: false }]);
    });

    test('a request background makes while it still restores its session goes out with that session\'s token', async (t) => {
      const route = '/omega/user/subscription';
      identity.answers(route, { subscription: 'read' });
      const restored = await restoring(t);

      await extension.inWorker((path) => { globalThis.asking = omega.request(path); }, route);
      await restored();
      await extension.inWorker(async () => { await globalThis.asking; });

      assert.deepStrictEqual(identity.asked(route), [`Bearer ${ID_TOKEN}`]);
    });

    test('a worker that starts again restores its session, and hands a signed-out popup a fresh token for it', async (t) => {
      await signIn(t, extension);
      await extension.stopWorker(t);

      const asked = askWhoIsSignedIn(extension, t);
      await extension.attachWorker();
      const { needsSync, customToken, user } = await asked;

      assert.deepStrictEqual({ needsSync, customToken, uid: user.uid }, { needsSync: true, customToken: FRESH_TOKEN, uid: UID });
      assert.strictEqual(await extension.inWorker(() => omega.auth.user.uid), UID, 'background restored the account itself');
    });

    test('a sign-out asked while background still restores its session holds: the person is not back, nor in the next worker', async (t) => {
      const restored = await restoring(t);

      await extension.inWorker(() => { globalThis.signingOut = omega.auth.signOut(); });
      await restored();
      await extension.inWorker(async () => { await globalThis.signingOut; });
      // An answer from background comes after whatever it was doing
      await fromPopup(extension, t, { command: 'nobody-answers' });
      const uid = await extension.inWorker(() => omega.auth.user.uid);

      await extension.stopWorker(t);
      const woken = askWhoIsSignedIn(extension, t);
      await extension.attachWorker();
      await woken;

      assert.deepStrictEqual({ uid, next: await heardOnce(extension, t) }, { uid: null, next: [null] });
    });

    const wait = { timeout: SPAWN_TIMEOUT };

    /**
     * A popup with no Firebase of its own, its start begun and not waited for.
     * @param {object} t - The case.
     * @param {{as?: object, isHeld?: boolean}} [options] - Who it is signed in as, nobody unless named; whether the answer to
     *   what it asks background first waits, once it has come, for `window.release()`.
     * @returns {Promise<object>} The page: `window.signIns` is each token it signs in with, `window.signOuts` how often it signs out.
     */
    async function startingPopup(t, { as = null, isHeld = false } = {}) {
      const popup = await extension.openPage(t, 'popup');
      if (as) await popup.run(startsAs, as, {});
      await popup.run((ports, person, holds) => {
        const { config } = window.OMEGA_BUILD_JSON;
        config.dev = { ...config.dev, ports };
        delete config.cloud;
        Object.assign(window, { signIns: [], signOuts: 0 });
        omega.auth.signInWithCustomToken = async (token) => { window.signIns.push(token); };
        omega.auth._signOutSession = async () => { window.signOuts += 1; };
        if (person) omega.auth.sessionUser = async () => person;

        const { send } = omega.messenger;
        const { promise, resolve } = Promise.withResolvers();
        window.release = resolve;
        if (!holds) resolve();
        omega.messenger.send = async (message) => {
          const answer = await send.call(omega.messenger, message);
          if (message.command === 'omega:syncAuth') {
            window.isAnswered = true;
            await promise;
          }
          return answer;
        };
        omega.initialize().then(() => { window.hasStarted = true; });
      }, identity.ports, as, isHeld);
      return popup;
    }
    const until = (t, popup, look, expected) => t.waitFor(async () => assert.deepStrictEqual(await popup.run(look), expected), wait);
    const comesTrue = (t, popup, look) => happensWithin(t, async () => assert.ok(await popup.run(look)), { timeout: 750, interval: 1 });

    test('a popup that opens while background still restores its session stands at once: its start is over, a trigger and a vert work', async (t) => {
      const restored = await restoring(t);

      const popup = await startingPopup(t);
      await until(t, popup, () => window.hasStarted === true, true);
      await popup.run(() => {
        const $vert = document.createElement('div');
        $vert.dataset.omegaVert = '';
        const $account = document.createElement('button');
        $account.className = 'omega-account';
        document.body.append($vert, $account);
        $account.click();
      });
      await until(t, popup, () => document.querySelector('[data-omega-vert]').dataset.omegaVertBound ?? null, 'house');
      await t.waitFor(async () => {
        const addresses = await extension.inWorker(async () => (await chrome.tabs.query({})).map(({ url, pendingUrl }) => pendingUrl || url));
        assert.ok(addresses.includes(`${SITE}/account`), JSON.stringify(addresses));
      }, wait);
      const isRestoring = await extension.inWorker(() => omega.auth.state === null);
      await restored();

      assert.strictEqual(isRestoring, true, 'all of it before background had an answer');
      // Which still reaches the page once there is one
      await until(t, popup, () => window.signIns, [FRESH_TOKEN]);
    });

    test('a sign-out background tells of while a popup waits for its first answer is not lost: the token that comes after it brings nobody back', async (t) => {
      await signIn(t, extension);
      const asked = identity.asked(TOKEN_ROUTE).length;
      const release = identity.hold(TOKEN_ROUTE);
      t.after(release);

      const popup = await startingPopup(t);
      await t.waitFor(() => assert.strictEqual(identity.asked(TOKEN_ROUTE).length, asked + 1, 'background fetches a token for the popup'), wait);
      await extension.inWorker(async () => { await omega.auth.signOut(); });
      release();

      await until(t, popup, () => window.isAnswered === true, true);
      assert.strictEqual(await comesTrue(t, popup, () => window.signIns.length > 0), false);
    });

    test('a sign-in that lands while a popup waits for its first answer is not lost: the "nobody is signed in" that comes after it signs nobody out', async (t) => {
      const ada = { uid: 'user-1', email: 'one@example.com', emailVerified: true };
      await extension.inWorker(async () => { await omega.auth.signOut(); });
      const told = await startingPopup(t, { as: ada });
      await until(t, told, () => window.signOuts > 0, true);

      const popup = await startingPopup(t, { as: ada, isHeld: true });
      await until(t, popup, () => window.isAnswered === true, true);
      await signIn(t, extension);
      await until(t, popup, () => window.signIns.length, 1);
      await popup.run(() => { window.release(); });

      assert.strictEqual(await comesTrue(t, popup, () => window.signOuts > 0), false);
    });

    test('a background that starts with no backend to reach answers a message about the plan by the account it kept, and says that it is stale', async (t) => {
      // A brand's own answer to a message of its own
      const ANSWERS_PLAN = `
omega.messenger.onMessage(({ command }, sender, sendResponse) => {
  if (command !== 'plan') return;
  const { user, state } = omega.auth;
  sendResponse({ plan: user.plan, isEditor: user.roles.editor === true, stale: state.stale });
});
omega.initialize();
`;
      const api = await startApi(t, { user: { ...DOCUMENT, roles: { editor: true } } });
      const own = await omegaExtension({ ...BRAND, ports: { ...identity.ports, hosting: api.port }, top: ANSWERS_PLAN });
      t.after(() => own.close());
      await signIn(t, own);
      assert.deepStrictEqual(await fromPopup(own, t, { command: 'plan' }), { plan: 'premium', isEditor: true, stale: false }, 'the premise: it has read the account');
      await own.stopWorker(t);
      await api.close();

      const asked = fromPopup(own, t, { command: 'plan' });
      await own.attachWorker();

      assert.deepStrictEqual(await asked, { plan: 'premium', isEditor: true, stale: true });
    });
  });
});

// A page follows its account on Firestore and background follows nothing, so what background knows of a
// change is what a page tells it. Both hold real sessions on Auth and Firestore emulators of the suite's
// own, and the brand's API is the local server.
describe('background and a popup that follows the account', { skip: chromeMissing(__dirname) || needs('firebase', 'java') }, () => {
  // A signed-in person reads their own record, but for one the brand refuses
  const RULES = "rules_version = '2'; service cloud.firestore { match /databases/{db}/documents { match /users/{uid} { allow read: if request.auth.uid == uid && !exists(/databases/$(db)/documents/refusals/$(uid)); } } }";
  const wait = { timeout: SPAWN_TIMEOUT };
  const plan = (id) => ({ subscription: { product: { id }, status: 'active' } });

  let firebase;
  let identity;
  let ports;
  let target;
  let built;
  before(async () => {
    firebase = await startFirebase({ projectId: 'demo-omega-extension-follow', prefix: 'omega-extension-follow-', rules: RULES });
    identity = await identityServer();
    ports = { ...firebase.ports, hosting: identity.ports.hosting };
    target = { ...BRAND, cloud: { provider: 'firebase', config: { ...BRAND.cloud.config, ...firebase.config.cloud.config } }, ports };
    built = await bundledTarget(target);
  });
  after(() => Promise.all([identity?.close(), firebase?.stop()]));

  /** A popup of <extension>, booted on the local stack; <firestore> is the port it finds the database at. */
  async function openPopup(t, extension, firestore) {
    const popup = await extension.openPage(t, 'popup');
    await popup.run(async (stack) => {
      window.OMEGA_BUILD_JSON.config.dev = { ports: stack };
      await omega.initialize();
    }, { ...ports, firestore });
    return popup;
  }

  /**
   * A Chrome of the case's own with one person signed in, in background and in an open popup.
   * @param {object} t - The case.
   * @param {number} [firestore] - The port the popup finds the database at, the emulator's own unless named.
   * @param {string} [dir] - The folder of a build of the case's own, the suite's unless named.
   * @returns {Promise<{extension: object, popup: object, uid: string, email: string, write: Function}>} `write(changes)` lays them over the record.
   */
  async function signedIn(t, firestore = ports.firestore, dir = built) {
    const record = settledDoc(plan('premium'));
    const { uid, email } = await firebase.account({ doc: record });
    // What the emulator takes for a custom token of this person
    const token = JSON.stringify({ uid });
    identity.answers(TOKEN_ROUTE, { token });
    const extension = await omegaExtension({ built: dir });
    t.after(() => extension.close());
    await signIn(t, extension, { token, uid });

    const popup = await openPopup(t, extension, firestore);
    // Background's own read said nothing of a plan: it has the popup's word for it
    await t.waitFor(async () => assert.strictEqual(await extension.inWorker(() => omega.auth.user.plan), 'premium'), wait);

    return { extension, popup, uid, email, write: (changes) => firebase.seed(`users/${uid}`, { ...record, ...changes }) };
  }

  /** A port of the case's own that hands each connection on to the database, and `close()`, which takes it away for good. */
  async function lineToFirestore(t) {
    const ends = new Set();
    const server = net.createServer((socket) => {
      const onward = net.connect(ports.firestore, '127.0.0.1');
      for (const end of [socket, onward]) {
        ends.add(end);
        // The far side of a connection that was cut: nobody is left to tell
        end.on('error', () => {});
        end.on('close', () => ends.delete(end));
      }
      socket.pipe(onward).pipe(socket);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const close = () => new Promise((resolve) => {
      server.close(() => resolve());
      ends.forEach((end) => end.destroy());
    });
    t.after(close);
    return { port, close };
  }

  // What background holds of the person now.
  const heldBy = (extension) => extension.inWorker(() => {
    const { user, denied, stale } = omega.auth.state;
    return { uid: user.uid, plan: user.plan, denied, stale };
  });

  test('a change of the plan reaches background while the popup is open', async (t) => {
    const { extension, write } = await signedIn(t);

    await write(plan('pro'));

    await t.waitFor(async () => assert.strictEqual(await extension.inWorker(() => omega.auth.user.plan), 'pro'), wait);
  });

  test('a popup that has the saved account of its person tells background nothing until it has read their record', async (t) => {
    const { extension, uid } = await signedIn(t);
    await extension.inWorker(() => {
      globalThis.sent = [];
      omega.messenger.onMessage(({ command, payload }) => {
        if (command === 'omega:syncAuth') sent.push({ uid: payload.uid, hasAccount: Boolean(payload.document) });
      });
    });
    const sent = () => extension.inWorker(() => globalThis.sent);

    const later = await extension.openPage(t, 'popup');
    await later.run(async (stack) => {
      window.OMEGA_BUILD_JSON.config.dev = { ports: stack };
      const follow = omega.auth._followAccount;
      window.held = [];
      omega.auth._followAccount = (person, land) => follow.call(omega.auth, person, (read) => { window.held.push(() => land(read)); });
      await omega.initialize();
    }, ports);
    await t.waitFor(async () => assert.ok(await later.run(() => window.held.length) > 0, 'the answer about the record is held'), wait);
    // Whatever the popup sent before it has arrived with it
    await later.run(async () => { await omega.messenger.send({ destination: 'background', command: 'nobody-answers' }); });
    assert.strictEqual(await later.run(() => omega.storage.get('auth').user.uid), uid, 'the premise: the copy is there');
    assert.deepStrictEqual(await sent(), []);

    await later.run(() => { window.held.forEach((land) => land()); });

    await t.waitFor(async () => assert.deepStrictEqual(await sent(), [{ uid, hasAccount: true }]), wait);
  });

  test('a popup whose read the rules refuse tells background so: background has the sign-in alone, and `denied`', async (t) => {
    const { extension, popup, uid } = await signedIn(t);

    await firebase.seed(`refusals/${uid}`, { refused: true });
    // Firestore asks the rules again once the person has a new token. The emulator dates one in whole
    // seconds, so a renewal within the same second is the same token, and tells Firestore nothing.
    await t.waitFor(async () => assert.ok(await popup.run(async () => {
      const { currentUser } = omega.firebaseAuth;
      const before = await currentUser.getIdToken();
      return before !== await currentUser.getIdToken(true);
    }), 'the renewal gave the same token'), wait);

    await t.waitFor(async () => assert.deepStrictEqual(await heldBy(extension), { uid, plan: 'basic', denied: true, stale: false }), wait);
  });

  const isStale = (t, page) => t.waitFor(async () => assert.strictEqual(await page.run(() => omega.auth.state?.stale ?? null), true), wait);

  test('a popup that cannot read the account never sends it: one that opens then asks background by its uid alone, and background keeps what it has', async (t) => {
    const line = await lineToFirestore(t);
    const { extension, popup, uid } = await signedIn(t, line.port);
    await extension.inWorker(() => {
      globalThis.sent = [];
      omega.messenger.onMessage(({ command, payload }) => {
        if (command === 'omega:syncAuth') sent.push({ uid: payload.uid, hasAccount: Boolean(payload.document) });
      });
    });

    await line.close();
    await isStale(t, popup);
    const later = await openPopup(t, extension, line.port);
    await isStale(t, later);

    await t.waitFor(async () => assert.ok(await extension.inWorker(() => sent.length) > 0, 'the popup that opened asks'), wait);
    // Whatever a popup sent before it has arrived with it
    for (const page of [popup, later]) await page.run(async () => { await omega.messenger.send({ destination: 'background', command: 'nobody-answers' }); });
    const sent = await extension.inWorker(() => globalThis.sent);
    assert.deepStrictEqual(sent.filter((asked) => asked.uid !== uid || asked.hasAccount), []);
    assert.deepStrictEqual(await heldBy(extension), { uid, plan: 'premium', denied: false, stale: false });
  });

  // It heard no broadcast, since it was not open, and with no connection no read tells it either
  test('a popup that opens with no connection after background has signed out is signed out too', async (t) => {
    const line = await lineToFirestore(t);
    const { extension, popup } = await signedIn(t, line.port);
    await line.close();
    await isStale(t, popup);
    await popup.run(async () => { await chrome.tabs.remove((await chrome.tabs.getCurrent()).id); }).catch(() => {});
    await extension.inWorker(async () => { await omega.auth.signOut(); });

    const later = await extension.openPage(t, 'popup');
    await later.run(async (stack) => {
      window.OMEGA_BUILD_JSON.config.dev = { ports: stack };
      await omega.initialize();
      window.seen = [];
      omega.auth.listen({ saved: false }, ({ user }) => { window.seen.push(user.authenticated); });
    }, { ...ports, firestore: line.port });

    await t.waitFor(async () => assert.deepStrictEqual(await later.run(() => window.seen), [true, false]), wait);
  });

  test('a sign-out in the popup signs background out, and no new sign-in comes back', async (t) => {
    const { extension, popup } = await signedIn(t);
    const signedInAt = async () => [await extension.inWorker(() => omega.auth.user.authenticated), await popup.run(() => omega.auth.user.authenticated)];
    const handed = identity.asked(TOKEN_ROUTE).length;

    await popup.run(async () => { await omega.auth.signOut(); });

    await t.waitFor(async () => assert.deepStrictEqual(await signedInAt(), [false, false]), wait);
    const isBack = await happensWithin(t, async () => assert.ok((await signedInAt()).includes(true)), { timeout: 750, interval: 1 });
    assert.strictEqual(isBack, false);
    assert.strictEqual(identity.asked(TOKEN_ROUTE).length, handed, 'and no token was handed out for one');
  });

  test('the worker and the popup say who has signed in, who is back in the next worker and who has signed out, by the id, and no line holds the address', async (t) => {
    // As it ships: any other build prints each binding for the developer, the account whole
    const { extension, popup, uid, email } = await signedIn(t, ports.firestore, await bundledTarget({ ...target, isShipped: true }));
    const said = (lines) => lines.map((line) => line.match(/Signed (?:in|out): .*/)?.[0]).filter(Boolean);
    // Read while they are signed in: an object printed tells what it holds now
    const [first, open] = [await extension.workerConsole(), await popup.console()];

    await extension.stopWorker(t);
    // A message wakes the next worker, which waits for the debugger until it is attached
    const waking = popup.run(async () => { await omega.messenger.send({ destination: 'background', command: 'nobody-answers' }); });
    await extension.attachWorker();
    await waking;
    await t.waitFor(async () => assert.strictEqual(await extension.inWorker(() => omega.auth.state?.user.uid ?? null), uid), wait);
    await popup.run(async () => { await omega.auth.signOut(); });
    await t.waitFor(async () => assert.strictEqual(await popup.run(() => omega.auth.user.authenticated), false), wait);
    const [second, page] = [await extension.workerConsole(), await popup.console()];

    const [signedInLine, signedOutLine] = [`Signed in: uid=${uid}`, `Signed out: uid=${uid}`];
    assert.deepStrictEqual({ first: said(first), second: said(second), popup: said(page) }, {
      first: [signedInLine], second: [signedInLine, signedOutLine], popup: [signedInLine, signedOutLine],
    });
    assert.deepStrictEqual([...first, ...open, ...second, ...page].filter((line) => line.includes(email)), []);
  });

  // One that came back would end the sign-in a person starts right after
  test('a popup that signs out on background\'s word tells it of no sign-out', async (t) => {
    const { extension, popup } = await signedIn(t);
    await extension.inWorker(async () => {
      globalThis.sent = [];
      omega.messenger.onMessage(({ command }) => { sent.push(command); });
      await omega.auth.signOut();
    });

    await t.waitFor(async () => assert.strictEqual(await popup.run(() => omega.auth.user.authenticated), false), wait);
    // Whatever the popup sent before it has arrived with it
    await popup.run(async () => { await omega.messenger.send({ destination: 'background', command: 'nobody-answers' }); });

    assert.strictEqual(await extension.inWorker(() => sent.includes('omega:signOut')), false);
  });

  test('a sign-out pressed in a popup that has no answer from background yet is not lost: both are signed out, and nobody comes back', async (t) => {
    const { extension, popup } = await signedIn(t);
    // The page that is open goes, since it would tell background of the sign-out as well
    await popup.run(async () => { await chrome.tabs.remove((await chrome.tabs.getCurrent()).id); }).catch(() => {});
    await extension.stopWorker(t);
    // Background answers nobody until it has read the account
    const release = identity.hold();
    t.after(release);
    const opening = openPopup(t, extension, ports.firestore);
    await extension.attachWorker();
    const later = await opening;
    const isIn = () => later.run(() => omega.auth.user.authenticated);
    await t.waitFor(async () => assert.strictEqual(await isIn(), true), wait);

    const isHeld = await extension.inWorker(() => omega.auth.state === null);
    await later.run(() => {
      window.confirm = () => true;
      const $button = document.createElement('button');
      $button.className = 'omega-signout';
      document.body.append($button);
      $button.click();
    });
    release();

    assert.strictEqual(isHeld, true, 'the premise: background has no account yet');
    const signedInAt = async () => [await extension.inWorker(() => omega.auth.state?.user.authenticated ?? null), await isIn()];
    await t.waitFor(async () => assert.deepStrictEqual(await signedInAt(), [false, false]), wait);
    assert.strictEqual(await happensWithin(t, async () => assert.ok((await signedInAt()).includes(true)), { timeout: 750, interval: 1 }), false);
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
