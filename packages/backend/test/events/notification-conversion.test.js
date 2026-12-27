/**
 * Test: the notification subscribe/unsubscribe events are CANONICAL conversions.
 *
 * Both go through `deliverConversion`, which gives them the catalog's name, the
 * consent gate and the per-provider walk (GA4 only: no ad platform maps a push
 * subscription). The dedupe id is `<event>.<token>`: the doc id IS the push token
 * and the only stable key here, since `owner` is null on an anonymous subscribe
 * and a uid-derived id would collapse every anonymous device onto one.
 *
 * Real handler, omega, ctx and Firestore counter write; the `change` pair is
 * built by hand in the trigger's own shape, so no notification doc has to exist.
 */
const { loadHandler } = require('../../dist/omega/libraries/load-handler.js');
const onWrite = loadHandler(require.resolve('../../dist/omega/events/firestore/notifications/on-write.js'));
const assert = require('node:assert/strict');
const { describe, test, captureConsole, happensWithin } = require('@omega.js/backend/test');
const Context = require('../../dist/omega/context.js');
const { User } = require('../../dist/omega/helpers/account.js');
const { ownFirestore } = require('../lib/_own-firestore.js');
const { ownOmega, ownContext, render } = require('../lib/_own-omega.js');
const { assertNoneHolds } = require('../lib/_request-lines.js');

const TOKEN = '_test-notification-conversion-token';
const OWNER = '_test-notification-owner';

// What a person answered about tracking, as the browser hands it on
const GRANTED = { analytics: true, marketing: true, region: 'opt-in', version: 1 };
const REFUSED = { analytics: false, marketing: false, region: 'opt-in', version: 1 };

const EVENT_CONTEXT = {
  resource: { service: 'firestore.googleapis.com' },
  params: { token: TOKEN },
};

/** A subscription doc, with the answer of the device's own person where one is named. */
function subscriptionDoc({ owner = null, trackingConsent } = {}) {
  return {
    token: TOKEN,
    owner: owner,
    tags: ['general'],
    context: { client: {} },
    ...(trackingConsent && { trackingConsent }),
  };
}

/** The key of an event as its delivery line shows it: the event, then the end of the token. */
const keyedOnTheToken = (event) => new RegExp(`\\(event_id=${event}\\.\\S*${TOKEN.slice(-8)}\\)`);

/** An instance on a Firestore of the case's own, `account` the subscriber's record in it. */
async function backendWith(account) {
  const { admin } = await ownFirestore({ docs: account ? { [`users/${OWNER}`]: account } : {} });

  return ownOmega({ admin });
}

/** The Change pair the Firestore trigger hands the handler. */
function change({ before, after }) {
  return {
    before: { data: () => before },
    after: { data: () => after },
  };
}

/** Run the real handler for one change pair in case `t`; hand back its delivery lines. */
async function runHandler(t, { omega, before, after }) {
  const ctx = new Context(omega, {}, { functionName: 'omega_notificationsOnWrite' });
  const admin = omega.firebase.admin;

  const calls = captureConsole(t, ['log', 'debug', 'error'], { raw: true });
  await onWrite({
    omega: omega,
    ctx: ctx,
    change: change({ before: before, after: after }),
    context: EVENT_CONTEXT,
  });

  const delivery = calls.log
    .map((args) => String(args[1]))
    .filter((line) => line.startsWith('deliverConversion: '));

  return { calls: calls, delivery: delivery };
}

describe('notifications:on-write fires canonical notification conversions', () => {
  test('a-new-subscription-fires-the-canonical-notification-subscribe', async (t) => {
    const { delivery } = await runHandler(t, {
      omega: await backendWith({ trackingConsent: GRANTED }),
      before: undefined,
      after: subscriptionDoc({ owner: OWNER }),
    });

    assert.strictEqual(delivery.length, 1, `expected one conversion delivery, got ${delivery.length}: ${delivery.join(' | ')}`);
    assert.strictEqual(delivery[0].startsWith('deliverConversion: notification_subscribe →'), true, `the canonical catalog name, not the hyphenated invention: ${delivery[0]}`);
    assert.match(delivery[0], keyedOnTheToken('notification_subscribe'), 'the token is the stable per-doc key');

    // GA4 only: no ad platform maps a push subscription, and an unmapped
    // provider is a decision the catalog makes, not an event to invent.
    for (const provider of ['meta', 'tiktok']) {
      assert.strictEqual(delivery[0].includes(`${provider} skipped (no mapping)`), true, `${provider} has no mapping for this event: ${delivery[0]}`);
    }
  });

  test('a-deleted-subscription-fires-the-canonical-notification-unsubscribe', async (t) => {
    const { delivery } = await runHandler(t, {
      omega: await backendWith({ trackingConsent: GRANTED }),
      before: subscriptionDoc({ owner: OWNER }),
      after: undefined,
    });

    assert.strictEqual(delivery.length, 1, `expected one conversion delivery, got ${delivery.length}: ${delivery.join(' | ')}`);
    assert.strictEqual(delivery[0].startsWith('deliverConversion: notification_unsubscribe →'), true, `the canonical catalog name: ${delivery[0]}`);
    assert.match(delivery[0], keyedOnTheToken('notification_unsubscribe'), 'the token keys the unsubscribe too');
  });

  test('an-update-fires-nothing', async (t) => {
    // Re-tagging a device is not a subscription event. The handler returns
    // at its update branch, before any tracking.
    const { delivery } = await runHandler(t, {
      omega: await backendWith({ trackingConsent: GRANTED }),
      before: subscriptionDoc(),
      after: subscriptionDoc({ owner: OWNER }),
    });

    assert.strictEqual(delivery.length, 0, `an update must fire no conversion: ${delivery.join(' | ')}`);
  });

  test('an-anonymous-subscribe-fires-on-the-answer-of-its-own-record-and-keys-on-the-token', async (t) => {
    // `owner: null` is the anonymous-subscribe shape the rules explicitly
    // allow. There is no uid to key on and no identity to match, which is
    // exactly why the doc id is the id.
    const { delivery } = await runHandler(t, {
      omega: await backendWith(),
      before: undefined,
      after: subscriptionDoc({ trackingConsent: GRANTED }),
    });

    assert.strictEqual(delivery.length, 1, `an anonymous device is still a subscription: ${delivery.join(' | ')}`);
    assert.match(delivery[0], keyedOnTheToken('notification_subscribe'));
  });
});

