// The view layer's `page` on the harness popup: it is the page's own window.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/extension/test');

describe('view ctx: ctx.page on the harness popup', () => {
  inApp('view', { context: 'popup' }, ({ test, page }) => {
    test('case-171 ctx.page is window, on popup.html', async () => {
      return { pageIsWindow: page === window, pathname: page.location.pathname };
    }, ({ pageIsWindow, pathname }) => {
      assert.strictEqual(pageIsWindow, true);
      assert.strictEqual(pathname.endsWith('popup.html'), true);
    });
  });
});
