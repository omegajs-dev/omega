/**
 * Test: PayPal, Chargebee and Coinbase each end in an error when they take a request and never
 * answer it, so no request, no webhook and no nightly job waits for one of them for good.
 *
 * The real libraries up to `globalThis.fetch`, the wire, which the case answers. The clock of the
 * limit is the case's own.
 */
const assert = require('node:assert/strict');
const { describe, test, before } = require('@omega.js/backend/test');
const instance = require('../../dist/omega/index.js');
const PayPal = require('../../dist/omega/libraries/payment/providers/paypal.js');
const Chargebee = require('../../dist/omega/libraries/payment/providers/chargebee.js');
const Coinbase = require('../../dist/omega/libraries/payment/providers/coinbase.js');
const { ownOmega } = require('../lib/_own-omega.js');

const KEY = 'key-of-the-case';
const FIVE_MINUTES = 5 * 60 * 1000;

const isLogin = (url) => url.endsWith('/v1/oauth2/token');
const loggedIn = () => Response.json({ access_token: 'token-of-the-case', expires_in: 3600 });

/** A request that is taken and never answered. As with the real `fetch`, its signal ends it. */
const neverAnswered = ({ signal }) => new Promise((resolve, reject) => {
  signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
});

/** An answer that begins and never ends, but for the signal of its request. */
const halfAnswered = ({ signal }) => new Response(new ReadableStream({
  start(stream) {
    stream.enqueue(new TextEncoder().encode('{'));
    signal?.addEventListener('abort', () => stream.error(signal.reason), { once: true });
  },
}));

// Each service, and what it does with a request
const SERVICES = {
  'PayPal, which leaves the login unanswered': { library: PayPal, wire: (url, init) => neverAnswered(init), asked: 2 },
  'PayPal, which takes the login alone': { library: PayPal, wire: (url, init) => (isLogin(url) ? loggedIn() : neverAnswered(init)), asked: 3 },
  'PayPal, which stops half way through its answer': { library: PayPal, wire: (url, init) => (isLogin(url) ? loggedIn() : halfAnswered(init)), asked: 3 },
  Chargebee: { library: Chargebee, wire: (url, init) => neverAnswered(init), asked: 1 },
  Coinbase: { library: Coinbase, wire: (url, init) => neverAnswered(init), asked: 1 },
};

describe('a payment service that never answers', () => {
  let keys;

  before(() => {
    // PayPal and Chargebee read their public half off the one instance
    const { config, options } = ownOmega({ instance, env: { OMEGA_LICENSE_STATUS: undefined, PAYPAL_CLIENT_SECRET: KEY, CHARGEBEE_API_KEY: KEY, COINBASE_COMMERCE_API_KEY: KEY } });
    config.payment.providers.paypal.clientId = 'client-id';
    config.payment.providers.chargebee.site = 'brand-test';
    keys = options.env;
  });

  for (const [service, { library, wire, asked }] of Object.entries(SERVICES)) {
    test(`${service}: whoever asks hears an error before the five minutes of a nightly job are over`, async (t) => {
      const { mock } = t.mock.method(globalThis, 'fetch', async (url, init) => wire(url, init));
      t.mock.timers.enable({ apis: ['AbortSignal.timeout'] });
      let end = null;

      // A copy of the env has a login of its own
      library.request('/anything', { env: { ...keys } }).then(() => { end = 'an answer'; }, () => { end = 'an error'; });
      await t.waitFor(() => assert.strictEqual(mock.callCount(), asked, 'the premise: it is asked'));
      t.mock.timers.tick(FIVE_MINUTES);

      await t.waitFor(() => assert.strictEqual(end, 'an error'));
    });
  }
});
