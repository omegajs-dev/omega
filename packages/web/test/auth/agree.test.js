/**
 * The one rule about the terms: a signed-in person who has not agreed is sent to `/agree`,
 * whatever page they are on, and comes back to it after (docs/web/libs.md, the auth cluster).
 *
 * A case walks the built pages as a person does, over the real client and the real Firebase
 * SDK. The page acts on the backend's answer alone, so a case is mostly about what that is.
 */
const assert = require('node:assert/strict');
const { describe, test, happensWithin, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { authSite, signinWith, tokenFor, ACTIVITY } = require('../lib/auth-site.js');
const { notAgreed, askedToAgree, agree, NOT_AGREED, BUTTON } = require('../lib/terms.js');

const wait = { timeout: SPAWN_TIMEOUT };
// A short look for a page that must not change
const briefly = { timeout: 750, interval: 1 };

const PERSON = 'p@brand.test';
// Where a page of the site reads the record of whoever is signed in (lib/auth-site.js).
const RECORD = 'GET /case/account';
const DELETE = '#agree-delete-form button';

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

  // ---- Another person on the open page ----------------------------------------

  const NEXT = 'next@brand.test';

  /** Somebody else signs in over the person on the page, as a sign-in in another tab does. */
  async function signsInOver(t, tab) {
    await tab.page.evaluate((email) => { window.__omega.auth.signInWithEmailAndPassword(email, 'a-password'); }, NEXT);
    await t.waitFor(async () => assert.strictEqual(await tab.page.evaluate(() => window.__omega.auth.user.email), NEXT), wait);
  }

  // The boxes that are ticked, and what the page says is wrong.
  const left = (tab) => tab.page.evaluate(() => ({
    ticked: [...document.querySelectorAll('#auth-form input[type="checkbox"]')].filter(({ checked }) => checked).map(({ id }) => id),
    wrong: [...document.querySelectorAll('#agree-error, #consent-error, #consent-group.is-invalid')].filter(($one) => $one.checkVisibility()).length,
  }));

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

      await signsInOver(t, tab);

      assert.deepStrictEqual(await left(tab), { ticked: [], wrong: 0 });
      assert.deepStrictEqual(await tab.counted('user_terms_action'), []);
    });
  }

  test('agree: a person who has agreed already and signs in over one who has not is sent on, and nothing is counted', async (t) => {
    const { tab } = await authSite(t, { pages: PAGES, account: (email) => (email === NEXT ? {} : NOT_AGREED) });
    await signInTo(tab, '/dashboard');
    await askedToAgree(t, tab, '/dashboard');

    await signsInOver(t, tab);

    await tab.lands('/dashboard');
    assert.deepStrictEqual(await tab.counted('user_terms_action'), []);
  });

  for (const [how, answer] of [
    ['deleted', { json: { success: true } }],
    ['kept', { status: 400, body: 'This account cannot be deleted because it has a paid subscription attached to it.' }],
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
      await signsInOver(t, tab);

      arrive();

      const isTouched = async () => assert.notDeepStrictEqual([await tab.who(), await left(tab)], [NEXT, { ticked: [], wrong: 0 }]);
      assert.strictEqual(await happensWithin(t, isTouched, { timeout: 750, interval: 50 }), false);
      if (how === 'deleted') assert.deepStrictEqual(await tab.messages(), []);
      await askedToAgree(t, tab, '/dashboard');
    });
  }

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
    const { tab } = await authSite(t, { routes: { [RECORD]: async () => { await answer; return { json: {} }; } } });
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

  test('agree: a person whose paid plan keeps their account from being deleted is led to /contact, and one whose backend broke is not', async (t) => {
    const CONTACT = 'a[href*="/contact"]';
    const { account, routes } = notAgreed();
    const broken = { status: 500, body: 'Failed to delete user' };
    const paid = { status: 400, body: 'This account cannot be deleted because it has a paid subscription attached to it.' };
    let answer = broken;
    const { tab } = await authSite(t, { pages: PAGES, account, routes: { ...routes, 'DELETE /omega/user': () => answer } });
    // Nobody sits at the prompt that asks once more
    tab.page.on('dialog', (dialog) => dialog.accept('DELETE'));
    await signInTo(tab, '/dashboard');
    await askedToAgree(t, tab, '/dashboard');
    const refusedWith = async ({ body }) => {
      // The form takes a press again only once it is through with the last one
      await t.waitFor(async () => assert.strictEqual(await tab.page.$eval(DELETE, ($button) => $button.disabled), false), wait);
      await tab.press(DELETE);
      await t.waitFor(async () => assert.ok((await tab.messages()).some((message) => message.includes(body))), wait);
    };

    await refusedWith(broken);
    assert.strictEqual(await tab.shows(CONTACT), false);

    answer = paid;
    await refusedWith(paid);
    assert.strictEqual(await tab.shows(CONTACT), true);
    await tab.press(CONTACT);
    await tab.lands('/contact');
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
