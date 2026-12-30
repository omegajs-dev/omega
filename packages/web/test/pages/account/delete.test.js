/**
 * The delete section of the account page for a person a payment service charges: a notice with the
 * way to the billing section stands in the place of the form. The form is back once the plan is
 * cancelled, on the page as it is open.
 *
 * The REAL section over its own markup, under the theme's real Bootstrap, which folds the form away,
 * and the real client, whose listener on the person's record is answered by the case.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { accountSection } = require('../../lib/account-markup.js');
const { sectionModule, ACCOUNT_URL } = require('../../lib/account-page.js');
const { paidAccount, MONTH_FROM_NOW } = require('../../lib/billing-page.js');
const { brandPage } = require('../../lib/brand-page.js');
const { googleAuth, CLOUD } = require('../../lib/google-auth.js');
const { STILL_CHARGED, noticeSentence } = require('../../lib/still-charged.js');
const { THEMES_DIR } = require('../../lib/web-target.js');

const CONFIG = {
  ...PAGE_CONFIG, environment: 'production', brand: { id: 'brand', url: 'https://brand.test' }, cloud: CLOUD,
};

// The two rules of the site's stylesheet this section hides by
const STYLE = '<style>.d-none { display: none !important; } .collapse:not(.show) { display: none; }</style>';

/** Press the way to the form while the section shows one, as a person who wants to delete does. Runs in the page. */
const goesOn = async () => {
  const $way = document.querySelector('[data-bs-target="#delete-form-accordion"]');
  const $fold = document.getElementById('delete-form-accordion');
  if (!$way.checkVisibility() || $fold.classList.contains('show')) return;

  const opened = new Promise((resolve) => { $fold.addEventListener('shown.bs.collapse', resolve, { once: true }); });
  $way.click();
  await opened;
};

/** Which of the two is on screen. Runs in the page. */
const shows = () => ({
  notice: document.getElementById('delete-plan-notice')?.checkVisibility() ?? false,
  form: document.getElementById('delete-account-form').checkVisibility(),
});

describe('account-delete', () => {
  test('the notice says the very sentence /agree says to a person whose plan is charged', () => {
    assert.strictEqual(noticeSentence(), STILL_CHARGED);
  });

  test('a person whose plan is charged reads what to do first, with the way to the billing section, and has the form once the plan is cancelled', async (t) => {
    const { call } = await brandPage({
      url: `${ACCOUNT_URL}#delete`,
      html: `${STYLE}${await accountSection('delete')}`,
      modules: {
        theme: path.join(THEMES_DIR, 'bootstrap', '_theme.js'),
        section: sectionModule('delete'),
        visit: path.join(__dirname, '..', '..', 'lib', 'page', 'auth.js'),
      },
      routes: { ...googleAuth(), 'https://ui-avatars.com/api/': { body: '' } },
    });
    await call(async ({ omega, section, visit }, config, account) => {
      await visit.boot(config, { account });
      await section.init();
      omega.auth.listen(({ user }, last) => { section.loadData(user, last); });
    }, CONFIG, paidAccount());

    await call(goesOn);
    await t.waitFor(async () => assert.deepStrictEqual(await call(shows), { notice: true, form: false }), { timeout: SPAWN_TIMEOUT });
    const { words, hasWay } = await call(() => ({
      words: document.getElementById('delete-plan-notice').innerText,
      hasWay: document.querySelector('#delete-plan-notice a[href="#billing"]')?.checkVisibility() ?? false,
    }));
    assert.ok(words.includes(STILL_CHARGED), words);
    assert.strictEqual(hasWay, true);

    // Cancelled with a month of it left: no charge will come
    await call(({ visit }, account) => visit.change(account), paidAccount({ cancellation: { pending: true, date: { timestampUNIX: MONTH_FROM_NOW } } }));

    await t.waitFor(async () => {
      await call(goesOn);
      assert.deepStrictEqual(await call(shows), { notice: false, form: true });
    }, { timeout: SPAWN_TIMEOUT });
  });
});
