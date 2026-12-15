/**
 * The unsubscribe signing key guard. The key is the manager's to mint; when it
 * is absent anyway, the failure has to NAME it, never reach node's crypto as an
 * undefined key at a customer's first order email.
 *
 * libraries/env.js is the ONE reader of the key, so the named error is its
 * MissingEnvKeyError, and the boot guard refuses long before an email does.
 *
 * Plain-node unit test (no emulator, no network).
 */
const crypto = require('crypto');

const { buildUnsubscribeUrl } = require('../../dist/omega/libraries/email/prepare.js');
const assert = require('node:assert/strict');
const { describe, test, ownEnv } = require('@omega.js/backend/test');

// An env of the case's own holding `value` as the key, or no key at all.
const keyed = (value) => ownEnv({ UNSUBSCRIBE_HMAC_KEY: value });

const LINK = {
  email: 'Customer@Example.com',
  groupId: 123,
  template: 'order',
  websiteUrl: 'https://brand.dev',
};

describe('Email unsubscribe signing key guard (UNSUBSCRIBE_HMAC_KEY)', () => {
  test('an unset UNSUBSCRIBE_HMAC_KEY throws a named error that says the key', () => {
    assert.throws(() => buildUnsubscribeUrl({ ...LINK, env: keyed(undefined) }), (error) => {
      assert.strictEqual(error.name, 'MissingEnvKeyError');
      assert.match(error.message, /UNSUBSCRIBE_HMAC_KEY/);
      // Not node's crypto TypeError: the point of the guard
      assert.strictEqual(error instanceof TypeError, false);
      return true;
    });
  });

  test('an empty UNSUBSCRIBE_HMAC_KEY is just as missing', () => {
    assert.throws(() => buildUnsubscribeUrl({ ...LINK, env: keyed('') }), { message: /UNSUBSCRIBE_HMAC_KEY/ });
  });

  test('with the key set, the link carries a lowercase-email signature', () => {
    const url = buildUnsubscribeUrl({ ...LINK, env: keyed('unit-test-key') });

    const expected = crypto.createHmac('sha256', 'unit-test-key').update('customer@example.com').digest('hex');
    assert.ok(url.startsWith('https://brand.dev/portal/email-preferences?'));
    assert.ok(url.endsWith(`&sig=${expected}`));
  });
});
