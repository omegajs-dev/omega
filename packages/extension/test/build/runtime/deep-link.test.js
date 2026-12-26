// The extension's links: a page of the website that loads in a tab reaches background's
// `omega.deepLink`. A real Chrome, its real worker, and real tabs on pages of the local website,
// which the case serves. The trips are devkit's one list, which the client and the desktop
// play too; the others are about a worker Chrome has stopped, a page no route names and which
// page a sign-in is read on. What background makes of its answer is auth/sign-in.test.js.
// Google's sign-in and the brand's API are a local server (_identity-server.js).

const assert = require('node:assert/strict');
const { describe, test, before, after, SPAWN_TIMEOUT } = require('@omega.js/extension/test');
const { chromeMissing } = require('../../../dist/vendor/devkit/test/browser.js');
const { LINK_TRIPS, playLinkTrip } = require('../../../dist/vendor/devkit/test/link-trips.js');
const { answerOf } = require('../../../dist/vendor/devkit/test/sign-in-trips.js');
const { omegaExtension } = require('../../lib/_omega-extension.js');
const { identityServer, startSignIn, signIn, SITE, BRAND, UID } = require('../../lib/_identity-server.js');

// Chrome wakes a stopped worker for a page and hands it over on its own time.
const ONCE = { timeout: SPAWN_TIMEOUT };

// What background notes for the suite: what its routes heard, and the pages this worker saw
// load. That list's listener comes after the framework's own, so a page it holds is one the
// framework has been told of.
const NOTES = `
Object.assign(globalThis, { heard: [], loaded: [] });
globalThis.addRoute = ({ name, on, does }) => omega.deepLink.on(on, (ctx) => {
  heard.push({ by: name, url: ctx.url, source: ctx.source, tab: ctx.tab, uid: omega.auth.user.uid });
  if (does === 'handles') ctx.handled = true;
  if (does === 'throws') throw new Error('this route fails');
});
chrome.tabs.onUpdated.addListener((id, { status }, tab) => { if (status === 'complete') loaded.push(tab.url); });
`;

/**
 * The scratch extension of a brand whose person can sign in, with an identity server of its own.
 * @param {string} [top] - What its background does at the top of its file, nothing by default.
 * @param {object} [build] - What of the build is not BRAND's, as `omegaExtension` takes it.
 * @returns {Promise<object>} What `omegaExtension` answers, and `identity`, the server.
 */
async function linkExtension(top = '', build = {}) {
  const identity = await identityServer();
  const extension = await omegaExtension({ ...BRAND, ports: identity.ports, top: `${NOTES}${top}`, ...build }).catch(async (error) => {
    await identity.close();
    throw error;
  });
  return { ...extension, identity, close: () => Promise.all([extension.close(), identity.close()]) };
}

// Wait until the worker was told of a page that loaded.
const toldOf = (t, extension, address) => t.waitFor(async () => {
  assert.ok((await extension.inWorker(() => globalThis.loaded)).includes(address), `the worker never saw ${address}`);
}, ONCE);

// Load a page, wait until the worker was told of it, and answer the page.
async function arrive(t, extension, address) {
  const page = await extension.visit(t, address);
  await toldOf(t, extension, address);
  return page;
}

// Background holds every message until its session is back, so an answer to `page`, one of the
// extension's own, says that it is ready; a turn later the links that waited are through.
async function isReady(extension, page) {
  await page.run(async () => { await omega.messenger.send({ destination: 'background', command: 'nobody-answers' }); });
  await extension.inWorker(async () => {
    for (let turn = 0; turn < 2; turn += 1) await new Promise((resolve) => { setTimeout(resolve, 0); });
  });
}

// A sign-in shows only from signed out.
async function signOut(t, extension) {
  await extension.inWorker(async () => { await omega.auth.signOut(); });
  await t.waitFor(async () => assert.strictEqual(await extension.inWorker(() => omega.auth.user.authenticated), false), ONCE);
}

