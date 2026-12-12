// View-layer smoke for the popup page. Verifies the test code is executing
// inside a tab that has loaded popup.html (chrome-extension://<id>/popup.html),
// has DOM + chrome.* APIs, and matches the harness's expected page shape.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/extension/test');

describe('view/popup: DOM + chrome surface', () => {
  inApp('view', { context: 'popup' }, ({ test, steps, page }) => {
    const step = steps();

    test('document is present and body has data-omega-context="popup"', step(async () => {
      return { document: typeof document, context: page.document.body.dataset.omegaContext };
    }), ({ document, context }) => {
      assert.strictEqual(document, 'object');
      assert.strictEqual(context, 'popup');
    });

    test('page title matches the harness popup.html', step(async () => {
      return document.title;
    }), (value) => assert.ok(value.includes('Popup'), `expected ${JSON.stringify(value)} to include ${JSON.stringify('Popup')}`));

    test('chrome.* APIs are exposed in extension-page context', step(async () => {
      return { chrome: typeof chrome, runtime: typeof chrome.runtime, id: typeof chrome.runtime.id, storage: typeof chrome.storage };
    }), (types) => {
      assert.strictEqual(types.chrome, 'object');
      assert.strictEqual(types.runtime, 'object');
      assert.strictEqual(types.id, 'string');
      assert.strictEqual(types.storage, 'object');
    });

    test('window globals (fetch, URL) are available', step(async () => {
      const fetchType = typeof fetch;
      const urlType = typeof URL;
      const u = new URL('https://example.com/path?q=1');
      return { fetchType, urlType, q: u.searchParams.get('q') };
    }), ({ fetchType, urlType, q }) => {
      assert.strictEqual(fetchType, 'function');
      assert.strictEqual(urlType, 'function');
      assert.strictEqual(q, '1');
    });

    test('popup ↔ background messaging round-trip', step(async () => {
      return chrome.runtime.sendMessage({ type: 'extension:test:ping' });
    }), (reply) => {
      assert.strictEqual(reply.pong, true);
      assert.strictEqual(typeof reply.ts, 'number');
    });
  });
});
