/**
 * The moments of doubt the boot wires beside the auth state listener: the tab
 * coming back into view, and the network coming back. The third, a 401, is the
 * request layer's onUnauthorized dep (runtime/request.test.js).
 *
 * The tab is really covered by another and the network really taken away, over an
 * account signed in on the suite's own Auth emulator.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, before, after, needs, SPAWN_TIMEOUT } = require('../lib/door.js');
const { TOKEN } = require('@omega.js/devkit/test/firebase-emulator');
const { startFirebase } = require('../lib/emulator.js');

const modules = { auth: path.join(__dirname, '..', 'lib', 'page', 'auth.js') };

describe('session-moments', { skip: needs('firebase', 'java') }, () => {
  let firebase;

  before(async () => { firebase = await startFirebase('session-moments'); });
  after(() => firebase?.stop());

  /** A signed-in page that keeps each tab and network event it hears, and each probe it makes. */
  async function signedIn() {
    const account = await firebase.account();
    const opened = await firebase.page({ modules });
    await opened.call(async ({ omega, auth }, given) => {
      await auth.signIn(omega, given);
      window.probes = auth.callsOf(omega.auth, 'probeSession');
      window.heard = [];
      document.addEventListener('visibilitychange', () => window.heard.push(document.visibilityState));
      for (const name of ['offline', 'online']) window.addEventListener(name, () => window.heard.push(name));
    }, account);

    return {
      ...opened,
      account,
      refreshes: () => opened.requests(TOKEN).length,
      // What the page heard and how often it probed, once it has heard <event>.
      afterHearing: async (t, event) => {
        await t.waitFor(async () => assert.ok(await opened.call((loaded, name) => window.heard.includes(name), event), event), { timeout: SPAWN_TIMEOUT });
        return opened.call(() => ({ heard: window.heard, probes: window.probes.length }));
      },
    };
  }

  test('Omega: the session probe\'s moments of doubt > should probe when the tab comes back into view, and not while it is hidden', async (t) => {
    const { call, page, account, refreshes, afterHearing } = await signedIn();
    await firebase.disable(account.uid);

    const cover = await page.browserContext().newPage();
    await cover.bringToFront();
    assert.deepStrictEqual(await afterHearing(t, 'hidden'), { heard: ['hidden'], probes: 0 }, 'a tab going away asks nothing');
    assert.strictEqual(refreshes(), 0);

    await page.bringToFront();
    assert.deepStrictEqual(await afterHearing(t, 'visible'), { heard: ['hidden', 'visible'], probes: 1 });
    await t.waitFor(async () => assert.strictEqual(
      await call(({ omega }) => omega.auth.user.authenticated), false, 'a revoked session signs out, and the emission drives the policy listener',
    ), { timeout: SPAWN_TIMEOUT });
    assert.strictEqual(refreshes(), 1, 'the tab coming back re-asks the Auth server');
  });

  test('Omega: the session probe\'s moments of doubt > should probe when the network comes back, ONCE however often the instance booted', async (t) => {
    const { call, page, account, refreshes, afterHearing } = await signedIn();
    await call(async ({ omega }, config) => { await omega.initialize(config); }, firebase.config);
    await firebase.disable(account.uid);

    await page.setOfflineMode(true);
    assert.deepStrictEqual(await afterHearing(t, 'offline'), { heard: ['offline'], probes: 0 }, 'a network going away asks nothing');
    await page.setOfflineMode(false);
    assert.deepStrictEqual(await afterHearing(t, 'online'), { heard: ['offline', 'online'], probes: 1 }, 'ONE registration per Omega instance');
    await t.waitFor(async () => assert.strictEqual(await call(({ omega }) => omega.auth.user.authenticated), false), { timeout: SPAWN_TIMEOUT });
    assert.strictEqual(refreshes(), 1);
  });
});
