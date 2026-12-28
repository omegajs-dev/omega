/**
 * An open page follows the account it holds: what a change of the person's record does to
 * `omega.auth.user`, the bindings and the listeners, with no call of the page's own.
 *
 * Each change is a real write to the suite's own Firestore emulator, heard by the real SDK in
 * the page. A case holds an answer back only where that is its subject. What a page keeps once its
 * connection goes is stale.test.js's.
 */
const assert = require('node:assert/strict');
const { describe, test, before, after, needs, happensWithin, SPAWN_TIMEOUT } = require('../lib/door.js');
const { stamp } = require('@omega.js/account/stamp');
const { settledDoc } = require('@omega.js/devkit/test/settled-doc');
const { startFirebase, ACTIVITY, AUTH_MODULES: modules } = require('../lib/emulator.js');

const wait = { timeout: SPAWN_TIMEOUT };
// A short look for something that must not come
const briefly = { timeout: 750, interval: 1 };

const planDoc = (id) => ({ subscription: { product: { id }, status: 'active' } });
const usageDoc = (monthly) => ({ usage: { credits: { monthly } } });

// What a page shows of the account, and a brand that counts credits.
const HTML = '<i data-omega-bind="auth.user.plan"></i><b data-omega-bind="usage.credits.monthly"></b>';
const COUNTED = {
  features: { credits: { name: 'Credits', usage: {} } },
  payment: { products: ['basic', 'pro', 'max'].map((id) => ({ id, name: id, type: 'subscription', features: { credits: 100 } })) },
};

