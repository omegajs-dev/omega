// View-layer test that the same omega surface is reachable from the options
// page. Confirms that view tests can target ANY of popup / options / sidepanel
// just by setting the `context` option, with the same in-app API.
// (Sidepanel is exercised separately in sidepanel.test.js.)

const assert = require('node:assert/strict');
const { inApp } = require('@omega.js/extension/test');

inApp('view', { context: 'options' }, ({ test, page }) => {
  test('view/options: DOM + context attribute', async () => {
    return { context: page.document.body.dataset.omegaContext, title: document.title };
  }, ({ context, title }) => {
    assert.strictEqual(context, 'options');
    assert.ok(title.includes('Options'), `expected ${JSON.stringify(title)} to include ${JSON.stringify('Options')}`);
  });
});
