/**
 * The boot runtime's LAYOUT door, `bootLayout(namespace)` in runtime/boot.js.
 *
 * A layout bundle hands over the module's whole namespace, because a layout's
 * default export is optional: chrome that must act before the client is ready
 * runs at import time and exports nothing. So the door has two promises: a
 * default runs through the page handshake, and a namespace without one is a
 * quiet no-op, never an error on every page that wears the layout.
 */
const assert = require('node:assert/strict');
const { describe, test, casePage, PAGE_CONFIG } = require('@omega.js/web/test');
const path = require('node:path');

const { WEB } = require('../lib/web-target.js');

const BOOT = path.join(WEB, 'runtime', 'boot.js');

/**
 * The /pricing page as a build writes it, its config baked and the boot runtime
 * loaded, not started.
 * @returns {Promise<object>} `call`, and `errors`, each error line the page's code printed
 */
async function pricingPage() {
  const { load, call, page } = await casePage({ url: 'https://brand.test/pricing', html: '<html data-page-path="/pricing"><body></body></html>' });
  const errors = [];
  page.on('console', (message) => {
    // Chrome says a line of its own about the icon no test page has.
    if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) errors.push(message.text());
  });

  await load({ boot: BOOT });
  await call((_, config) => { window.OMEGA_BUILD_JSON = { config }; }, PAGE_CONFIG);

  return { call, errors };
}

describe('runtime-boot', () => {
  test('bootLayout: a namespace with a default runs it through the page handshake', async () => {
    const { call, errors } = await pricingPage();

    const runs = await call(async ({ boot, omega }) => {
      const received = [];
      await boot.bootLayout({
        // The shell is the last thing the web runtime builds as it initializes.
        default: (context) => received.push({ initialized: omega.shell !== null, instance: context.omega === omega, options: context.options }),
      });
      return received;
    });

    assert.deepStrictEqual(runs, [{ initialized: true, instance: true, options: { paths: { pagePath: '/pricing' } } }], 'the layout runs once, after the runtime is initialized, with the one web instance and the page context bootPage hands every module');
    assert.deepStrictEqual(errors, [], 'nothing went wrong on the way');
  });

  test('bootLayout: a namespace without a default is a no-op', async () => {
    const { call, errors } = await pricingPage();

    const seen = await call(async ({ boot }) => {
      const called = [];
      const answer = await boot.bootLayout({ hop: () => called.push('hop') });
      return { resolvedNothing: answer === undefined, called };
    });

    assert.strictEqual(seen.resolvedNothing, true, 'it resolves with nothing');
    assert.deepStrictEqual(seen.called, [], 'a named export is never mistaken for the entry');
    assert.deepStrictEqual(errors, [], 'and no page logs a module error for a layout that exports none');
  });
});
