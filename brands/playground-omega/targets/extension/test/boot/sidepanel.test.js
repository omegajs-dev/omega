/**
 * Built-view UI test: this project's side panel, on the real DOM.
 *
 * The create form is wired end to end: a real submit goes through FormManager,
 * over the messenger to the real background, and background's answer lands on
 * the page. A fresh test profile is signed out, so that answer is the refusal,
 * shown as the form's error, and nothing reaches the API.
 * The frame runs inside the page and closes over nothing, so it waits with its own `waitFor`.
 */

const assert = require('node:assert/strict');
const { inApp } = require('@omega.js/extension/test');

inApp('boot', { view: 'sidepanel' }, ({ test, waitFor }) => {
  test('the side panel: a signed-out submit shows background\'s refusal', async () => {
    // FormManager marks the form ready once it owns the submit
    await waitFor(() => document.querySelector('#notes-form[data-form-state="ready"]'), { timeout: 20000 });

    const $text = document.getElementById('note-text');
    $text.value = 'a note from the view test';
    $text.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('notes-form').requestSubmit();

    await waitFor(() => [...document.querySelectorAll('.alert-danger')]
      .some(($alert) => $alert.textContent.includes('Sign in to use notes.')), { timeout: 20000 });

    const isHidden = ($part) => $part.closest('[hidden]') !== null;
    return { list: isHidden(document.getElementById('notes-list')), prompt: isHidden(document.querySelector('.omega-signin')) };
  }, (hidden) => assert.deepStrictEqual(hidden, { list: true, prompt: false }));
});
