/**
 * Test: a Stripe dispute alert finds the charge it names, its subscription and its person.
 *
 * In the stated API version a charge names no invoice and an invoice no subscription,
 * so the dispute provider reaches the subscription through the charge's invoice
 * (invoiceOfCharge). A subscription's chargeback refunds the charge and cancels the
 * subscription; a one-time purchase's refunds the charge and cancels nothing.
 *
 * The real dispute trigger runs over a Firestore of the case's own (_own-firestore.js);
 * Stripe's answers are the one stand-in (_webhook-harness.js's stripeAccount).
 */
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const onWrite = loadHandler(require.resolve('../../../dist/omega/events/firestore/payments-disputes/on-write.js'));
const { stripeAccount, stripeError, withStripe, CONFIG } = require('../../lib/_webhook-harness.js');
const { subscriptionItems } = require('../../../dist/omega/libraries/payment/providers/test.js');
const { ownFirestore } = require('../../lib/_own-firestore.js');
const { ownMailer } = require('../../lib/_own-omega.js');
const { failWrites, meetAtReads } = require('../../lib/_firestore-faults.js');
const assert = require('node:assert/strict');
const { describe, test, applyEnv } = require('@omega.js/backend/test');

const UID = '_test-dispute-match-uid';
const OTHER = '_test-dispute-match-other-uid';
const EMAIL = '_test.dispute-match@example.com';
const SUBSCRIPTION_ID = 'sub_test_dispute_match';
const INVOICE_ID = 'in_test_dispute_match';
const CHARGE_ID = 'ch_test_dispute_match';
const OTHER_CHARGE_ID = 'ch_test_dispute_other';
const INTENT_ID = 'pi_test_dispute_match';
const CUSTOMER_ID = 'cus_test_dispute_match';
const ALERT_ID = '_test-dispute-match-alert';

// Whom each record of a subscriber names after omega's own checkout
const FROM_CHECKOUT = { customer: UID, billed: UID, subscription: UID };

// Where a dispute's person is looked for, in order. The first record that names one wins, so
// a later one names somebody else; a record that a row leaves out names nobody. `asked` is
// each subscription Stripe is asked for
const NAMED_BY = [
  { by: 'the customer', uids: { customer: UID, charge: OTHER }, asked: [] },
  { by: 'the charge', uids: { charge: UID, intent: OTHER, billed: OTHER, subscription: OTHER }, asked: [] },
  { by: 'the charge\'s PaymentIntent', uids: { intent: UID, billed: OTHER, subscription: OTHER }, asked: [] },
  { by: 'the invoice\'s copy of the subscription\'s metadata', uids: { billed: UID, invoice: OTHER, subscription: OTHER }, asked: [] },
  { by: 'the invoice\'s own metadata alone', uids: { invoice: UID }, asked: [] },
  { by: 'the subscription alone', uids: { subscription: UID }, asked: [SUBSCRIPTION_ID] },
];

/** A record's metadata when it names `uid`, or nobody */
const naming = (uid) => (uid ? { uid } : {});

/** The buyer, as the checkout made the customer a charge names */
const customerNaming = (uid) => ({ id: CUSTOMER_ID, email: EMAIL, metadata: naming(uid) });

/** The disputed charge: 9.99 on a Visa ending 4242, made today */
function disputedCharge(metadata) {
  return {
    id: CHARGE_ID,
    amount: 999,
    amount_refunded: 0,
    currency: 'usd',
    created: Math.floor(Date.now() / 1000),
    status: 'succeeded',
    paid: true,
    refunded: false,
    disputed: false,
    customer: CUSTOMER_ID,
    payment_intent: INTENT_ID,
    billing_details: { email: EMAIL },
    payment_method_details: { type: 'card', card: { last4: '4242', brand: 'visa' } },
    metadata: metadata,
  };
}

/**
 * The account of a subscriber whose subscription's latest invoice was paid by the disputed charge
 * @param {object} [uids] - Whom each record names: `customer`, `charge`, `intent`, `subscription`, the
 *   `invoice` by its own metadata, and `billed`, the subscription's metadata as the invoice copied it
 * @param {object} [options] - `customers` Stripe holds, the `chargesBefore` the disputed one in its answers,
 *   and the calls that are `unreachable`
 */
