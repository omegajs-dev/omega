// The extension's sign-in: devkit's one list of trips, played in a real Chrome with its real
// worker, which is really stopped, over real tabs on pages of the local website; then what is the
// extension's own, and the line a page shows while a sign-in waits. Google's sign-in and the
// brand's API are a local server (_identity-server.js), and the case serves the website's pages.
// Each case has a Chrome of its own on the suite's one build, so nothing was started before it.

const assert = require('node:assert/strict');
const { describe, test, before, after, SPAWN_TIMEOUT } = require('@omega.js/extension/test');
const { chromeMissing } = require('../../../dist/vendor/devkit/test/browser.js');
const { SIGN_IN_TRIPS, playTrip, answerOf, valueOf, WAITING_LINE } = require('../../../dist/vendor/devkit/test/sign-in-trips.js');
const { omegaExtension, bundledTarget } = require('../../lib/_omega-extension.js');
const {
  identityServer, startSignIn, openedPage, signIn, SITE, BRAND, UID, ID_TOKEN, REFUSAL, TOKEN_ROUTE,
} = require('../../lib/_identity-server.js');

// Chrome wakes a stopped worker for a page, and hands a page over, on its own time.
const ONCE = { timeout: SPAWN_TIMEOUT };

// The background notes each command as Chrome hands it over, held or not, and what its sign-in
// made of each address; the call is passed on.
const NOTES = `
globalThis.arrived = [];
chrome.runtime.onMessage.addListener(({ command }) => { arrived.push(command); });
globalThis.judged = [];
const finishSignIn = omega.auth.finishSignIn;
omega.auth.finishSignIn = async (address) => {
  const signedIn = await finishSignIn.call(omega.auth, address);
  judged.push(signedIn);
  return signedIn;
};
omega.initialize();
`;

const judged = (extension) => extension.inWorker(() => globalThis.judged ?? []);

// A page's notices, by their text.
const notices = (page) => page.run(() => Array.from(document.querySelectorAll('.alert'), ({ textContent }) => textContent.trim()));

// Ask background as a page does when it opens: what background told the page before it has landed.
const askWhoIsSignedIn = (page) => page.run(() => omega.messenger.send({ destination: 'background', command: 'omega:syncAuth', payload: { uid: null } }));

// Report a sign-out as a page's client does.
const reportSignOut = (page) => page.run(() => omega.messenger.send({ destination: 'background', command: 'omega:signOut' }));

