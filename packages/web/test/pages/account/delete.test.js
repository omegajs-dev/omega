/**
 * The deletion of an account on the account page. A person a payment service charges has a notice
 * with the way to the billing section in the place of the form. Whoever asks for the deletion stays
 * on the page, where one notice above the sections says that the account waits, and has the button
 * that keeps it. The form is back once nothing stands in its way, on the page as it is open.
 *
 * The REAL sections over their own markup, under the theme's real Bootstrap, which folds the form
 * away, and the real client, whose listener on the person's record is answered by the case.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const cheerio = require('cheerio');
const { describe, test, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { accountSection, deletionNotice } = require('../../lib/account-markup.js');
const { sectionModule, ACCOUNT_URL } = require('../../lib/account-page.js');
const { paidAccount, paymentConfig, MONTH_FROM_NOW } = require('../../lib/billing-page.js');
const { brandPage } = require('../../lib/brand-page.js');
const { buildWith, miniData } = require('../../lib/build.js');
const { googleAuth, claimsOf, CLOUD } = require('../../lib/google-auth.js');
const { STILL_CHARGED, noticeSentence } = require('../../lib/still-charged.js');
const { THEMES_DIR } = require('../../lib/web-target.js');

const PAGE_LIB = path.join(__dirname, '..', '..', 'lib', 'page');

const CONFIG = {
  ...PAGE_CONFIG, environment: 'production', brand: { id: 'brand', url: 'https://brand.test' }, cloud: CLOUD, payment: paymentConfig(),
};

const wait = { timeout: SPAWN_TIMEOUT };

// The two rules of the site's stylesheet this section hides by
const STYLE = '<style>.d-none { display: none !important; } .collapse:not(.show) { display: none; }</style>';

const DELETE = 'DELETE /omega/user';
const KEEP = 'DELETE /omega/user/deletion';

// The person's record while the account waits, and while a plan holds the deletion
const waits = (held = null) => ({ deletion: { asked: { timestamp: '2026-01-05T12:00:00.000Z', timestampUNIX: 1767614400 }, held } });
const PLAN_RUNS = 'Your plan Premium is still being charged. Cancel it on your billing page, then your account can be deleted. If it is not there, contact us.';

const LAW = 'This can take up to the longest time the law allows';
const DATA_REQUEST = 'A data request that was still open is cancelled. You can ask for a new one once you keep your account.';

/** Press the way to the form while the section shows one, as a person who wants to delete does. Runs in the page. */
const goesOn = async () => {
  const $way = document.querySelector('[data-bs-target="#delete-form-accordion"]');
  const $fold = document.getElementById('delete-form-accordion');
  if (!$way.checkVisibility() || $fold.classList.contains('show')) return;

  const opened = new Promise((resolve) => { $fold.addEventListener('shown.bs.collapse', resolve, { once: true }); });
  $way.click();
  await opened;
};

/** Which of the three is on screen: the plan that has to be cancelled, the account that waits, the form. Runs in the page. */
const shows = () => ({
  charged: document.getElementById('delete-plan-notice')?.checkVisibility() ?? false,
  waits: document.getElementById('deletion-notice')?.checkVisibility() ?? false,
  form: document.getElementById('delete-account-form').checkVisibility(),
});

/** The words of the notice as they are read. */
const noticeOf = async (call) => (await call(() => document.getElementById('deletion-notice').innerText)).replace(/\s+/g, ' ');

/**
 * The delete section of a signed-in person's page, started.
 * @param {object} options
 * @param {object} [options.account] - Their record, over a settled one
 * @param {Object<string, object|Function>} [options.routes] - The backend's answers
 * @param {boolean} [options.hasNotice] - Whether the notice stands over the section, as on omega's page. A brand's own page may lack it
 * @returns {Promise<object>} What `brandPage` answers, `asked`, each question the page has put so far, answered "DELETE",
 *   `change(record)`, by which the page hears of a new record, `ask()`, the form filled in and sent by keyboard, `keep()`,
 *   the button that takes it back, `messages()`, each notification on screen, and `until()` below
 */
