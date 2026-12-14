/**
 * The dev decline simulation, checkout end (`core/js/pages/payment/checkout/
 * modules/api.js`): the ONE intent POST turns the palette's `_dev_decline` param
 * (modules/dev-section.js) into the intent route's `simulate: 'decline'`. The param
 * is the whole state, so nothing is consumed or cleared here, and it is read only
 * when omega.isDevelopment().
 *
 * The REAL file runs through esbuild with the client stubbed (harness:
 * auth/policy.test.js). The stub's storage is lodash-pathed like the real one, so
 * a nested path behaves as it does in a browser.
 */
const assert = require('node:assert/strict');
const { describe, test, loadModule } = require('@omega.js/web/test');
const path = require('node:path');
const { get: _get, set: _set } = require('lodash');
const { CORE_DIR } = require('../../lib/web-target.js');

const API_ENTRY = path.join(CORE_DIR, 'js', 'pages', 'payment', 'checkout', 'modules', 'api.js');

/** The minimum client the module reaches for, plus the captured calls. */
function makeClient({ development, storage }) {
  const requests = [];
  // Nothing about a decline is stored: the removals are captured so the tests can
  // say so out loud.
  const removals = [];

  const client = {
    requests,
    removals,
    config: { environment: development ? 'development' : 'production' },
    isDevelopment: () => development,
    storage: {
      get: (keyPath, defaultValue) => _get(storage, keyPath, defaultValue),
      set: (keyPath, value) => _set(storage, keyPath, value),
      remove: (keyPath) => { removals.push(keyPath); _set(storage, keyPath, undefined); },
    },
    request: async (url, options) => {
      requests.push({ url, options });
      if (client.failRequest) {
        throw new Error('intent route unreachable');
      }
      return { url: 'https://provider.test/checkout/abc' };
    },
  };

  return client;
}

/** Run the REAL intent call once against one page URL; hand back the payload. */
async function createIntent({ development, search = '' }) {
  const client = makeClient({ development, storage: {} });

  globalThis.window = { location: { search } };
  // The intent payload also reads the ad platforms' cookies — an empty
  // jar is what a decline rehearsal has.
  globalThis.document = { cookie: '' };
  const api = await loadModule(API_ENTRY, { omega: client });

  await api.createPaymentIntent({
    state: { product: { id: 'premium' }, frequency: 'monthly', trialEligible: false },
    provider: 'stripe',
    formData: {},
  });

  return { payload: client.requests.at(-1).options.body, removals: client.removals };
}

describe('checkout-decline', () => {
  test('decline simulation: the applied param arms the intent, and stays armed after it', async () => {
    const { payload, removals } = await createIntent({ development: true, search: '?product=premium&_dev_decline=true' });

    assert.strictEqual(payload.simulate, 'decline', 'the armed checkout should ask the intent route to simulate a decline');
    assert.deepStrictEqual(removals, [], 'the param is the whole state: nothing is consumed, so a retry declines too');
  });

  test('decline simulation: the bare param is an arm', async () => {
    const { payload } = await createIntent({ development: true, search: '?_dev_decline' });

    assert.strictEqual(payload.simulate, 'decline', 'presence is the arm: a hand-typed param needs no value');
  });

  test('decline simulation: an unarmed dev checkout sends no simulate', async () => {
    const { payload } = await createIntent({ development: true, search: '?product=premium' });

    assert.strictEqual(Object.hasOwn(payload, 'simulate'), false, 'dev alone must not simulate anything');
  });

  test('decline simulation: production never reads the param', async () => {
    const { payload } = await createIntent({ development: false, search: '?_dev_decline=true' });

    assert.strictEqual(Object.hasOwn(payload, 'simulate'), false, 'a param a real user landed on can never decline their checkout');
  });
});
