/**
 * payment-providers.test.js: the ONE capability descriptor per payment provider.
 *
 * The backend's decisions (the zero-charge guard, the refund refusal, the
 * intent route's gate) and the checkout page's buttons read these rows, so the
 * owner's rulings are pinned here as literal values: a row that drifts fails
 * this file rather than quietly moving both surfaces at once.
 */

const { describe, test, expect } = require('@omega.js/devkit/test');
const { PAYMENT_PROVIDERS, paymentProvider, clientConfig } = require('../src/index.js');

const CAPABILITY_KEYS = ['id', 'name', 'acceptsZeroCharge', 'refundable', 'couponsHostedByProvider', 'subscriptions', 'oneTime', 'trials'];

describe('payment-providers', () => {
  test('every descriptor carries exactly the capability keys, keyed by its own id', () => {
    for (const [id, descriptor] of Object.entries(PAYMENT_PROVIDERS)) {
      expect(Object.keys(descriptor), `${id} carries the one descriptor shape`).toStrictEqual(CAPABILITY_KEYS);
      expect(descriptor.id, `${id} is keyed by its own id`).toBe(id);
      expect(typeof descriptor.name).toBe('string');
      CAPABILITY_KEYS.slice(2).forEach((key) => expect(typeof descriptor[key], `${id}.${key} is a boolean`).toBe('boolean'));
    }
  });

  test('the rulings, row by row', () => {
    const row = (id) => {
      const { name, ...capabilities } = PAYMENT_PROVIDERS[id];
      return capabilities;
    };

    // Hosted coupons, and a 100% code is the provider's own $0 checkout
    expect(row('stripe')).toStrictEqual({ id: 'stripe', acceptsZeroCharge: true, refundable: true, couponsHostedByProvider: true, subscriptions: true, oneTime: true, trials: true });
    expect(row('chargebee')).toStrictEqual({ id: 'chargebee', acceptsZeroCharge: true, refundable: true, couponsHostedByProvider: true, subscriptions: true, oneTime: true, trials: true });
    // A computed price, and no API here takes a zero one
    expect(row('paypal')).toStrictEqual({ id: 'paypal', acceptsZeroCharge: false, refundable: true, couponsHostedByProvider: false, subscriptions: true, oneTime: true, trials: true });
    // One hosted charge: no refund API, nothing recurring
    expect(row('coinbase')).toStrictEqual({ id: 'coinbase', acceptsZeroCharge: false, refundable: false, couponsHostedByProvider: false, subscriptions: false, oneTime: true, trials: false });
    // The fixture provider does everything, so no test is ever limited by it
    expect(row('test')).toStrictEqual({ id: 'test', acceptsZeroCharge: true, refundable: true, couponsHostedByProvider: true, subscriptions: true, oneTime: true, trials: true });
    expect(Object.keys(PAYMENT_PROVIDERS).sort()).toStrictEqual(['chargebee', 'coinbase', 'paypal', 'stripe', 'test']);
  });

  test('the display names are the words a refusal speaks', () => {
    expect(PAYMENT_PROVIDERS.paypal.name).toBe('PayPal');
    expect(PAYMENT_PROVIDERS.coinbase.name).toBe('Coinbase Commerce');
  });

  test('paymentProvider() answers a known id, and null for anything else', () => {
    expect(paymentProvider('paypal')).toBe(PAYMENT_PROVIDERS.paypal);
    expect(paymentProvider('unknown-provider')).toBe(null);
    // A request names the provider, so an inherited property is never a provider
    expect(paymentProvider('constructor')).toBe(null);
    expect(paymentProvider('__proto__')).toBe(null);
    expect(paymentProvider(undefined)).toBe(null);
  });

  test('the table is frozen: no caller can edit a capability at runtime', () => {
    expect(Object.isFrozen(PAYMENT_PROVIDERS)).toBeTruthy();
    expect(Object.isFrozen(PAYMENT_PROVIDERS.coinbase)).toBeTruthy();
  });

  test('the browser bake carries the SAME table as payment.capabilities', () => {
    const client = clientConfig({ payment: { providers: { paypal: { clientId: 'x' } }, products: [] } });

    expect(client.payment.capabilities).toStrictEqual(JSON.parse(JSON.stringify(PAYMENT_PROVIDERS)));
  });

  test('a config with no payment section bakes no capability table', () => {
    expect(clientConfig({ brand: { id: 'acme' } }).payment).toBe(undefined);
  });
});
