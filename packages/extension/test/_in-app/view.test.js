// A view fixture on the harness popup: `page` is the page's own window.

const assert = require('node:assert/strict');
const { inApp } = require('@omega.js/extension/test');

inApp('view', { context: 'popup' }, ({ test, page }) => {
  test('view hands page as the window of popup.html', () => ({ sameWindow: page === window, pathname: page.location.pathname }), ({ sameWindow, pathname }) => {
    assert.strictEqual(sameWindow, true);
    assert.strictEqual(pathname, '/popup.html');
  });
});
