// Renderer-layer tests for what a harness-page case is handed. The frame is sent
// into the page as text: no closures, only the handed names and the page globals.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('renderer ctx (harness page)', () => {
  inApp('renderer', ({ test, page }) => {
    test('case-164 page is the page window', () => {
      return page === window;
    }, (value) => assert.strictEqual(value, true));

    test('case-164 page.document.body exists', () => {
      return Boolean(page.document.body);
    }, (value) => assert.strictEqual(value, true));
  });
});
