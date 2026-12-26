/**
 * A person who has not agreed to the terms, for the suites that walk the site of
 * lib/auth-site.js: their record and the backend's answers, which change once a
 * request carries the agreement, and what they do on `/agree`.
 */
const assert = require('node:assert/strict');
const { SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { addressOf, ACTIVITY } = require('./auth-site.js');

const wait = { timeout: SPAWN_TIMEOUT };

const NOT_AGREED = { flags: { signupProcessed: false }, consent: { legal: { status: 'revoked' } } };

const BUTTON = '#auth-form button';

/**
 * @param {object} [options]
 * @param {() => Promise<void>} [options.before] - Awaited ahead of each answer of the backend.
 * @returns {{ account: Function, routes: object }} What `authSite` takes.
 */
function notAgreed({ before = async () => {} } = {}) {
  let agreed = false;

  return {
    account: () => (agreed ? {} : NOT_AGREED),
    routes: {
      [ACTIVITY]: async ({ body }) => {
        await before();
        agreed ||= body.consent?.legal?.granted === true;
        return { json: { agreed } };
      },
    },
  };
}

/** Wait until the tab is on `/agree`, told to come back to this address. */
async function askedToAgree(t, tab, address) {
  await t.waitFor(() => {
    const { page, query } = addressOf(tab.page.url());
    assert.deepStrictEqual([page, addressOf(query.returnUrl ?? '')], [addressOf('/agree').page, addressOf(address)]);
  }, wait);
  // The button is in the page before the script that takes its press
  await tab.form('/agree');
}

/** Tick the terms and go on. */
async function agree(tab) {
  await tab.press('#consent-legal');
  await tab.press(BUTTON);
}

module.exports = { notAgreed, askedToAgree, agree, NOT_AGREED, BUTTON };