const heard = (extension) => extension.inWorker(() => globalThis.heard);

describe('a link\'s trips into the extension: tabs on pages of the website', { skip: chromeMissing(__dirname) }, () => {
  let extension;
  // This background starts when it is told to, never by itself.
  before(async () => {
    extension = await linkExtension();
    await extension.inWorker(async () => { await omega.initialize(); });
  });
  after(() => extension?.close());

  // The describe's one sign-in. Every worker after it restores that session as it starts, which
  // a trip holds open to be in the middle of a start.
  let session = null;
  const signedIn = (t) => {
    session ??= signIn(t, extension);
    return session;
  };

  /**
   * The extension's road: each trip on a worker of its own, which has not started omega yet.
   * @param {object} t - The case.
   * @returns {object} The road, as `playLinkTrip` takes it.
   */
  function tabRoad(t) {
    return {
      link: (route) => `${SITE}/${route}`,
      // The live site is another host to a local run, whose own site is the local one
      foreign: [`${BRAND.url}/user/9`, 'https://local.test.other.test/user/9'],
      own: { on: 'token', to: 'token?authToken=a-custom-token' },
      async play({ routes, late, links }) {
        const { identity } = extension;
        const send = async (moment) => {
          for (const { at, url } of links) if (at === moment) await arrive(t, extension, url);
        };

        await signedIn(t);
        await extension.stopWorker(t);
        // Any page wakes the worker, and a page of the extension's own is no link.
        const page = await extension.openPage(t, 'options');
        await extension.attachWorker();
        await extension.inWorker((added) => {
          // Where omega's own `token` route ends: past it are the sign-in and the tab's close
          omega.auth.finishSignIn = async () => {
            heard.push({ by: 'omega' });
            return false;
          };
          added.forEach(addRoute);
        }, routes);

        await send('before');
        const reads = identity.accountReads();
        const release = identity.hold();
        await extension.inWorker((added) => { omega.initialize().then(() => added.forEach(addRoute)); }, late.flat());
        await t.waitFor(() => assert.ok(identity.accountReads() > reads, 'the worker never read the account of its session'), ONCE);
        await send('during');
        release();
        await isReady(extension, page);
        await send('after');

        return { heard: await heard(extension), lines: extension.workerLines().map(({ text }) => text) };
      },
    };
  }

  // A trip that waits for a route is no trip of the extension's: a page no route takes is let go.
  for (const trip of LINK_TRIPS.filter(({ waits }) => !waits)) {
    test(trip.name, (t) => playLinkTrip(trip, tabRoad(t)));
  }
});

