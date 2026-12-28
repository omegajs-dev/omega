/**
 * The sign-in link dialog of the account page (`core/js/pages/dashboard/account/sections/security.js`):
 * a form whose one field is a phrase the person types to say they know the risk. The real section over
 * the page's own markup, under the theme's real Bootstrap; the backend's link is the case's route.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { accountSection } = require('../../lib/account-markup.js');
const { accountPage, sectionModule } = require('../../lib/account-page.js');
const { THEMES_DIR } = require('../../lib/web-target.js');

const wait = { timeout: SPAWN_TIMEOUT };
const PHRASE = 'I will not share this link';
const TOKEN = 'POST /omega/user/token';

/**
 * The security section with its dialog open.
 * @returns {Promise<object>} What `accountPage` hands back, with `open()` and `close()`, which wait until the dialog has,
 *   `send(phrase)`, a person's typing and pressing the button, and `seen()`, what the dialog shows.
 */
async function openDialog() {
  const opened = await accountPage({
    html: await accountSection('security'),
    modules: {
      security: sectionModule('security'),
      theme: path.join(THEMES_DIR, 'bootstrap', '_theme.js'),
      formError: path.join(__dirname, '..', '..', 'lib', 'page', 'form-error.js'),
    },
    routes: { [TOKEN]: { json: { token: 'token-of-ada' } } },
  });
  const { call, page } = opened;
  await call(({ account, security }) => {
    account.signedIn({});
    security.init();
  });

  const press = (selector, event) => call(async (loaded, button, moved) => {
    const settled = new Promise((resolve) => { document.getElementById('generate-signin-link-modal').addEventListener(moved, resolve, { once: true }); });
    document.querySelector(button).click();
    await settled;
  }, selector, event);
  const open = () => press('#generate-signin-link-trigger button', 'shown.bs.modal');
  await open();

  return {
    ...opened,
    open,
    close: () => press('#generate-signin-link-modal [data-bs-dismiss="modal"]', 'hidden.bs.modal'),
    async send(phrase) {
      await page.waitForSelector('#signin-link-form[data-form-state="ready"]', wait);
      await page.type('#signin-link-form [name="phrase"]', phrase);
      await page.click('#generate-signin-link-modal [type="submit"]');
    },
    seen: () => call(({ formError }) => {
      const $phrase = document.querySelector('#signin-link-form [name="phrase"]');
      const $link = document.getElementById('signin-link-output');
      return {
        phrase: $phrase.value,
        isWrong: $phrase.getAttribute('aria-invalid') === 'true' && Boolean(formError.errorIn('#signin-link-form')),
        link: $link.value,
        isLinkShown: $link.closest('.d-none') === null,
      };
    }),
  };
}

describe('account: the sign-in link dialog', () => {
  test('a wrong phrase is an error under the field, and no link is asked for', async (t) => {
    const { send, seen, requests } = await openDialog();

    await send('I will share this link');

    await t.waitFor(async () => assert.strictEqual((await seen()).isWrong, true), wait);
    assert.deepStrictEqual(requests(TOKEN), []);
    assert.strictEqual((await seen()).isLinkShown, false);
  });

  test('the right phrase asks once and shows the link, and the dialog is empty when it is opened again', async (t) => {
    const { send, seen, requests, open, close } = await openDialog();

    await send(PHRASE);

    await t.waitFor(async () => assert.strictEqual((await seen()).isLinkShown, true), wait);
    assert.strictEqual(new URL((await seen()).link).searchParams.get('authCustomToken'), 'token-of-ada');
    assert.strictEqual(requests(TOKEN).length, 1);

    await close();
    await open();
    assert.deepStrictEqual(await seen(), { phrase: '', isWrong: false, link: '', isLinkShown: false });
  });
});