function subscriptionAccount(uids = FROM_CHECKOUT, { customers = [customerNaming(uids.customer)], chargesBefore = [], unreachable } = {}) {
  const nowUNIX = Math.floor(Date.now() / 1000);

  return stripeAccount({
    subscriptions: [{
      id: SUBSCRIPTION_ID,
      status: 'active',
      metadata: naming(uids.subscription),
      start_date: nowUNIX,
      latest_invoice: INVOICE_ID,
      items: subscriptionItems({ product: '_test_premium', interval: 'month', periodStart: nowUNIX, periodEnd: nowUNIX + 30 * 86400, unitAmount: 999, currency: 'usd' }),
    }],
    invoices: [{
      id: INVOICE_ID,
      status: 'paid',
      billing_reason: 'subscription_create',
      amount_paid: 999,
      metadata: naming(uids.invoice),
      parent: { type: 'subscription_details', subscription_details: { subscription: SUBSCRIPTION_ID, metadata: naming(uids.billed) } },
      payments: [{ status: 'paid', amount_paid: 999, payment: { type: 'payment_intent', payment_intent: INTENT_ID } }],
    }],
    charges: [...chargesBefore, disputedCharge(naming(uids.charge))],
    paymentIntents: [{ id: INTENT_ID, metadata: naming(uids.intent) }],
    customers,
    unreachable,
  });
}

/** The subscriber's account with a charge before the disputed one, the same in all but `fields`: a look that takes the first takes the wrong one */
function twoChargesAccount(fields = { id: OTHER_CHARGE_ID, payment_intent: 'pi_test_dispute_other' }) {
  return subscriptionAccount(FROM_CHECKOUT, { chargesBefore: [{ ...disputedCharge({}), ...fields }] });
}

/** `stripe` out of reach for one record alone: the calls of `resource.verb` that `isAboutIt` picks fail, all others are answered */
function outOfReach(stripe, resource, verb, isAboutIt) {
  const answer = stripe[resource][verb];

  stripe[resource][verb] = async (...args) => {
    if (isAboutIt(...args)) {
      throw stripeError('unreachable', 'An error occurred with our connection to Stripe.');
    }

    return answer(...args);
  };

  return stripe;
}

/** `stripe` out of reach for the disputed charge */
const withoutTheCharge = (stripe) => outOfReach(stripe, 'charges', 'retrieve', (id) => id === CHARGE_ID);

/** `stripe` out of reach for the disputed charge's invoice */
const withoutTheInvoice = (stripe) => outOfReach(stripe, 'invoicePayments', 'list', ({ payment }) => payment?.payment_intent === INTENT_ID);

// The disputes nobody can settle but a person. `says` is what the brand's mail holds of the
// reason, `service` where it sends them
const LEFT_TO_A_PERSON = [
  { what: 'the invoice of the charge the alert names cannot be read', account: () => withoutTheInvoice(twoChargesAccount()), alert: { chargeId: CHARGE_ID }, says: ['connection to Stripe'], service: 'Stripe' },
  { what: 'the invoice of the one charge the search found cannot be read', account: () => withoutTheInvoice(subscriptionAccount()), alert: {}, says: ['connection to Stripe'], service: 'Stripe' },
  { what: 'the charge the alert names cannot be read', account: () => withoutTheCharge(twoChargesAccount()), alert: { chargeId: CHARGE_ID }, says: ['connection to Stripe'], service: 'Stripe' },
  { what: 'the one charge the search found cannot be read', account: () => withoutTheCharge(subscriptionAccount()), alert: {}, says: ['connection to Stripe'], service: 'Stripe' },
  { what: 'two charges fit an alert that names none', account: () => twoChargesAccount(), alert: {}, says: [CHARGE_ID, OTHER_CHARGE_ID], service: 'Stripe' },
  { what: 'the payment was made with a service that has no dispute part', account: () => subscriptionAccount(), alert: { provider: 'paypal' }, says: ['Unsupported dispute provider'], service: 'PayPal' },
];