describe('a page of the website and a background that starts at once', { skip: chromeMissing(__dirname) }, () => {
  let extension;
  before(async () => {
    extension = await linkExtension(`
addRoute({ name: 'top', on: 'woken/:id' });
omega.initialize();`);
  });
  after(() => extension?.close());

  // Stop the worker, load `address`, and answer what the worker that page woke has heard once it is ready.
  async function wakeWith(t, address) {
    await extension.inWorker(() => { globalThis.stoppedOne = true; });
    await extension.stopWorker(t);

    await extension.visit(t, address);
    await extension.attachWorker();
    assert.strictEqual(await extension.inWorker(() => globalThis.stoppedOne ?? false), false, 'the page woke a new worker');
    await toldOf(t, extension, address);
    await isReady(extension, await extension.openPage(t, 'options'));
    return heard(extension);
  }

  test('a page wakes a stopped worker, and the route at the top of the background gets it once, with its tab', async (t) => {
    const address = `${SITE}/woken/1`;

    const woken = await wakeWith(t, address);
    const ids = await extension.inWorker(async (url) => (await chrome.tabs.query({ url })).map(({ id }) => id), `${SITE}/woken/*`);

    assert.deepStrictEqual(woken.map(({ by, url, tab }) => ({ by, url, tab })), ids.map((id) => ({ by: 'top', url: address, tab: { id } })));
    assert.strictEqual(ids.length, 1);
  });

  test('a page that wakes the worker of a signed-in person finds omega.auth.user signed in', async (t) => {
    await signIn(t, extension);

    const woken = await wakeWith(t, `${SITE}/woken/2`);

    assert.deepStrictEqual(woken.map(({ by, uid }) => ({ by, uid })), [{ by: 'top', uid: UID }]);
  });

  test('a page no route names changes nothing: no line in the log, and no route added later gets it', async (t) => {
    const lines = extension.workerLines().length;
    const before = (await heard(extension)).length;

    await arrive(t, extension, `${SITE}/pricing?plan=premium`);
    const said = extension.workerLines().slice(lines);
    await extension.inWorker(async () => {
      addRoute({ name: 'late', on: 'pricing' });
      await new Promise((resolve) => { setTimeout(resolve, 0); });
    });

    assert.deepStrictEqual(said, []);
    assert.strictEqual((await heard(extension)).length, before);
  });

  test('a page that wakes the worker and that no route names is not kept: getColdStartUrl() is null', async (t) => {
    const woken = await wakeWith(t, `${SITE}/pricing?plan=premium`);

    assert.deepStrictEqual(woken, []);
    assert.strictEqual(await extension.inWorker(() => omega.deepLink.getColdStartUrl()), null);
  });

  test('the sign-in page of a translated copy signs in too', async (t) => {
    await signOut(t, extension);

    await signIn(t, extension, { page: `${SITE}/es/token` });
  });

  // Each has the answer the sign-in waits for. The one on /token after them is the one the server
  // hears of, so it says that they asked for none.
  test('a page whose address only ends in the word token signs nobody in, and stays open', async (t) => {
    await signOut(t, extension);
    const before = extension.identity.tokens().length;
    const { search } = new URL(answerOf(await startSignIn(t, extension), { token: 'a-token-elsewhere' }));

    const pages = [];
    for (const route of ['my-token', 'blog/token']) pages.push(await arrive(t, extension, `${SITE}/${route}${search}`));
    await signIn(t, extension, { token: 'a-token-on-its-page' });

    assert.deepStrictEqual(extension.identity.tokens().slice(before), ['a-token-on-its-page']);
    assert.deepStrictEqual(pages.map((page) => page.isClosed()), [false, false]);
  });
});

// Where a brand with no domain of its own stands: omega's default address. A production build
// alone hears of the live site, and there the token goes to Google itself, so the case notes it.
describe('a brand whose site stands under a path of its host, in production', { skip: chromeMissing(__dirname) }, () => {
  const UNDER_A_PATH = 'https://owner.github.io/repo';
  const NOTES_TOKENS = `
globalThis.tokens = [];
omega.auth.signInWithCustomToken = async (token) => { tokens.push(token); };
omega.initialize();`;
  let extension;
  before(async () => { extension = await linkExtension(NOTES_TOKENS, { url: UNDER_A_PATH, environment: 'production' }); });
  after(() => extension?.close());

  test('its sign-in page hands background the token of the answer', async (t) => {
    const opened = await startSignIn(t, extension);
    const tab = await extension.visit(t, answerOf(opened, { token: 'a-token-1' }));
    await t.waitFor(() => assert.ok(tab.isClosed(), 'background never closed the sign-in tab'), ONCE);

    assert.strictEqual(opened.split('?')[0], `${UNDER_A_PATH}/signin`);
    assert.deepStrictEqual(await extension.inWorker(() => globalThis.tokens), ['a-token-1']);
  });

  test('a page\'s route leaves that path out', async (t) => {
    await extension.inWorker(() => { addRoute({ name: 'page', on: 'offers/:id' }); });

    await arrive(t, extension, `${UNDER_A_PATH}/offers/1`);

    assert.deepStrictEqual((await heard(extension)).map(({ by, url }) => ({ by, url })), [{ by: 'page', url: `${UNDER_A_PATH}/offers/1` }]);
  });
});
