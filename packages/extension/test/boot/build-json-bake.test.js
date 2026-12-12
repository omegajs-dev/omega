// The packaged extension's two contexts resolve the ONE `/build.js` snapshot two
// legal ways: the service worker through `importScripts('/build.js')`, a page
// through the `<script src="/build.js">` tag ahead of its bundle. The file is
// fetchable on the extension's own origin, and the `build.json` sidecar is gone.

const assert = require('node:assert/strict');
const {
  describe, test, extension, evaluateInWorker, callPage,
} = require('@omega.js/extension/test');

// What every context should agree on. `brand.id` is the one key every brand's
// snapshot has and the SW reads on its first line (background.js `this.brand`).
const READ_BRAND = '(globalThis.OMEGA_BUILD_JSON || {}).config?.brand?.id ?? null';

describe('OMEGA_BUILD_JSON: one /build.js, loaded by every context', () => {
  test('the packaged service worker resolves OMEGA_BUILD_JSON.config.brand', async () => {
    const { id, worker } = await extension();
    const session = await worker();

    // `self` is what background.js reads, and globalThis is the same object
    // in a service worker: the file assigns `self`, so both answer.
    const fromSelf = await evaluateInWorker(session, id, '(self.OMEGA_BUILD_JSON || {}).config?.brand?.id ?? null');
    assert.strictEqual(typeof fromSelf, 'string');
    assert.ok(fromSelf.length > 0);

    const fromGlobal = await evaluateInWorker(session, id, READ_BRAND);
    assert.strictEqual(fromGlobal, fromSelf);
  });

  test('the packaged popup resolves the SAME snapshot from its own bundle', async () => {
    const {
      id, popupUrl, worker, page,
    } = await extension();
    const fromWorker = await evaluateInWorker(await worker(), id, READ_BRAND);

    const tab = await page();
    await tab.goto(popupUrl, { waitUntil: 'load' });
    const inPage = await tab.evaluate(() => (window.OMEGA_BUILD_JSON || {}).config?.brand?.id ?? null);

    // ONE file, both contexts: the promise is that they cannot disagree.
    assert.strictEqual(inPage, fromWorker);
  });

  test('/build.js is reachable on the extension origin, /build.json is not', async () => {
    const { id, popupUrl, page } = await extension();
    const tab = await page();
    await tab.goto(popupUrl, { waitUntil: 'domcontentloaded' });

    const reachable = await callPage(tab, async (extId) => {
      const probe = async (file) => {
        try {
          const response = await fetch(`chrome-extension://${extId}/${file}`);
          return response.ok;
        } catch (e) {
          // chrome refuses a fetch for a path the extension does not ship
          return false;
        }
      };
      return { js: await probe('build.js'), json: await probe('build.json') };
    }, id);

    // The one file every context loads, and no sidecar describing the same build a second time.
    assert.strictEqual(reachable.js, true);
    assert.strictEqual(reachable.json, false);
  });
});