/** The account of a one-time buyer: no invoice lists the charge's PaymentIntent */
function oneTimeAccount() {
  const metadata = { uid: UID, orderId: '5400-5400-5400', productId: 'credits' };

  return stripeAccount({ charges: [disputedCharge(metadata)], paymentIntents: [{ id: INTENT_ID, metadata }], customers: [customerNaming(UID)] });
}

/** The alert the dispute-alert route saved, as Chargeblast sends an `alert.created`; `alert` is what this one says otherwise */
function pendingDispute(alert) {
  return {
    id: ALERT_ID,
    provider: 'chargeblast',
    status: 'pending',
    alert: {
      id: ALERT_ID,
      card: { last4: '4242', brand: 'visa' },
      unitAmount: 999,
      currency: 'USD',
      transactionDate: new Date().toISOString().split('T')[0],
      provider: 'stripe',
      alertType: 'alert.created',
      customerEmail: EMAIL,
      chargeId: null,
      paymentIntentId: null,
      stripeUrl: null,
      reasonCode: 'fraudulent',
      subprovider: null,
      isRefunded: false,
      ...alert,
    },
    raw: { id: ALERT_ID },
  };
}

/** The subscriber's doc, on the subscription the charge paid */
function subscriber() {
  return {
    auth: { uid: UID, email: EMAIL },
    subscription: {
      product: { id: 'premium', name: 'Premium' },
      status: 'active',
      payment: { provider: 'stripe', resourceId: SUBSCRIPTION_ID, frequency: 'monthly', unitAmount: 999, currency: 'USD' },
    },
  };
}

/**
 * Run the real dispute trigger over the pending alert, Stripe answering from `stripe`; `deliveries`
 * is how often Google hands the one event over, all at the same moment, `mailFails` has no mail leave,
 * `saveFails(data)` picks the saves of the alert that fail, `sellsIn` is the brand's currency, and any
 * other option is a field of the alert
 * @returns {Promise<{ dispute: object, calls: object[], subject: string, mail: string }>} The alert as it was
 *   left, every line written, and the subject and the text of the brand's mail ('' when none was sent)
 */
async function runDispute(stripe, { deliveries = 1, mailFails = false, saveFails, sellsIn = 'USD', ...alert } = {}) {
  const dispute = pendingDispute(alert);
  const own = await ownFirestore({
    docs: { [`payments-disputes/${ALERT_ID}`]: dispute, [`users/${UID}`]: subscriber() },
    authUids: [UID],
  });
  const { ctx, calls, sent } = ownMailer({ config: { payment: { ...CONFIG.payment, currency: sellsIn } }, admin: own.admin });

  if (deliveries > 1) meetAtReads(own.admin, deliveries, [`payments-disputes/${ALERT_ID}`]);
  if (saveFails) failWrites(own.admin, (docPath, data) => docPath === `payments-disputes/${ALERT_ID}` && saveFails(data));

  // The sender is a cloud, which fails on no demand
  if (mailFails) {
    ctx.email.send = async () => {
      throw new Error('the mail service is down');
    };
  }

  await withStripe(stripe, () => Promise.all(Array.from({ length: deliveries }, () => onWrite({
    ctx,
    change: { before: { data: () => undefined, exists: false }, after: { data: () => dispute, exists: true } },
    context: { params: { alertId: ALERT_ID } },
  }))));

  return {
    dispute: (await own.all()).get(`payments-disputes/${ALERT_ID}`),
    calls,
    subject: sent[0]?.subject || '',
    mail: sent[0]?.data.content.message || '',
  };
}

/** Whether each refund Stripe was asked for names the disputed charge, by its id or its PaymentIntent's */
const refundsOfTheCharge = (stripe) => stripe.called('refunds.create').map(({ args: [params] }) => params.charge === CHARGE_ID || params.payment_intent === INTENT_ID);

/** The terms of each search for a charge, sorted: Stripe reads them the same in any order */
const searchesOf = (stripe) => stripe.called('charges.search').map(({ args: [{ query }] }) => query.split(' AND ').sort());

