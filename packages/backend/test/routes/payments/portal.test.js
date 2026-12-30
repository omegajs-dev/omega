/**
 * Test: POST /payments/portal - Validation errors
 * Tests rejection cases before any provider call is made.
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError } = require('@omega.js/backend/test');
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const { ownFirestore } = require('../../lib/_own-firestore.js');
const { ownOmega } = require('../../lib/_own-omega.js');
const { buildUser, callHandler } = require('../../lib/_route-harness.js');
const { paidSubscription, requestReturning, subscriberDocs, withChargebeeRequest } = require('../../lib/_webhook-harness.js');

const portal = loadHandler(require.resolve('../../../dist/omega/routes/payments/portal/post.js'));

// Chargebee is a cloud, so the case answers for it and reads what it was asked
describe('Payment portal endpoint: a plan given by hand after one bought at Chargebee', () => {
  test('opens-the-portal-of-the-customer-by-the-number-the-order-holds', async () => {
    const bought = paidSubscription({ resourceId: 'cb_sub_1', orderId: 'order-1', provider: 'chargebee' });
    const docs = subscriberDocs({ uid: 'ada', orderId: 'order-1', resourceId: 'cb_sub_1', provider: 'chargebee', subscription: { ...bought, status: 'cancelled' } });
    // The record keeps the service and the order, and no number to charge
    docs['users/ada'].subscription = { ...bought, payment: { ...bought.payment, resourceId: null } };
    const own = await ownFirestore({ docs, authUids: ['ada'] });
    const calls = [];
    const request = requestReturning({
      '/subscriptions/cb_sub_1': { subscription: { id: 'cb_sub_1', customer_id: 'cb_customer_1' } },
      '/portal_sessions': { portal_session: { access_url: 'https://portal.example/session-1' } },
    }, calls, { provider: 'chargebee' });

    const sent = await withChargebeeRequest(request, () => callHandler({
      omega: ownOmega({ admin: own.admin }), handler: portal, functionName: 'payments-portal', user: buildUser(docs['users/ada']), data: {},
    }));

    assert.deepStrictEqual([sent.code, sent.body.url], [200, 'https://portal.example/session-1'], JSON.stringify(sent.body));
    assert.strictEqual(calls.find(({ endpoint }) => endpoint === '/portal_sessions').options.body.customer.id, 'cb_customer_1');
  });
});

describe('Payment portal endpoint: validation errors', () => {
  test('rejects-unauthenticated', async () => {
    const { http } = await emulator();
    const response = await http.as('none').post('omega/payments/portal', {
      returnUrl: 'https://example.com/account',
    });

    assertError(response, 401, 'Should reject unauthenticated request');
  });

  test('rejects-basic-user', async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/payments/portal', {
      returnUrl: 'https://example.com/account',
    });

    assertError(response, 400, 'Should reject basic user with no paid subscription');
  });

  test('rejects-no-provider', async () => {
    const { http } = await emulator();
    // portal-no-provider starts with payment.provider=null
    const response = await http.as('portal-no-provider').post('omega/payments/portal', {
      returnUrl: 'https://example.com/account',
    });

    assertError(response, 400, 'Should reject when no provider is set');
  });

  test('rejects-unknown-provider', async () => {
    const { http } = await emulator();
    // portal-unknown-provider starts with provider='unknown-provider'
    const response = await http.as('portal-unknown-provider').post('omega/payments/portal', {
      returnUrl: 'https://example.com/account',
    });

    assertError(response, 400, 'Should reject unknown provider');
  });

  test('succeeds-with-test-provider', async (t) => {
    const { http, accounts, firestore, config } = await emulator();
    const uid = accounts['journey-payments-portal-route'].uid;
    const paidProduct = config.payment.products.find(p => p.id !== 'basic' && p.unitAmount?.monthly);
    if (!paidProduct) {
      return t.skip('No paid product with monthly price configured in this brand');
    }

    // Set up a paid subscription with the test provider
    const intentResponse = await http.as('journey-payments-portal-route').post('omega/payments/intent', {
      provider: 'test',
      productId: paidProduct.id,
      frequency: 'monthly',
    });

    assertSuccess(intentResponse, 'Intent should succeed');

    // Wait for the auto-webhook to activate the subscription
    await t.waitFor(async () => {
      const userDoc = await firestore.get(`users/${uid}`);
      assert.ok(userDoc?.subscription?.payment?.provider === 'test'
        && userDoc?.subscription?.status === 'active');
    }, { timeout: 15000, interval: 500 });

    // Call the portal endpoint
    const portalResponse = await http.as('journey-payments-portal-route').post('omega/payments/portal', {
      returnUrl: 'https://example.com/account',
    });

    assertSuccess(portalResponse, 'Portal should succeed');
    assert.ok(portalResponse.data.url, 'Should return a URL');
  });
});