async function deletePage({ account = {}, routes = {}, hasNotice = true } = {}) {
  const opened = await brandPage({
    url: `${ACCOUNT_URL}#delete`,
    // Within an element of the page: an alert right below the body is a notification
    html: `${STYLE}<main>${hasNotice ? await deletionNotice() : ''}${await accountSection('delete')}</main>`,
    modules: {
      theme: path.join(THEMES_DIR, 'bootstrap', '_theme.js'),
      section: sectionModule('delete'),
      visit: path.join(PAGE_LIB, 'auth.js'),
    },
    routes: { ...googleAuth(), 'https://ui-avatars.com/api/': { body: '' }, ...routes },
  });
  const { call, page } = opened;
  const asked = [];

  page.on('dialog', (dialog) => {
    asked.push(dialog.message());

    return dialog.accept('DELETE');
  });
  await call(async ({ omega, section, visit }, config, stored) => {
    await visit.boot(config, { account: stored });
    await section.init();
    omega.auth.listen(({ user }, last) => { section.loadData(user, last); });
  }, CONFIG, account);

  const press = async (form) => {
    await page.waitForSelector(`${form}[data-form-state="ready"]`, wait);
    await page.focus(`${form} button`);
    await page.keyboard.press('Enter');
  };

  return {
    ...opened,
    asked,
    change: (record) => call(({ visit }, stored) => visit.change(stored), record),
    async ask() {
      await call(goesOn);
      await call(() => {
        document.querySelectorAll('#delete-account-form input[type="checkbox"]:not(:checked)').forEach(($box) => $box.click());
      });
      await press('#delete-account-form');
    },
    keep: () => press('#keep-account-form'),
    /** Wait until the page shows these, the fold of the form opened where there is a way to it. */
    until: (t, expected) => t.waitFor(async () => {
      await call(goesOn);
      assert.deepStrictEqual(await call(shows), { charged: false, waits: false, form: false, ...expected });
    }, wait),
    messages: () => call(({ visit }) => visit.notifications().map(({ message }) => message)),
  };
}

