// src/api-address.js is the one home of a brand's API address: `api.<host>` for a
// host the brand owns, the Cloud Functions address of its project on a default
// Pages host, and nothing when neither can be named. Beside it, the name Google
// runs a function under.

const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { runServiceName } = require('@omega.js/config');
const { apiAddress } = require('@omega.js/config/api-address');

describe('api-address', () => {
  test('apiAddress: an owned host is api.<host>, path and port dropped', () => {
    assert.strictEqual(apiAddress('https://acme.com', 'p'), 'https://api.acme.com');
    assert.strictEqual(apiAddress('https://acme.com:8443/shop/', 'p'), 'https://api.acme.com');
  });

  test('apiAddress: a default Pages host is the project\'s omega_api Cloud Functions address', () => {
    assert.strictEqual(apiAddress('https://ian.github.io/site', 'omegajs-playground'), 'https://us-central1-omegajs-playground.cloudfunctions.net/omega_api');
  });

  test('apiAddress: a region names the Cloud Functions host it is served from', () => {
    assert.strictEqual(apiAddress('https://ian.github.io/site', 'p', 'europe-west1'), 'https://europe-west1-p.cloudfunctions.net/omega_api');
  });

  test('apiAddress: no url, a url with no scheme, or a Pages host with no project id, is the empty string', () => {
    assert.strictEqual(apiAddress('https://ian.github.io', undefined), '');
    assert.strictEqual(apiAddress('', 'p'), '');
    assert.strictEqual(apiAddress('not-a-valid-url', 'p'), '', 'the schema requires an absolute url');
  });

  test('runServiceName: a function\'s name as Google\'s logs spell it, small letters and dashes', () => {
    assert.strictEqual(runServiceName('omega_paymentsWebhookOnWrite'), 'omega-paymentswebhookonwrite');
  });
});