/** The id each call of `method` was made for */
const idsAsked = (stripe, method) => stripe.called(method).map(({ args: [id] }) => id);

/** Every line written once the charge was found */
const linesAfterMatch = (calls) => calls.slice(calls.findIndex(({ line }) => line.startsWith('Matched charge=')) + 1);

/** What the brand's mail says beside `label` in its details of the match */
const mailSays = (mail, label) => mail.match(new RegExp(`<strong>${label}:</strong> (.*?)</li>`))?.[1];

/** The brand's mail says that `sum` went back, on a line that is not the one of the alert's own amount */
function assertMailSaysGivenBack(mail, sum) {
  const lines = [...mail.matchAll(/<li>(.*?)<\/li>/g)].map(([, line]) => line).filter((line) => !line.startsWith('<strong>Amount:</strong>'));

  assert.ok(lines.some((line) => line.includes(sum)), `a line says ${sum}, got: ${lines.join('\n')}`);
}

/** Whom a dispute names in its three places: the saved record, the brand's mail and the lines after the match */
const whomItNames = ({ dispute, calls, mail }) => ({
  record: dispute.owner,
  mail: mailSays(mail, 'UID'),
  lines: [...new Set(linesAfterMatch(calls).map(({ uid }) => uid))],
});

/** The three places a named dispute names its person in, and nobody else */
const NAMED = { record: UID, mail: UID, lines: [UID] };

function assertResolved(dispute) {
  assert.strictEqual(dispute.status, 'resolved', `the alert is resolved, got ${dispute.status}: ${dispute.error || 'no error'}`);
}

/** The dispute is worked off: its charge refunded and its subscription cancelled, each once */
function assertRefundedAndEnded(stripe, dispute) {
  assertResolved(dispute);
  assert.deepStrictEqual(refundsOfTheCharge(stripe), [true], 'the disputed charge is refunded, once');
  assert.deepStrictEqual(idsAsked(stripe, 'subscriptions.cancel'), [SUBSCRIPTION_ID], 'and its subscription cancelled');
}

/** Stripe was asked for no refund and no cancellation, on any charge */
function assertNoMoneyMoved(stripe) {
  assert.deepStrictEqual(stripe.called('refunds.create'), [], 'nothing is refunded');
  assert.deepStrictEqual(stripe.called('subscriptions.cancel'), [], 'and nothing is cancelled');
}

