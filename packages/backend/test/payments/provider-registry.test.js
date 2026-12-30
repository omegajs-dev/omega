/**
 * Test: the payment provider registry, one capability descriptor per provider.
 *
 * `libraries/payment/providers/index.js` is what every backend decision about
 * a provider reads: the zero-charge guard, the refund refusal, the intent
 * route's gate. So its rows and the provider files must be one set, and each
 * refusal must be exactly the rows that say "cannot", never a list of names.
 *
 * Plain node: the folders on disk, the registry and the two pure refusals.
 */
const path = require('path');
const jetpack = require('fs-jetpack');
const registry = require('../../dist/omega/libraries/payment/providers/index.js');
const discountCodes = require('../../dist/omega/libraries/payment/discount-codes.js');
const { oneTimeRefundRefusal } = require('../../dist/omega/libraries/payment/refund-policy.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const OMEGA_DIR = path.join(__dirname, '../../dist/omega');

// Every route that acts on a SUBSCRIPTION has no module for a provider that sells none
const EVERY_PROVIDER_DIRS = ['libraries/payment/providers', 'routes/payments/intent/providers', 'routes/payments/webhook/providers', 'routes/payments/refund/providers'];
const SUBSCRIPTION_DIRS = ['cancel', 'plan', 'portal', 'uncancel', 'winback'].map((route) => `routes/payments/${route}/providers`);

/** The provider ids a folder holds modules for, sorted */
function providerFiles(dir) {
  return jetpack.list(path.join(OMEGA_DIR, dir))
    .filter((file) => file.endsWith('.js') && file !== 'index.js')
    .map((file) => file.slice(0, -3))
    .sort();
}

/** The descriptor ids a predicate picks, sorted */
function ids(predicate) {
  return Object.values(registry.PAYMENT_PROVIDERS).filter(predicate).map((descriptor) => descriptor.id).sort();
}

/** A completed one-time order on one provider, the shape the webhook pipeline writes */
function completedOrder(provider) {
  const nowUNIX = Math.floor(Date.now() / 1000);

  return {
    type: 'one-time',
    provider,
    resourceId: '_test-resource',
    unified: { status: 'completed', payment: { provider } },
    requests: { refund: null },
    metadata: { created: { timestampUNIX: nowUNIX } },
  };
}

describe('The payment provider registry', () => {
  test('every-provider-file-has-a-descriptor-and-every-descriptor-a-file', async () => {
    for (const dir of EVERY_PROVIDER_DIRS) {
      assert.deepStrictEqual(providerFiles(dir), ids(() => true), `${dir} holds one module per descriptor`);
    }
  });

  test('the-subscription-routes-hold-exactly-the-providers-that-sell-subscriptions', async () => {
    for (const dir of SUBSCRIPTION_DIRS) {
      assert.deepStrictEqual(providerFiles(dir), ids((descriptor) => descriptor.subscriptions), `${dir} matches the subscriptions capability`);
    }
  });

  test('exactly-the-providers-that-sell-subscriptions-say-how-a-plan-stands-whatever-product-it-is-of', async () => {
    const NOW = Math.floor(Date.now() / 1000);
    const DAY = 86400;
    const stripe = {
      runs: { status: 'active' },
      cancelledWithTimeLeft: { status: 'active', cancel_at_period_end: true, cancel_at: NOW + DAY },
      paymentFailed: { status: 'past_due' },
      over: { status: 'canceled', canceled_at: NOW - DAY },
    };
    // Each service's own words for the four. None names a product of a config, since a brand may sell the plan no more
    const RAW = {
      stripe,
      test: stripe,
      chargebee: {
        runs: { status: 'active' },
        cancelledWithTimeLeft: { status: 'non_renewing', current_term_end: NOW + DAY },
        paymentFailed: { status: 'active', due_invoices_count: 1 },
        over: { status: 'cancelled', cancelled_at: NOW - DAY },
      },
      paypal: {
        runs: { status: 'ACTIVE' },
        cancelledWithTimeLeft: {
          status: 'CANCELLED',
          billing_info: { last_payment: { time: new Date((NOW - DAY) * 1000).toISOString() } },
          _plan: { id: 'P-1', billing_cycles: [{ tenure_type: 'REGULAR', frequency: { interval_unit: 'MONTH', interval_count: 1 } }] },
        },
        paymentFailed: { status: 'SUSPENDED' },
        over: { status: 'EXPIRED' },
      },
    };
    const libraryOf = (id) => require(path.join(OMEGA_DIR, 'libraries/payment/providers', `${id}.js`));

    assert.deepStrictEqual(ids(({ id }) => typeof libraryOf(id).toStanding === 'function'), ids((descriptor) => descriptor.subscriptions));

    for (const [id, plans] of Object.entries(RAW)) {
      const stands = Object.entries(plans).map(([what, raw]) => {
        const { status, cancellation } = libraryOf(id).toStanding({ id: 'sub_1', ...raw });

        return [what, status, cancellation.pending];
      });

      assert.deepStrictEqual(stands, [
        ['runs', 'active', false],
        ['cancelledWithTimeLeft', 'active', true],
        // Chargebee goes on calling such a plan active, and counts the invoice that is open
        ['paymentFailed', id === 'chargebee' ? 'active' : 'suspended', false],
        ['over', 'cancelled', false],
      ], id);
    }
  });

  test('the-zero-charge-refusal-set-equals-the-descriptors', async () => {
    const code = discountCodes.validate('WELCOME10OFF');
    const refused = [];

    for (const id of ids(() => true)) {
      try {
        assert.strictEqual(discountCodes.chargeableAmount(999, code, { provider: id, currency: 'USD' }), 0, `${id} takes the $0 charge`);
      } catch (e) {
        if (e.code !== 400) throw e;
        assert.ok(e.message.includes(`nothing for ${registry.PAYMENT_PROVIDERS[id].name} to charge`), `${id}'s refusal names it`);
        refused.push(id);
      }
    }

    assert.deepStrictEqual(refused, ids((descriptor) => !descriptor.acceptsZeroCharge));
  });

  test('the-refund-refusal-set-equals-the-descriptors', async () => {
    const refused = ids(() => true).filter((id) => oneTimeRefundRefusal(completedOrder(id))?.reason === 'provider-cannot-refund');

    assert.deepStrictEqual(refused, ids((descriptor) => !descriptor.refundable));
  });

  test('an-unknown-id-has-no-descriptor', async () => {
    assert.strictEqual(registry.paymentProvider('unknown-provider'), null);
    assert.strictEqual(registry.paymentProvider('constructor'), null, 'an inherited name is never a provider');
    assert.strictEqual(registry.paymentProvider('paypal'), registry.PAYMENT_PROVIDERS.paypal);
  });

  test('the-zero-charge-guard-refuses-an-id-the-registry-does-not-know', async () => {
    // A caller passing a display name or a typo is a bug, never a provider
    // that silently accepts $0
    let thrown = null;

    try {
      discountCodes.chargeableAmount(999, null, { provider: 'PayPal', currency: 'USD' });
    } catch (e) {
      thrown = e;
    }

    assert.match(thrown?.message || '', /No payment provider "PayPal"/, 'an unknown id throws, naming it');
  });
});
