/**
 * An abandoned-cart reminder is never sent twice, and one whose send fails is not lost: the
 * cart moves to its next reminder before the email goes out, and back when it does not. So a
 * cart whose move cannot be written gets no reminder in that run, and the next run sends the
 * one it owes.
 *
 * The real sweep on a real instance over a project of the case's own on the emulator. Each
 * reminder runs the real mailer up to the capture, but where a case has the mail service down.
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
const LAST = REMINDER_DELAYS.length - 1;
const HOUR = 60 * 60;

const nowUNIX = () => Math.floor(Date.now() / 1000);

/**
 * A shopper with one cart whose reminder is due.
 * @param {object} [fields] - The cart's, over a monthly Premium one that got no reminder yet
 * @returns {Promise<object>} The project's `admin`, `cart()`, the stored cart, `run()`, one run of the sweep,
 *   `mail`, whose `send` a case may replace, `sent`, what went to the mailer, `statuses()` and `said()`, the log
 */
async function dueCart(fields = {}) {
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
        nextReminderAt: nowUNIX() - 5,
        ...fields,
      },
      [`users/${UID}`]: { auth: { uid: UID, email: 'shopper@test.dev' }, subscription: { product: { id: 'basic' }, status: 'active' } },
    },
    authUids: [UID],
  });
  const { omega, ctx, logs, sent, statuses } = ownMailer({ config: CONFIG, admin });

  return {
    admin,
    mail: ctx.email,
    sent,
    statuses,
    cart: () => read(CART_PATH),
    run: () => sweep({ omega, ctx, context: {} }),
    said: () => `the sweep logged: ${logs.join(' | ').slice(0, 3000)}`,
  };
}

/** The mail service down until the function it answers is called. */
function downUntil(mail) {
  const { send } = mail;
  mail.send = async () => { throw new Error('the mail service is down'); };

  return () => { mail.send = send; };
}

describe('Abandoned-cart sweep: a reminder is sent once', () => {
  test('a cart whose move to its next reminder cannot be written gets no reminder in that run', async () => {
    const { admin, cart, run, sent, statuses, said } = await dueCart();
    const fault = { on: true };
    failWrites(admin, (docPath) => fault.on && docPath === CART_PATH);

    await run();

    assert.strictEqual(sent.length, 0, `no reminder goes out for a cart that could not move on; ${said()}`);
    assert.strictEqual((await cart()).reminderIndex, 0, 'the cart is where it was');

    fault.on = false;
    await run();

    assert.strictEqual(sent.length, 1, `the next run sends the reminder it owes; ${said()}`);
    assert.ok((await statuses()).every((status) => status === 'captured'), 'built and rendered whole');
  });

  test('a sent first reminder moves the cart to the second step of the shared schedule', async () => {
    const { cart, run, sent, said } = await dueCart();
    const startedUNIX = nowUNIX();

    await run();

    const endedUNIX = Math.ceil(Date.now() / 1000);
    const { reminderIndex, nextReminderAt } = await cart();

    assert.strictEqual(sent.length, 1, `the first reminder goes out; ${said()}`);
    assert.strictEqual(reminderIndex, 1, 'the cart is at its second reminder');
    assert.ok(
      nextReminderAt >= startedUNIX + REMINDER_DELAYS[1] && nextReminderAt <= endedUNIX + REMINDER_DELAYS[1],
      `the second reminder is due REMINDER_DELAYS[1] (${REMINDER_DELAYS[1]}s) after the run, got ${nextReminderAt} for a run between ${startedUNIX} and ${endedUNIX}`,
    );
  });

  test('the last reminder is sent once and leaves the cart exhausted', async () => {
    const { cart, run, sent, said } = await dueCart({ reminderIndex: LAST });

    await run();
    await run();

    assert.strictEqual(sent.length, 1, `the last reminder goes out once; ${said()}`);
    assert.strictEqual((await cart()).status, 'exhausted', 'a run of reminders that ended is final, never a purchase\'s close the browser may restart');
  });
});

describe('Abandoned-cart sweep: a reminder whose send fails', () => {
  for (const [which, reminderIndex, after] of [['the first', 0, { status: 'pending', reminderIndex: 1 }], ['the last', LAST, { status: 'exhausted', reminderIndex: LAST }]]) {
    test(`is sent by the next run, and by no other: ${which}`, async () => {
      const { mail, cart, run, sent, said } = await dueCart({ reminderIndex });
      const stands = async () => {
        const stored = await cart();
        return { status: stored.status, reminderIndex: stored.reminderIndex };
      };
      const up = downUntil(mail);

      await run();
      const whileDown = await stands();
      up();
      await run();
      await run();

      assert.deepStrictEqual(whileDown, { status: 'pending', reminderIndex }, `the cart is back where it was; ${said()}`);
      assert.strictEqual(sent.length, 1, said());
      assert.deepStrictEqual(await stands(), after);
    });
  }

  test('is left out an hour after it was due, and the cart waits for its next one', async () => {
    const { mail, cart, run, said } = await dueCart({ nextReminderAt: nowUNIX() - HOUR });
    downUntil(mail);

    await run();

    const { reminderIndex, nextReminderAt } = await cart();
    assert.strictEqual(reminderIndex, 1, said());
    assert.ok(nextReminderAt > nowUNIX(), 'and is not due yet');
  });

  test('changes nothing of a cart that was bought while it was on its way', async () => {
    const { admin, mail, cart, run, said } = await dueCart();
    mail.send = async () => {
      await admin.firestore().doc(CART_PATH).update({ status: 'completed' });
      throw new Error('the mail service is down');
    };

    await run();

    assert.strictEqual((await cart()).status, 'completed', said());
  });
});