describe('account-delete', () => {
  test('the notice says the very sentence /agree says to a person whose plan is charged', () => {
    assert.strictEqual(noticeSentence(), STILL_CHARGED);
  });

  test('a person whose plan is charged reads what to do first, with the way to the billing section, and has the form once the plan is cancelled', async (t) => {
    const { call, change, until } = await deletePage({ account: paidAccount(), hasNotice: false });

    await until(t, { charged: true });
    const { words, hasWay } = await call(() => ({
      words: document.getElementById('delete-plan-notice').innerText,
      hasWay: document.querySelector('#delete-plan-notice a[href="#billing"]')?.checkVisibility() ?? false,
    }));
    assert.ok(words.includes(STILL_CHARGED), words);
    assert.strictEqual(hasWay, true);

    // Cancelled with a month of it left: no charge will come
    await change(paidAccount({ cancellation: { pending: true, date: { timestampUNIX: MONTH_FROM_NOW } } }));

    await until(t, { form: true });
  });

  // The backend writes the record before it answers, and the page can hear of either first
  for (const [when, answer] of [
    ['before the answer', async (change, record) => { await change(record); }],
    ['after the answer', async (change, record) => { setImmediate(() => { change(record).catch(() => {}); }); }],
  ]) {
    test(`a person who asks for the deletion stays signed in and on the page, with the focus on the notice, where the record says ${when} that the account waits. The question named the wait and the data request, and no number`, async (t) => {
      const { call, page, requests, asked, change, ask, until, messages } = await deletePage({
        routes: { [DELETE]: async () => { await answer(change, waits()); return { json: { success: true, waiting: true } }; } },
      });

      await ask();

      await t.waitFor(async () => assert.ok((await messages()).some((message) => message.includes('Your account waits to be deleted.')), JSON.stringify(await messages())), wait);
      await t.waitFor(async () => assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'deletion-notice-title'), wait);
      await until(t, { waits: true });
      assert.deepStrictEqual(
        await call(({ omega, visit }) => ({ who: omega.auth.user.uid, signOuts: visit.watched.signOuts.length, sentTo: visit.watched.sentTo })),
        { who: 'u1', signOuts: 0, sentTo: [] },
      );
      assert.strictEqual(requests(DELETE).length, 1);
      assert.strictEqual(asked.length, 1);
      for (const words of [LAW, 'until it is done you can keep your account', 'A data request that is still open is cancelled now', 'Type "DELETE" to confirm:']) {
        assert.ok(asked[0].includes(words), `"${words}": ${asked[0]}`);
      }
      assert.doesNotMatch(asked[0], /\d/);
    });
  }

  test('a person whose account is gone with the answer is signed out and led home', async (t) => {
    const { call, ask } = await deletePage({ hasNotice: false, routes: { [DELETE]: { json: { success: true } }, 'GET /': { abort: true } } });

    await ask();

    await t.waitFor(async () => assert.deepStrictEqual(
      await call(({ omega, visit }) => ({ isSignedIn: omega.auth.user.authenticated, sentTo: visit.watched.sentTo })),
      { isSignedIn: false, sentTo: ['https://brand.test/'] },
    ), wait);
  });

  test('a deletion that gets no answer is asked for once where the account waits then, since a second time could undo "Keep my account". Where the account goes at once it is asked for twice', async (t) => {
    const seen = [];

    for (const signupProcessed of [true, false]) {
      const { requests, ask, messages } = await deletePage({
        account: { flags: { signupProcessed } }, hasNotice: false, routes: { [DELETE]: { abort: true }, 'POST /omega/user/activity': { json: { agreed: true } } },
      });

      await ask();
      await t.waitFor(async () => assert.ok((await messages()).some((message) => message.includes('We could not reach the server.')), JSON.stringify(await messages())), wait);
      seen.push(requests(DELETE).length);
    }

    assert.deepStrictEqual(seen, [1, 2]);
  });

  test('"Keep my account" sends one request as its person and says to ask again for a copy of the data. The notice goes, and the form takes a press again with no reload', async (t) => {
    const { requests, change, ask, keep, until, messages } = await deletePage({
      routes: {
        [DELETE]: async () => { await change(waits()); return { json: { success: true, waiting: true } }; },
        [KEEP]: async () => { await change({}); return { json: { success: true } }; },
      },
    });
    await ask();
    await until(t, { waits: true });

    await keep();

    await t.waitFor(async () => assert.ok((await messages()).some((message) => message.includes('Your account stays. If you still want a copy of your data, ask for it again.')), JSON.stringify(await messages())), wait);
    await until(t, { form: true });
    assert.deepStrictEqual(requests(KEEP).map(({ headers }) => claimsOf(headers.authorization).sub), ['u1']);

    await ask();
    await t.waitFor(() => assert.strictEqual(requests(DELETE).length, 2), wait);
    await until(t, { waits: true });
  });

  test('"Keep my account" that comes too late says the backend\'s words, and the notice stays', async (t) => {
    const words = 'Your account is being deleted now. This cannot be taken back.';
    const { requests, keep, until, messages } = await deletePage({ account: waits(), routes: { [KEEP]: { status: 409, body: words } } });

    await keep();

    await t.waitFor(async () => assert.ok((await messages()).some((message) => message.includes(words)), JSON.stringify(await messages())), wait);
    await until(t, { waits: true });
    assert.strictEqual(requests(KEEP).length, 1);
  });

  test('a deletion that is held says why, and what comes once nothing holds it', async (t) => {
    const { call, until } = await deletePage({ account: waits(PLAN_RUNS) });

    await until(t, { waits: true });

    const words = await noticeOf(call);
    for (const part of ['Your account has not been deleted yet.', PLAN_RUNS, 'Once that is over, the wait begins anew, and we mail you.', DATA_REQUEST]) {
      assert.ok(words.includes(part), `"${part}": ${words}`);
    }
    assert.strictEqual(words.includes(LAW), false, 'nothing runs while it is held');
  });
});

