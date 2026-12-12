// Boot-layer test: verifies Chromium can load the framework's fixture consumer
// extension as unpacked, the manifest validates, the SW comes up, and the
// popup renders end-to-end. This is the integration equivalent to "did the
// real consumer extension start without throwing".
//
// The package's own run boots the fixture under src/test/fixtures/consumer-extension;
// a `--scope=framework` run on any other target skips the cases that read the fixture (fixtureOnly).

const assert = require('node:assert/strict');
const {
  describe, test, extension, callPage, evaluateInWorker, fixtureOnly,
} = require('@omega.js/extension/test');

describe('fixture consumer: extension loads + boots', () => {
  test('extension has a valid ID and MV3 manifest', { skip: fixtureOnly() }, async () => {
    const { id, manifest } = await extension();
    assert.match(id, /^[a-z]{32}$/);
    assert.strictEqual(manifest.manifest_version, 3);
    assert.strictEqual(manifest.name, 'OMEGA Fixture Consumer');
  });

  test('manifest exposes a popup URL', { skip: fixtureOnly() }, async () => {
    const { popupUrl } = await extension();
    assert.match(popupUrl, /^chrome-extension:\/\/[a-z]{32}\/popup\.html$/);
  });

  test('the live service worker answers as this extension', async () => {
    const { id, worker } = await extension();
    const session = await worker();
    assert.strictEqual(await evaluateInWorker(session, id, 'chrome.runtime.id'), id);
  });

  test('popup.html renders with the expected #main-content element', { skip: fixtureOnly() }, async () => {
    const { popupUrl, page } = await extension();
    const tab = await page();
    await tab.goto(popupUrl, { waitUntil: 'domcontentloaded' });
    const text = await tab.$eval('#main-content', (el) => el.textContent);
    assert.ok(text.includes('Fixture Popup'), `expected ${JSON.stringify(text)} to include ${JSON.stringify('Fixture Popup')}`);
  });

  test('background SW responded to a probe message', { skip: fixtureOnly() }, async () => {
    const { popupUrl, page } = await extension();
    // Open any page that has chrome.runtime access: popup works.
    const tab = await page();
    await tab.goto(popupUrl, { waitUntil: 'domcontentloaded' });
    const reply = await callPage(tab, () => chrome.runtime.sendMessage({ type: 'fixture:hello' }));
    assert.strictEqual(reply.ok, true);
    assert.strictEqual(reply.version, '0.1.0');
  });

  test('case-172 a run(ctx) boot case reads ctx.extension.id and navigates ctx.page to the popup', async () => {
    const { id, popupUrl, page } = await extension();
    assert.match(id, /^[a-z]{32}$/);
    const tab = await page();
    await tab.goto(popupUrl, { waitUntil: 'domcontentloaded' });
    assert.strictEqual(tab.url(), popupUrl);
  });
});
