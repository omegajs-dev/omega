/**
 * Test: the lines of a user's payment, and of a dispute about one, name the user by id,
 * never by the address or the name, whether the account or the provider holds it. The
 * provider's own request logs no key, and nothing it says of the payer.
 *
 * The real trigger runs over a Firestore of the case's own (_webhook-harness.js), on the
 * test payment provider, and so do the test dispute provider's search and the request,
 * a whole one (_request-lines.js).
 */
const { runTrigger, subscriptionPayload, subscriberDocs, paidSubscription } = require('../../../lib/_webhook-harness.js');
const { ownFirestore } = require('../../../lib/_own-firestore.js');
const { ownOmega, ownContext } = require('../../../lib/_own-omega.js');
const { mailingServices, ownBackend, assertNoneHolds, assertRequestLineHolds } = require('../../../lib/_request-lines.js');
const disputes = require('../../../../dist/omega/events/firestore/payments-disputes/providers/test.js');
const STRIPE_SESSION = require('../../../fixtures/stripe/checkout-session-completed.json');
const PAYPAL_SUBSCRIPTION = require('../../../fixtures/paypal/subscription-active.json');
const CHARGEBEE_EVENT = require('../../../fixtures/chargebee/webhook-subscription-created.json');
const assert = require('node:assert/strict');
const { describe, test, applyEnv } = require('@omega.js/backend/test');

const WEBHOOK_KEY = 'made-up-key-of-the-payment-provider';
applyEnv({ OMEGA_WEBHOOK_KEY: WEBHOOK_KEY });

const UID = 'payer-1';
const EMAIL = 'quentin.featherstone@example.com';
const NAMED = ['quentin', 'featherstone'];
const IDS = { uid: UID, orderId: '7171-7171-7171', resourceId: '_test-log-privacy-sub', eventId: '_test-log-privacy-evt' };

/** That a line holds the id, and none the address or the name. */
function assertIdAlone(logs) {
  assert.ok(logs.some((line) => line.includes(UID)), `a line holds the id: ${logs.join('\n')}`);
  assertNoneHolds(logs, NAMED);
}