describe('notifications:on-write says what became of a subscription', () => {
  // Words nothing but the record holds
  const DOC = { ...subscriptionDoc({ owner: OWNER, trackingConsent: GRANTED }), tags: ['tag-of-the-device'], context: { client: { userAgent: 'browser-of-the-device' } } };
  const WRITES = {
    create: { before: undefined, after: DOC },
    delete: { before: DOC, after: undefined },
  };

  for (const [write, pair] of Object.entries(WRITES)) {
    test(`a ${write}: on one line, by the end of its token, and no normal line holds the record`, async (t) => {
      const { calls } = await runHandler(t, { omega: await backendWith(), ...pair });
      const lines = [...calls.log, ...calls.error].map((args) => args.map(render).join(' '));

      assert.deepStrictEqual(
        lines.filter((line) => line.includes('Notification subscription')).map((line) => line.slice(line.indexOf('Notification subscription'))),
        [`Notification subscription ${write}: …${TOKEN.slice(-8)}`],
      );
      assertNoneHolds(lines, [TOKEN, 'tag-of-the-device', 'browser-of-the-device']);
    });
  }
});

describe('notifications:on-write follows what the person answered about tracking', () => {
  const WRITES = [
    ['a new subscription', (doc) => ({ after: doc })],
    ['a deleted one', (doc) => ({ before: doc })],
  ];

  const REFUSALS = [
    ['the account', { trackingConsent: REFUSED }, { owner: OWNER }],
    ['the device', { trackingConsent: GRANTED }, { owner: OWNER, trackingConsent: REFUSED }],
    ['the account of a device that had said yes', { trackingConsent: REFUSED }, { owner: OWNER, trackingConsent: GRANTED }],
  ];

  const UNANSWERED = [
    ['an account with no answer stored', {}, { owner: OWNER }],
    ['an account with the empty answer it is born with', { trackingConsent: new User({}).toJSON().trackingConsent }, { owner: OWNER }],
    ['an account that is gone', undefined, { owner: OWNER }],
    ['a signed-out device with no answer', undefined, {}],
  ];

  for (const [write, pairOf] of WRITES) {
    for (const [who, account, doc] of REFUSALS) {
      test(`${write} reaches no platform where ${who} refused`, async (t) => {
        const { delivery } = await runHandler(t, { omega: await backendWith(account), ...pairOf(subscriptionDoc(doc)) });

        assert.strictEqual(delivery.length, 1, delivery.join(' | '));
        assert.ok(delivery[0].includes('google skipped (consent: analytics)'), delivery[0]);
      });
    }

    for (const [who, account, doc] of UNANSWERED) {
      test(`${write} of ${who} is not sent: nobody said yes`, async (t) => {
        const { delivery } = await runHandler(t, { omega: await backendWith(account), ...pairOf(subscriptionDoc(doc)) });

        assert.deepStrictEqual(delivery, []);
      });
    }
  }
});

describe('notifications:on-write waits for the platform', () => {
  const doc = subscriptionDoc({ trackingConsent: GRANTED });

  for (const [what, pair] of [['a new subscription', { after: doc }], ['a deleted one', { before: doc }]]) {
    test(`the function of ${what} ends only once Google has answered`, async (t) => {
      // Production alone reaches a platform. Google is a cloud, so its one call is answered here
      const { admin } = await ownFirestore();
      const omega = ownOmega({ admin, env: { OMEGA_ENVIRONMENT: 'production', GCLOUD_PROJECT: undefined } });
      const { ctx } = ownContext(omega);
      const asked = Promise.withResolvers();
      const answered = Promise.withResolvers();
      ctx.analytics.forUser = () => ({
        event: () => {
          asked.resolve();
          return { sending: answered.promise };
        },
      });
      let ended = false;

      const running = onWrite({ omega, ctx, change: change(pair), context: EVENT_CONTEXT }).then(() => { ended = true; });
      await asked.promise;
      const endedEarly = await happensWithin(t, () => assert.ok(ended), { timeout: 250, interval: 1 });
      answered.resolve();
      await running;

      assert.strictEqual(endedEarly, false, 'a function that ends first may be stopped with its request on the way');
    });
  }
});
