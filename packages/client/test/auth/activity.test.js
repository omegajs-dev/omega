/**
 * The one request a page sends for a signed-in person by itself (`modules/activity.js`): when
 * it goes out, what it carries, and what its answer leaves on the page.
 *
 * Real accounts signed in on emulators of the suite's own; the backend's answer is the case's
 * route, which writes the record first where the real one would have.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, before, after, needs, happensWithin, SPAWN_TIMEOUT } = require('../lib/door.js');
const { TOKEN } = require('@omega.js/devkit/test/firebase-emulator');
const { settledDoc } = require('@omega.js/devkit/test/settled-doc');
const { startFirebase, uidOf, ACTIVITY } = require('../lib/emulator.js');

const modules = { auth: path.join(__dirname, '..', 'lib', 'page', 'auth.js') };

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

// What the sign-up page keeps for its account.
const TICKS = { source: 'signup', legal: { granted: true, text: 'I agree to the terms.' }, marketing: { granted: false, text: 'Send me updates.' } };

// The attribution the landing capture wrote before this visitor signed up.
const ATTRIBUTION = {
  first: { tags: { utm_source: 'newsletter' }, referrer: null, url: 'https://brand.test/', page: '/', timestamp: '2026-06-01T00:00:00.000Z' },
  last: { clickIds: { fbclid: 'FB-CLICK' }, referrer: 'https://facebook.com/', url: 'https://brand.test/signup', page: '/signup', timestamp: '2026-08-01T00:00:00.000Z' },
};

const wait = { timeout: SPAWN_TIMEOUT };
// A short look for something that must not come
const briefly = { timeout: 750, interval: 1 };

const stampOf = (ms) => ({ timestamp: new Date(ms).toISOString(), timestampUNIX: Math.floor(ms / 1000) });

// A record the backend has made and no browser has finished.
const UNFINISHED = { flags: { signupProcessed: false }, consent: { legal: { status: 'revoked' } }, metadata: {} };

describe('the page\'s own request for a signed-in person', { skip: needs('firebase', 'java') }, () => {
  let firebase;

  before(async () => { firebase = await startFirebase('activity'); });
  after(() => firebase?.stop());

  /**
   * An account signed in on a page of its own.
   * @param {object} [options]
   * @param {object|null} [options.doc] - Its record, unfinished unless the case says otherwise.
   * @param {Object<string, *>} [options.stored] - What the page's storage holds before the sign-in; `{uid}` in a key is the account's.
   * @param {object|Function} [options.answer] - The backend's, that the person has agreed unless the case says otherwise.
   * @returns {Promise<object>} The page, `account` and `sent()`, each request the backend got.
   */
  async function signedIn({ doc = UNFINISHED, stored = {}, answer = { json: { agreed: true } }, routes = {}, ...options } = {}) {
    const account = await firebase.account({ doc });
    const opened = await firebase.page({ modules, routes: { [ACTIVITY]: answer, ...routes }, ...options });
    await opened.call(async ({ omega, auth }, given, held) => {
      Object.entries(held).forEach(([key, value]) => omega.storage.set(key.replace('{uid}', given.uid), value));
      const { fetch } = window;
      window.fetched = [];
      window.fetch = (address, init) => {
        window.fetched.push({ address: String(address), keepalive: init?.keepalive ?? false });
        return fetch(address, init);
      };
      await auth.signIn(omega, given);
    }, account, stored);

    return { ...opened, account, sent: () => opened.requests(ACTIVITY) };
  }

  /** The next page this browser opens, the person still signed in on it. */
  async function nextPage({ page, load, call }, config = firebase.config) {
    await page.reload();
    await load(modules);
    await call(async ({ omega }, given) => {
      await omega.initialize(given);
      await omega.auth.settled;
    }, config);
  }

  /** Wait until the backend got this many. */
  const reached = (t, sent, count) => t.waitFor(() => assert.strictEqual(sent().length, count), wait);

  /** What the page's storage holds of one account's ticks. */
  const ticksOf = ({ call }, uid) => call(({ omega }, id) => omega.storage.get(`consent.${id}`) ?? null, uid);

  /** What `settleTerms()` settles to on the page, or the code it rejects with. */
  const settled = ({ call }) => call(({ omega }) => omega.auth.settleTerms().then((agreed) => ({ agreed }), (error) => ({ code: error.code })));

  describe('of an account nobody finished', () => {
    test('goes out at once with the ticks of its sign-up, and its attribution', async (t) => {
      const opened = await signedIn({ stored: { 'consent.{uid}': TICKS, attribution: ATTRIBUTION } });

      await reached(t, opened.sent, 1);

      const [{ body }] = opened.sent();
      assert.deepStrictEqual([body.consent.legal, body.consent.marketing, body.consent.source], [TICKS.legal, TICKS.marketing, 'signup']);
      assert.deepStrictEqual([body.attribution.first, body.attribution.last], [ATTRIBUTION.first, ATTRIBUTION.last]);
      assert.ok(body.context, 'and the browser it came from');
      assert.strictEqual('uid' in body, false, 'it acts for whoever sends it');
    });

    test('uses the token at hand, with no refresh before it, and outlives its tab', async (t) => {
      const opened = await signedIn({ stored: { 'consent.{uid}': TICKS } });
      await reached(t, opened.sent, 1);

      const { token, keepalive } = await opened.call(async ({ omega }) => ({
        token: await omega.firebaseAuth.currentUser.getIdToken(),
        keepalive: window.fetched.filter(({ address }) => address.includes('/omega/user/activity')).map((asked) => asked.keepalive),
      }));

      assert.strictEqual(opened.sent()[0].headers.authorization, `Bearer ${token}`);
      assert.deepStrictEqual(opened.requests(TOKEN), []);
      assert.deepStrictEqual(keepalive, [true]);
    });

    test('is waited for by no other call of the page', async (t) => {
      const held = Promise.withResolvers();
      const opened = await signedIn({
        stored: { 'consent.{uid}': TICKS },
        answer: async () => { await held.promise; return { json: { agreed: true } }; },
        routes: { 'GET /omega/user/subscription': { json: { subscription: 'read' } } },
      });
      await reached(t, opened.sent, 1);

      const answers = await opened.call(async ({ omega }, uid) => ({
        request: (await omega.request('/omega/user/subscription')).subscription,
        record: (await omega.firestore.doc(`users/${uid}`).get()).exists(),
      }), opened.account.uid);
      held.resolve();

      assert.deepStrictEqual(answers, { request: 'read', record: true });
    });

    test('drops the ticks once the person has agreed, and the page shows the whole record', async (t) => {
      const opened = await signedIn({
        stored: { 'consent.{uid}': TICKS },
        html: '<i data-omega-bind="auth.user.personal.name.first"></i>',
        // The backend writes the record, then answers
        answer: async ({ headers }) => {
          await firebase.seed(`users/${uidOf(headers.authorization)}`, settledDoc({ personal: { name: { first: 'Ada', last: null } } }));
          return { json: { agreed: true } };
        },
      });

      await t.waitFor(async () => {
        const seen = await opened.call(({ omega }) => ({
          agreed: omega.auth.user.agreed, finished: omega.auth.user.flags.signupProcessed, bound: document.querySelector('i').textContent,
        }));
        assert.deepStrictEqual(seen, { agreed: true, finished: true, bound: 'Ada' });
      }, wait);
      assert.strictEqual(await ticksOf(opened, opened.account.uid), null);
      assert.strictEqual(opened.sent().length, 1, 'and nothing is left to send');
    });

    test('is the one a listener sends as it hears the person, with the ticks that one gave', async (t) => {
      const account = await firebase.account({ doc: UNFINISHED });
      const opened = await firebase.page({ modules, routes: { [ACTIVITY]: { json: { agreed: true } } } });
      const sent = () => opened.requests(ACTIVITY);

      await opened.call(async ({ omega, auth }, given, consent) => {
        omega.auth.listen(({ user }) => {
          if (user.uid === given.uid) {
            window.sending ??= omega.auth.sendActivity({ consent });
          }
        });
        await auth.signIn(omega, given);
      }, account, TICKS);

      await reached(t, sent, 1);
      assert.strictEqual(await happensWithin(t, () => assert.ok(sent().length > 1), briefly), false, 'the page sends none of its own beside it');
      assert.deepStrictEqual(sent()[0].body.consent.legal, TICKS.legal);
    });

    test('goes out for each person, one who signs in over another included', async (t) => {
      const opened = await signedIn();
      await reached(t, opened.sent, 1);
      const second = await firebase.account({ doc: UNFINISHED });

      await opened.call(({ omega, auth }, given) => auth.signIn(omega, given), second);

      await reached(t, opened.sent, 2);
      assert.deepStrictEqual(opened.sent().map(({ headers }) => uidOf(headers.authorization)), [opened.account.uid, second.uid]);
    });

    test('that fails signs nobody out, and the next page sends the ticks again', async (t) => {
      const opened = await signedIn({ stored: { 'consent.{uid}': TICKS }, answer: { status: 500, body: 'Internal error' } });
      const address = opened.page.url();
      // Its three tries
      await reached(t, opened.sent, 3);

      assert.strictEqual(await opened.call(({ omega }) => omega.auth.user.uid), opened.account.uid);
      assert.strictEqual(opened.page.url(), address);
      assert.deepStrictEqual(await ticksOf(opened, opened.account.uid), TICKS);

      await nextPage(opened);
      await t.waitFor(() => assert.ok(opened.sent().length > 3), wait);
      assert.deepStrictEqual(opened.sent().at(-1).body.consent.legal, TICKS.legal);
    });

    test('never carries the ticks of another account\'s sign-up in this browser', async (t) => {
      const opened = await signedIn({ stored: { 'consent.somebody-else': TICKS }, answer: { json: { agreed: false } } });

      await reached(t, opened.sent, 1);

      assert.strictEqual(opened.sent()[0].body.consent?.legal, undefined);
      assert.deepStrictEqual(await ticksOf(opened, 'somebody-else'), TICKS, 'which stay for their own');
    });

    test('goes out for a record that is missing, too', async (t) => {
      const { sent } = await signedIn({ doc: null });

      await reached(t, sent, 1);
    });

    test('is not sent for the account the browser saved: the next page sends it once the record is there', async (t) => {
      const opened = await signedIn();
      await reached(t, opened.sent, 1);
      await opened.page.reload();
      await opened.load(modules);
      await opened.call(async ({ omega, auth }, config) => {
        window.reads = auth.holdReads(omega);
        await omega.initialize(config);
        await auth.until(() => window.reads.count() === 1);
      }, firebase.config);

      assert.strictEqual(await happensWithin(t, () => assert.ok(opened.sent().length > 1), briefly), false);

      await opened.call(() => window.reads.release());
      await reached(t, opened.sent, 2);
    });

    test('is not sent by a page the person is about to leave', async (t) => {
      const { sent } = await signedIn({ stored: { 'consent.{uid}': TICKS }, config: { ...firebase.config, auth: { config: { policy: 'unauthenticated' } } } });

      assert.strictEqual(await happensWithin(t, () => assert.ok(sent().length > 0), briefly), false);
    });
  });

  describe('of a finished account', () => {
    /** The page of a person who comes back: signed in `signedInAgo`, last seen `seenAgo`, both in milliseconds. */
    async function back({ signedInAgo, seenAgo }) {
      const opened = await signedIn({ doc: {} });
      const { uid } = opened.account;
      const now = Date.now();
      const { auth } = firebase.config.dev.ports;
      const answered = await fetch(`http://127.0.0.1:${auth}/identitytoolkit.googleapis.com/v1/projects/${firebase.projectId}/accounts:update`, {
        method: 'POST',
        headers: { authorization: 'Bearer owner', 'content-type': 'application/json' },
        body: JSON.stringify({ localId: uid, lastLoginAt: String(now - signedInAgo) }),
      });
      assert.strictEqual(answered.status, 200, await answered.text());
      await firebase.seed(`users/${uid}`, settledDoc({ metadata: { updated: stampOf(now - seenAgo) } }));
      const before = opened.sent().length;

      await nextPage(opened);

      return { ...opened, since: () => opened.sent().slice(before) };
    }

    test('seen an hour ago, nothing goes out', async (t) => {
      const { since } = await back({ signedInAgo: 5 * HOUR, seenAgo: HOUR });

      assert.strictEqual(await happensWithin(t, () => assert.ok(since().length > 0), briefly), false);
    });

    for (const [named, when] of [
      ['a sign-in newer than the last visit', { signedInAgo: MINUTE, seenAgo: HOUR }],
      ['a last visit over a day ago', { signedInAgo: 72 * HOUR, seenAgo: 25 * HOUR }],
    ]) {
      test(`${named}: one goes out, with the browser alone`, async (t) => {
        const { since } = await back(when);

        await reached(t, since, 1);

        assert.deepStrictEqual(Object.keys(since()[0].body), ['context']);
      });
    }
  });

  describe('on a brand with no backend', () => {
    test('nothing goes out on this page or the next, the terms hold nobody up, and the ticks wait for the day there is one', async (t) => {
      const without = { ...firebase.config, backend: false };
      const opened = await signedIn({ stored: { 'consent.{uid}': TICKS }, config: without });

      assert.deepStrictEqual(await settled(opened), { agreed: true }, 'the page may go on');
      await nextPage(opened, without);
      assert.strictEqual(await happensWithin(t, () => assert.ok(opened.sent().length > 0), briefly), false);
      assert.notStrictEqual(await opened.call(({ omega }) => omega.auth.state.termsRequired ?? null), true);
      assert.deepStrictEqual(await ticksOf(opened, opened.account.uid), TICKS);

      await nextPage(opened);

      await reached(t, opened.sent, 1);
      assert.deepStrictEqual(opened.sent()[0].body.consent, TICKS);
    });
  });

  describe('settleTerms()', () => {
    test('answers at once for a record that says so, and sends nothing for it', async () => {
      const opened = await signedIn({ doc: {} });

      assert.deepStrictEqual(await settled(opened), { agreed: true });
      assert.deepStrictEqual(opened.sent(), []);
    });

    test('answers what the backend answered, and the state says the terms are to come', async () => {
      const opened = await signedIn({ answer: { json: { agreed: false } } });

      assert.deepStrictEqual(await settled(opened), { agreed: false });
      assert.strictEqual(await opened.call(({ omega }) => omega.auth.state.termsRequired), true);
    });

    test('asked while somebody else signs in over the person answers for the one who comes, by the one request that goes out as them', async (t) => {
      const opened = await signedIn({ doc: {}, answer: { json: { agreed: false } } });
      const second = await firebase.account({ doc: UNFINISHED });
      const answer = () => opened.call(() => window.answer ?? null);
      await opened.call(async ({ omega, auth }, { email, password }) => {
        window.reads = auth.holdReads(omega);
        await omega.auth.signInWithEmailAndPassword(email, password);
        await auth.until(() => window.reads.count() === 1);
        omega.auth.settleTerms().then((agreed) => { window.answer = { agreed }; });
        await auth.turn();
      }, second);
      const early = [await answer(), opened.sent().length];

      await opened.call(() => window.reads.release());

      await t.waitFor(async () => assert.deepStrictEqual(await answer(), { agreed: false }), wait);
      assert.deepStrictEqual(early, [null, 0], 'and nothing before the record is there');
      assert.deepStrictEqual(opened.sent().map(({ headers }) => uidOf(headers.authorization)), [second.uid]);
    });

    test('rejects with the request\'s own error, and no state asks for the terms', async () => {
      const opened = await signedIn({ answer: { status: 503, body: 'down' } });

      assert.deepStrictEqual(await settled(opened), { code: 503 });
      assert.notStrictEqual(await opened.call(({ omega }) => omega.auth.state.termsRequired ?? null), true);
    });
  });

  // The pixels' own cookies, read as the request goes and never kept: a stale one matches the wrong click.
  describe('the platform cookies', () => {
    const FBP = 'fb.1.1754006400000.987654321';

    for (const [named, cookies, carried] of [
      ['each one there is', { _ga: 'GA1.1.123', _fbc: 'fb.1.1754006400000.FB-CLICK', _fbp: FBP, _ttp: 'TTP-COOKIE', session: 'abc' }, { fbc: 'fb.1.1754006400000.FB-CLICK', fbp: FBP, ttp: 'TTP-COOKIE' }],
      ['the only one there is', { _fbp: FBP }, { fbp: FBP }],
      ['none, and no empty list, in an empty jar', {}, undefined],
    ]) {
      test(`the request carries ${named}`, async (t) => {
        const opened = await signedIn({ cookies, stored: { attribution: ATTRIBUTION } });
        await reached(t, opened.sent, 1);

        assert.deepStrictEqual(opened.sent()[0].body.attribution, { ...ATTRIBUTION, ...(carried && { cookies: carried }) });
        assert.deepStrictEqual(await opened.call(({ omega }) => omega.storage.get('attribution')), ATTRIBUTION, 'and the page keeps none');
      });
    }
  });
});
