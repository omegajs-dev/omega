/**
 * An account that cannot be read: the page keeps the last one omega knew for this person, says that it
 * is `stale`, and counts a paid plan in it until its date. The next read that answers takes its place.
 *
 * The real SDK reads from emulators of the suite's own, and a read fails for real: the way to Firestore
 * is gone, or the rules refuse. A date comes on the page's own clock, which the case moves. Each table of
 * the rule, on a clock and a store in memory, is the account package's (account-holder, saved-account).
 */
const assert = require('node:assert/strict');
const { describe, test, before, after, needs, SPAWN_TIMEOUT } = require('../lib/door.js');
const { LISTEN } = require('@omega.js/devkit/test/firebase-emulator');
const { settledDoc } = require('@omega.js/devkit/test/settled-doc');
const { stamp } = require('@omega.js/account/stamp');
const { startFirebase, connection, AUTH_MODULES: modules } = require('../lib/emulator.js');

const MINUTE = 60 * 1000;

const planDoc = (id, more = {}) => ({ subscription: { product: { id }, status: 'active', ...more } });
const RECORD = { ...planDoc('pro'), roles: { editor: true }, usage: { credits: { monthly: 7 } }, notes: { created: 3 } };

// What a page shows of the account, and the note that says it is an old one.
const HTML = '<i data-omega-bind="auth.user.plan"></i><b data-omega-bind="usage.credits.monthly"></b><p data-omega-bind="@show auth.stale" hidden>old</p>';
const COUNTED = {
  features: { credits: { name: 'Credits', usage: {} } },
  payment: { products: ['basic', 'pro', 'max'].map((id) => ({ id, name: id, type: 'subscription', features: { credits: 100 } })) },
};

// What a listener was told, with the plan the page showed at that moment.
const told = (plan, { stale = false, denied = false } = {}) => ({ plan, stale, denied, shown: plan });

describe('auth-stale', { skip: needs('firebase', 'java') }, () => {
  let firebase;
  let config;

  before(async () => {
    firebase = await startFirebase('auth-stale');
    config = { ...firebase.config, ...COUNTED };
  });
  after(() => firebase?.stop());

  // Runs in the page: note what a listener hears from now on. A config starts the client of a page
  // that has just been loaded first: with none, `listen()` answers for a site with no Firebase.
  const hear = async ({ omega, auth }, starts = null) => {
    if (starts) await omega.initialize(starts);
    window.heard = [];
    window.reported = auth.callsOf(omega.sentry, 'captureException');
    omega.auth.listen(({ user, stale, denied }) => window.heard.push({
      plan: user.plan, stale, denied, shown: document.querySelector('i').textContent,
    }));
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
        page: { plan: text('i'), credits: text('b'), hasNote: !document.querySelector('p').hidden },
        saved: auth.saved(),
        heard: window.heard,
        reported: window.reported.length,
      };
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

  const until = (t, page, check) => t.waitFor(async () => check(await page.look()), { timeout: SPAWN_TIMEOUT });
  const hears = (t, page, ...states) => until(t, page, ({ heard }) => assert.deepStrictEqual(heard, states));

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

  test('a page that opens with no connection has the plan, the roles and the counters the last one saved, and leaves the copy as it is', async () => {
    const page = await nextPage(RECORD);
    const saved = await page.call(({ auth }) => auth.saved());
    assert.strictEqual(saved.user.subscription.product.id, 'pro', 'the premise: there is one');

    page.line.drop();
    await page.start();

    const seen = await page.look();
    assert.deepStrictEqual(seen, {
      account: { uid: page.account.uid, plan: 'pro', isEditor: true, credits: 7, notes: null },
      stale: true,
      denied: false,
      page: { plan: 'pro', credits: '7', hasNote: true },
      saved,
      heard: [told('pro', { stale: true })],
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

  test('a copy somebody has changed to a better plan counts for nothing where the record is read', async () => {
    const page = await nextPage(RECORD);
    const changed = await page.call(({ omega, auth }) => {
      omega.storage.set('auth.user.subscription.product.id', 'max');
      return auth.saved().user.subscription.product.id;
    });
    assert.strictEqual(changed, 'max', 'the premise');

    await page.start();

    const { heard, saved } = await page.look();
    assert.deepStrictEqual(heard, [told('pro')]);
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
