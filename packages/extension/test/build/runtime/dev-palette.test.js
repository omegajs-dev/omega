// The DEV tab on an extension's own pages (page-context.js, on the core @omega.js/web shares): which
// pages of which build have it, what its panel says and does, and a brand's own section in it. Each
// case has a real Chrome of its own on one of three real builds of one brand. The people are of the
// suite's own Auth and Firestore emulators, and the brand's API is a local server.

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, before, after, needs, SPAWN_TIMEOUT } = require('@omega.js/extension/test');
const { chromeMissing } = require('../../../dist/vendor/devkit/test/browser.js');
const { startFirebase } = require('../../../dist/vendor/devkit/test/firebase-emulator.js');
const { settledDoc } = require('../../../dist/vendor/devkit/test/settled-doc.js');
const { omegaExtension, bundledTarget, PAGES } = require('../../lib/_omega-extension.js');
const { identityServer, openedPage, signIn, SITE, BRAND, TOKEN_ROUTE } = require('../../lib/_identity-server.js');

// A signed-in person reads their own record
const RULES = "rules_version = '2'; service cloud.firestore { match /databases/{db}/documents { match /users/{uid} { allow read: if request.auth.uid == uid; } } }";
const ONCE = { timeout: SPAWN_TIMEOUT };

// The brand's options page, as its own file registers a section: a title no file of the framework holds.
const BRAND_TITLE = 'Tools of the staged brand';
const OPTIONS = `
import omega from '@omega.js/extension/options';
/* @dev-only:start */
import { registerDevSection } from '__main_assets__/js/core/dev-sections.js';

registerDevSection('staged-tools', {
  title: '${BRAND_TITLE}',
  buildNode: (doc) => {
    const button = doc.createElement('button');
    button.textContent = 'Staged tool';
    return button;
  },
});
/* @dev-only:end */
globalThis.omega = omega;
`;

// The palette by each name it has: its files and its styles.
const PALETTE = /dev-?palette|omega-devbar/i;

/** Every file a build ships, by its path from `dist/`, with its text: a source map is never packaged. */
function shipped(root) {
  const dist = path.join(root, 'dist');
  return fs.readdirSync(dist, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.endsWith('.map'))
    .map((entry) => path.join(entry.parentPath, entry.name))
    .map((file) => ({ file: path.relative(dist, file), text: fs.readFileSync(file, 'utf8') }));
}

const hasTab = (page) => page.run(() => document.querySelector('.omega-devbar-tab') !== null);
const openPanel = (page) => page.run(() => { document.querySelector('.omega-devbar-tab').click(); });
const who = (page) => page.run(() => document.querySelector('.omega-devbar__who').textContent);
const textsOf = (page, selector) => page.run((wanted) => Array.from(document.querySelectorAll(wanted), ({ textContent }) => textContent), selector);

describe('the DEV tab on the extension\'s pages', { skip: chromeMissing(__dirname) || needs('firebase', 'java') }, () => {
  let firebase;
  let identity;
  let ports;
  const builds = {};
  before(async () => {
    firebase = await startFirebase({ projectId: 'demo-omega-extension-dev-tab', prefix: 'omega-extension-dev-tab-', rules: RULES });
    identity = await identityServer();
    ports = { ...firebase.ports, hosting: identity.ports.hosting };
    for (const environment of ['development', 'testing', 'production']) {
      builds[environment] = await bundledTarget({
        ...BRAND,
        cloud: { provider: 'firebase', config: { ...BRAND.cloud.config, ...firebase.config.cloud.config } },
        ports,
        environment,
        files: { 'src/assets/js/components/options/index.js': OPTIONS },
      });
    }
  });
  after(() => Promise.all([identity?.close(), firebase?.stop()]));

  async function launch(t, environment) {
    const extension = await omegaExtension({ built: builds[environment] });
    t.after(() => extension.close());
    return extension;
  }

  /** A page of <extension>, booted on the local stack as its entry does. */
  async function bootedPage(t, extension, context) {
    const page = await extension.openPage(t, context);
    await page.run(async (stack) => {
      window.OMEGA_BUILD_JSON.config.dev = { ports: stack };
      await omega.initialize();
    }, ports);
    return page;
  }

  for (const [environment, isShown] of [['development', true], ['testing', false]]) {
    test(`a ${environment} build has the tab on ${isShown ? 'each page, and none in the content script or the offscreen document' : 'no page'}`, async (t) => {
      const extension = await launch(t, environment);
      const seen = {};

      for (const context of PAGES) seen[context] = await hasTab(await bootedPage(t, extension, context));

      assert.deepStrictEqual(seen, { popup: isShown, options: isShown, sidepanel: isShown, page: isShown, content: false, offscreen: false });
    });
  }

  test('a production build ships no word of it, nor of the brand\'s own section', () => {
    const files = shipped(builds.production);

    assert.ok(files.some(({ file }) => file === path.join('assets', 'js', 'components', 'options.bundle.js')));
    assert.deepStrictEqual(files.filter(({ file, text }) => PALETTE.test(file) || PALETTE.test(text) || text.includes(BRAND_TITLE)).map(({ file }) => file), []);
  });

  test('"Switch account" opens the local website\'s sign-in page', async (t) => {
    const extension = await launch(t, 'development');
    const popup = await bootedPage(t, extension, 'popup');

    await openPanel(popup);
    await popup.run(() => { Array.from(document.querySelectorAll('.omega-devbar button')).find(({ textContent }) => textContent === 'Switch account').click(); });

    assert.strictEqual((await openedPage(t, extension)).split('?')[0], `${SITE}/signin`);
  });

  test('the panel says who is signed in and on which plan, and "Signed out" once the extension has signed out', async (t) => {
    const { uid, email } = await firebase.account({ doc: settledDoc({ subscription: { product: { id: 'premium' }, status: 'active' } }) });
    // What the Auth emulator takes for a custom token of the person
    const token = JSON.stringify({ uid });
    identity.answers(TOKEN_ROUTE, { token });
    const extension = await launch(t, 'development');
    const popup = await bootedPage(t, extension, 'popup');

    await signIn(t, extension, { token, uid });
    await t.waitFor(async () => assert.strictEqual(await who(popup), `${email} · premium`), ONCE);

    await extension.inWorker(async () => { await omega.auth.signOut(); });
    await t.waitFor(async () => assert.strictEqual(await who(popup), 'Signed out'), ONCE);
  });

  test('a section the brand\'s page registers is in the panel of that page', async (t) => {
    const extension = await launch(t, 'development');
    const options = await bootedPage(t, extension, 'options');

    await openPanel(options);

    assert.deepStrictEqual(await textsOf(options, '.omega-devbar__label'), ['Signed in as', BRAND_TITLE]);
    assert.deepStrictEqual(await textsOf(options, '.omega-devbar button'), ['✕', 'Switch account', 'Sign out', 'Staged tool']);
  });
});