describe('A Stripe dispute alert reaches the charge and the subscription behind it', () => {
  test('an alert naming a subscription\'s charge refunds that charge and cancels that subscription', async () => {
    const stripe = subscriptionAccount();
    const { dispute } = await runDispute(stripe);

    assertRefundedAndEnded(stripe, dispute);
    assert.strictEqual(dispute.match?.subscriptionId, SUBSCRIPTION_ID, 'the match names the subscription the charge\'s invoice belongs to');
    assert.strictEqual(dispute.actions.cancel, 'success', 'and the alert records the cancellation');
  });

  test('every line after the charge is found names its account: the refund\'s, the cancellation\'s and the mail\'s', async () => {
    const { calls } = await runDispute(subscriptionAccount());
    const since = linesAfterMatch(calls);

    for (const part of ['Refund success', 'Subscription cancelled', 'Email.send():', `Dispute ${ALERT_ID} resolved`]) {
      assert.ok(since.some(({ line }) => line.includes(part)), `a line says "${part}": ${since.map(({ line }) => line).join('\n')}`);
    }
    assert.deepStrictEqual(since.filter(({ uid }) => uid !== UID).map(({ line }) => line), []);
  });

  test('an alert for a one-time purchase refunds the charge and cancels nothing', async () => {
    const stripe = oneTimeAccount();
    const { dispute } = await runDispute(stripe);

    assertResolved(dispute);
    assert.deepStrictEqual(refundsOfTheCharge(stripe), [true], 'the disputed charge is refunded, once');
    assert.strictEqual(dispute.actions.refund, 'success', 'which the alert records');
    assert.deepStrictEqual(stripe.called('subscriptions.cancel'), [], 'there is no subscription to cancel');
    assert.notStrictEqual(dispute.actions.cancel, 'success', 'and the alert records none');
  });

  test('an alert whose event is handed over twice at once is worked off once', async () => {
    const stripe = subscriptionAccount();
    const { dispute } = await runDispute(stripe, { deliveries: 2 });

    assertResolved(dispute);
    assert.strictEqual(refundsOfTheCharge(stripe).length, 1, 'Stripe is asked for one refund');
    assert.strictEqual(stripe.called('subscriptions.cancel').length, 1, 'and for one cancellation');
  });

  test('the charge search spans two UTC days either side of the transaction date, wherever the machine sits', async (t) => {
    // The zone belongs to the whole process, so the case sets it and puts it back
    t.after(applyEnv({ TZ: 'Pacific/Kiritimati' }));
    const stripe = oneTimeAccount();

    await runDispute(stripe, { transactionDate: '2026-01-10' });

    assert.deepStrictEqual(searchesOf(stripe), [
      ['amount:999', 'created<1768176000', 'created>1767830400', 'currency:"usd"', 'payment_method_details.card.last4:"4242"'],
    ], 'that card, from 2026-01-08T00:00:00Z to 2026-01-12T00:00:00Z, never midnight at UTC+14');
  });

  for (const { currency, asStripeNamesIt, shown } of [
    { currency: 'USD', asStripeNamesIt: 'usd', shown: '$500.00' },
    { currency: 'EUR', asStripeNamesIt: 'eur', shown: '€500.00' },
  ]) {
    test(`a dispute over ${shown} is searched for, given back and mailed in that sum and that currency`, async () => {
      const stripe = stripeAccount({ charges: [{ ...disputedCharge({}), amount: 50000, currency: asStripeNamesIt }] });
      const { dispute, subject, mail } = await runDispute(stripe, { unitAmount: 50000, currency });

      assertResolved(dispute);
      assert.deepStrictEqual(searchesOf(stripe).map((terms) => terms.filter((term) => /^(amount|currency):/.test(term))), [['amount:50000', `currency:"${asStripeNamesIt}"`]]);
      assert.deepStrictEqual(stripe.called('refunds.create').map(({ args: [{ amount }] }) => amount), [50000], 'Stripe is asked for the whole sum, once');
      assert.deepStrictEqual([dispute.match.amountRefunded, dispute.match.currency], [50000, currency], 'which the record holds');
      assert.strictEqual(mailSays(mail, 'Amount'), shown);
      assertMailSaysGivenBack(mail, shown);
      assert.ok(subject.includes(shown), `and so does the subject, got: ${subject}`);
    });
  }

  // The number of an alert says nothing about a charge in another currency: what is left of that charge goes back.
  // An alert that names no currency is stored in the brand's
  for (const { what, sellsIn, charged, alert, alertSays, givenBack, says } of [
    {
      what: 'an alert of 128.44 with no currency, at a brand in yen, on a charge in dollars',
      sellsIn: 'JPY', charged: { amount: 12844, currency: 'usd' }, alert: { unitAmount: 128, currency: 'JPY' }, alertSays: '¥128', givenBack: [12844, 'USD'], says: '$128.44',
    },
    {
      what: 'an alert of 128.44 with no currency, at a brand in euros, on a charge in dollars',
      sellsIn: 'EUR', charged: { amount: 12844, currency: 'usd' }, alert: { unitAmount: 12844, currency: 'EUR' }, alertSays: '€128.44', givenBack: [12844, 'USD'], says: '$128.44',
    },
    {
      what: 'an alert that says 108 dollars, on a charge of 100 euros',
      sellsIn: 'EUR', charged: { amount: 10000, currency: 'eur' }, alert: { unitAmount: 10800, currency: 'USD' }, alertSays: '$108.00', givenBack: [10000, 'EUR'], says: '€100.00',
    },
    {
      what: 'an alert in yen on a charge in dollars, a part of it given back before',
      sellsIn: 'JPY', charged: { amount: 12844, amount_refunded: 2844, currency: 'usd' }, alert: { unitAmount: 128, currency: 'JPY' }, alertSays: '¥128', givenBack: [10000, 'USD'], says: '$100.00',
    },
    {
      what: 'an alert over a part of a charge in its own currency',
      sellsIn: 'USD', charged: { amount: 12844, currency: 'usd' }, alert: { unitAmount: 5000, currency: 'USD' }, alertSays: '$50.00', givenBack: [5000, 'USD'], says: '$50.00',
    },
  ]) {
    test(`${what}: ${says} goes back, and the record and the mail say so`, async () => {
      const stripe = stripeAccount({ charges: [{ ...disputedCharge({}), ...charged }] });
      const { dispute, mail } = await runDispute(stripe, { sellsIn, chargeId: CHARGE_ID, ...alert });

      assertResolved(dispute);
      assert.deepStrictEqual(stripe.called('refunds.create').map(({ args: [{ amount }] }) => amount), [givenBack[0]], 'Stripe is asked for it, once');
      assert.deepStrictEqual([dispute.match.amountRefunded, dispute.match.currency], givenBack);
      assert.strictEqual(mailSays(mail, 'Amount'), alertSays, 'the sum the alert names stays in the mail');
      assertMailSaysGivenBack(mail, says);
    });
  }

  for (const [how, alert, method] of [
    ['by the id the alert names', { chargeId: CHARGE_ID }, 'charge-id'],
    ['by its amount and its card', {}, 'amount-and-card'],
  ]) {
    test(`the brand's mail says the charge was found ${how}`, async () => {
      const { mail } = await runDispute(subscriptionAccount(), alert);

      assert.strictEqual(mailSays(mail, 'Method'), method);
    });
  }

  for (const { what, account, alert, says, service } of LEFT_TO_A_PERSON) {
    test(`${what}: no money moves, and the brand is told why`, async () => {
      const stripe = account();
      const { dispute, subject, mail } = await runDispute(stripe, alert);

      assertNoMoneyMoved(stripe);
      assert.strictEqual(dispute.status, 'failed', 'the dispute is left for a person');
      assert.ok(subject.startsWith('Dispute Alert: Failed'), `the brand's mail says so in its subject, got: "${subject}"`);
      assert.ok(mail.includes(`Could not be handled: look at this dispute by hand in ${service}.`), `and what to do, got: ${mail}`);
      assert.deepStrictEqual(says.filter((part) => !mail.includes(part)), [], `and it holds the reason, got: ${mail}`);
    });
  }

  for (const named of ['ch_test_dispute_missing', 'py_test_dispute_missing']) {
    test(`an alert that names a charge Stripe does not have, ${named}, matches nothing, and no other charge is looked for`, async () => {
      const stripe = subscriptionAccount();
      const { dispute, mail } = await runDispute(stripe, { chargeId: named });

      assertNoMoneyMoved(stripe);
      assert.strictEqual(dispute.status, 'no-match');
      assert.deepStrictEqual(stripe.called('charges.search'), [], 'the one that fits the amount and the card is not the one named');
      assert.match(mail, /manual review/, 'the brand is asked to look at it');
    });
  }

  test('of two charges that fit, the one of the PaymentIntent the alert names is refunded', async () => {
    const stripe = twoChargesAccount();
    const { dispute } = await runDispute(stripe, { paymentIntentId: INTENT_ID });

    assertRefundedAndEnded(stripe, dispute);
  });

  test('the only charge of that amount and card is left alone when the alert names another PaymentIntent', async () => {
    const stripe = subscriptionAccount();
    const { dispute } = await runDispute(stripe, { paymentIntentId: 'pi_test_dispute_other' });

    assertNoMoneyMoved(stripe);
    assert.strictEqual(dispute.status, 'no-match');
  });

  test('a failed attempt of the same amount and card is passed over for the charge that was paid', async () => {
    const stripe = twoChargesAccount({ id: 'ch_test_dispute_failed', status: 'failed', paid: false });
    const { dispute } = await runDispute(stripe);

    assertRefundedAndEnded(stripe, dispute);
  });

  test('a failed dispute whose mail cannot be sent keeps its own error, and says the mail failed', async () => {
    const { dispute } = await runDispute(withoutTheInvoice(subscriptionAccount()), { mailFails: true });

    assert.strictEqual(dispute.status, 'failed');
    assert.match(dispute.error, /connection to Stripe/, 'the error is the dispute\'s, never the mail\'s');
    assert.strictEqual(dispute.actions?.email, 'failed');
  });

  // The next delivery of the alert reads this record alone: a refund that is not on it is made again
  for (const [what, unreachable] of [
    ['a refund and a cancellation', []],
    ['a refund, and a cancellation that failed', ['subscriptions.cancel']],
  ]) {
    test(`a dispute that fails as ${what} are saved says both on its record, as one that ended well does`, async () => {
      const account = () => subscriptionAccount(FROM_CHECKOUT, { unreachable });
      const stripe = account();
      const { dispute } = await runDispute(stripe, { saveFails: ({ status }) => status === 'resolved' });
      const { dispute: endedWell } = await runDispute(account());

      assertResolved(endedWell);
      assert.deepStrictEqual(refundsOfTheCharge(stripe), [true], 'the disputed charge is refunded, once');
      assert.deepStrictEqual([dispute.status, dispute.actions?.refund, dispute.match?.chargeId], ['failed', 'success', CHARGE_ID]);
      assert.deepStrictEqual([dispute.match, dispute.actions, dispute.errors], [endedWell.match, endedWell.actions, endedWell.errors]);
    });
  }
});

