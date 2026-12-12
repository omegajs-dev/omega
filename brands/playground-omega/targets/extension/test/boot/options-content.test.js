/**
 * Boot-layer test: the options page's setting, and the content script that
 * reads it, in the packaged extension.
 *
 * The content script is injected on the brand's own site only. The brand page
 * is served by request interception, so no request leaves the machine: the
 * browser still sees the brand URL, and injects the script as it would there.
 * A fresh test profile is signed out, so the save ends in background's refusal,
 * shown on the button. Chrome stays open across the file, so the second step
 * reads the setting the first saved.
 */

const assert = require('node:assert/strict');
const build = require('@omega.js/extension/build');
const {
  describe, test, steps, extension, callPage, SPAWN_DEADLINE,
} = require('@omega.js/extension/test');

const SETTLE = { timeout: SPAWN_DEADLINE };

describe('options + content: "save selection as note" (packaged)', () => {
  const step = steps();

  test('the options switch saves notes.autoSaveSelection to the extension store', step(async () => {
    const { optionsUrl, page } = await extension();
    const tab = await page();
    await tab.goto(optionsUrl, { waitUntil: 'domcontentloaded' });

    // Enabled once it shows the stored value and its listener is attached
    await tab.waitForSelector('#auto-save-selection:not([disabled])', SETTLE);
    assert.strictEqual(await tab.$eval('#auto-save-selection', ($toggle) => $toggle.checked), false);

    await tab.click('#auto-save-selection');
    await tab.waitForFunction(() => document.getElementById('auto-save-status').textContent.startsWith('Saved.'), SETTLE);

    const stored = await callPage(tab, () => chrome.storage.sync.get('notes.autoSaveSelection'));
    assert.strictEqual(stored['notes.autoSaveSelection'], true);
  }));

  test('on the brand site, a selection shows the button and its save reaches background', step(async () => {
    const { page } = await extension();
    const tab = await page();
    const brandUrl = `${new URL(build.getConfig().brand.url).origin}/`;

    await tab.setRequestInterception(true);
    tab.on('request', (request) => {
      if (request.url() === brandUrl) {
        request.respond({ status: 200, contentType: 'text/html', body: '<!doctype html><p id="text">a sentence worth keeping</p>' });
      } else {
        request.abort();
      }
    });

    await tab.goto(brandUrl, { waitUntil: 'domcontentloaded' });

    // The content script reads the setting the previous test saved, then adds its button
    await tab.waitForSelector('.notes-save-selection', SETTLE);

    await tab.evaluate(() => {
      const range = document.createRange();
      range.selectNodeContents(document.getElementById('text'));
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
    });
    await tab.waitForSelector('.notes-save-selection:not([hidden])', SETTLE);

    await tab.evaluate(() => document.querySelector('.notes-save-selection')
      .dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })));

    await tab.waitForFunction(() => document.querySelector('.notes-save-selection').textContent === 'Sign in to use notes.', SETTLE);
    assert.strictEqual(await tab.$eval('.notes-save-selection', ($button) => $button.textContent), 'Sign in to use notes.');
  }));
});
