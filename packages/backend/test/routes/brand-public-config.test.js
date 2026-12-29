/**
 * Test: what a backend tells anybody who asks about its brand. Each case sends one real
 * request, signed in as nobody, through the `omega_api` dispatch, to a backend on a brand
 * config read off the disk by the real loader. That brand holds values for the manager and
 * the backend alone beside its public half: the answer holds the public half and none of them.
 */
const path = require('path');
const jetpack = require('fs-jetpack');

const { dispatch } = require('../../dist/omega/router.js');
const { serveOnce } = require('../lib/_handler-cases.js');
const { ownOmega } = require('../lib/_own-omega.js');
const { loadConfig } = require('../lib/_shared-config.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/backend/test');

// What nobody outside may read, by the name a failure says
const KEPT_IN = {
  billingAccount: 'billingAccounts/01ABCD-234567-89EFGH',
  organizationId: '987654321098',
  carbonCopy: 'audit@acme.test',
  fraudRule: ':risk_score: > 65',
};

const WEB_CONFIG = { apiKey: 'acme-web-key', projectId: 'acme-prod', appId: '1:2:web:3' };

function brandConfig() {
  const root = mkTmp('brand-public-config-');

  jetpack.write(path.join(root, 'config', 'omega.json5'), {
    brand: {
      id: 'acme',
      name: 'Acme',
      url: 'https://acme.test',
      contact: { email: 'support@acme.test', carbonCopy: [{ email: KEPT_IN.carbonCopy, name: 'Audit' }] },
    },
    repo: { provider: 'github', owner: 'Acme' },
    cloud: { config: WEB_CONFIG, billingAccount: KEPT_IN.billingAccount, organizationId: KEPT_IN.organizationId },
    payment: {
      products: [{ id: 'pro', name: 'Pro', type: 'subscription', unitAmount: { monthly: 900 } }],
      providers: { stripe: { publishableKey: 'pk_test_acme', radar: [{ action: 'block', predicate: KEPT_IN.fraudRule }] } },
    },
    targets: { backend: { type: 'backend' } },
  });

  return loadConfig(root, 'backend').config;
}

describe('What a backend tells anybody about its brand', () => {
  for (const [name, request, brandOf] of [
    ['GET /omega/brand', { path: '/omega/brand' }, (answer) => answer],
    ['POST /omega/special/electron-client', { path: '/omega/special/electron-client', method: 'POST', body: {} }, (answer) => answer.brand],
  ]) {
    test(`${name} answers nobody a value of the manager's or the backend's own, and still the brand's public half`, async () => {
      const omega = ownOmega({ config: brandConfig() });

      const { status, text } = await serveOnce((req, res) => dispatch(omega, req, res), request);

      assert.strictEqual(status, 200, text);
      assert.deepStrictEqual(Object.keys(KEPT_IN).filter((key) => text.includes(KEPT_IN[key])), [], text);

      const { brand, payment, cloud } = brandOf(JSON.parse(text));
      assert.strictEqual(brand.name, 'Acme');
      assert.strictEqual(brand.contact.email, 'support@acme.test');
      assert.deepStrictEqual(payment.products.map(({ id }) => id), ['pro']);
      assert.strictEqual(payment.providers.stripe.publishableKey, 'pk_test_acme');
      assert.deepStrictEqual(cloud.config, WEB_CONFIG);
    });
  }
});