describe('the extension\'s sign-in', { skip: chromeMissing(__dirname) }, () => {
  let identity;
  let built;
  before(async () => {
    identity = await identityServer();
    built = await bundledTarget({ ...BRAND, ports: identity.ports, top: NOTES });
  });
  after(() => identity?.close());

  // A Chrome of the case's own: nobody is signed in, and nothing was started.
  async function launch(t) {
    const extension = await omegaExtension({ built });
    t.after(() => extension.close());
    return extension;
  }

  // Open a page and boot it as its entry does, with no Firebase of its own: background's is the subject.
  async function bootedPage(t, extension, context = 'popup') {
    const page = await extension.openPage(t, context);
    await page.run(async (ports) => {
      const { config } = window.OMEGA_BUILD_JSON;
      config.dev = { ports };
      delete config.cloud;
      await omega.initialize();
    }, identity.ports);
    return page;
  }

  const shows = (t, page, expected) => t.waitFor(async () => assert.deepStrictEqual(await notices(page), expected), ONCE);

  // Bring an address in on a tab, wait until background has judged it, and answer the tab.
  async function bring(t, extension, address) {
    const before = (await judged(extension)).length;
    const tab = await extension.visit(t, address);
    await t.waitFor(async () => assert.ok((await judged(extension)).length > before, `background never judged ${address}`), ONCE);
    return tab;
  }

  /**
   * The extension as `playTrip` takes an app.
   * @param {object} t - The case.
   * @returns {Promise<object>}
   */
  async function tripApp(t) {
    const extension = await launch(t);
    const before = identity.tokens().length;
    const earlier = [];   // the console of each worker that was stopped
    let isStopped = false;

    return {
      site: SITE,
      comesTo: `${SITE}/token`,
      refusal: REFUSAL,
      async press({ ago = 0 } = {}) {
        const page = await extension.openPage(t, 'options');
        await extension.inWorker((back) => {
          const { now } = Date;
          Object.assign(globalThis, { realNow: now });
          Date.now = () => now() - back;
        }, ago);
        await page.run(() => omega.auth.signIn());
        await extension.inWorker(() => { Date.now = realNow; });
        return openedPage(t, extension);
      },
      async bring(address) {
        if (!isStopped) return bring(t, extension, address);
        // Nothing but the answer's own page wakes the worker
        const tab = await extension.visit(t, address);
        await extension.attachWorker();
        isStopped = false;
        await t.waitFor(async () => assert.ok((await judged(extension)).length > 0, 'the page never woke a worker that judged it'), ONCE);
        return tab;
      },
      async restart() {
        earlier.push(...await extension.workerConsole());
        await extension.stopWorker(t);
        isStopped = true;
      },
      signOut: () => extension.inWorker(async () => { await omega.auth.signOut(); }),
      signedIn: () => identity.tokens().slice(before),
      lines: async () => [...earlier, ...(isStopped ? [] : await extension.workerConsole())],
    };
  }

  for (const trip of SIGN_IN_TRIPS) {
    test(trip.name, async (t) => playTrip(trip, await tripApp(t)));
  }

  test('omega.auth.signIn() in the popup has background open the website, and answers the address of that page', async (t) => {
    const extension = await launch(t);
    const popup = await bootedPage(t, extension);

    const address = await popup.run(() => omega.auth.signIn());

    assert.strictEqual(await openedPage(t, extension), address);
    assert.strictEqual(address.split('?')[0], `${SITE}/signin`);
  });

  test('.omega-signin in the popup opens the website\'s sign-in page in a tab, also when the popup closes at once', async (t) => {
    const extension = await launch(t);
    const popup = await bootedPage(t, extension);
    const own = await popup.run(async () => (await chrome.tabs.getCurrent()).id);

    // In one turn, as the browser closes a popup when a tab opens over it: the answer is lost with it
    await popup.run((id) => {
      const $button = document.createElement('button');
      $button.className = 'omega-signin';
      document.body.append($button);
      $button.click();
      chrome.tabs.remove(id);
    }, own).catch(() => {});

    assert.strictEqual((await openedPage(t, extension)).split('?')[0], `${SITE}/signin`);
  });

  test('an accepted answer closes its tab and shows the tab the person came from again', async (t) => {
    const extension = await launch(t);
    const source = await extension.openPage(t, 'options');
    const sourceId = await source.run(async () => (await chrome.tabs.getCurrent()).id);
    const address = await source.run(() => omega.auth.signIn());
    await extension.openPage(t, 'popup');   // the tab Chrome itself would show once the answer's is gone

    const tab = await extension.visit(t, answerOf(address, { token: 'a-token-1' }));

    await t.waitFor(async () => {
      assert.ok(tab.isClosed(), 'the answer\'s tab stays');
      assert.strictEqual(await extension.inWorker(async (id) => (await chrome.tabs.get(id)).active, sourceId), true, 'the tab before is shown again');
    }, ONCE);
  });

  test('"Sign in" pressed again on the page the first press opened still leads back to the tab the person came from', async (t) => {
    const extension = await launch(t);
    const source = await extension.openPage(t, 'options');
    const sourceId = await source.run(async () => (await chrome.tabs.getCurrent()).id);
    const isActive = (id) => extension.inWorker(async (tabId) => (await chrome.tabs.get(tabId)).active, id);
    const address = await source.run(() => omega.auth.signIn());
    await t.waitFor(async () => assert.strictEqual(await isActive(sourceId), false, 'the page of the first press is in front'), ONCE);

    await extension.inWorker(async () => { await omega.auth.signIn(); });
    const tab = await extension.visit(t, answerOf(address, { token: 'a-token-1' }));

    await t.waitFor(async () => {
      assert.ok(tab.isClosed(), 'the answer\'s tab stays');
      assert.strictEqual(await isActive(sourceId), true, 'the tab before is shown again');
    }, ONCE);
  });

  test('a token on the website\'s page that nobody asked for leaves its tab open and nobody signed in', async (t) => {
    const extension = await launch(t);

    const tab = await bring(t, extension, `${SITE}/token?authToken=a-token-1`);

    assert.deepStrictEqual(await judged(extension), [false]);
    assert.strictEqual(tab.isClosed(), false);
    assert.strictEqual(await extension.inWorker(() => omega.auth.user.authenticated), false);
  });

  // A page that lags behind reports the sign-out it only now hears of.
  test('a page that reports a sign-out while nobody is signed in does not end the sign-in that waits', async (t) => {
    const extension = await launch(t);
    const popup = await bootedPage(t, extension);
    const address = await popup.run(() => omega.auth.signIn());

    await reportSignOut(popup);
    await bring(t, extension, answerOf(address, { token: 'a-token-1' }));

    assert.deepStrictEqual(await judged(extension), [true]);
  });

  // A worker that starts holds every message until it has read the account, then answers them in one turn.
  test('a sign-out and a "Sign in" held by a worker that starts end the session, and the new sign-in waits for its answer', async (t) => {
    const extension = await launch(t);
    const popup = await bootedPage(t, extension);
    await signIn(t, extension);
    await extension.stopWorker(t);
    const release = identity.hold();
    t.after(release);

    await popup.run(() => {
      const send = (command) => omega.messenger.send({ destination: 'background', command });
      window.answers = Promise.all([send('omega:signOut'), send('omega:signIn')]);
    });
    await extension.attachWorker();
    await t.waitFor(async () => assert.deepStrictEqual(await extension.inWorker(() => globalThis.arrived ?? []), ['omega:signOut', 'omega:signIn']), ONCE);
    release();
    const [, { url }] = await popup.run(() => window.answers);
    const session = await extension.inWorker(() => omega.auth.getIdToken());
    await bring(t, extension, answerOf(url, { token: 'a-token-2' }));

    assert.strictEqual(session, null, 'the sign-out ended the session');
    assert.deepStrictEqual(await judged(extension), [true]);
  });

  test('omega.auth.signOut() on a page settles once background has signed out, and a sign-in right after it waits', async (t) => {
    const extension = await launch(t);
    const popup = await bootedPage(t, extension);
    await signIn(t, extension);

    await popup.run(() => omega.auth.signOut());
    const session = await extension.inWorker(() => omega.auth.getIdToken());
    const address = await popup.run(() => omega.auth.signIn());
    await bring(t, extension, answerOf(address, { token: 'a-token-2' }));

    assert.strictEqual(session, null);
    assert.deepStrictEqual(await judged(extension), [true, true]);
  });

  // A page hands background the uid of its person beside what it asks for: background can be somebody else's by then.
  test('a call of background\'s that names another person than its session is of is refused, and nothing is sent; one that names its own, or nobody, goes out', async (t) => {
    const extension = await launch(t);
    await signIn(t, extension);
    const before = identity.asked(TOKEN_ROUTE).length;

    const refused = await extension.inWorker(async (address) => {
      const said = (asking) => asking.then(() => null, ({ code, message }) => ({ code, message }));
      return Promise.all([
        said(omega.request(address, { method: 'POST', body: {}, uid: 'uid-of-ada' })),
        said(omega.auth.getIdToken(false, 'uid-of-ada')),
        said(omega.auth.sessionUser('uid-of-ada')),
      ]);
    }, TOKEN_ROUTE);
    const sentThen = identity.asked(TOKEN_ROUTE).length - before;
    await extension.inWorker(async (address, own) => {
      await omega.request(address, { method: 'POST', body: {}, uid: own });
      await omega.request(address, { method: 'POST', body: {} });
    }, TOKEN_ROUTE, UID);

    const changed = { code: 'person-changed', message: 'Somebody else is signed in now, so nothing was sent. Check who is signed in and try again.' };
    assert.deepStrictEqual(refused, [changed, changed, changed]);
    assert.strictEqual(sentThen, 0);
    assert.deepStrictEqual(identity.asked(TOKEN_ROUTE).slice(before), [`Bearer ${ID_TOKEN}`, `Bearer ${ID_TOKEN}`]);
  });

  // What a person copies out of the console when they ask for help.
  test('a sign-in with no page of the extension open leaves no token and no one-time value in the console', async (t) => {
    const extension = await launch(t);
    const address = await startSignIn(t, extension);

    const tab = await extension.visit(t, answerOf(address, { token: 'a-token-1' }));
    await t.waitFor(() => assert.ok(tab.isClosed(), 'background never closed the answer\'s tab'), ONCE);

    const lines = await extension.workerConsole();
    assert.deepStrictEqual(lines.filter((line) => line.includes('a-token-1') || line.includes(valueOf(address))), []);
    assert.deepStrictEqual(await judged(extension), [true]);
  });

  test('a person who signs out and leaves the next sign-in halfway is told so in the popup, and "Sign in" works again', async (t) => {
    const extension = await launch(t);
    const popup = await bootedPage(t, extension);
    await signIn(t, extension);
    await shows(t, popup, []);

    await reportSignOut(popup);
    await popup.run(() => omega.auth.signIn());
    await openedPage(t, extension);   // and its tab is closed
    await shows(t, popup, [WAITING_LINE]);
    assert.strictEqual(await extension.inWorker(() => omega.auth.user.authenticated), false);

    const address = await popup.run(() => omega.auth.signIn());
    await bring(t, extension, answerOf(address, { token: 'a-token-1' }));
    await shows(t, popup, []);
    assert.strictEqual(await extension.inWorker(() => omega.auth.user.uid), UID);
  });

  test('a popup that opens while a sign-in waits shows the line, on a worker started since too, and the answer takes it off every page', async (t) => {
    const extension = await launch(t);
    const address = await startSignIn(t, extension);
    const first = await bootedPage(t, extension);
    await shows(t, first, [WAITING_LINE]);

    await extension.stopWorker(t);
    // The page wakes the worker, which waits for the debugger until it is attached
    const opening = bootedPage(t, extension, 'options');
    await extension.attachWorker();
    const later = await opening;
    await shows(t, later, [WAITING_LINE]);

    await bring(t, extension, answerOf(address, { token: 'a-token-1' }));
    await shows(t, first, []);
    await shows(t, later, []);
  });

  test('a popup that opens once the hour of a sign-in is over shows no line', async (t) => {
    const extension = await launch(t);
    await extension.inWorker(async () => {
      const { now } = Date;
      Date.now = () => now() - 61 * 60 * 1000;
      try { await omega.auth.signIn(); } finally { Date.now = now; }
    });

    const popup = await bootedPage(t, extension);
    const { signInWaiting } = await askWhoIsSignedIn(popup);

    assert.strictEqual(signInWaiting, false);
    assert.deepStrictEqual(await notices(popup), []);
  });

  // The page's own session is staged: its Firebase would need a Firestore for the account.
  test('a signed-in person who starts a sign-in sees no line', async (t) => {
    const extension = await launch(t);
    const popup = await bootedPage(t, extension);
    await signIn(t, extension);
    await popup.run((uid) => omega.auth._handleAuthStateChange({ uid, email: 'ada@brand.test', emailVerified: true, providerData: [] }).then(() => {}), UID);

    await popup.run(() => omega.auth.signIn());
    const { signInWaiting } = await askWhoIsSignedIn(popup);

    assert.strictEqual(signInWaiting, true, 'the sign-in waits');
    assert.deepStrictEqual(await notices(popup), []);
  });
});
