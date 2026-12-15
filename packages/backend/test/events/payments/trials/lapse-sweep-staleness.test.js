/**
 * Test: the trial-lapse sweep never writes over a newer webhook
 *
 * Two traps in the sweep's freshness guard: the write stamp is a whole SECOND, so
 * an EQUAL stamp must count as newer; and a bare read then a separate `set` would
 * clobber a webhook landing between them, so both sit in one transaction.
 *
 * The real sweep runs over a project of the case's own on the emulator, whose lock
 * on a document a transaction read is the real one. A case only picks the instant
 * the webhook's write goes out. The happy paths are lapse-sweep.test.js's.
 */
const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const sweep = loadHandler(require.resolve('../../../../dist/omega/events/cron/daily/trial-lapse-sweep.js'));
const { isNewerThanSweep } = require('../../../../dist/omega/events/cron/helpers/trial-lapse-sweep.js');
const { CONFIG } = require('../../../lib/_webhook-harness.js');
const { ownFirestore } = require('../../../lib/_own-firestore.js');
const { ownOmega, ownContext } = require('../../../lib/_own-omega.js');
const { aroundReads } =require('../../../lib/_firestore-faults.js');
const assert = require('node:assert/strict');
const { setTimeout: sleep } = require('node:timers/promises');
const { describe, test } = require('@omega.js/backend/test');

const DAY = 24 * 60 * 60;

// How long the sweep is held for a webhook's write to land: ample with no lock in its way
const LANDS_WITHIN_MS = 500;

const UID = '_test-sweep-staleness-uid';
const RESOURCE_ID = '_test-sweep-staleness-sub';

/** A `$timestamp` pair from a UNIX second */
function stamp(unix) {
  return { timestamp: new Date(unix * 1000).toISOString(), timestampUNIX: unix };
}

/**
 * A candidate the sweep will select and decide to LAPSE: its trial ended 5 days ago
 * (inside the window, past the grace), it is still active on a paid product, and the
 * provider has no record of the subscription (no payments-orders doc to answer from).
 */
function candidate(extraSubscription = {}) {
  const expiredUNIX = Math.floor(Date.now() / 1000) - 5 * DAY;

  return {
    subscription: {
      product: { id: 'premium', name: 'Premium' },
      status: 'active',
      expires: stamp(expiredUNIX),
      trial: { claimed: true, expires: stamp(expiredUNIX) },
      cancellation: { pending: false },
      payment: { provider: 'test', orderId: null, resourceId: RESOURCE_ID, frequency: 'monthly', price: 4.99 },
      ...extraSubscription,
    },
  };
}

/**
 * What the webhook pipeline writes when it converts the trial itself: the term
 * moved out past the trial end, and the write is stamped.
 */
function convertTrial(admin) {
  return admin.firestore().doc(`users/${UID}`).set({
    subscription: {
      status: 'active',
      product: { id: 'premium', name: 'Premium' },
      expires: stamp(Math.floor(Date.now() / 1000) + 25 * DAY),
      payment: { updatedBy: { date: stamp(Math.floor(Date.now() / 1000) + 5) } },
    },
  }, { merge: true });
}

/**
 * Run the real sweep over one candidate in a project of the case's own
 *
 * @param {function} [hooksFor] - Given the admin, the `aroundReads` hooks of the sweep's own re-read
 * @returns {Promise<{ read: function, logs: string[] }>} `read` answers the user document as it stands
 */
async function runSweep(hooksFor) {
  const own = await ownFirestore({ docs: { [`users/${UID}`]: candidate() }, authUids: [UID] });

  if (hooksFor) aroundReads(own.admin, hooksFor(own.admin));

  const omega = ownOmega({ config: CONFIG, admin: own.admin });
  const { ctx, logs } = ownContext(omega);

  await sweep({ omega, ctx, context: {} });

  return { read: () => own.read(`users/${UID}`), logs };
}

describe('Trial-lapse sweep: the staleness guard and its write are one transaction', () => {
  test('a-write-in-the-same-second-as-the-read-counts-as-newer', async () => {
    // The guard's whole predicate, at the resolution the stamps actually carry.
    // A strict `>` answers false on the equal case, so the sweep would call a
    // webhook from its own second "older" and write over it.
    assert.strictEqual(isNewerThanSweep(1000, 1000), true, 'a write inside the sweep read\'s own second is NEWER, not older');
    assert.strictEqual(isNewerThanSweep(1001, 1000), true, 'a later write is newer');
    assert.strictEqual(isNewerThanSweep(999, 1000), false, 'a write from before the read is genuinely older');
    assert.strictEqual(isNewerThanSweep(0, 1000), false, 'a subscription nobody has stamped is not newer');
    assert.strictEqual(isNewerThanSweep(undefined, 1000), false, 'an unstamped subscription reads as 0, not NaN');
  });

  test('an-uncontended-candidate-still-lapses', async () => {
    const { read } = await runSweep();
    const swept = await read();

    assert.strictEqual(swept.subscription.trial.outcome, 'lapsed', 'the provider has no such subscription, so the trial lapsed');
    assert.strictEqual(swept.subscription.status, 'cancelled', 'a lapsed trial ends cancelled');
    assert.strictEqual(swept.subscription.product.id, 'basic', 'a lapsed trial ends on basic');
  });

  test('a-webhook-landing-before-the-re-read-is-what-the-guard-skips-on', async () => {
    // The sweep picked its candidates, and the provider's own trial-end webhook
    // commits while it asks the provider: the re-read is what sees it.
    let landed = false;

    const { read, logs } = await runSweep((admin) => ({
      before: async (path) => {
        if (landed || path !== `users/${UID}`) return;
        landed = true;
        await convertTrial(admin);
      },
    }));
    const swept = await read();

    assert.ok(landed, 'the contending write must actually have run, otherwise this proves nothing');
    assert.strictEqual(swept.subscription.status, 'active', 'the webhook\'s state survives: the subscriber is still active');
    assert.strictEqual(swept.subscription.product.id, 'premium', 'the webhook\'s product survives: the sweep did not reset it to basic');
    assert.strictEqual(swept.subscription.trial.outcome, undefined, 'and no lapse was stamped over it');
    assert.ok(logs.some((line) => line.includes('a newer subscription write landed')), `the sweep must SAY it skipped on staleness, got: ${logs.join(' | ')}`);
  });

  test('a-webhook-landing-between-the-guard-and-the-write-is-never-clobbered', async () => {
    // The window the transaction closes: the webhook's write goes out after the
    // re-read and before the sweep's own. The transaction's lock holds it back
    // until the sweep commits; with no transaction it would land first and lose.
    let webhook = null;

    const { read } = await runSweep((admin) => ({
      after: async (path) => {
        if (webhook || path !== `users/${UID}`) return;
        webhook = convertTrial(admin);
        await Promise.race([webhook, sleep(LANDS_WITHIN_MS)]);
      },
    }));

    assert.ok(webhook, 'the contending write must actually have run, otherwise this proves nothing');
    await webhook;
    const swept = await read();

    assert.strictEqual(swept.subscription.status, 'active', 'the webhook\'s state survives: the subscriber is still active');
    assert.strictEqual(swept.subscription.product.id, 'premium', 'the webhook\'s product survives: the sweep did not reset it to basic');
  });
});