describe('A Stripe dispute names its person whenever a record of the payment does', () => {
  for (const { by, uids, asked } of NAMED_BY) {
    test(`the person ${by} names`, async () => {
      const stripe = subscriptionAccount(uids);
      const run = await runDispute(stripe);

      assertResolved(run.dispute);
      assert.deepStrictEqual(whomItNames(run), NAMED);
      assert.deepStrictEqual(idsAsked(stripe, 'subscriptions.retrieve'), asked, 'Stripe is asked for the subscription only when no record before it names anybody');
    });
  }

  // A customer Stripe does not hold stays an id on the charge, so it is read by itself, which fails
  for (const [what, stripeHolds] of [
    ['deleted in Stripe', { customers: [{ id: CUSTOMER_ID, deleted: true }] }],
    ['that cannot be read', { customers: [], unreachable: ['customers.retrieve'] }],
  ]) {
    test(`the person the charge names, beside a customer ${what}`, async () => {
      const run = await runDispute(subscriptionAccount({ charge: UID }, stripeHolds));

      assertResolved(run.dispute);
      assert.deepStrictEqual(whomItNames(run), NAMED);
    });
  }

  test('the person the charge names, when the alert says which charge it is', async () => {
    const stripe = subscriptionAccount({ charge: UID });
    const run = await runDispute(stripe, { chargeId: CHARGE_ID });

    assertResolved(run.dispute);
    assert.deepStrictEqual(whomItNames(run), NAMED);
    assert.deepStrictEqual(stripe.called('charges.search'), [], 'that charge is read, and none searched for');
  });

  test('a payment nobody is named on is refunded and ended all the same, and the mail says so', async () => {
    const stripe = subscriptionAccount({});
    const run = await runDispute(stripe);

    assertRefundedAndEnded(stripe, run.dispute);
    assert.deepStrictEqual(whomItNames(run), { record: null, mail: 'unknown', lines: [null] });
  });

  test('a subscription that cannot be read holds up neither the refund nor its own end, and one error line names it', async () => {
    const stripe = subscriptionAccount({ subscription: UID }, { unreachable: ['subscriptions.retrieve'] });
    const { dispute, calls } = await runDispute(stripe);
    const errors = calls.filter(({ level, line }) => level === 'error' && line.includes(SUBSCRIPTION_ID)).map(({ line }) => line);

    assertRefundedAndEnded(stripe, dispute);
    assert.strictEqual(errors.length, 1, `one error line names it, got ${errors.length}: ${errors.join('\n')}`);
    assert.match(errors[0], new RegExp(`^Failed to retrieve subscription ${SUBSCRIPTION_ID}: .*connection to Stripe`));
  });
});
