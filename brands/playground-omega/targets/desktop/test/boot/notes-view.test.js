/**
 * The notes panel of this project's OWN main view, in a real window of the
 * booted app (`inApp('boot', { view: 'main' })`) with the real preload and the
 * real main process behind it.
 *
 * Real events on the real DOM: a submit through FormManager, and an app-store
 * write whose change broadcast the page follows. The boot profile is signed
 * out, so the submit is refused before any request.
 *
 * NOTE: the frame is sent into the page as text, so a case closes over nothing
 * from this module; it waits with the frame's own `waitFor`.
 */

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('the main view\'s notes panel (real page, real preload)', () => {
  inApp('boot', { view: 'main' }, ({ test, waitFor }) => {
    test('signed out: the sign-in line shows and the list stays hidden', async () => {
      const signedOutShown = await waitFor(() => !document.getElementById('notes-signed-out').hidden, { timeout: 15000 });

      return {
        signedOutShown,
        signedInHidden: document.getElementById('notes-signed-in').hidden,
        listHidden: document.getElementById('notes-list').closest('[hidden]') !== null,
      };
    }, ({ signedOutShown, signedInHidden, listHidden }) => {
      assert.strictEqual(signedOutShown, true);
      assert.strictEqual(signedInHidden, true);
      assert.strictEqual(listHidden, true);
    });

    test('a submit while signed out shows the refusal and sends nothing', async () => {
      const $form = document.getElementById('notes-form');

      // FormManager marks the form ready once it owns the submit
      const ready = await waitFor(() => $form.getAttribute('data-form-state') === 'ready', { timeout: 15000 });

      document.getElementById('note-text').value = 'a note from the renderer test';
      $form.requestSubmit();

      const refused = await waitFor(() => [...document.querySelectorAll('.alert-danger')]
        .some(($alert) => $alert.textContent.includes('Sign in to save notes.')), { timeout: 15000 });

      return { ready, refused };
    }, ({ ready, refused }) => {
      assert.strictEqual(ready, true);
      assert.strictEqual(refused, true);
    });

    test('the count follows the app store: a write shows, a delete falls back to 0', async () => {
      const count = () => document.getElementById('notes-count').textContent;

      // The first paint reads the store; the form's readiness means the
      // change listener is attached too
      const ready = await waitFor(() => document.getElementById('notes-form').getAttribute('data-form-state') === 'ready', { timeout: 15000 });

      await window.desktop.storage.set('notes.count', 7);
      const written = await waitFor(() => count() === '7', { timeout: 15000 });

      await window.desktop.storage.delete('notes.count');
      const deleted = await waitFor(() => count() === '0', { timeout: 15000 });

      return { ready, written, deleted };
    }, ({ ready, written, deleted }) => {
      assert.strictEqual(ready, true);
      assert.strictEqual(written, true);
      assert.strictEqual(deleted, true);
    });
  });
});
