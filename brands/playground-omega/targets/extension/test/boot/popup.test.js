/**
 * Built-view UI test: this project's popup, on the real DOM.
 *
 * `inApp('boot', { view: 'popup' })` opens the built views/popup/index.html
 * inside the packaged extension. A fresh test profile is signed out, which is
 * the state asserted. The frame runs inside the page and closes over nothing,
 * so each case waits with the frame's own `waitFor`.
 */

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/extension/test');

describe('the popup (real DOM)', () => {
  inApp('boot', { view: 'popup' }, ({ test, waitFor }) => {
    test('signed out: the sign-in block shows, the account block stays hidden, and background\'s count is drawn', async () => {
      // Both bindings land once auth settles and the popup's code has run
      await waitFor(() => !document.getElementById('popup-signed-out').hidden, { timeout: 20000 });
      await waitFor(() => document.getElementById('notes-count').textContent === '0', { timeout: 20000 });

      return {
        signedInHidden: document.getElementById('popup-signed-in').hidden,
        signInButton: Boolean(document.querySelector('#popup-signed-out .omega-signin')),
      };
    }, ({ signedInHidden, signInButton }) => {
      assert.strictEqual(signedInHidden, true);
      assert.strictEqual(signInButton, true);
    });

    test('"Open notes" opens the pages dashboard in a tab', async () => {
      // The count is drawn in the same turn the click listener is attached
      await waitFor(() => document.getElementById('notes-count').textContent === '0', { timeout: 20000 });
      document.getElementById('open-notes').click();

      const url = chrome.runtime.getURL('views/pages/index.html');
      const tabs = await waitFor(async () => {
        const found = await chrome.runtime.getContexts({ contextTypes: ['TAB'], documentUrls: [url] });
        return found.length > 0 && found;
      }, { timeout: 20000 });

      await chrome.tabs.remove(tabs[0].tabId);
      return { documentUrl: tabs[0].documentUrl, url };
    }, ({ documentUrl, url }) => assert.strictEqual(documentUrl, url));
  });
});
