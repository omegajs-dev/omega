/**
 * Unit tests for @omega.js/config's secrets module — secret-shaped-key
 * detection (secrets live in .env, never in config).
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { findSecretKeys, SECRET_KEY_PATTERN } = require('../../src/index.js');
const { isSecretKey } = require('@omega.js/config/secrets');

describe('secrets', () => {
  test('flags secret-shaped keys at any depth, case-insensitive', () => {
    const found = findSecretKeys({
      stripeSecret: 'x',
      payment: { providers: { stripe: { apiSecret: 'x' } } },
      api: { privateKey: 'x' },
      GOOGLE_ANALYTICS_SECRET: 'x',
    });

    assert.deepStrictEqual(found.sort(), [
      'GOOGLE_ANALYTICS_SECRET',
      'api.privateKey',
      'payment.providers.stripe.apiSecret',
      'stripeSecret',
    ]);
  });

  test('flags on key NAME even with empty/placeholder values, walks arrays with indices', () => {
    const found = findSecretKeys({
      webhookSecret: '',
      payment: { products: [{ stripe: { productId: 'x' } }, { signingSecret: null }] },
    });

    assert.deepStrictEqual(found.sort(), ['payment.products[1].signingSecret', 'webhookSecret']);
  });

  test('public credentials pass by design', () => {
    const found = findSecretKeys({
      cloud: { config: { apiKey: 'public-web-key' } },
      payment: { providers: { stripe: { publishableKey: 'pk_test_x' }, paypal: { clientId: 'x' } } },
      connections: { google: { clientId: 'x' } },
      brand: { secrets: 'not-a-match-plural' },
    });

    assert.deepStrictEqual(found, []);
    assert.strictEqual(SECRET_KEY_PATTERN.test('publishableKey'), false);
  });

  test('secret shapes are flagged: service-account snake_case, secretKey, password, token forms', () => {
    const found = findSecretKeys({
      cloud: { serviceAccount: { private_key: '-----BEGIN-----', private_key_id: 'abc' } },
      payment: { providers: { stripe: { secretKey: 'sk_live_x' } } },
      auth: { password: 'x', accessToken: 'x', refresh_token: 'x' },
      integrations: { github: { token: 'ghp_x' } },
    });

    for (const expected of [
      'cloud.serviceAccount.private_key',
      'cloud.serviceAccount.private_key_id',
      'payment.providers.stripe.secretKey',
      'auth.password',
      'auth.accessToken',
      'auth.refresh_token',
      'integrations.github.token',
    ]) {
      assert.ok(found.includes(expected), `missing ${expected}`);
    }
  });

  test('one name is asked for as a whole config is: a secret shape is one, a public credential is none', () => {
    const names = ['password', 'newPassword', 'refresh_token', 'secretKey', 'email', 'publishableKey', 'passwordHint'];

    assert.deepStrictEqual(names.map((name) => isSecretKey(name)), [true, true, true, true, false, false, false]);
  });

  test('public key shapes still pass: vapidKey, siteKey, apiKey', () => {
    const found = findSecretKeys({
      cloud: { messaging: { vapidKey: 'B_public' }, config: { apiKey: 'public' } },
      captcha: { providers: { recaptcha: { siteKey: 'public' } } },
    });
    assert.deepStrictEqual(found, []);
  });
});
