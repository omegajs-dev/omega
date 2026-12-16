/**
 * /payment/checkout: a revisit never restarts a buyer's abandoned-cart reminders.
 *
 * Every reminder email links back to the checkout, so a page that wrote a fresh cart
 * on each load would send the whole run of reminders again on every click. The page
 * reads the cart first: an open one only learns which product it names now, and only
 * a cart a purchase closed starts over.
 *
 * Everything below drives the REAL page through test/lib/checkout-boot.js. The cart is
 * Firestore's, a cloud, so the case stands its documents in and reads them back.
 */
const assert = require('node:assert/strict');
const { describe, test, SPAWN_TIMEOUT } = require('@omega.js/web/test');

const { bootCheckout } = require('../../lib/checkout-boot.js');

// The buyer checkout-boot.js signs in.
const CART = 'payments-carts/u1';

/** The cart the backend has moved along: `fields` over a pending one on another product, two reminders in */
function storedCart(fields = {}) {
  return {
    id: 'u1',
    owner: 'u1',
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

/** The cart once the page has written it, the product it opened named on it */
async function cartAfterLoad(t, carts) {
  return t.waitFor(async () => {
    const cart = (await carts())[CART];
    assert.strictEqual(cart?.productId, 'premium', 'the page has written the product it opened');
    return cart;
  }, { timeout: SPAWN_TIMEOUT });
}

describe('checkout-abandoned-cart', () => {
  test('a revisit to an open cart keeps its reminders and names the product just opened', async (t) => {
    const { carts } = await bootCheckout(t, { search: '?product=premium&frequency=monthly', carts: { [CART]: storedCart() } });
    const cart = await cartAfterLoad(t, carts);

    assert.strictEqual(cart.reminderIndex, 2, 'the run of reminders stays where the backend left it');
    assert.strictEqual(cart.nextReminderAt, 1900000000, 'and so does the next one\'s time');
    assert.strictEqual(cart.status, 'pending', 'the cart is still open');
    assert.strictEqual(cart.type, 'subscription', 'it names what the product is');
    assert.strictEqual(cart.frequency, 'monthly', 'and the cadence just picked');
  });

  test('a cart a purchase closed starts over as a new cart', async (t) => {
    const { carts } = await bootCheckout(t, { carts: { [CART]: storedCart({ status: 'completed', reminderIndex: 3 }) } });
    const cart = await cartAfterLoad(t, carts);

    assert.strictEqual(cart.status, 'pending', 'the cart is open again');
    assert.strictEqual(cart.reminderIndex, 0, 'at its first reminder');
    assert.strictEqual(cart.owner, 'u1', 'owned by the buyer');
  });
});
