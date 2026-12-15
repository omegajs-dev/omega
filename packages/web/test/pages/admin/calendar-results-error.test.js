/**
 * A failed campaign opened from the admin calendar shows why it failed: the
 * results window carries the campaign's stored `error`, as text, never as markup.
 *
 * The REAL calendar in a page: the case clicks the campaign's pill as an admin does
 * and reads the results window.
 */
const assert = require('node:assert/strict');
const { describe, test, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { calendarPage } = require('../../lib/calendar-page.js');

// Markup a provider's answer could carry, which must stay text
const ERROR = 'The send started and its result was never stored <b>so</b> check the provider <img src="x" onerror="window.__injected = true">';

describe('calendar-results-error', () => {
  test('the results window of a failed campaign shows its error, escaped', async (t) => {
    // Today, so the month on screen holds it
    const sendAt = Math.floor(Date.now() / 1000);
    const { call } = await calendarPage({
      campaigns: [{ id: 'failed-1', status: 'failed', error: ERROR, sendAt, type: 'email', settings: { name: 'Lost confirmation' } }],
    });

    await call(() => { document.querySelector('[data-campaign-id="failed-1"]').click(); });

    await t.waitFor(async () => {
      const shown = await call(() => {
        const $body = document.getElementById('campaign-results-body');
        return { text: $body.textContent, markup: $body.querySelectorAll('b, img').length, injected: window.__injected === true };
      });

      assert.ok(shown.text.includes(ERROR), `the error's text is shown as written; the window reads: ${shown.text.trim().slice(0, 500)}`);
      assert.strictEqual(shown.markup, 0, 'the error\'s markup is never drawn');
      assert.strictEqual(shown.injected, false, 'nothing in the error runs');
    }, { timeout: SPAWN_TIMEOUT });
  });
});
