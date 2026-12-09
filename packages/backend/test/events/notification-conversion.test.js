/**
 * Test: the notification subscribe/unsubscribe events are CANONICAL conversions
 * ([#328](https://github.com/Omega-JS-Stack/omega/issues/328)).
 *
 * The handler used to reach `Analytics(...).event()` directly with
 * hyphenated names of its own invention — `notification-subscribe` and
 * `notification-unsubscribe`, which appear in no catalog and therefore in no
 * other surface's vocabulary. Both now go through `deliverConversion`, which is
 * what gives them the three things the raw call had none of: the catalog's
 * name, the consent gate, and the per-provider walk (GA4 only, by catalog
 * design — no ad platform maps a push subscription).
 *
 * THE DEDUPE ID IS `<event>.<token>`. The doc id IS the push token, and it is
 * the only stable key this doc has: `owner` is null on an anonymous subscribe,
 * so a uid-derived id would collapse every anonymous device onto one id.
 *
 * Real handler, real omega, real ctx, real Firestore counter write. The
 * `change` pair is built by hand — the trigger's own shape — so no notification
 * doc has to exist for the branch under test.
 */
const { loadHandler } = require('../../dist/omega/libraries/load-handler.js');
const onWrite = loadHandler(require.resolve('../../dist/omega/events/firestore/notifications/on-write.js'));
const assert = require('node:assert/strict');
const { describe, test, emulator, captureConsole } = require('@omega.js/backend/test');
const Context = require('../../dist/omega/context.js');

const TOKEN = '_test-notification-conversion-token';

const EVENT_CONTEXT = {
  resource: { service: 'firestore.googleapis.com' },
  params: { token: TOKEN },
};

// A subscription doc in the shape the client writes it.
function subscriptionDoc({ owner = null, attribution } = {}) {
  return {
    token: TOKEN,
    owner: owner,
    tags: ['general'],
    attribution: attribution,
    context: { client: {} },
  };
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
    const { omega } = await emulator();
    const { delivery } = await runHandler(t, {
      omega: omega,
      before: undefined,
      after: subscriptionDoc({ owner: '_test-notification-owner' }),
    });

    assert.strictEqual(delivery.length, 1, `expected one conversion delivery, got ${delivery.length}: ${delivery.join(' | ')}`);
    assert.strictEqual(delivery[0].startsWith('deliverConversion: notification_subscribe →'), true, `the canonical catalog name, not the hyphenated invention: ${delivery[0]}`);
    assert.strictEqual(delivery[0].includes(`(event_id=notification_subscribe.${TOKEN})`), true, `the token is the stable per-doc key: ${delivery[0]}`);

    // GA4 only: no ad platform maps a push subscription, and an unmapped
    // provider is a decision the catalog makes, not an event to invent.
    for (const provider of ['meta', 'tiktok']) {
      assert.strictEqual(delivery[0].includes(`${provider} skipped (no mapping)`), true, `${provider} has no mapping for this event: ${delivery[0]}`);
    }
  });

  test('a-deleted-subscription-fires-the-canonical-notification-unsubscribe', async (t) => {
    const { omega } = await emulator();
    const { delivery } = await runHandler(t, {
      omega: omega,
      before: subscriptionDoc({ owner: '_test-notification-owner' }),
      after: undefined,
    });

    assert.strictEqual(delivery.length, 1, `expected one conversion delivery, got ${delivery.length}: ${delivery.join(' | ')}`);
    assert.strictEqual(delivery[0].startsWith('deliverConversion: notification_unsubscribe →'), true, `the canonical catalog name: ${delivery[0]}`);
    assert.strictEqual(delivery[0].includes(`(event_id=notification_unsubscribe.${TOKEN})`), true, `the token keys the unsubscribe too: ${delivery[0]}`);
  });

  test('an-update-fires-nothing', async (t) => {
    const { omega } = await emulator();
    // Re-tagging a device is not a subscription event. The handler returns
    // at its update branch, before any tracking.
    const { delivery } = await runHandler(t, {
      omega: omega,
      before: subscriptionDoc(),
      after: subscriptionDoc({ owner: '_test-notification-owner' }),
    });

    assert.strictEqual(delivery.length, 0, `an update must fire no conversion: ${delivery.join(' | ')}`);
  });

  test('an-anonymous-subscribe-still-fires-and-still-keys-on-the-token', async (t) => {
    const { omega } = await emulator();
    // `owner: null` is the anonymous-subscribe shape the rules explicitly
    // allow. There is no uid to key on and no identity to match, which is
    // exactly why the doc id is the id.
    const { delivery } = await runHandler(t, {
      omega: omega,
      before: undefined,
      after: subscriptionDoc({ owner: null }),
    });

    assert.strictEqual(delivery.length, 1, `an anonymous device is still a subscription: ${delivery.join(' | ')}`);
    assert.strictEqual(delivery[0].includes(`(event_id=notification_subscribe.${TOKEN})`), true, delivery[0]);
  });

  test('a-declined-analytics-snapshot-blocks-the-fire', async (t) => {
    const { omega } = await emulator();
    // The gate is the whole point of routing through deliverConversion: a
    // raw analytics call asked nobody anything.
    const doc = subscriptionDoc({ owner: '_test-notification-owner' });
    doc.trackingConsent = { analytics: false, marketing: false, region: 'opt-in', version: 1 };

    const { delivery } = await runHandler(t, { omega: omega, before: undefined, after: doc });

    assert.strictEqual(delivery.length, 1, delivery.join(' | '));
    assert.strictEqual(delivery[0].includes('google skipped (consent: analytics)'), true, `an opted-out device reaches no platform: ${delivery[0]}`);
  });
});
