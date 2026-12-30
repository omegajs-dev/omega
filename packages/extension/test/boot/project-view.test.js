// A boot suite that names a view: it runs in the PROJECT's own built
// views/popup/index.html, inside the project's loaded extension, never on the
// harness page. Every scaffolded project builds a popup view, and every built
// view loads the build snapshot first.

const assert = require('node:assert/strict');
const { describe, inApp, fixtureOnly } = require('@omega.js/extension/test');

// fixtureOnly() answers why a case about the bundled fixture skips, and false on a run that boots it.
const HAND_WRITTEN = !fixtureOnly() && 'the bundled fixture\'s popup is written by hand: a brand\'s build marks its pages';

describe('boot/project-view: a suite naming a view opens the project\'s built page', () => {
  inApp('boot', { view: 'popup' }, ({ test, page }) => {
    test('the page is the project\'s views/popup/index.html', async () => {
      return page.location.pathname;
    }, (value) => assert.strictEqual(value, '/views/popup/index.html'));

    test('the page runs inside the project\'s extension, not the harness', async () => {
      return chrome.runtime.getManifest().name;
    }, (value) => assert.notStrictEqual(value, 'OMEGA Test Harness'));

    test('the page carries the project\'s build snapshot', async () => {
      return { snapshot: typeof self.OMEGA_BUILD_JSON, brandId: typeof self.OMEGA_BUILD_JSON?.config.brand.id };
    }, ({ snapshot, brandId }) => {
      assert.strictEqual(snapshot, 'object');
      assert.strictEqual(brandId, 'string');
    });
  });

  // The frame is text, so the skip sits on an inApp call of its own.
  describe('on a brand\'s packaged extension', { skip: HAND_WRITTEN }, () => {
    inApp('boot', { view: 'popup' }, ({ test, page }) => {
      test('the page is marked light or dark', async () => {
        return page.document.documentElement.getAttribute('data-bs-theme');
      }, (mark) => assert.ok(['light', 'dark'].includes(mark), `the mark is ${mark}`));
    });
  });
});
