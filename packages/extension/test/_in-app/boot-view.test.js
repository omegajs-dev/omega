// A boot fixture naming the popup view the target built: `page` is that view's window.

const assert = require('node:assert/strict');
const { inApp } = require('@omega.js/extension/test');

inApp('boot', { view: 'popup' }, ({ test, page }) => {
  test('boot hands page as the window of the built popup view', () => ({ sameWindow: page === window, pathname: page.location.pathname }), ({ sameWindow, pathname }) => {
    assert.strictEqual(sameWindow, true);
    assert.strictEqual(pathname, '/views/popup/index.html');
  });
});
