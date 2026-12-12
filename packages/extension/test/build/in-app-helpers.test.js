/**
 * An extension in-app file's `fn` runs once in Node to list its cases, where a
 * layer helper is only a stand-in: reading one at the top of `fn`, outside a
 * case, throws at the `inApp` call naming the helper, on every layer.
 */
const assert = require('node:assert/strict');
const { describe, test, inApp } = require('@omega.js/extension/test');

describe('a layer helper read in Node, outside a case', () => {
  test('on the view layer, page throws naming itself', () => {
    assert.throws(() => inApp('view', { context: 'popup' }, ({ page }) => {
      page.document.querySelector('h1');
    }), /page is reachable only inside a case/);
  });

  test('on the boot layer with a view, page throws naming itself', () => {
    assert.throws(() => inApp('boot', { view: 'popup' }, ({ page }) => {
      page.document.querySelector('h1');
    }), /page is reachable only inside a case/);
  });

  test('on the background layer, waitFor throws naming itself', () => {
    assert.throws(() => inApp('background', ({ waitFor }) => {
      waitFor(() => true);
    }), /waitFor is reachable only inside a case/);
  });
});
