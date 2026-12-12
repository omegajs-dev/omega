// View-layer test for the sidepanel context. Most extension consumers use
// chrome.sidePanel for the Chrome 114+ UI panel surface: verify that
// the test harness can target it just like popup/options.

const assert = require('node:assert/strict');
const { inApp } = require('@omega.js/extension/test');

inApp('view', { context: 'sidepanel' }, ({ test, page }) => {
  test('view/sidepanel: DOM + context attribute', async () => {
    return { context: page.document.body.dataset.omegaContext, title: document.title, id: typeof chrome.runtime.id };
  }, ({ context, title, id }) => {
    assert.strictEqual(context, 'sidepanel');
    assert.ok(title.includes('Side Panel'), `expected ${JSON.stringify(title)} to include ${JSON.stringify('Side Panel')}`);
    assert.strictEqual(id, 'string');
  });
});
