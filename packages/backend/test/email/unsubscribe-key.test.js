/**
 * The unsubscribe signing key guard (#569) — a brand deployed without
 * UNSUBSCRIBE_HMAC_KEY used to crash inside node's crypto with
 * `The "key" argument must be of type string ... Received undefined`, and only
 * ever at a real customer's first order email. The key is the manager's to
 * mint; when it is absent anyway, the failure has to NAME it.
 *
 * Since #581 there is ONE reader of the key — libraries/env.js, the reader
 * every framework env read goes through — so the named error is its
 * MissingEnvKeyError, and the boot guard refuses long before an email does.
 *
 * Plain-node unit test (no emulator, no network).
 */
const crypto = require('crypto');

const { buildUnsubscribeUrl } = require('../../dist/omega/libraries/email/prepare.js');
const assert = require('node:assert/strict');
const { describe, test, withEnv } = require('@omega.js/backend/test');

// Each case forces its own key, or none, for its one body.
function withKey(value, fn) {
  return withEnv({ UNSUBSCRIBE_HMAC_KEY: value }, fn);
}

const LINK = {
  email: 'Customer@Example.com',
  groupId: 123,
  template: 'order',
  websiteUrl: 'https://brand.dev',
};

describe('Email unsubscribe signing key guard (UNSUBSCRIBE_HMAC_KEY)', () => {
  test('an unset UNSUBSCRIBE_HMAC_KEY throws a named error that says the key', () => {
    withKey(undefined, () => {
      assert.throws(() => buildUnsubscribeUrl(LINK), (error) => {
        assert.strictEqual(error.name, 'MissingEnvKeyError');
        assert.match(error.message, /UNSUBSCRIBE_HMAC_KEY/);
        // Not node's crypto TypeError: the point of the guard
        assert.strictEqual(error instanceof TypeError, false);
        return true;
      });
    });
  });

  test('an empty UNSUBSCRIBE_HMAC_KEY is just as missing', () => {
    withKey('', () => {
      assert.throws(() => buildUnsubscribeUrl(LINK), { message: /UNSUBSCRIBE_HMAC_KEY/ });
    });
  });

  test('with the key set, the link carries a lowercase-email signature', () => {
    const url = withKey('unit-test-key', () => buildUnsubscribeUrl(LINK));

    const expected = crypto.createHmac('sha256', 'unit-test-key').update('customer@example.com').digest('hex');
    assert.ok(url.startsWith('https://brand.dev/portal/email-preferences?'));
    assert.ok(url.endsWith(`&sig=${expected}`));
  });
});
