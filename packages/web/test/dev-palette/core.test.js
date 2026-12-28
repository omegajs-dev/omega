/**
 * The palette's shared core (`core/js/core/dev-palette-core.js`) alone, as a desktop app and an
 * extension's page show it: nothing of the website's, and "Switch account" is the app's own sign-in.
 * The website's palette, on the same core, is panel.test.js.
 */
const assert = require('node:assert/strict');
const { describe, test, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { User, savedAccount } = require('../../dist/vendor/account/index.js');
const { devPage, ROSTER } = require('../lib/dev-palette.js');
const { keptSession } = require('../lib/kept-session.js');

const PERSON = 'ada@playground.omegajs.dev';

/** Boot the core on a development page of an app, whose own sign-in only counts its starts. */
async function bootCore(options = {}) {
  const dev = await devPage({ roster: { json: { personas: [] } }, ...options });
  const { call, page } = dev;

  await call(async ({ core, omega, visit }) => {
    window.__signIns = 0;
    omega.triggers.register('signin', () => { window.__signIns += 1; });
    core.createDevPalette(omega);
    await visit.heard(1);
  });

  return {
    ...dev,
    look: () => call(({ panel }) => panel.lookAtCore()),
    open: async () => {
      await page.click('.omega-devbar-tab');
      await call(({ panel }) => panel.still());
    },
  };
}

describe('dev-palette core', () => {
  test('it shows who is signed in, "Switch account", "Sign out" and the registered sections, and asks for no test account', async () => {
    const { call, look, open, requests } = await bootCore();
    await call(({ sections, panel }) => { sections.registerDevSection('fixture', { title: 'Fixture', buildNode: panel.oneButton('Fixture control') }); });

    await open();

    assert.deepStrictEqual(await look(), {
      who: 'Signed out',
      labels: ['Signed in as', 'Fixture'],
      buttons: ['✕', 'Switch account', 'Sign out', 'Fixture control'],
    });
    assert.deepStrictEqual(requests(ROSTER), []);
  });

  test('the plan stands beside the address, and the line follows a new plan and a sign-out', async () => {
    const { call, look } = await bootCore({ signedInAs: PERSON });
    const lines = [(await look()).who];

    await call(({ visit }) => visit.change({ subscription: { product: { id: 'premium' }, status: 'active' } }));
    lines.push((await look()).who);
    await call(({ visit }) => visit.signOut());
    lines.push((await look()).who);

    assert.deepStrictEqual(lines, [`${PERSON} · basic`, `${PERSON} · premium`, 'Signed out']);
  });

  test('it shows the address and the plan of the account the browser saved before the server has answered', async (t) => {
    const person = { uid: 'u1', email: PERSON };
    const { call, page, bootClient } = await devPage({ roster: { json: { personas: [] } } });
    // Once this page knows that nobody is here, which it saves too
    await call(async ({ omega }) => { await omega.auth.settled; });
    await keptSession(person).keep(call);
    await call(({ omega }, saved) => { omega.storage.set('auth', saved); }, savedAccount(new User({ subscription: { product: { id: 'premium' }, status: 'active' } }, person)));

    // The next page of that browser, whose read of the record never comes back
    await page.reload();
    await bootClient({ unread: true });
    await call(({ core, omega }) => { core.createDevPalette(omega); });

    await t.waitFor(async () => assert.strictEqual(await page.$eval('.omega-devbar__who', ($who) => $who.textContent), `${PERSON} · premium`), { timeout: SPAWN_TIMEOUT });
  });

  test('"Switch account" runs the sign-in the app registered, and the page stays', async () => {
    const { call, page, open } = await bootCore();

    await open();
    await page.click('.omega-devbar button::-p-text(Switch account)');

    assert.strictEqual(await call(() => window.__signIns), 1);
    assert.deepStrictEqual(await call(({ visit }) => visit.watched.sentTo), []);
  });
});