describe('the lines of a payment', () => {
  const PAYERS = {
    'an account that has a name': { personal: { name: { first: 'Quentin', last: 'Featherstone' } } },
    'an account whose name the provider gives': { personal: { name: { first: null, last: null } } },
  };

  for (const [who, account] of Object.entries(PAYERS)) {
    test(`of ${who}: the id, and no address or name`, async () => {
      const { store, logs } = await runTrigger({
        ...IDS,
        payload: { ...subscriptionPayload(IDS), billing_address: { first_name: 'quentin', last_name: 'featherstone' } },
        seed: { [`users/${UID}`]: { auth: { uid: UID, email: EMAIL }, ...account } },
      });

      const { personal, subscription } = store.get(`users/${UID}`);
      assert.deepStrictEqual([subscription.status, personal.name], ['active', { first: 'Quentin', last: 'Featherstone' }], 'the payment went through');
      assertIdAlone(logs);
    });
  }

  test('of an account that wants no mails: the mailing lists\' answer, which holds the address, stays off them', async () => {
    const payer = { auth: { uid: UID, email: EMAIL }, consent: { marketing: { status: 'revoked' } }, subscription: paidSubscription({ ...IDS, provider: 'test' }) };

    // A testing run asks no mailing list, and a development boot that finds a
    // GCLOUD_PROJECT points the process's own console elsewhere
    const { logs } = await runTrigger({
      ...IDS,
      seed: { ...subscriberDocs({ ...IDS, provider: 'test' }), [`users/${UID}`]: payer },
      env: { OMEGA_ENVIRONMENT: 'development', GCLOUD_PROJECT: undefined },
    });

    assert.ok(logs.some((line) => line.includes('Marketing sync after payment')), logs.join('\n'));
    assertIdAlone(logs);
  });

  test('of an event that names nobody, by a record of the provider\'s that does: each line after the record names the person, the mail\'s and the mailing lists\' too', async (t) => {
    // The mail and the lists are clouds, and a testing run reaches neither
    mailingServices(t);
    t.mock.method(ownOmega().require('@sendgrid/mail').client, 'request', async () => [{ statusCode: 202, headers: { 'x-message-id': 'mail-1' } }, {}]);

    const { store, calls } = await runTrigger({
      ...IDS,
      uid: null,
      eventType: 'customer.subscription.created',
      payload: subscriptionPayload(IDS),
      seed: { [`users/${UID}`]: { auth: { uid: UID, email: EMAIL }, personal: { name: { first: 'Quentin', last: 'Featherstone' } }, subscription: { product: { id: 'basic', name: 'Basic' }, status: 'active' } } },
      authUids: [UID],
      env: { OMEGA_ENVIRONMENT: 'development', GCLOUD_PROJECT: undefined },
    });
    const since = calls.slice(calls.findIndex(({ line }) => line.startsWith('Fetched resource')) + 1);

    assert.strictEqual(store.get(`payments-webhooks/${IDS.eventId}`).owner, UID, 'the record told whose it is');
    for (const part of ['Email.send():', 'Email send succeeded', 'Marketing.sync()', `Webhook ${IDS.eventId} completed`]) {
      assert.ok(since.some(({ line }) => line.includes(part)), `a line says "${part}": ${since.map(({ line }) => line).join('\n')}`);
    }
    assert.deepStrictEqual(since.filter(({ uid }) => uid !== UID).map(({ line }) => line), []);
  });

  test('as the provider tells of it: the key it comes with is in no line, the debug ones too, and what stands beside it is', async (t) => {
    const { ask, read } = await ownBackend(t, { env: { OMEGA_DEBUG: '1' } });

    const { status, text, lines, debug } = await ask({
      path: `/omega/payments/webhook?provider=test&key=${WEBHOOK_KEY}`,
      method: 'POST',
      body: { id: IDS.eventId, type: 'customer.subscription.updated', data: { object: subscriptionPayload(IDS) } },
    });

    assert.strictEqual(status, 200, text);
    assert.strictEqual((await read(`payments-webhooks/${IDS.eventId}`)).status, 'pending', 'the key was taken');
    assert.ok(lines.some((line) => line.includes('"provider":"test"')), `the request has its line: ${lines.join('\n')}`);
    assertNoneHolds([...lines, ...debug], [WEBHOOK_KEY]);
  });

  // Each service names the payer in keys of its own: `words` are what its event says of them
  const EVENTS = {
    stripe: {
      query: 'webhook?provider=stripe',
      body: { id: 'evt_payer', type: 'checkout.session.completed', data: { object: { ...STRIPE_SESSION, customer_phone: '+15555550123' } } },
      words: ['jenny', 'rosen', 'oyster point', '5555550123'],
    },
    paypal: {
      query: 'webhook?provider=paypal',
      body: { id: 'WH-payer', event_type: 'BILLING.SUBSCRIPTION.ACTIVATED', resource: PAYPAL_SUBSCRIPTION },
      words: ['buyer'],
    },
    chargebee: {
      query: 'webhook?provider=chargebee',
      body: { ...CHARGEBEE_EVENT, content: { ...CHARGEBEE_EVENT.content, customer: { ...CHARGEBEE_EVENT.content.customer, billing_address: { company: 'Featherstone Ltd', line1: '1 Quentin Road' } } } },
      words: NAMED,
    },
    chargeblast: {
      query: 'dispute-alert?provider=chargeblast',
      body: { id: 'alert-payer', alertType: 'FRAUD', card: '4242', amount: 29.99, transactionDate: '2026-03-04 10:09:16', customerEmail: EMAIL, cardholder: 'Quentin' },
      words: NAMED,
    },
  };

  for (const [service, { query, body, words }] of Object.entries(EVENTS)) {
    test(`as ${service} tells of it: the request's line holds the event's id and type, and no line a word about the payer`, async (t) => {
      const { ask } = await ownBackend(t);

      const { status, text, lines } = await ask({ path: `/omega/payments/${query}&key=${WEBHOOK_KEY}`, method: 'POST', body });

      assert.deepStrictEqual([status, JSON.parse(text)], [200, { received: true }]);
      assertRequestLineHolds(lines, [body.id, body.type || body.event_type || body.alertType]);
      assertNoneHolds(lines, words);
    });
  }
});

describe('the lines of a dispute the test provider finds no payment for', () => {
  const ALERT = { id: 'alert-1', customerEmail: EMAIL, unitAmount: 2999, currency: 'USD', card: { last4: '4242' } };

  /** The search for ALERT's payment among `docs`, which finds none: every normal line it wrote. */
  async function search(docs) {
    const { admin } = await ownFirestore({ docs });
    const { ctx, logs } = ownContext(ownOmega({ admin }));

    assert.strictEqual(await disputes.searchAndMatch(ALERT, ctx), null);

    return logs;
  }

  test('of a user who paid another amount: the id, and no address', async () => {
    assertIdAlone(await search({ [`users/${UID}`]: { auth: { uid: UID, email: EMAIL }, subscription: paidSubscription({ ...IDS, provider: 'test' }) } }));
  });

  test('of an address no user has: no address', async () => {
    assertNoneHolds(await search({}), NAMED);
  });
});
