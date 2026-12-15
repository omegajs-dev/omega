/**
 * Test: Chargebee isFirstCharge(), whether a charge was its subscription's first.
 *
 * A subscription's purchase is reported when it starts, so its first paid invoice
 * must not be reported again as a renewal. Chargebee says which invoice that is: the
 * one whose `first_invoice` is true. A Chargebee charge is its invoice.
 *
 * Only the HTTP call is stubbed: it needs live Chargebee credentials.
 */
const Chargebee = require('../../../dist/omega/libraries/payment/providers/chargebee.js');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const SUBSCRIPTION = { id: 'cb_sub_first_charge', status: 'active', started_at: 1785196800 };
const FIRST_INVOICE = 'cb_inv_first';
const RENEWAL_INVOICE = 'cb_inv_renewal';

/** Each invoice as Chargebee answers `GET /invoices/{id}` */
const INVOICES = {
  [`/invoices/${FIRST_INVOICE}`]: { invoice: { id: FIRST_INVOICE, subscription_id: SUBSCRIPTION.id, status: 'paid', first_invoice: true } },
  [`/invoices/${RENEWAL_INVOICE}`]: { invoice: { id: RENEWAL_INVOICE, subscription_id: SUBSCRIPTION.id, status: 'paid', first_invoice: false } },
};

/** Ask with Chargebee answering through `request`, the library's own transport put back after */
async function isFirstCharge(chargeId, request) {
  const realInit = Chargebee.init;
  const realRequest = Chargebee.request;
  const { ctx } = ownContext(ownOmega());

  Chargebee.init = () => ({ apiKey: '_test', site: '_test', baseUrl: 'https://_test.chargebee.com/api/v2' });
  Chargebee.request = request;

  try {
    return await Chargebee.isFirstCharge(SUBSCRIPTION, chargeId, { ctx });
  } finally {
    Chargebee.init = realInit;
    Chargebee.request = realRequest;
  }
}

/** Chargebee answering from INVOICES, a 404 for anything else */
async function answering(endpoint) {
  const response = INVOICES[endpoint.split('?')[0]];

  if (!response) {
    throw Object.assign(new Error(`Chargebee API 404: no stand-in response for ${endpoint}`), { statusCode: 404 });
  }

  return structuredClone(response);
}

describe('Chargebee isFirstCharge()', () => {
  test('the subscription\'s first invoice is its first charge', async () => {
    assert.strictEqual(await isFirstCharge(FIRST_INVOICE, answering), true, 'first_invoice is true');
  });

  test('a renewal invoice is not', async () => {
    assert.strictEqual(await isFirstCharge(RENEWAL_INVOICE, answering), false, 'first_invoice is false');
  });

  test('a Chargebee that cannot be reached throws, never answering either way', async () => {
    const unreachable = async () => {
      throw new Error('getaddrinfo ENOTFOUND _test.chargebee.com');
    };

    await assert.rejects(isFirstCharge(FIRST_INVOICE, unreachable), 'the caller decides what an unanswered question means');
  });
});
