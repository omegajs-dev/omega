/**
 * A cart naming a product the config does not hold gets no reminder: the cart is
 * written by its owner in the browser, so its `productId` is text the user controls.
 * The sweep logs the unresolved product, closes the cart so the next run passes it
 * by, and mails a cart naming a config product under that product's own name.
 *
 * The real sweep on a real instance over a project of the case's own on the
 * emulator. Each reminder runs the real mailer up to the capture.
 */
const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const sweep = loadHandler(require.resolve('../../../../dist/omega/events/cron/frequent/abandoned-carts.js'));
const { CONFIG } = require('../../../lib/_webhook-harness.js');
const { ownFirestore } = require('../../../lib/_own-firestore.js');
const { ownMailer } = require('../../../lib/_own-omega.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const UID = '_test-abandoned-cart-unknown-product-uid';
const CART_PATH = `payments-carts/${UID}`;

/**
 * A project of the case's own holding one due pending cart naming <productId>, and its owner
 * @param {string} productId - What the cart names
 * @returns {Promise<object>} ownFirestore's `read`, and ownMailer's instance, Context and records
 */
async function dueCartOf(productId) {
  const { admin, read } = await ownFirestore({
    docs: {
      [CART_PATH]: {
        id: UID,
        owner: UID,
        status: 'pending',
        productId,
        type: 'subscription',
        frequency: 'monthly',
        reminderIndex: 0,
        nextReminderAt: Math.floor(Date.now() / 1000) - 5,
      },
      [`users/${UID}`]: { auth: { uid: UID, email: 'shopper@test.dev' }, subscription: { product: { id: 'basic' }, status: 'active' } },
    },
    authUids: [UID],
  });

  return { read, ...ownMailer({ config: CONFIG, admin }) };
}

/** The error lines among <calls> that name the unknown product */
const unresolved = (calls) => calls.filter(({ level, line }) => level === 'error' && line.includes('not-a-product'));

describe('Abandoned-cart sweep: a cart naming no config product', () => {
  test('gets no reminder, is closed as completed, and its product is logged as unresolved', async () => {
    const { read, omega, ctx, calls, logs, sent } = await dueCartOf('not-a-product');

    await sweep({ omega, ctx, context: {} });

    assert.strictEqual(sent.length, 0, `no reminder goes out for a product the config does not hold; the sweep logged: ${logs.join(' | ').slice(0, 3000)}`);
    assert.strictEqual((await read(CART_PATH)).status, 'completed', 'the cart is closed');

    const [error] = unresolved(calls);
    assert.ok(error, `the run logs an error naming the cart's product; the sweep logged: ${logs.join(' | ').slice(0, 3000)}`);
    assert.ok(error.line.includes('UNRESOLVED PRODUCT'), `the error is the unresolved-product one, got: ${error.line}`);
  });

  test('a second run sends nothing for it and logs no error for it', async () => {
    const { omega, ctx, calls, sent } = await dueCartOf('not-a-product');

    await sweep({ omega, ctx, context: {} });
    const firstRun = calls.length;
    await sweep({ omega, ctx, context: {} });

    assert.strictEqual(sent.length, 0, 'no reminder in either run');
    assert.deepStrictEqual(unresolved(calls.slice(firstRun)).map(({ line }) => line), [], 'the closed cart is not logged again');
  });

  test('a cart naming premium is mailed under the config product\'s name', async () => {
    const { omega, ctx, logs, sent, statuses } = await dueCartOf('premium');

    await sweep({ omega, ctx, context: {} });

    assert.strictEqual(sent.length, 1, `one reminder goes out; the sweep logged: ${logs.join(' | ').slice(0, 3000)}`);
    assert.strictEqual(sent[0].subject, `Complete your ${omega.config.brand.name} Premium checkout`);
    assert.ok((await statuses()).every((status) => status === 'captured'), 'built and rendered whole');
  });
});
