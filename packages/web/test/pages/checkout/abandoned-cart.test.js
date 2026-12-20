/**
 * /payment/checkout: a revisit never restarts a buyer's abandoned-cart reminders.
 *
 * Every reminder email links back to the checkout, so a page that wrote a fresh cart
 * on each load would send the whole run of reminders again on every click. The page
 * reads the cart first: an open one only learns which product it names now, and only
 * a cart a purchase closed starts over, its first reminder the shared schedule's first step.
 *
 * The REAL page through test/lib/checkout-boot.js, on Firestore and Auth emulators of
 * the suite's own under the framework's real Firestore rules. Each case signs up a buyer
 * of its own, seeds the buyer's cart when it gives one, and reads it back as the emulator holds it.
 */
const assert = require('node:assert/strict');
const { startFirebase } = require('../../../dist/vendor/devkit/test/firebase-emulator.js');
const { REMINDER_DELAYS } = require('@omega.js/client/modules/abandoned-cart.js');
const { describe, test, before, after, needs, SPAWN_TIMEOUT } = require('@omega.js/web/test');

const { bootCheckout } = require('../../lib/checkout-boot.js');
const { RULES_SKIP, frameworkRules } = require('../../lib/framework-rules.js');


/** <buyer>'s cart as the backend has moved it along: `fields` over a pending one on another product, two reminders in */
function storedCart({ uid }, fields = {}) {
  return {
    id: uid,
    owner: uid,
    status: 'pending',
    productId: 'launch-kit',
    type: 'one-time',
    frequency: 'once',
    reminderIndex: 2,
    nextReminderAt: 1900000000,
    metadata: { created: { timestamp: '2030-03-17T17:46:40.000Z', timestampUNIX: 1900000000 }, updated: { timestamp: '2030-03-17T17:46:40.000Z', timestampUNIX: 1900000000 } },
    ...fields,
  };
}

describe('checkout-abandoned-cart', { skip: RULES_SKIP || needs('firebase', 'java') }, () => {
  let firebase;

  before(async () => {
    firebase = await startFirebase({ projectId: 'demo-omega-web-abandoned-cart', prefix: 'omega-web-abandoned-cart-', rules: frameworkRules() });
  });
  after(() => firebase?.stop());

  /**
   * A buyer of the case's own whose cart holds <fields> over storedCart, or who has no cart when <fields> is null,
   * on a checkout opened at <search>
   * @returns {Promise<{buyer: object, cart: () => Promise<object>}>} `cart()` waits for the page to name premium, then answers the cart
   */
  async function checkoutOver(t, fields, search) {
    const buyer = await firebase.account();
    if (fields !== null) await firebase.seed(`payments-carts/${buyer.uid}`, storedCart(buyer, fields));
    await bootCheckout(t, { firebase, buyer, ...(search ? { search } : {}) });

    const cart = () => t.waitFor(async () => {
      const now = await firebase.read(`payments-carts/${buyer.uid}`);
      assert.strictEqual(now?.productId, 'premium', 'the page has written the product it opened');
      return now;
    }, { timeout: SPAWN_TIMEOUT });

    return { buyer, cart };
  }

  test('a revisit to an open cart keeps its reminders and names the product just opened', async (t) => {
    const { cart: written } = await checkoutOver(t, {}, '?product=premium&frequency=monthly');
    const cart = await written();

    assert.strictEqual(cart.type, 'subscription', 'it names what the product is');
    assert.strictEqual(cart.frequency, 'monthly', 'and the cadence just picked');
    assert.strictEqual(cart.status, 'pending', 'the cart is still open');
    assert.strictEqual(cart.reminderIndex, 2, 'the run of reminders stays where the backend left it');
    assert.strictEqual(cart.nextReminderAt, 1900000000, 'and so does the next one\'s time');
  });

  test('a revisit to an open cart changes only productId, type, frequency and metadata.updated', async (t) => {
    const { buyer, cart: written } = await checkoutOver(t, {}, '?product=premium&frequency=monthly');
    const cart = await written();
    const stored = storedCart(buyer);

    assert.notDeepStrictEqual(cart.metadata.updated, stored.metadata.updated, 'the cart says when it was touched');
    assert.deepStrictEqual(
      { ...cart, productId: stored.productId, type: stored.type, frequency: stored.frequency, metadata: { ...cart.metadata, updated: stored.metadata.updated } },
      stored,
      'every other field is the one the backend left',
    );
  });

  test('a cart a purchase closed starts over as a new cart', async (t) => {
    const { buyer, cart: written } = await checkoutOver(t, { status: 'completed', reminderIndex: 3 });
    const cart = await written();

    assert.strictEqual(cart.status, 'pending', 'the cart is open again');
    assert.strictEqual(cart.reminderIndex, 0, 'at its first reminder');
    assert.strictEqual(cart.owner, buyer.uid, 'owned by the buyer');
  });

  test('a buyer\'s first checkout writes a new cart the rules let them create', async (t) => {
    const { buyer, cart: written } = await checkoutOver(t, null, '?product=premium&frequency=monthly');
    const cart = await written();

    assert.strictEqual(cart.status, 'pending', 'the cart is open');
    assert.strictEqual(cart.reminderIndex, 0, 'at its first reminder');
    assert.strictEqual(cart.owner, buyer.uid, 'owned by the buyer');
    assert.strictEqual(cart.type, 'subscription', 'it names what the product is');
    assert.strictEqual(cart.frequency, 'monthly', 'and the cadence just picked');
    assert.strictEqual(cart.nextReminderAt - cart.metadata.created.timestampUNIX, REMINDER_DELAYS[0], 'its first reminder is the schedule\'s first step');
    assert.strictEqual(cart.metadata.created.timestamp, new Date(cart.metadata.created.timestampUNIX * 1000).toISOString(), 'both halves of its creation name the same second');
  });

  test('a new cart\'s first reminder is the shared schedule\'s first step', async (t) => {
    const { cart: written } = await checkoutOver(t, { status: 'completed', reminderIndex: 3 });
    const cart = await written();

    assert.strictEqual(cart.nextReminderAt - cart.metadata.created.timestampUNIX, REMINDER_DELAYS[0]);
  });
});
