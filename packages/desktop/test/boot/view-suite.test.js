// A boot suite bound to a project VIEW (`view: 'main'`), run against the app the run
// boots (the package's own run boots the bundled fixture, src/test/fixtures/consumer-app):
// the page under assertion is its `src/views/main/index.html` as BUILT, opened in a real
// window of the booted app with its own preload. The frame is sent into the page as text:
// it reaches only `page` (the window).

const assert = require('node:assert/strict');
const { describe, inApp, fixtureOnly } = require('@omega.js/desktop/test');

describe('view suite: the fixture consumer main view (real page, real preload)', () => {
  inApp('boot', { view: 'main' }, ({ test, page }) => {
    test('case-165 page is the opened view window', () => {
      return {
        sameWindow: page === window,
        pathname: page.location.pathname,
      };
    }, ({ sameWindow, pathname }) => {
      assert.strictEqual(sameWindow, true);
      assert.strictEqual(pathname.includes('/views/main/'), true);
    });

    // The project's own src/preload.js, not the renderer harness preload.
    test('the project preload exposed window.desktop to the page', () => {
      return {
        desktop: typeof page.desktop,
        storage: typeof page.desktop.storage,
        storageGet: typeof page.desktop.storage.get,
      };
    }, ({ desktop, storage, storageGet }) => {
      assert.strictEqual(desktop, 'object');
      assert.strictEqual(storage, 'object');
      assert.strictEqual(storageGet, 'function');
    });
  });

  // These read the fixture's own markup and product name. The frame is text, so
  // the skip sits on its own inApp call, never on a case inside it.
  describe('on the bundled fixture app', { skip: fixtureOnly() }, () => {
    inApp('boot', { view: 'main' }, ({ test, page }) => {
      test('the fixture view markup is the page, not the harness page', () => {
        return {
          fixtureRoot: Boolean(page.document.getElementById('fixture-root')),
          mutedText: Boolean(page.document.querySelector('p.text-muted')),
        };
      }, ({ fixtureRoot, mutedText }) => {
        assert.strictEqual(fixtureRoot, true);
        assert.strictEqual(mutedText, true);
      });

      // config/omega.json5 declares brand.name and no app.productName, so the build
      // templates the derived product name into the heading.
      test('the heading carries the fixture configured product name', () => {
        return page.document.querySelector('h1').textContent.trim();
      }, (value) => assert.strictEqual(value, 'Desktop Fixture Consumer'));
    });
  });
});
