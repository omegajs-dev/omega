/**
 * An abandoned-cart reminder is never sent twice: the cart moves to its next
 * reminder before the email goes out, so a cart whose move cannot be written gets
 * no reminder in that run, and the next run sends the one it owes.
 *
 * The real sweep on a real instance over a project of the case's own on the
 * emulator, every write to the cart failing in the first run. Each reminder runs
 * the real mailer up to the capture.
 */
const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const sweep = loadHandler(require.resolve('../../../../dist/omega/events/cron/frequent/abandoned-carts.js'));
const { COLLECTION, REMINDER_DELAYS } = require('@omega.js/client/modules/abandoned-cart.js');
const { CONFIG } = require('../../../lib/_webhook-harness.js');
const { ownFirestore } = require('../../../lib/_own-firestore.js');
const { ownMailer } = require('../../../lib/_own-omega.js');
const { failWrites } = require('../../../lib/_firestore-faults.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const UID = '_test-abandoned-cart-sent-once-uid';
const CART_PATH = `${COLLECTION}/${UID}`;

describe('Abandoned-cart sweep: a reminder is sent once', () => {
  test('a cart whose move to its next reminder cannot be written gets no reminder in that run', async () => {
    const { admin, read } = await ownFirestore({
      docs: {
        [CART_PATH]: {
          id: UID,
          owner: UID,
          status: 'pending',
          productId: 'premium',
          type: 'subscription',
          frequency: 'monthly',
          reminderIndex: 0,
          nextReminderAt: Math.floor(Date.now() / 1000) - 5,
        },
        [`users/${UID}`]: { auth: { uid: UID, email: 'shopper@test.dev' }, subscription: { product: { id: 'basic' }, status: 'active' } },
      },
      authUids: [UID],
    });
    const fault = { on: true };

    failWrites(admin, (docPath) => fault.on && docPath === CART_PATH);

    const { omega, ctx, logs, sent, statuses } = ownMailer({ config: CONFIG, admin });
    const said = () => `the sweep logged: ${logs.join(' | ').slice(0, 3000)}`;

    await sweep({ omega, ctx, context: {} });

    assert.strictEqual(sent.length, 0, `no reminder goes out for a cart that could not move on; ${said()}`);
    assert.strictEqual((await read(CART_PATH)).reminderIndex, 0, 'the cart is where it was');

    fault.on = false;
    await sweep({ omega, ctx, context: {} });

    assert.strictEqual(sent.length, 1, `the next run sends the reminder it owes; ${said()}`);
    assert.ok((await statuses()).every((status) => status === 'captured'), 'built and rendered whole');
  });

  test('a sent first reminder moves the cart to the second step of the shared schedule', async () => {
    const { admin, read } = await ownFirestore({
      docs: {
        [CART_PATH]: {
          id: UID,
          owner: UID,
          status: 'pending',
          productId: 'premium',
          type: 'subscription',
          frequency: 'monthly',
          reminderIndex: 0,
          nextReminderAt: Math.floor(Date.now() / 1000) - 5,
        },
        [`users/${UID}`]: { auth: { uid: UID, email: 'shopper@test.dev' }, subscription: { product: { id: 'basic' }, status: 'active' } },
      },
      authUids: [UID],
    });

    const { omega, ctx, logs, sent } = ownMailer({ config: CONFIG, admin });
    const startedUNIX = Math.floor(Date.now() / 1000);

    await sweep({ omega, ctx, context: {} });

    const endedUNIX = Math.ceil(Date.now() / 1000);
    const cart = await read(CART_PATH);

    assert.strictEqual(sent.length, 1, `the first reminder goes out; the sweep logged: ${logs.join(' | ').slice(0, 3000)}`);
    assert.strictEqual(cart.reminderIndex, 1, 'the cart is at its second reminder');
    assert.ok(
      cart.nextReminderAt >= startedUNIX + REMINDER_DELAYS[1] && cart.nextReminderAt <= endedUNIX + REMINDER_DELAYS[1],
      `the second reminder is due REMINDER_DELAYS[1] (${REMINDER_DELAYS[1]}s) after the run, got ${cart.nextReminderAt} for a run between ${startedUNIX} and ${endedUNIX}`,
    );
  });

  test('the last reminder is sent once and leaves the cart exhausted', async () => {
    const { admin, read } = await ownFirestore({
      docs: {
        [CART_PATH]: {
          id: UID,
          owner: UID,
          status: 'pending',
          productId: 'premium',
          type: 'subscription',
          frequency: 'monthly',
          reminderIndex: REMINDER_DELAYS.length - 1,
          nextReminderAt: Math.floor(Date.now() / 1000) - 5,
        },
        [`users/${UID}`]: { auth: { uid: UID, email: 'shopper@test.dev' }, subscription: { product: { id: 'basic' }, status: 'active' } },
      },
      authUids: [UID],
    });

    const { omega, ctx, logs, sent } = ownMailer({ config: CONFIG, admin });

    await sweep({ omega, ctx, context: {} });
    await sweep({ omega, ctx, context: {} });

    assert.strictEqual(sent.length, 1, `the last reminder goes out once; the sweep logged: ${logs.join(' | ').slice(0, 3000)}`);
    assert.strictEqual((await read(CART_PATH)).status, 'exhausted', 'a run of reminders that ended is final, never a purchase\'s close the browser may restart');
  });
});
