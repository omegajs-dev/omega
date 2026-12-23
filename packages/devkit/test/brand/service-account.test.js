/**
 * The brand secrets folder's ONE spelling.
 *
 * `.omega/secrets/` is a FOLDER the cloud manage service mints into, and
 * modules across the manager and the backend read its two files by these names.
 * That no package types the path by hand is brand-paths.test.js's.
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { SECRETS_DIR, SERVICE_ACCOUNT_REL, GOOGLE_OAUTH_REL } = require('../../src/service-account.js');

describe('service-account', () => {
  test('the secrets folder and its two files have one spelling', () => {
    assert.strictEqual(SECRETS_DIR, path.join('.omega', 'secrets'));
    assert.strictEqual(SERVICE_ACCOUNT_REL, path.join(SECRETS_DIR, 'service-account.json'));
    assert.strictEqual(GOOGLE_OAUTH_REL, path.join(SECRETS_DIR, 'google-oauth.json'));
  });
});
