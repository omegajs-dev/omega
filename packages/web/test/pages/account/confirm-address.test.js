/**
 * The account page's "Email address" row, among the ways to sign in: it says "Confirmed", or
 * holds a button that has the backend send the link, at any time.
 *
 * The row's real module over the security section's own markup, as a published page has it, the
 * person signed in through the real client and the real Firebase SDK, which says whether their
 * address is confirmed.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { sectionModule, ACCOUNT_URL } = require('../../lib/account-page.js');
const { accountSection } = require('../../lib/account-markup.js');
const { brandPage } = require('../../lib/brand-page.js');
const { googleAuth, claimsOf, AUTH, CLOUD } = require('../../lib/google-auth.js');
const { minifyHtml } = require('../../../dist/minify-html.js');

const CONFIRM = 'POST /omega/user/confirm-address';
const PERSON = 'ada@brand.test';

// The one style rule the row is shown and hidden by
const HIDES = '<style>.d-none { display: none !important; }</style>';

/**
 * The row of a person whose address is confirmed as `confirmed()` says when Google is asked. The
 * backend mails the link while it is not.
 */
async function addressRow(t, confirmed) {
  const opened = await brandPage({
    url: ACCOUNT_URL,
    html: `${HIDES}${minifyHtml(await accountSection('security'))}`,
    modules: { address: sectionModule('confirm-address'), visit: path.join(__dirname, '..', '..', 'lib', 'page', 'auth.js') },
    routes: {
      ...googleAuth(),
      [AUTH.lookup]: ({ body }) => {
        const { sub: localId, email } = claimsOf(body.idToken);
        return { json: { users: [{ localId, email, emailVerified: confirmed(), providerUserInfo: [{ providerId: 'password', email, federatedId: email, rawId: email }] }] } };
      },
      [CONFIRM]: () => ({ json: { sent: !confirmed() } }),
    },
  });
  await opened.call(async ({ omega, visit, address }, config, email) => {
    await visit.boot(config, { email });
    address.init();
    // As the account page does, at every change of the account
    omega.auth.listen({}, ({ user }) => { address.loadData(user); });
  }, { ...PAGE_CONFIG, environment: 'production', cloud: CLOUD }, PERSON);

  /** The row's words, and whether it holds a button that can be seen. */
  const row = () => opened.call(() => {
    const $heading = [...document.querySelectorAll('#signin-methods-list h6')].find(({ textContent }) => textContent.trim() === 'Email address');
    const $row = $heading?.closest('#signin-methods-list > *');
    const $button = [...($row?.querySelectorAll('button') ?? [])].find(($one) => $one.checkVisibility());

    if ($button) $button.dataset.case = 'confirm';
    return { words: $row?.innerText.replace(/\s+/g, ' ').trim() ?? null, button: Boolean($button), ready: Boolean($button && !$button.disabled) };
  });

  return { ...opened, row, until: (check) => t.waitFor(async () => check(await row()), { timeout: SPAWN_TIMEOUT }) };
}

describe('account-confirm-address', () => {
  test('the button asks the backend for one mail, and once the link was opened the row says "Confirmed"', async (t) => {
    let opened = false;
    const { page, call, requests, until } = await addressRow(t, () => opened);
    await until(({ ready, words }) => {
      assert.strictEqual(ready, true, 'the button can be pressed');
      assert.doesNotMatch(words, /\bConfirmed\b/);
    });

    await page.click('[data-case="confirm"]');
    await t.waitFor(() => assert.strictEqual(requests(CONFIRM).length, 1), { timeout: SPAWN_TIMEOUT });

    // The person opens the link of the mail, and comes back to the page
    opened = true;
    await call(async ({ omega }) => {
      await omega.firebaseAuth.currentUser.reload();
      await omega.auth.reload();
    });
    await until(({ words, button }) => {
      assert.match(words, /\bConfirmed\b/);
      assert.strictEqual(button, false);
    });
  });

  test('an address confirmed on another device meanwhile: a press says so, never that a mail was sent, and the focus stays in the row', async (t) => {
    let opened = false;
    const { page, call, row, until } = await addressRow(t, () => opened);
    await until(({ ready }) => assert.strictEqual(ready, true, 'the button can be pressed'));

    opened = true;
    await page.click('[data-case="confirm"]');

    await t.waitFor(async () => {
      const said = await call(({ visit }) => visit.notifications());
      assert.deepStrictEqual(said.map(({ message, danger }) => ({ named: /\bconfirmed\b/.test(message), danger })), [{ named: true, danger: false }]);
    }, { timeout: SPAWN_TIMEOUT });
    const { words, focused } = await call(() => ({
      words: document.body.innerText,
      focused: document.activeElement.closest('#signin-methods-list > *')?.querySelector('h6').textContent.trim(),
    }));
    assert.doesNotMatch(words, /\bEmail Sent\b/i);
    assert.strictEqual(focused, 'Email address');

    // The account changes somewhere else, and the row is drawn anew
    await call(({ visit }) => visit.change({ personal: { name: { first: 'Ada' } } }));
    const { words: later, button } = await row();
    assert.match(later, /\bConfirmed\b/);
    assert.strictEqual(button, false);
  });

  test('a confirmed address says so, and has no button', async (t) => {
    const { until } = await addressRow(t, () => true);

    await until(({ words, button }) => {
      assert.match(words, /\bConfirmed\b/);
      assert.strictEqual(button, false);
    });
  });
});
