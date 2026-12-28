/**
 * The last account omega knew for a person. A page shows it at once, `saved`, until the server has
 * answered. When the record cannot be read the page keeps it, `stale`, and counts a paid plan in it until
 * its date. The next read that answers takes its place.
 *
 * The real SDK reads from emulators of the suite's own, and a read fails for real: the way to Firestore
 * is gone, or the rules refuse. A date comes on the page's own clock, which the case moves. Each table of
 * the rule, on a clock and a store in memory, is the account package's (account-holder, saved-account).
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, before, after, needs, SRC, SPAWN_TIMEOUT } = require('../lib/door.js');
const { LISTEN } = require('@omega.js/devkit/test/firebase-emulator');
const { settledDoc } = require('@omega.js/devkit/test/settled-doc');
const { stamp } = require('@omega.js/account/stamp');
const { startFirebase, connection, AUTH_MODULES: modules } = require('../lib/emulator.js');

const MINUTE = 60 * 1000;

const planDoc = (id, more = {}) => ({ subscription: { product: { id }, status: 'active', ...more } });
const RECORD = {
  ...planDoc('pro'), roles: { editor: true }, usage: { credits: { monthly: 7 } }, personal: { location: { city: 'London' } }, notes: { created: 3 },
};

// What a page shows of the account, a part for those who pay, and the two notes: that it is an old one, and that it is the saved one.
const HTML = `<i data-omega-bind="auth.user.plan"></i><b data-omega-bind="usage.credits.monthly"></b>
  <u data-omega-bind="@show auth.user.active" hidden>paid</u>
  <p data-omega-bind="@show auth.stale" hidden>old</p><s data-omega-bind="@show auth.saved" hidden>saved</s>`;
const COUNTED = {
  features: { credits: { name: 'Credits', usage: {} } },
  payment: { products: ['basic', 'pro', 'max'].map((id) => ({ id, name: id, type: 'subscription', features: { credits: 100 } })) },
};

// What a listener was told, with the plan the page showed at that moment.
const told = (plan, { stale = false, denied = false, isSaved = false } = {}) => ({ plan, stale, denied, isSaved, shown: plan });

describe('auth-stale', { skip: needs('firebase', 'java') }, () => {
  let firebase;
  let config;

  before(async () => {
    firebase = await startFirebase('auth-stale');
    config = { ...firebase.config, ...COUNTED };
  });
  after(() => firebase?.stop());

  // Runs in the page: note what a listener hears from now on, and whom it was handed last. A config
  // starts the client after it, on a page that has just been loaded.
  const hear = async ({ omega, auth }, starts = null) => {
    window.heard = [];
    window.reported = auth.callsOf(omega.sentry, 'captureException');
    omega.auth.listen(({ user, stale, denied, saved }) => {
      window.handed = user;
      window.heard.push({ plan: user.plan, stale, denied, isSaved: saved === true, shown: document.querySelector('i').textContent });
    });
    if (starts) await omega.initialize(starts);
  };

  /** What a case does with a page of <account>'s, its way to Firestore being <line>. */
  const watched = (opened, { account, doc, line }) => ({
    ...opened,
    account,
    line,
    /** The connection goes, or comes back, on a page that is open. */
    async lose() {
      line.drop();
      await opened.page.setOfflineMode(true);
    },
    async comeBack() {
      line.restore();
      await opened.page.setOfflineMode(false);
    },
    write: (changes) => firebase.seed(`users/${account.uid}`, settledDoc({ ...doc, ...changes })),
    /** Start the client of a page that has just been loaded, up to the state it lands. */
    async start() {
      await opened.call(hear, config);
      await opened.call(({ omega }) => omega.auth.settled);
    },
    /** What the page has of the account, shows and keeps, and what its listener heard. No timer, since a case stops the clock. */
    look: () => opened.call(({ omega, auth }) => {
      const { user, state } = omega.auth;
      const text = (selector) => document.querySelector(selector).textContent;
      return {
        account: { uid: user.uid, plan: user.plan, isEditor: user.roles.editor === true, credits: user.usage.credits?.monthly ?? null, notes: user.notes?.created ?? null },
        stale: state.stale,
        denied: state.denied,
        hasAgreed: user.agreed,
        page: { plan: text('i'), credits: text('b'), hasNote: !document.querySelector('p').hidden },
        saved: auth.saved(),
        heard: window.heard,
        reported: window.reported.length,
      };
    }),
    heard: () => opened.call(() => window.heard),
    /** What it shows to those who pay, whether the saved account's note stands, and the count of the feature. */
    shows: () => opened.call(() => {
      const [paid, note] = ['u', 's'].map((selector) => !document.querySelector(selector).hidden);
      return { paid, note, credits: document.querySelector('b').textContent };
    }),
  });

  /** A page a person of the case's own is signed in on, their record landed. */
  async function openPage(doc) {
    const line = connection();
    const account = await firebase.account({ doc });
    const opened = await firebase.page({ modules, html: HTML, config, routes: { [LISTEN]: line.route } });
    await opened.call(({ omega, auth }, given) => auth.signIn(omega, given), account);
    await opened.call(hear);
    // The listener has caught up with the account that landed
    await opened.call(async ({ auth }) => {
      await auth.until(() => window.heard.length > 0);
      window.heard.length = 0;
    });
    return watched(opened, { account, doc, line });
  }

  /** The next page of such a person, with what the last one saved, its client not started. */
  async function nextPage(doc) {
    const line = connection();
    const account = await firebase.account({ doc });
    const opened = await firebase.returning(account, { html: HTML, config, routes: { [LISTEN]: line.route } });
    return watched(opened, { account, doc, line });
  }

  /** That page started, <changes> made to the record since; the server's answer about it waits for `arrive()`. */
  async function waitingPage(doc, changes = {}) {
    const page = await nextPage(doc);
    await page.write(changes);
    await page.call(({ omega, auth }) => { window.reads = auth.holdReads(omega); });
    await page.call(hear, config);
    await page.call(({ auth }) => auth.until(() => window.reads.count() === 1));
    return { ...page, arrive: () => page.call(() => window.reads.release()) };
  }

  const until = (t, page, check) => t.waitFor(async () => check(await page.look()), { timeout: SPAWN_TIMEOUT });
  const hears = (t, page, ...states) => until(t, page, ({ heard }) => assert.deepStrictEqual(heard, states));

  // ─── Before the server has answered ───
  const SAVED_PRO = told('pro', { isSaved: true });

  test('a page shows the saved account before the server has answered: the part for those who pay, the note that it is saved and the count of a feature, and its listener has the whole of it', async () => {
    const page = await waitingPage(RECORD);

    assert.deepStrictEqual(await page.heard(), [SAVED_PRO]);
    assert.deepStrictEqual(await page.shows(), { paid: true, note: true, credits: '7' });
    const handed = await page.call(() => {
      const { personal, roles, notes } = window.handed;
      return { city: personal.location.city, isEditor: roles.editor, notes };
    });
    assert.deepStrictEqual(handed, { city: 'London', isEditor: true, notes: { created: 3 } });
  });

  test('a record that says Basic by now takes the part for those who pay away again, and the note', async (t) => {
    const page = await waitingPage(RECORD, planDoc('basic'));
    assert.deepStrictEqual(await page.shows(), { paid: true, note: true, credits: '7' }, 'the premise: they stand there');

    await page.arrive();

    await hears(t, page, SAVED_PRO, told('basic'));
    assert.deepStrictEqual(await page.shows(), { paid: false, note: false, credits: '7' });
  });

  test('somebody who signs in over another, and whose copy is there, finds the form emptied before the page shows their saved plan', async () => {
    const [ada, bob] = [await firebase.account({ doc: planDoc('basic') }), await firebase.account({ doc: planDoc('max') })];
    const { call, page } = await firebase.page({
      modules: { ...modules, forms: path.join(SRC, 'modules', 'form-manager.js') },
      html: `${HTML}<form id="form"><input name="note"><button type="submit">Send</button></form>`,
      config,
    });
    // His own sign-in leaves his copy, which another tab brings back once she is here
    const copy = await call(async ({ omega, auth, forms }, first, second) => {
      await auth.signIn(omega, second);
      const kept = auth.saved();
      await auth.signIn(omega, first);
      window.form = new forms.FormManager(omega, '#form');
      return kept;
    }, ada, bob);
    await page.type('[name="note"]', 'Words of Ada');

    const seen = await call(async ({ omega, auth }, saved, { email, password }) => {
      omega.storage.set('auth', saved);
      const reads = auth.holdReads(omega);
      const shown = [];
      const { update } = omega.bindings;
      omega.bindings.update = (data) => {
        if (data.auth) shown.push({ uid: data.auth.user.uid, plan: data.auth.user.plan, typed: document.querySelector('[name="note"]').value });
        return update.call(omega.bindings, data);
      };
      await omega.auth.signInWithEmailAndPassword(email, password);
      await auth.until(() => reads.count() === 1);
      return { shown, plan: document.querySelector('i').textContent };
    }, copy, bob);

    assert.deepStrictEqual(seen, { shown: [{ uid: bob.uid, plan: 'max', typed: '' }], plan: 'max' });
  });

  // The new record is a longer one, so its copy cannot take the old one's place in a store with no room left.
  const STORY = { story: 'A word more. '.repeat(500) };
  const fillStore = () => {
    let text = '';
    for (let size = 2 ** 22; size >= 1;) {
      try {
        localStorage.setItem('case:filler', text + 'x'.repeat(size));
        text += 'x'.repeat(size);
      } catch {
        size = Math.floor(size / 2);
      }
    }
  };

  test('in a browser with no room left the page still lands the server\'s account and reports no error, and the next one shows the older copy first, then the server\'s account', async (t) => {
    const page = await openPage(RECORD);
    await page.call(fillStore);

    await page.write({ ...planDoc('max'), ...STORY });
    await hears(t, page, told('max'));
    const { saved, reported } = await page.look();
    assert.deepStrictEqual([saved.user.subscription.product.id, reported], ['pro', 0], 'the last copy that was written stays');

    await page.page.reload();
    await page.load(modules);
    await page.start();
    assert.deepStrictEqual([await page.heard(), (await page.look()).reported], [[SAVED_PRO, told('max')], 0]);
  });

  // ─── What lands ───
  test('an open page whose connection goes keeps the whole account and says it is stale; back again, it takes the change made meanwhile, Basic as well', async (t) => {
    const page = await openPage(RECORD);

    await page.lose();
    await hears(t, page, told('pro', { stale: true }));
    const { account, page: shown, reported } = await page.look();
    assert.deepStrictEqual(account, { uid: page.account.uid, plan: 'pro', isEditor: true, credits: 7, notes: 3 });
    assert.deepStrictEqual(shown, { plan: 'pro', credits: '7', hasNote: true });
    assert.strictEqual(reported, 0, 'a lost connection is no error');

    await page.write(planDoc('basic'));
    await page.comeBack();
    await hears(t, page, told('pro', { stale: true }), told('basic'));
    const back = await page.look();
    assert.deepStrictEqual(back.page, { plan: 'basic', credits: '7', hasNote: false });
    assert.strictEqual(back.saved.user.subscription.product.id, 'basic', 'and the next page finds that one');
  });

  for (const [named, follows] of [
    ['', async () => {}],
    // It keeps the record in Firestore's memory, where omega's next listener finds it
    [' on a page that follows the record itself too', ({ call, account }) => call(({ omega }, uid) => new Promise((resolve) => {
      omega.firestore.doc(`users/${uid}`).onSnapshot(() => resolve());
    }), account.uid)],
  ]) {
    test(`reload() with no connection answers with the account that is here, stale${named}`, async (t) => {
      const page = await openPage(RECORD);
      await follows(page);
      await page.lose();
      await hears(t, page, told('pro', { stale: true }));

      await page.call(({ omega }) => {
        omega.auth.reload().then(({ user, stale }) => { window.answer = { uid: user.uid, plan: user.plan, stale }; });
      });

      await t.waitFor(async () => {
        assert.deepStrictEqual(await page.call(() => window.answer), { uid: page.account.uid, plan: 'pro', stale: true });
      }, { timeout: SPAWN_TIMEOUT });
    });
  }

  test('a page that opens with no connection has the whole account the last one saved, a brand\'s own field and the agreement in it, and leaves the copy as it is', async () => {
    const page = await nextPage(RECORD);
    const saved = await page.call(({ auth }) => auth.saved());
    assert.strictEqual(saved.user.subscription.product.id, 'pro', 'the premise: there is one');

    page.line.drop();
    await page.start();

    const seen = await page.look();
    assert.deepStrictEqual(seen, {
      account: { uid: page.account.uid, plan: 'pro', isEditor: true, credits: 7, notes: 3 },
      stale: true,
      denied: false,
      hasAgreed: true,
      page: { plan: 'pro', credits: '7', hasNote: true },
      saved,
      heard: [SAVED_PRO, told('pro', { stale: true })],
      reported: 0,
    });
  });

  test('a person whose record cannot be read never gets the account of the one before, and neither does their copy', async (t) => {
    const page = await openPage(RECORD);
    const second = await firebase.account({ doc: planDoc('max') });

    page.line.drop();
    await page.call(({ omega, auth }, given) => auth.signIn(omega, given), second);

    await until(t, page, ({ account, stale, saved }) => {
      assert.deepStrictEqual(account, { uid: second.uid, plan: 'basic', isEditor: false, credits: null, notes: null });
      assert.strictEqual(stale, true);
      assert.deepStrictEqual([Object.keys(saved.user).sort(), saved.user.uid], [['authenticated', 'email', 'profile', 'uid'], second.uid]);
    });
  });

  test('once the rules have refused the record no plan comes back, not on this page and not on the next with no connection', async (t) => {
    const page = await openPage(RECORD);

    await firebase.refuse(page.account.uid);
    await page.call(({ omega, auth }) => auth.renewToken(omega));
    await hears(t, page, told('basic', { denied: true }));
    assert.deepStrictEqual(Object.keys((await page.look()).saved.user).sort(), ['authenticated', 'email', 'profile', 'uid']);

    page.line.drop();
    await page.page.reload();
    await page.load(modules);
    await page.start();
    assert.deepStrictEqual((await page.look()).heard, [told('basic', { stale: true })]);
  });

  test('a copy somebody has changed to a better plan counts until the record is read, and for nothing from then on', async () => {
    const page = await nextPage(RECORD);
    const changed = await page.call(({ omega, auth }) => {
      omega.storage.set('auth.user.subscription.product.id', 'max');
      return auth.saved().user.subscription.product.id;
    });
    assert.strictEqual(changed, 'max', 'the premise');

    await page.start();

    const { heard, saved } = await page.look();
    assert.deepStrictEqual(heard, [told('max', { isSaved: true }), told('pro')]);
    assert.strictEqual(saved.user.subscription.product.id, 'pro');
  });

  // ─── The date ───
  test('the plan of a stale account is over when its date comes on the open page, which the bindings and the listeners hear then and not before', async (t) => {
    const page = await openPage({ ...RECORD, ...planDoc('pro', { expires: stamp(new Date(Date.now() + 10 * MINUTE)) }) });
    await page.lose();
    await hears(t, page, told('pro', { stale: true }));

    await page.clock.pause();
    await page.clock.advance(8 * MINUTE);
    assert.deepStrictEqual((await page.look()).heard, [told('pro', { stale: true })]);

    await page.clock.advance(3 * MINUTE);
    await hears(t, page, told('pro', { stale: true }), told('basic', { stale: true }));
    assert.deepStrictEqual((await page.look()).page, { plan: 'basic', credits: '7', hasNote: true });
  });
});