describe('auth-follow', { skip: needs('firebase', 'java') }, () => {
  let firebase;

  before(async () => { firebase = await startFirebase('auth-follow'); });
  after(() => firebase?.stop());

  /**
   * A page an account of the case's own is signed in on, its record landed.
   * @param {object|null} [doc] - The record, over a settled one; null for one that is not written yet.
   * @param {object} [options] - What `firebase.page` takes.
   * @returns {Promise<object>} The page, with `account`, `write(changes)`, which lays them over the record, and
   *   `seen()`: the plan and the credits `omega.auth.user` has, what the page shows of both, what each of two
   *   listeners heard since then with what the page showed at that moment, and how many errors were reported.
   */
  async function signedIn(doc = {}, options = {}) {
    let record = doc === null ? {} : settledDoc(doc);
    const account = await firebase.account({ doc: doc === null ? null : record });
    const opened = await firebase.page({ modules, html: HTML, config: { ...firebase.config, ...COUNTED }, ...options });

    await opened.call(async ({ omega, auth }, given) => {
      window.reported = auth.callsOf(omega.sentry, 'captureException');
      await auth.signIn(omega, given);

      window.shown = () => ({ plan: document.querySelector('i').textContent, credits: document.querySelector('b').textContent });
      window.heard = [[], []];
      window.heard.forEach((states) => omega.auth.listen(({ user, denied }) => states.push({ plan: user.plan, denied, shown: window.shown().plan })));
      // Each has caught up with the account that landed
      await auth.until(() => window.heard.every((states) => states.length > 0));
      window.forget = () => window.heard.forEach((states) => { states.length = 0; });
      window.forget();
    }, account);

    return {
      ...opened,
      account,
      write(changes) {
        record = { ...record, ...changes };
        return firebase.seed(`users/${account.uid}`, record);
      },
      seen: () => opened.call(async ({ omega, auth }) => {
        await auth.turn();
        const { user } = omega.auth;
        return { user: { plan: user.plan, credits: user.usage.credits?.monthly ?? null }, shown: window.shown(), heard: window.heard, reported: window.reported.length };
      }),
    };
  }

  /** Wait until the page has read what the server holds now: an answer on the one stream every change comes by. */
  const caughtUp = ({ call }) => call(({ omega }) => omega.firestore.doc('notifications/a-round-trip').get().then(() => {}));

  const until = (t, opened, check) => t.waitFor(async () => check(await opened.seen()), wait);

  // What each of the two listeners heard, both the same.
  const both = (...states) => [states, states];
  const landed = (plan) => ({ plan, denied: false, shown: plan });

  // ─── A change ───
  test('a change of the plan reaches omega.auth.user, the page and every listener, the page first', async (t) => {
    const opened = await signedIn(planDoc('basic'));

    await opened.write(planDoc('pro'));

    await until(t, opened, ({ user, shown, heard }) => {
      assert.deepStrictEqual([user.plan, shown.plan], ['pro', 'pro']);
      assert.deepStrictEqual(heard, both(landed('pro')));
    });
  });

  test('a record written after the page landed lands whole', async (t) => {
    const opened = await signedIn(null);

    await opened.write({ ...settledDoc(planDoc('pro')), personal: { name: { first: 'Ada', last: null } }, notes: { created: 3 } });

    await until(t, opened, ({ heard }) => assert.deepStrictEqual(heard, both(landed('pro'))));
    assert.deepStrictEqual(await opened.call(({ omega }) => {
      const { user } = omega.auth;
      return { uid: user.uid, first: user.personal.name.first, created: user.notes.created };
    }), { uid: opened.account.uid, first: 'Ada', created: 3 });
  });

  test('a change of the counters alone is on omega.auth.user and on the page, and calls no listener', async (t) => {
    const opened = await signedIn({ ...planDoc('pro'), ...usageDoc(1) });

    await opened.write(usageDoc(2));

    await until(t, opened, ({ user, shown }) => assert.deepStrictEqual([user.credits, shown.credits], [2, '2']));
    assert.deepStrictEqual((await opened.seen()).heard, both());
  });

  test('a count of a month that is over shows as 0 on the page', async () => {
    const credits = { monthly: 5, daily: 5, total: 9, last: stamp('2026-01-31T12:00:00.000Z') };

    const { user, shown } = await (await signedIn({ ...planDoc('pro'), usage: { credits } })).seen();

    assert.deepStrictEqual([user.plan, shown.credits], ['pro', '0']);
  });

  test('a change of the plan and the counters in one write calls each listener once', async (t) => {
    const opened = await signedIn({ ...planDoc('basic'), ...usageDoc(1) });

    await opened.write({ ...planDoc('pro'), ...usageDoc(2) });

    await until(t, opened, ({ user }) => assert.deepStrictEqual(user, { plan: 'pro', credits: 2 }));
    await caughtUp(opened);
    assert.deepStrictEqual((await opened.seen()).heard, both(landed('pro')));
  });

  test('a record written again with the same values tells nothing', async () => {
    const opened = await signedIn(planDoc('pro'));
    await opened.call(({ omega, auth }) => { window.updates = auth.callsOf(omega.bindings, 'update'); });

    await opened.write({});
    await caughtUp(opened);

    assert.deepStrictEqual((await opened.seen()).heard, both());
    assert.strictEqual(await opened.call(() => window.updates.filter(([data]) => data.auth).length), 0);
  });

  test('a page that changed its own User in place still tells its listeners when the real change arrives', async (t) => {
    const opened = await signedIn(planDoc('basic'));
    await opened.call(({ omega }) => { omega.auth.user.subscription.product.id = 'pro'; });

    await opened.write(planDoc('pro'));

    await until(t, opened, ({ heard }) => assert.deepStrictEqual(heard, both(landed('pro'))));
  });

  test('the page\'s own request goes out once, and the terms are asked for until a record that says the person agreed', async (t) => {
    const NOT_AGREED = { flags: { signupProcessed: false }, consent: { legal: { status: 'revoked' } }, metadata: {} };
    const opened = await signedIn(NOT_AGREED, { routes: { [ACTIVITY]: { json: { agreed: false } } } });
    const asksForTerms = () => opened.call(({ omega }) => omega.auth.state.termsRequired === true);
    await t.waitFor(async () => assert.strictEqual(await asksForTerms(), true), wait);

    await opened.write(planDoc('pro'));
    await until(t, opened, ({ user }) => assert.strictEqual(user.plan, 'pro'));
    assert.strictEqual(await asksForTerms(), true, 'another change says nothing of the terms');

    await opened.write({ consent: { legal: { status: 'granted' } } });
    await t.waitFor(async () => assert.strictEqual(await asksForTerms(), false), wait);
    assert.strictEqual(opened.requests(ACTIVITY).length, 1);
  });

  // ─── Whose record ───
  test('once the person has signed out their record lands nothing, and that is no error', async (t) => {
    const opened = await signedIn(planDoc('basic'));
    const errors = [];
    opened.page.on('console', (line) => { if (line.type() === 'error') errors.push(line.text()); });
    await opened.call(async ({ omega, auth }) => {
      await omega.auth.signOut();
      await auth.until(() => !omega.auth.user.authenticated);
      window.forget();
    });

    await opened.write(planDoc('pro'));

    const isTold = await happensWithin(t, async () => {
      const { heard, reported } = await opened.seen();
      assert.ok(heard.flat().length > 0 || reported > 0 || errors.length > 0);
    }, briefly);
    assert.strictEqual(isTold, false, JSON.stringify([await opened.seen(), errors]));
  });

  test('with a second person signed in on the page, the first one\'s record lands nothing and the second one\'s does', async (t) => {
    const opened = await signedIn(planDoc('basic'));
    const second = await firebase.account({ doc: planDoc('basic') });
    await opened.call(async ({ omega, auth }, given) => {
      await auth.signIn(omega, given);
      window.forget();
    }, second);

    await opened.write(planDoc('max'));
    await caughtUp(opened);
    assert.deepStrictEqual((await opened.seen()).heard, both());

    await firebase.seed(`users/${second.uid}`, settledDoc(planDoc('pro')));
    await until(t, opened, ({ heard }) => assert.deepStrictEqual(heard, both(landed('pro'))));
    assert.strictEqual(await opened.call(({ omega }) => omega.auth.user.uid), second.uid);
  });

  test('a first answer for one person that comes after the next one\'s never lands', async () => {
    const [first, second] = [await firebase.account({ doc: planDoc('max') }), await firebase.account({ doc: planDoc('pro') })];
    const { call } = await firebase.page({ modules });
    const heard = await call(async ({ omega, auth }, one, two) => {
      const states = auth.record(omega);
      await auth.until(() => states.length === 1);
      const reads = auth.holdReads(omega);
      await omega.auth.signInWithEmailAndPassword(one.email, one.password);
      await auth.until(() => reads.count() === 1);
      await omega.auth.signInWithEmailAndPassword(two.email, two.password);
      await auth.until(() => reads.count() === 2);

      reads.release(1);
      await auth.until(() => states.length === 2);
      reads.release(0);
      await auth.turn();
      return [...states, omega.auth.state].map(({ user }) => [user.uid, user.plan]);
    }, first, second);

    assert.deepStrictEqual(heard, [[null, 'basic'], [second.uid, 'pro'], [second.uid, 'pro']]);
  });

  // ─── The rules ───
  // A refusal: the rules are asked again, and say no from now on.
  async function refused(t, doc) {
    const opened = await signedIn(doc);
    await firebase.refuse(opened.account.uid);
    await opened.call(({ omega, auth }) => auth.renewToken(omega));
    await until(t, opened, ({ heard }) => assert.ok(heard.flat().length > 0, 'the refusal lands'));
    return opened;
  }

  test('rules that refuse in the middle of a visit land denied once, and are reported once', async (t) => {
    const opened = await refused(t, planDoc('pro'));

    const { heard, reported } = await opened.seen();
    assert.deepStrictEqual(heard, both({ plan: 'basic', denied: true, shown: 'basic' }));
    assert.strictEqual(reported, 1);
  });

  // An error ends the listener for good: these two moments start it again.
  const MOMENTS = {
    'the tab comes back into view': async (t, { page, call }) => {
      const cover = await page.browserContext().newPage();
      await cover.bringToFront();
      await t.waitFor(async () => assert.strictEqual(await call(() => document.visibilityState), 'hidden'), wait);
      await page.bringToFront();
    },
    'the network comes back': async (t, { page, call }) => {
      await page.setOfflineMode(true);
      await t.waitFor(async () => assert.strictEqual(await call(() => navigator.onLine), false), wait);
      await page.setOfflineMode(false);
    },
  };
  for (const [named, comes] of Object.entries(MOMENTS)) {
    test(`a page whose listener an error ended listens again once ${named}`, async (t) => {
      const opened = await refused(t, planDoc('basic'));
      await firebase.refuse(opened.account.uid, false);
      await opened.call(() => window.forget());

      await comes(t, opened);
      await until(t, opened, ({ heard }) => assert.deepStrictEqual(heard, both(landed('basic'))));

      await opened.write(planDoc('pro'));
      await until(t, opened, ({ heard }) => assert.deepStrictEqual(heard, both(landed('basic'), landed('pro'))));
    });
  }
});
