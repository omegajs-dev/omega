/**
 * The abandoned-cart reminders have a switch, on until a brand turns it off. While it is off
 * a cart whose reminder falls due is closed with no mail, so a brand that turns the reminders
 * on again mails nobody about an old cart.
 *
 * The real sweep on real instances over a project of the case's own on the emulator. Each
 * reminder runs the real mailer up to the capture.
 */
const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const sweep = loadHandler(require.resolve('../../../../dist/omega/events/cron/frequent/abandoned-carts.js'));
const { COLLECTION, REMINDER_DELAYS } = require('@omega.js/client/modules/abandoned-cart.js');
const { CONFIG } = require('../../../lib/_webhook-harness.js');
const { ownFirestore } = require('../../../lib/_own-firestore.js');
const { ownMailer } = require('../../../lib/_own-omega.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const UID = '_test-abandoned-cart-switch-uid';

/**
 * A project with one shopper to each cart, a monthly Premium one that is due unless its fields say otherwise.
 * @param {...object} carts - The fields of each
 * @returns {Promise<{ carts: function(): Promise<object[]>, sweepWith: function(object=): Promise<{ sent: object[], logs: string[] }> }>}
 *   `carts()` is each cart as it is stored, in their order; `sweepWith(cartReminders)` one run of the job on
 *   a brand that wrote that section, or no line about it: what went to the mailer, and the log
 */
async function project(...carts) {
  const shoppers = carts.map((fields, index) => ({ uid: `${UID}-${index}`, fields }));
  const { admin, read } = await ownFirestore({
    docs: Object.fromEntries(shoppers.flatMap(({ uid, fields }) => [
      [`${COLLECTION}/${uid}`, {
        id: uid,
        owner: uid,
        status: 'pending',
        productId: 'premium',
        type: 'subscription',
        frequency: 'monthly',
        reminderIndex: 0,
        nextReminderAt: Math.floor(Date.now() / 1000) - 5,
        ...fields,
      }],
      [`users/${uid}`, { auth: { uid, email: `${uid}@test.dev` }, subscription: { product: { id: 'basic' }, status: 'active' } }],
    ])),
    authUids: shoppers.map(({ uid }) => uid),
  });

  return {
    carts: () => Promise.all(shoppers.map(({ uid }) => read(`${COLLECTION}/${uid}`))),
    sweepWith: async (cartReminders) => {
      const { omega, ctx, logs, sent, statuses } = ownMailer({ config: { payment: { ...CONFIG.payment, ...(cartReminders === undefined ? {} : { cartReminders }) } }, admin });

      await sweep({ omega, ctx, context: {} });
      assert.ok((await statuses()).every((status) => status === 'captured'), `every reminder is built and rendered whole: ${logs.join(' | ')}`);

      return { sent, logs };
    },
  };
}

describe('Abandoned-cart sweep: the reminders\' own switch', () => {
  test('a brand that writes nothing about it mails a due cart', async () => {
    const { sweepWith, carts } = await project({});

    const { sent, logs } = await sweepWith();

    assert.strictEqual(sent.length, 1, `the reminder goes out; the sweep logged: ${logs.join(' | ')}`);
    assert.strictEqual((await carts())[0].reminderIndex, 1, 'and the cart waits for its next one');
  });

  test('turned off, each due cart is closed with no mail, one that is not due stays, and the log names the switch', async () => {
    const { sweepWith, carts } = await project({}, { reminderIndex: REMINDER_DELAYS.length - 1 }, { nextReminderAt: Math.floor(Date.now() / 1000) + 3600 });

    const { sent, logs } = await sweepWith({ enabled: false });

    assert.strictEqual(sent.length, 0, 'nobody is mailed');
    assert.deepStrictEqual((await carts()).map(({ status }) => status), ['completed', 'completed', 'pending']);
    assert.ok(logs.includes('Abandoned cart reminders: disabled (payment.cartReminders.enabled = false), 2 due cart(s) closed'), logs.join(' | '));
  });

  test('turned on again, it mails nobody about a cart that fell due while it was off', async () => {
    const { sweepWith, carts } = await project({});

    await sweepWith({ enabled: false });
    const { sent } = await sweepWith({ enabled: true });

    assert.strictEqual(sent.length, 0);
    assert.strictEqual((await carts())[0].status, 'completed');
  });
});