describe('account-delete-notice', () => {
  /** The body of the page as a build renders it, with no file left that it would load. */
  async function wholePage() {
    const $ = cheerio.load((await buildWith(miniData, {}, 'account-delete')).get('/dashboard/account'));
    $('script, link, iframe, video, source').remove();
    $('img').removeAttr('src').removeAttr('srcset');

    return $('body').html();
  }

  /** The whole account page of a signed-in person, started. `routes` are the backend's answers beside the usual ones. */
  async function accountPage(account, routes = {}) {
    const opened = await brandPage({
      url: ACCOUNT_URL,
      html: `${STYLE}${await wholePage()}`,
      modules: {
        theme: path.join(THEMES_DIR, 'bootstrap', '_theme.js'),
        accountPage: path.join(PAGE_LIB, 'live-account.js'),
        visit: path.join(PAGE_LIB, 'auth.js'),
      },
      routes: {
        ...googleAuth(),
        'GET /omega/health': { json: {} },
        'GET /omega/user/sessions': { json: {} },
        'GET /omega/user/orders': { json: { orders: [] } },
        'GET /omega/user/data-request': { json: { request: null } },
        'https://ui-avatars.com/api/': { body: '' },
        // The mark of a way to sign in, drawn by the security section
        '/assets/general/images/brands/color/google.svg': { abort: true },
        ...routes,
      },
    });
    await opened.call(async ({ visit, accountPage: page }, config, record) => {
      await visit.boot(config, { account: record });
      await page.start();
    }, CONFIG, account);

    return {
      ...opened,
      async open(section) {
        await opened.page.evaluate((id) => { window.location.hash = `#${id}`; }, section);
        await opened.page.waitForSelector(`#${section}-section:not(.d-none)`, wait);
      },
    };
  }

  test('an account that waits says so over the page, whichever section is open, with the button that keeps it and no day. "Delete account" has no form then, and the copy of the data cannot be asked for. Any other account has neither notice nor button, and both forms', async (t) => {
    const { call, open } = await accountPage(waits());
    const onScreen = () => call(() => ['deletion-notice', 'keep-account-form'].map((id) => document.getElementById(id)?.checkVisibility() ?? false));
    const canAskForCopy = () => call(() => document.getElementById('data-request-form-trigger').checkVisibility());

    for (const section of ['profile', 'billing', 'data-request', 'delete']) {
      await open(section);
      await t.waitFor(async () => assert.deepStrictEqual(await onScreen(), [true, true], section), wait);
    }

    const words = await noticeOf(call);
    for (const part of ['Your account waits to be deleted', LAW, 'Until it is done, your account works as before and you can keep it.', DATA_REQUEST, 'Keep my account']) {
      assert.ok(words.includes(part), `"${part}": ${words}`);
    }
    assert.doesNotMatch(words, /\d/);
    await call(goesOn);
    assert.strictEqual((await call(shows)).form, false);
    await open('data-request');
    await call(goesOn);
    assert.strictEqual(await canAskForCopy(), false);
    await open('delete');

    await call(({ visit }) => visit.change({}));
    await t.waitFor(async () => {
      await call(goesOn);
      assert.deepStrictEqual([await onScreen(), (await call(shows)).form], [[false, false], true]);
    }, wait);
    await open('data-request');
    await t.waitFor(async () => assert.strictEqual(await canAskForCopy(), true), wait);
  });

  test('a data request on an open page goes from it as the deletion is asked for in another tab, with the button that withdraws it', async (t) => {
    let request = { id: 'r1', status: 'pending', metadata: { created: { timestamp: '2026-01-02T12:00:00.000Z' } } };
    const { call, open } = await accountPage({}, { 'GET /omega/user/data-request': () => ({ json: { request } }) });
    const onScreen = () => call(() => ['data-request-status', 'data-request-cancel', 'data-request-form-trigger']
      .map((id) => document.getElementById(id).checkVisibility()));

    await open('data-request');
    await t.waitFor(async () => assert.deepStrictEqual(await onScreen(), [true, true, false]), wait);

    // The backend cancels the request in the same write that says the account waits
    request = null;
    await call(({ visit }, record) => visit.change(record), waits());

    await t.waitFor(async () => assert.deepStrictEqual(await onScreen(), [false, false, false]), wait);
  });
});
