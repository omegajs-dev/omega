/**
 * This project's OWN main view, in a real window of the booted app.
 *
 * `inApp('boot', { view: 'main' })` opens `src/views/main/index.html` (built)
 * in the staged app, so the page carries this project's real preload, IPC
 * handlers and config: the heading esbuild templated from `app.productName`,
 * the two buttons `src/assets/js/components/main/index.js` wires, and the
 * preload's `window.desktop`.
 *
 * NOTE: the frame is sent into the page as text, so a case closes over nothing
 * from this module: it reaches `page` (the window) and the page globals.
 */

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('the main view (real page, real preload)', () => {
  inApp('boot', { view: 'main' }, ({ test }) => {
    test('the heading renders this brand product name', () => {
      const h1 = document.querySelector('h1');

      return { heading: Boolean(h1), text: h1 ? h1.textContent.trim() : null };
    }, ({ heading, text }) => {
      assert.strictEqual(heading, true);
      assert.strictEqual(text, 'OMEGA Playground');
    });

    test('both of the buttons this view ships are on the page', () => {
      const getStarted = document.getElementById('get-started');
      const openDocs   = document.getElementById('open-docs');

      return {
        getStarted: Boolean(getStarted),
        getStartedTag: getStarted ? getStarted.tagName : null,
        openDocs: Boolean(openDocs),
        openDocsTag: openDocs ? openDocs.tagName : null,
      };
    }, ({ getStarted, getStartedTag, openDocs, openDocsTag }) => {
      assert.strictEqual(getStarted, true);
      assert.strictEqual(getStartedTag, 'BUTTON');
      assert.strictEqual(openDocs, true);
      assert.strictEqual(openDocsTag, 'BUTTON');
    });

    test('this project preload exposed window.desktop to the page', () => {
      return { type: typeof window.desktop, present: Boolean(window.desktop) };
    }, ({ type, present }) => {
      assert.strictEqual(type, 'object');
      assert.strictEqual(present, true);
    });
  });
});
