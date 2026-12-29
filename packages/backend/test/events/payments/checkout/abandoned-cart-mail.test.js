/**
 * What an abandoned-cart reminder says: the product left in the cart, its price for the
 * term picked, and a button to that very checkout. Its text moves on from the first reminder
 * to the last, it shows no order number, and it promises nothing the checkout does not give.
 *
 * The real sweep on a real instance over a project of the case's own on the emulator.
 * Each mail is read as the real mailer built it, up to the capture.
 */
const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const sweep = loadHandler(require.resolve('../../../../dist/omega/events/cron/frequent/abandoned-carts.js'));
const { COLLECTION, REMINDER_DELAYS } = require('@omega.js/client/modules/abandoned-cart.js');
const { ownFirestore } = require('../../../lib/_own-firestore.js');
const { ownMailer } = require('../../../lib/_own-omega.js');
const { linkOf, textOf: wordsOf } = require('../../../lib/_mail-links.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const UID = '_test-abandoned-cart-mail-uid';

/** A brand that sells in <currency>: Premium by the month and by the year, never by the week */
const configIn = (currency) => ({
  payment: {
    currency,
    products: [
      { id: 'basic', name: 'Basic', type: 'subscription' },
      { id: 'premium', name: 'Premium', type: 'subscription', unitAmount: { monthly: 499, annually: 199000 } },
    ],
  },
});

const RECEIPT = {
  event: 'confirmation',
  id: 'ORD-12345',
  type: 'subscription',
  unified: { product: { id: 'premium', name: 'Premium' }, payment: { unitAmount: 499, currency: 'USD', frequency: 'monthly' } },
};

/** sweepIn() of a brand that sells in dollars. */
const sweepOver = (...carts) => sweepIn('USD', ...carts);

/**
 * Run the sweep over due carts, each of a shopper of its own.
 * @param {string} currency - What the brand sells in
 * @param {...object} carts - The fields of each, over a monthly Premium cart that got no reminder yet
 * @returns {Promise<{ omega: object, ctx: object, mails: object[] }>} `mails` is the one each cart got, in their order
 */
async function sweepIn(currency, ...carts) {
  const nowUNIX = Math.floor(Date.now() / 1000);
  const shoppers = carts.map((fields, index) => ({ uid: `${UID}-${index}`, email: `shopper-${index}@test.dev`, fields }));

  const { admin } = await ownFirestore({
    docs: Object.fromEntries(shoppers.flatMap(({ uid, email, fields }) => [
      [`${COLLECTION}/${uid}`, {
        id: uid,
        owner: uid,
        status: 'pending',
        productId: 'premium',
        type: 'subscription',
        frequency: 'monthly',
        reminderIndex: 0,
        nextReminderAt: nowUNIX - 5,
        ...fields,
      }],
      [`users/${uid}`, { auth: { uid, email }, subscription: { product: { id: 'basic' }, status: 'active' } }],
    ])),
    authUids: shoppers.map(({ uid }) => uid),
  });
  const { omega, ctx, logs, mails } = ownMailer({ config: configIn(currency), admin });

  await sweep({ omega, ctx, context: {} });

  const built = await mails();
  const mailTo = (address) => built.find(({ to }) => to[0].email === address);

  assert.strictEqual(built.length, carts.length, `one mail goes out for each cart; the sweep logged: ${logs.join(' | ').slice(0, 3000)}`);

  return { omega, ctx, mails: shoppers.map(({ email }) => mailTo(email)) };
}

/** Every reminder of the schedule, first to last. */
const allReminders = async () => (await sweepOver(...REMINDER_DELAYS.map((delay, reminderIndex) => ({ reminderIndex })))).mails;

/** The page of a mail, without its subject. */
const htmlOf = (mail) => mail.content[0].value;

/** The words on it. */
const textOf = (mail) => wordsOf(htmlOf(mail));

describe('An abandoned-cart reminder', () => {
  test('names the brand, the product and its price for the term picked, and its button opens that checkout', async () => {
    const { omega, mails: [mail] } = await sweepOver({ frequency: 'monthly' });
    const text = textOf(mail);

    assert.ok(text.includes(`${omega.config.brand.name} Premium`), `the brand and the product, in: ${text}`);
    assert.ok(text.includes('$4.99'), `the monthly price, in: ${text}`);
    assert.ok(!text.includes('1,990'), `never the yearly one, in: ${text}`);

    const { address, values } = linkOf(htmlOf(mail), 'Complete checkout');

    assert.strictEqual(new URL(address).pathname, '/payment/checkout');
    assert.deepStrictEqual(values, { product: 'premium', frequency: 'monthly' });
  });

  for (const [currency, price] of [['USD', '$1,990.00'], ['EUR', '€1,990.00']]) {
    test(`writes a big price out as ${price}, in what the brand sells in`, async () => {
      const { mails: [mail] } = await sweepIn(currency, { frequency: 'annually' });
      const text = textOf(mail);

      assert.ok(text.includes(price), `in: ${text}`);
    });
  }

  test('says in the fifth that it is the last, and reads as a friendly reminder from the second on', async () => {
    const [first, second, , , fifth] = (await allReminders()).map(textOf);
    const last = /\b(last|final)\b/i;
    const friendly = /friendly reminder/i;

    assert.match(fifth, last);
    assert.match(second, friendly);
    assert.doesNotMatch(second, last);
    assert.doesNotMatch(first, friendly);
    assert.doesNotMatch(first, last);
  });

  test('names a product that has no price for the term in the cart, and shows no price', async () => {
    const { mails: [mail] } = await sweepOver({ frequency: 'weekly' });
    const text = textOf(mail);

    assert.ok(text.includes('Premium'), `the product, in: ${text}`);
    assert.doesNotMatch(text, /\$|undefined|null|NaN/);
  });

  test('has no "Order #" line, since a cart is no order, where a receipt shows its number', async () => {
    const { ctx, mails: [mail] } = await sweepOver({});
    const receipt = await ctx.email.build({ to: 'shopper@test.dev', subject: 'Your receipt', template: 'order', data: { content: RECEIPT } });

    assert.match(textOf(receipt), /Order #ORD-12345/);
    assert.doesNotMatch(textOf(mail), /Order #/);
  });

  test('promises a discount in none of the five', async () => {
    const mails = await allReminders();

    for (const [index, mail] of mails.entries()) {
      assert.doesNotMatch(`${mail.subject} ${textOf(mail)}`, /discount|special offer|% off/i, `reminder ${index + 1}`);
    }
  });

  test('is sent as marketing, with no copy to the brand', async () => {
    const { mails: [{ from, cc, bcc }] } = await sweepOver({});

    assert.deepStrictEqual({ from: from.email, cc, bcc }, { from: 'offers@example.com', cc: [], bcc: [] });
  });
});
