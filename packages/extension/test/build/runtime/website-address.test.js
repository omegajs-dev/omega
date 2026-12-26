// Which website the extension opens, by what its build is for: the local one in a testing and in a
// development build, whatever `brand.url` says, and `brand.url` in a production build, though that
// one is told of the local site too. Each is a real build in a real Chrome: the sign-in is
// background's, `.omega-account` a click in a real popup, and the install page Chrome's own
// install. Which pages it then hears of as links is deep-link.test.js's.

const assert = require('node:assert/strict');
const { describe, test, before, after, SPAWN_TIMEOUT } = require('@omega.js/extension/test');
const { chromeMissing } = require('../../../dist/vendor/devkit/test/browser.js');
const { valueOf } = require('../../../dist/vendor/devkit/test/sign-in-trips.js');
const { omegaExtension } = require('../../lib/_omega-extension.js');
const { identityServer, startSignIn, SITE, BRAND } = require('../../lib/_identity-server.js');

// The brand's site can stand under a path of its host, where its pages do too.
const LIVE = `${BRAND.url}/site`;

const BUILDS = [
  { environment: 'testing', site: SITE, installs: false },
  { environment: 'development', site: SITE, installs: true },
  { environment: 'production', site: LIVE, installs: true },
];

// The address of every tab on a website, without what stands behind its `?`.
const websitePages = (extension) => extension.inWorker(async () => (await chrome.tabs.query({}))
  .map(({ url, pendingUrl }) => (pendingUrl || url).split('?')[0])
  .filter((url) => url.startsWith('https:')));

describe('the website an extension opens', { skip: chromeMissing(__dirname) }, () => {
  let identity;
  before(async () => { identity = await identityServer(); });
  after(() => identity?.close());

  // A Chrome and a build of the case's own.
  async function launch(t, build) {
    const extension = await omegaExtension({ ...BRAND, url: LIVE, ports: identity.ports, ...build });
    t.after(() => extension.close());
    return extension;
  }

  for (const { environment, site, installs } of BUILDS) {
    test(`a ${environment} build opens its sign-in, its account page and ${installs ? 'its install page' : 'no install page'} on ${site}`, async (t) => {
      const extension = await launch(t, { environment });

      const [signIn] = (await startSignIn(t, extension)).split('?');
      const popup = await extension.openPage(t, 'popup');
      await popup.run(async (ports) => {
        const { config } = window.OMEGA_BUILD_JSON;
        config.dev = { ...config.dev, ports };
        delete config.cloud;
        await omega.initialize();
        const $button = document.createElement('button');
        $button.className = 'omega-account';
        document.body.append($button);
        $button.click();
      }, identity.ports);

      assert.strictEqual(signIn, `${site}/signin`);
      await t.waitFor(async () => assert.deepStrictEqual(
        (await websitePages(extension)).sort(),
        [`${site}/account`, ...(installs ? [`${site}/extension/installed`] : [])],
      ), { timeout: SPAWN_TIMEOUT });
    });
  }

  const hiddenLines = (extension) => extension.workerLines().filter(({ text }) => text.includes('"tabs"'));

  // Its host permissions name the live site, as a brand writes them for the store.
  test('an extension with host permissions in place of `tabs` is told in one line, as a sign-in opens, that the local site is hidden from it', async (t) => {
    const extension = await launch(t, { manifest: { permissions: ['storage'], host_permissions: [`${BRAND.url}/*`] } });

    const address = await extension.inWorker(() => omega.auth.signIn());

    const lines = hiddenLines(extension);
    assert.deepStrictEqual(lines.map(({ type }) => type), ['warning'], JSON.stringify(extension.workerLines()));
    assert.ok(lines[0].text.includes(SITE), lines[0].text);
    assert.ok(!lines[0].text.includes(valueOf(address)), 'the line holds no one-time value');
  });

  test('one whose host permissions name the local site is told nothing', async (t) => {
    const extension = await launch(t, { manifest: { permissions: ['storage'], host_permissions: [`${SITE}/*`] } });

    await extension.inWorker(async () => { await omega.auth.signIn(); });

    assert.deepStrictEqual(hiddenLines(extension), []);
  });
});
