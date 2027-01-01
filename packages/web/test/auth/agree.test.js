/**
 * The one rule about the terms: a signed-in person who has not agreed is sent to `/agree`,
 * whatever page they are on, and comes back to it after (docs/web/libs.md, the auth cluster).
 *
 * A case walks the built pages as a person does, over the real client and the real Firebase
 * SDK. The page acts on the backend's answer alone, so a case is mostly about what that is.
 */
const assert = require('node:assert/strict');
const { describe, test, happensWithin, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { settledDoc } = require('../../dist/vendor/devkit/test/settled-doc.js');
const { authSite, signinWith, tokenFor, ACTIVITY, ACCOUNT } = require('../lib/auth-site.js');
const { paidAccount, refusal } = require('../lib/billing-page.js');
const { STILL_CHARGED } = require('../lib/still-charged.js');
const { notAgreed, askedToAgree, agree, NOT_AGREED, BUTTON } = require('../lib/terms.js');

const wait = { timeout: SPAWN_TIMEOUT };
// A short look for a page that must not change
const briefly = { timeout: 750, interval: 1 };

const PERSON = 'p@brand.test';
const DELETE = '#agree-delete-form button';
const CONTACT = 'a[href*="/contact"]';

// The backend's no to a deletion, whose code says which one it is
const PLAN_RUNS = 'Your plan Premium is still being charged. Cancel it on your billing page, then your account can be deleted. If it is not there, contact us.';
const CHECKOUT_OPEN = 'A checkout you opened can still be paid until Thu, 31 Dec 2026 12:00:00 GMT. Your account can be deleted after that.';

// The pages a person may read before they have agreed.
const OPEN = ['/terms', '/privacy', '/cookies', '/contact', '/portal/email-preferences'];

const PAGES = {
  '/dashboard': { body: '', policy: 'authenticated' },
  ...Object.fromEntries(OPEN.map((address) => [address, ''])),
};

/** Sign the person in, to land on this address. */
async function signInTo(tab, address) {
  await tab.open(signinWith({ returnUrl: address }));
  await tab.signIn(PERSON);
}

/** Whether the tab is sent to `/agree` in a short while, once the backend was asked `count` times. */
async function sentAway(t, { tab, requests }, count = 1) {
  await t.waitFor(() => assert.ok(requests(ACTIVITY).length >= count), wait);

  return happensWithin(t, () => assert.strictEqual(new URL(tab.page.url()).pathname, '/agree'), briefly);
}

describe('auth-agree', () => {
  for (const [named, address] of [
    ['a page for signed-in people', '/dashboard'],
    ['a page anyone may read, its query and the address it names itself kept', '/blog?tag=news&returnUrl=%2Fpricing'],
  ]) {
    test(`agree: a person who has not agreed is sent there from ${named}, and back`, async (t) => {
      const { tab, requests } = await authSite(t, { pages: PAGES, ...notAgreed() });

      await signInTo(tab, address);
      await askedToAgree(t, tab, address);
      await agree(tab);
      await tab.lands(address);

      const { consent } = requests(ACTIVITY).map(({ body }) => body).find((body) => body.consent);
      assert.strictEqual(consent.source, 'agree');
      assert.strictEqual(consent.legal.granted, true);
      assert.ok(consent.legal.text, 'the words the person agreed to');
      assert.strictEqual(consent.marketing.granted, false, 'a box nobody ticked');
      assert.strictEqual(await sentAway(t, { tab, requests }), false, 'and is left alone from there');
    });
  }

  test('agree: with the first box not ticked an error shows, and nothing is sent', async (t) => {
    const { tab, requests } = await authSite(t, notAgreed());
    await signInTo(tab, '/blog');
    await askedToAgree(t, tab, '/blog');
    const before = requests(ACTIVITY).length;

    await tab.press(BUTTON);

    await t.waitFor(async () => assert.ok(await tab.page.evaluate(() => (
      [...document.querySelectorAll('.is-invalid, .invalid-feedback, .alert')].some(($mark) => $mark.checkVisibility())
    )), 'the person sees what is missing'), wait);
    assert.strictEqual(await happensWithin(t, () => assert.ok(requests(ACTIVITY).length > before), briefly), false);

    const spoken = () => tab.page.$eval('#consent-legal', ($box) => ({
      invalid: $box.ariaInvalid, why: document.getElementById($box.getAttribute('aria-describedby'))?.textContent ?? null,
    }));
    const { invalid, why } = await spoken();
    assert.strictEqual(invalid, 'true');
    assert.match(why, /Terms of Service/);
    await tab.press('#consent-legal');
    assert.deepStrictEqual(await spoken(), { invalid: null, why: null });
  });

  const signOut = (tab) => tab.press('.omega-signout');
  const deleteAccount = (tab) => tab.press(DELETE);
  // As the client does once Firebase says that the session is over
  const endsElsewhere = (tab) => tab.page.evaluate(() => { window.__omega.auth.signOut(); });

  // `answers` are the ones to the confirm and the prompt that ask once more, in order, null for a cancel
  for (const [named, { presses, answers = [], lands, counted }] of Object.entries({
    'who agrees is counted as that': { presses: [agree], lands: '/dashboard', counted: ['agree'] },
    'who signs out is counted as that': { presses: [signOut], answers: [''], lands: '/signup', counted: ['sign_out'] },
    'who deletes the account is counted as that alone': { presses: [deleteAccount], answers: ['DELETE'], lands: '/signup', counted: ['delete'] },
    'who takes the sign-out back is not counted': { presses: [signOut], answers: [null], lands: '/agree', counted: [] },
    'who takes the sign-out back and deletes the account is counted as the last alone': { presses: [signOut, deleteAccount], answers: [null, 'DELETE'], lands: '/signup', counted: ['delete'] },
    'who takes the sign-out back and whose session then ends elsewhere is counted as signed out, once': { presses: [signOut, endsElsewhere], answers: [null], lands: '/signup', counted: ['sign_out'] },
  })) {
    test(`agree: a person ${named}`, async (t) => {
      const { account, routes } = notAgreed();
      const { tab } = await authSite(t, { pages: PAGES, account, routes: { ...routes, 'DELETE /omega/user': { json: { success: true } } } });
      let asked = 0;
      tab.page.on('dialog', (dialog) => {
        const said = answers[asked];
        asked += 1;
        return said === null ? dialog.dismiss() : dialog.accept(said);
      });
      await signInTo(tab, '/dashboard');
      await askedToAgree(t, tab, '/dashboard');

      for (const press of presses) await press(tab);

      await t.waitFor(() => assert.strictEqual(asked, answers.length), wait);
      await t.waitFor(() => assert.strictEqual(new URL(tab.page.url()).pathname, lands), wait);
      await t.waitFor(async () => assert.deepStrictEqual(await tab.counted('user_terms_action'), counted.map((action) => ({ action }))), wait);
    });
  }

  // ---- An account that waits to be deleted -------------------------------------

  // Somebody whose sign-up is finished and who is asked for the terms all the same, and that person once they asked for the deletion
  const FINISHED = { ...NOT_AGREED, flags: { signupProcessed: true } };
  const WAITS = { ...FINISHED, deletion: { asked: { timestamp: '2026-01-05T12:00:00.000Z', timestampUNIX: 1767614400 }, held: null } };

  // What stands on the page, by its parts
  const PARTS = { notice: '#deletion-notice', keeps: '#keep-account-form button', terms: '#auth-form', deletes: '#agree-delete-form', signsOut: '.omega-signout' };
  const onScreen = async (tab) => Object.fromEntries(await Promise.all(Object.entries(PARTS).map(async ([part, selector]) => [part, await tab.shows(selector)])));
  const THE_NOTICE = { notice: true, keeps: true, terms: false, deletes: false, signsOut: true };
  const THE_TERMS = { notice: false, keeps: false, terms: true, deletes: true, signsOut: true };
  const until = (t, tab, expected) => t.waitFor(async () => assert.deepStrictEqual(await onScreen(tab), expected), wait);

  test('agree: a person whose account waits to be deleted reads that in the place of the terms and of "Delete my account", and has both back once they keep it', async (t) => {
    let record = WAITS;
    const { tab, requests } = await authSite(t, {
      pages: PAGES,
      account: () => record,
      // The backend writes the record before it answers
      routes: { 'DELETE /omega/user/deletion': async () => { record = FINISHED; await tab.accountChanged(); return { json: { success: true } }; } },
    });
    await signInTo(tab, '/dashboard');
    await askedToAgree(t, tab, '/dashboard');
    await until(t, tab, THE_NOTICE);

    await tab.page.waitForSelector('#keep-account-form[data-form-state="ready"]', wait);
    await tab.press(PARTS.keeps);

    await until(t, tab, THE_TERMS);
    assert.strictEqual(requests('DELETE /omega/user/deletion').length, 1);
    assert.strictEqual(await tab.who(), PERSON);
  });

  test('agree: a person with a finished sign-up is asked about the wait and their data request, and is still there and signed in once they asked for the deletion, counted as that once', async (t) => {
    let record = FINISHED;
    const { tab } = await authSite(t, {
      pages: PAGES,
      account: () => record,
      routes: { 'DELETE /omega/user': async () => { record = WAITS; await tab.accountChanged(); return { json: { success: true, waiting: true } }; } },
    });
    const asked = [];
    tab.page.on('dialog', (dialog) => {
      asked.push(dialog.message());

      return dialog.accept('DELETE');
    });
    await signInTo(tab, '/dashboard');
    await askedToAgree(t, tab, '/dashboard');

    await deleteAccount(tab);

    await until(t, tab, THE_NOTICE);
    await t.waitFor(async () => assert.deepStrictEqual(await tab.counted('user_terms_action'), [{ action: 'delete' }]), wait);
    assert.strictEqual(asked.length, 1);
    for (const words of ['This can take up to the longest time the law allows', 'A data request that is still open is cancelled now']) {
      assert.ok(asked[0].includes(words), `"${words}": ${asked[0]}`);
    }
    const goes = async () => assert.notDeepStrictEqual([await tab.who(), new URL(tab.page.url()).pathname], [PERSON, '/agree']);
    assert.strictEqual(await happensWithin(t, goes, { timeout: 750, interval: 50 }), false);
    assert.deepStrictEqual(await tab.counted('user_terms_action'), [{ action: 'delete' }]);
  });

  test('agree: a person who never finished the sign-up is told before the deletion that it runs at once', async (t) => {
    const { tab, requests } = await authSite(t, { pages: PAGES, ...notAgreed() });
    const asked = [];
    tab.page.on('dialog', (dialog) => {
      asked.push(dialog.message());

      return dialog.dismiss();
    });
    await signInTo(tab, '/dashboard');
    await askedToAgree(t, tab, '/dashboard');

    await deleteAccount(tab);

    await t.waitFor(() => assert.strictEqual(asked.length, 1), wait);
    assert.ok(asked[0].includes('Your account will be deleted at once. This cannot be undone.'), asked[0]);
    assert.deepStrictEqual(requests('DELETE /omega/user'), []);
  });

  // ---- Another person on the open page ----------------------------------------

  const NEXT = 'next@brand.test';

  // The boxes that are ticked, and what the page says is wrong.
  const left = (tab) => tab.page.evaluate(() => ({
    ticked: [...document.querySelectorAll('#auth-form input[type="checkbox"]')].filter(({ checked }) => checked).map(({ id }) => id),
    wrong: [...document.querySelectorAll('#agree-error, #consent-error, #consent-group.is-invalid')].filter(($one) => $one.checkVisibility()).length,
  }));

  // The line that stays on the page, empty while it is not shown.
  const reasonOf = (tab) => tab.page.$eval('#agree-error', ($error) => ($error.checkVisibility() ? $error.textContent : ''));

  for (const [named, ticks] of [
    ['a first box that was not ticked', ['#consent-marketing']],
    ['an answer that was not saved', ['#consent-marketing', '#consent-legal']],
  ]) {
    test(`agree: the ticks of a person, and the error over ${named}, are gone for the next one who has not agreed, and nothing is counted`, async (t) => {
      const { tab } = await authSite(t, { pages: PAGES, account: () => NOT_AGREED });
      await signInTo(tab, '/dashboard');
      await askedToAgree(t, tab, '/dashboard');
      for (const box of ticks) await tab.press(box);
      await tab.press(BUTTON);
      await t.waitFor(async () => assert.notStrictEqual((await left(tab)).wrong, 0, 'the premise: an error stands'), wait);
      assert.strictEqual((await left(tab)).ticked.length, ticks.length);

      await tab.signInOver(NEXT);

      assert.deepStrictEqual(await left(tab), { ticked: [], wrong: 0 });
      assert.deepStrictEqual(await tab.counted('user_terms_action'), []);
    });
  }

  test('agree: a person who has agreed already and signs in over one who has not is sent on, and nothing is counted', async (t) => {
    const { tab } = await authSite(t, { pages: PAGES, account: (email) => (email === NEXT ? {} : NOT_AGREED) });
    await signInTo(tab, '/dashboard');
    await askedToAgree(t, tab, '/dashboard');

    await tab.signInOver(NEXT);

    await tab.lands('/dashboard');
    assert.deepStrictEqual(await tab.counted('user_terms_action'), []);
  });

  for (const [how, answer] of [
    ['deleted', { json: { success: true } }],
    ['kept', refusal('plan-running', PLAN_RUNS)],
  ]) {
    test(`agree: the account of a person is ${how} once somebody else has signed in: the next one stays signed in, and sees no line of it`, async (t) => {
      const { promise: arrived, resolve: arrive } = Promise.withResolvers();
      t.after(arrive);
      const { tab, requests } = await authSite(t, {
        pages: PAGES, account: () => NOT_AGREED, routes: { 'DELETE /omega/user': async () => { await arrived; return answer; } },
      });
      tab.page.on('dialog', (dialog) => dialog.accept('DELETE'));
      await signInTo(tab, '/dashboard');
      await askedToAgree(t, tab, '/dashboard');
      await tab.press(DELETE);
      await t.waitFor(() => assert.strictEqual(requests('DELETE /omega/user').length, 1), wait);
      await tab.signInOver(NEXT);

      arrive();

      const isTouched = async () => assert.notDeepStrictEqual([await tab.who(), await left(tab)], [NEXT, { ticked: [], wrong: 0 }]);
      assert.strictEqual(await happensWithin(t, isTouched, { timeout: 750, interval: 50 }), false);
      if (how === 'deleted') assert.deepStrictEqual(await tab.messages(), []);
      await askedToAgree(t, tab, '/dashboard');
    });
  }

  // Between the sign-in of the next person and the arrival of their record both forms still stand for the last one.
  for (const [named, { press, sent }] of Object.entries({
    'an answer to the terms that is sent': { press: agree, sent: (requests) => requests(ACTIVITY).filter(({ body }) => body.consent) },
    'a deletion that is confirmed': { press: deleteAccount, sent: (requests) => requests('DELETE /omega/user') },
  })) {
    test(`agree: ${named} once somebody else has signed in over the person never reaches the backend, the page says why at once and until the next one is there, and they stay signed in`, async (t) => {
      const { tab, requests } = await authSite(t, { pages: PAGES, account: () => NOT_AGREED, routes: { 'DELETE /omega/user': { json: { success: true } } } });
      tab.page.on('dialog', (dialog) => dialog.accept('DELETE'));
      await signInTo(tab, '/dashboard');
      await askedToAgree(t, tab, '/dashboard');
      const arrive = await tab.signInOver(NEXT, { isHeld: true });

      await press(tab);

      await t.waitFor(async () => {
        assert.deepStrictEqual(sent(requests), []);
        assert.match(await reasonOf(tab), /nothing was sent/);
      }, wait);
      arrive();
      await t.waitFor(async () => assert.deepStrictEqual(await left(tab), { ticked: [], wrong: 0 }), wait);
      assert.strictEqual(await tab.who(), NEXT);
      assert.deepStrictEqual(sent(requests), []);
    });
  }

  // The form waits a moment before it asks once more, and the next person can be there by then
  test('agree: a deletion pressed by one person and confirmed once the next one is there never reaches the backend, and leaves them no line of it', async (t) => {
    const { tab, requests } = await authSite(t, { pages: PAGES, account: () => NOT_AGREED, routes: { 'DELETE /omega/user': { json: { success: true } } } });
    tab.page.on('dialog', (dialog) => dialog.accept('DELETE'));
    await signInTo(tab, '/dashboard');
    await askedToAgree(t, tab, '/dashboard');

    // No timer runs between two steps of the press, so their record lands before the form's own wait is over
    const premise = await tab.page.evaluate(async (email, record, button) => {
      const { auth } = window.__omega;
      const { promise: following, resolve } = Promise.withResolvers();
      auth._followAccount = (uid, land) => {
        resolve(() => land({ document: record }));
        return () => {};
      };
      await auth.signInWithEmailAndPassword(email, 'a-password');
      const arrive = await following;
      const { form } = document.querySelector(button);
      form.requestSubmit();
      for (let step = 0; step < 100 && form.dataset.formState !== 'submitting'; step += 1) await null;
      arrive();
      return { form: form.dataset.formState, page: auth.user.email };
    }, NEXT, settledDoc(NOT_AGREED), DELETE);
    assert.deepStrictEqual(premise, { form: 'submitting', page: NEXT });

    await t.waitFor(async () => {
      assert.deepStrictEqual(requests('DELETE /omega/user'), []);
      assert.ok((await tab.messages()).some((message) => message.includes('nothing was sent')), 'the notice says why');
    }, wait);
    assert.deepStrictEqual(await left(tab), { ticked: [], wrong: 0 });
    assert.strictEqual(await tab.who(), NEXT);
  });

  // ---- Who is led where -------------------------------------------------------

  test('agree: a person who has agreed already is sent on', async (t) => {
    const { tab } = await authSite(t);
    await signInTo(tab, '/blog');
    await tab.lands('/blog');

    await tab.open('/agree?returnUrl=/pricing');

    await tab.lands('/pricing');
  });

  test('agree: nobody is led on by the account the browser saved, one that has agreed too, until the record has been read', async (t) => {
    let answer = Promise.resolve();
    const { tab } = await authSite(t, { routes: { [ACCOUNT]: async () => { await answer; return { json: {} }; } } });
    await signInTo(tab, '/blog');
    await tab.lands('/blog');
    assert.strictEqual(await tab.who(), PERSON);
    const { promise, resolve: arrive } = Promise.withResolvers();
    t.after(arrive);
    answer = promise;

    await tab.open('/agree?returnUrl=/pricing');
    // The premise: whoever draws has the saved account
    await tab.page.waitForFunction(() => window.__omega?.bindings.getContext().auth?.saved === true, wait);
    assert.strictEqual(await happensWithin(t, () => assert.notStrictEqual(new URL(tab.page.url()).pathname, '/agree'), briefly), false);

    arrive();
    await tab.lands('/pricing');
  });

  // The page's record can be behind: the backend alone asks the payment service
  test('agree: a person the backend keeps for a plan that still runs is led to /contact, and one whose backend broke is not', async (t) => {
    const { account, routes } = notAgreed();
    let answer = null;
    const { tab } = await authSite(t, { pages: PAGES, account, routes: { ...routes, 'DELETE /omega/user': () => answer } });
    // Nobody sits at the prompt that asks once more
    tab.page.on('dialog', (dialog) => dialog.accept('DELETE'));
    await signInTo(tab, '/dashboard');
    await askedToAgree(t, tab, '/dashboard');
    const refusedWith = async (refused, words) => {
      answer = refused;
      // The form takes a press again only once it is through with the last one
      await t.waitFor(async () => assert.strictEqual(await tab.page.$eval(DELETE, ($button) => $button.disabled), false), wait);
      await tab.press(DELETE);
      await t.waitFor(async () => assert.ok((await tab.messages()).some((message) => message.includes(words))), wait);
    };

    await refusedWith({ status: 500, body: 'Failed to delete user' }, 'Failed to delete user');
    assert.strictEqual(await tab.shows(CONTACT), false);

    await refusedWith(refusal('plan-running', PLAN_RUNS), PLAN_RUNS);
    assert.strictEqual(await tab.shows(CONTACT), true);
    await tab.press(CONTACT);
    await tab.lands('/contact');
  });

  test('agree: a person with a checkout that can still be paid reads the backend\'s words, with no way to /contact', async (t) => {
    const { account, routes } = notAgreed();
    const { tab } = await authSite(t, { pages: PAGES, account, routes: { ...routes, 'DELETE /omega/user': refusal('checkout-open', CHECKOUT_OPEN) } });
    tab.page.on('dialog', (dialog) => dialog.accept('DELETE'));
    await signInTo(tab, '/dashboard');
    await askedToAgree(t, tab, '/dashboard');

    await tab.press(DELETE);

    await t.waitFor(async () => assert.ok((await reasonOf(tab)).includes(CHECKOUT_OPEN)), wait);
    assert.strictEqual(await tab.shows(CONTACT), false);
  });

  test('agree: a person whose plan is still charged is told to cancel it first, with the way to /contact, before anything is asked or sent', async (t) => {
    const { tab, requests } = await authSite(t, {
      pages: PAGES, account: () => ({ ...NOT_AGREED, ...paidAccount() }), routes: { 'DELETE /omega/user': { json: { success: true } } },
    });
    const asked = [];
    tab.page.on('dialog', (dialog) => {
      asked.push(dialog.message());
      return dialog.accept('DELETE');
    });
    await signInTo(tab, '/dashboard');
    await askedToAgree(t, tab, '/dashboard');

    await tab.press(DELETE);

    await t.waitFor(async () => assert.ok((await reasonOf(tab)).includes(STILL_CHARGED)), wait);
    assert.strictEqual(await tab.shows(CONTACT), true);
    const goesOn = () => assert.notDeepStrictEqual([asked, requests('DELETE /omega/user')], [[], []]);
    assert.strictEqual(await happensWithin(t, goesOn, briefly), false);
  });

  test('agree: the terms can be read, and a mail preference changed, without agreeing', async (t) => {
    const site = await authSite(t, { pages: PAGES, ...notAgreed() });
    await signInTo(site.tab, OPEN[0]);

    for (const [index, address] of OPEN.entries()) {
      if (index > 0) await site.tab.open(address);
      assert.strictEqual(await sentAway(t, site, index + 1), false, address);
      await site.tab.lands(address);
    }
  });

  for (const [named, options] of [
    ['a missing record, or a read that failed, while the backend has not answered', { account: () => null, routes: { [ACTIVITY]: () => new Promise(() => {}) } }],
    ['a request that failed', { account: notAgreed().account, routes: { [ACTIVITY]: { status: 500, body: 'Internal error' } } }],
  ]) {
    test(`agree: nobody is sent there for ${named}`, async (t) => {
      const site = await authSite(t, options);
      await signInTo(site.tab, '/blog');

      assert.strictEqual(await sentAway(t, site), false);
      assert.strictEqual(await site.tab.who(), PERSON, 'nor signed out');
    });
  }

  test('agree: an admin who signs in as a person who has not agreed meets it as that person would', async (t) => {
    const { tab } = await authSite(t, notAgreed());

    await tab.open(signinWith({ authCustomToken: tokenFor(PERSON), returnUrl: '/blog' }));

    await askedToAgree(t, tab, '/blog');
    assert.strictEqual(await tab.who(), PERSON);
  });
});
