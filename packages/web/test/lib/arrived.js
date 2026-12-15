/**
 * The proof that the browser really goes where a page was sent: its request for
 * the address, which starts a moment after the page asks, so a case waits for it.
 */
const assert = require('node:assert/strict');
const { SPAWN_TIMEOUT } = require('@omega.js/web/test');

/**
 * @param {object} t - The case's context.
 * @param {Function} requests - Its page's.
 * @param {string[]} sentTo - Each address the page was sent to.
 * @returns {Promise<void>}
 */
async function arrived(t, requests, sentTo) {
  await t.waitFor(() => {
    const asked = requests().map(({ url }) => url);
    assert.deepStrictEqual(sentTo.filter((url) => !asked.includes(url)), [], 'the browser really goes there');
  }, { timeout: SPAWN_TIMEOUT });
}

module.exports = { arrived };
