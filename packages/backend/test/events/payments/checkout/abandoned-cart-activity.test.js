/**
 * Test: a cart with checkout activity inside its window is not abandoned.
 *
 * The intent route stamps `lastActivityAt` on the cart when a shopper asks for a
 * provider session. The sweep restarts the current reminder's clock from that touch
 * instead of mailing someone about the cart they are paying for.
 *
 * The real cron on a real instance, over a project of the case's own on the emulator, so the
 * one cart it finds is the case's. Each reminder runs the real mailer up to the capture.
 */
const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const sweep = loadHandler(require.resolve('../../../../dist/omega/events/cron/frequent/abandoned-carts.js'));
const { REMINDER_DELAYS, COLLECTION } = require('@omega.js/client/modules/abandoned-cart.js');
const { CONFIG } = require('../../../lib/_webhook-harness.js');
const { ownFirestore } = require('../../../lib/_own-firestore.js');
const { ownMailer } = require('../../../lib/_own-omega.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const UID = '_test-abandoned-cart-activity-uid';

/** A pending cart whose first reminder is due right now */
function dueCart(extra) {
  const nowUNIX = Math.floor(Date.now() / 1000);

  return {
    id: UID,
    owner: UID,
    status: 'pending',
    productId: 'premium',
    type: 'subscription',
    frequency: 'monthly',
    reminderIndex: 0,
    nextReminderAt: nowUNIX - 5,
    ...(extra || {}),
  };
}

/**
 * Run the real sweep over one seeded cart
 *
 * @param {object} cart - The payments-carts document
 * @returns {Promise<{ swept: object, logs: string[], sent: object[] }>} `swept` is the cart as the sweep left it
 */
async function runSweep(cart) {
  const { admin, read } = await ownFirestore({
    docs: {
      [`${COLLECTION}/${UID}`]: cart,
      [`users/${UID}`]: { auth: { uid: UID, email: 'shopper@test.dev' }, subscription: { product: { id: 'basic' }, status: 'active' } },
    },
    authUids: [UID],
  });

  const { omega, ctx, logs, sent, statuses } = ownMailer({ config: CONFIG, admin });

  await sweep({ omega, ctx, context: {} });

  assert.ok((await statuses()).every((status) => status === 'captured'), `every reminder is built and rendered whole: ${logs.join(' | ')}`);

  return { swept: await read(`${COLLECTION}/${UID}`), logs, sent };
}

describe('Abandoned-cart sweep: checkout activity inside the window defers the reminder', () => {
  test('a-cart-whose-checkout-just-started-is-never-mailed', async () => {
    const nowUNIX = Math.floor(Date.now() / 1000);

    // The shopper asked for a session a minute ago and is at the provider's
    // page right now, which is exactly the state that got mailed.
    const { swept: cart, sent, logs } = await runSweep(dueCart({ lastActivityAt: nowUNIX - 60 }));

    assert.strictEqual(sent.length, 0, `A shopper mid-checkout owes no nudge, got ${sent.length}: ${logs.join(' | ')}`);

    assert.strictEqual(cart.status, 'pending', 'The cart is still open: deferring is not completing it');
    assert.strictEqual(cart.reminderIndex, 0, 'And it did not spend a reminder it never sent');
    assert.strictEqual(cart.nextReminderAt, (nowUNIX - 60) + REMINDER_DELAYS[0], 'The reminder clock restarts from the activity, so the same window is measured from the last touch');
  });

  test('a-cart-whose-activity-has-gone-quiet-is-still-mailed', async () => {
    const nowUNIX = Math.floor(Date.now() / 1000);

    // A checkout started and went nowhere: past the window, this IS the
    // abandonment the sweep exists for.
    const { sent } = await runSweep(dueCart({ lastActivityAt: nowUNIX - REMINDER_DELAYS[0] - 60 }));

    assert.strictEqual(sent.length, 1, `A cart quiet longer than the window is abandoned, got ${sent.length}`);
    assert.strictEqual(sent[0].data.content.event, 'abandoned-cart', 'And it is the abandoned-cart mail that goes out');
  });

  test('a-cart-deferred-advanced-or-closed-is-stamped-with-one-whole-second', async () => {
    const nowUNIX = Math.floor(Date.now() / 1000);

    for (const [status, cart] of [
      ['pending', dueCart({ lastActivityAt: nowUNIX - 60 })],
      ['pending', dueCart()],
      ['exhausted', dueCart({ reminderIndex: REMINDER_DELAYS.length - 1 })],
    ]) {
      const { swept } = await runSweep(cart);
      const { timestamp, timestampUNIX } = swept.metadata.updated;

      assert.strictEqual(swept.status, status);
      assert.ok(timestampUNIX >= nowUNIX, `stamped by this run: ${timestampUNIX}`);
      assert.strictEqual(timestamp, new Date(timestampUNIX * 1000).toISOString(), 'both halves name the same second');
    }
  });

  test('a-cart-that-never-reached-a-checkout-is-mailed-as-before', async () => {
    // Every cart written before this stamp existed carries no activity at
    // all: the sweep must read that as "nothing happened", not as "just now"
    const { sent } = await runSweep(dueCart());

    assert.strictEqual(sent.length, 1, `An untouched cart is the ordinary abandoned one, got ${sent.length}`);
  });
});
