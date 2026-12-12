// A boot suite naming a built view: its bodies run inside the built extension's
// views/popup/index.html, in the loaded extension, where `page` is the page's window.

const assert = require('node:assert/strict');
const { describe, inApp, fixtureOnly } = require('@omega.js/extension/test');

describe('boot view: a suite naming the popup view runs in the built page', () => {
  inApp('boot', { view: 'popup' }, ({ test, page }) => {
    test('case-172 ctx.page is the window of views/popup/index.html', async () => {
      return {
        pageIsWindow: page === window,
        pathname: page.location.pathname,
      };
    }, ({ pageIsWindow, pathname }) => {
      assert.strictEqual(pageIsWindow, true);
      assert.strictEqual(pathname, '/views/popup/index.html');
    });
  });

  // The heading is the fixture's own text. The frame is text, so the skip sits on
  // its own inApp call, never on a case inside it.
  describe('on the bundled fixture extension', { skip: fixtureOnly() }, () => {
    inApp('boot', { view: 'popup' }, ({ test, page }) => {
      test('the fixture popup view renders its heading', async () => {
        return page.document.querySelector('h1').textContent;
      }, (heading) => assert.strictEqual(heading, 'Fixture Popup view'));
    });
  });
});
