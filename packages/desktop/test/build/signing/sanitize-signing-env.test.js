// sanitize-signing-env tests: empty-string signing placeholders read as
// unset (app-builder-lib would otherwise path.resolve('') to the project root
// and fail with "<projectRoot> not a file").

const sanitizeSigningEnv = require('../../../dist/utils/sanitize-signing-env.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/desktop/test');

describe('sanitize-signing-env', () => {
  test('deletes empty-string signing keys and reports them', () => {
    const env = { CSC_LINK: '', CSC_INSTALLER_LINK: '', CSC_KEY_PASSWORD: '', PATH: '/usr/bin' };
    const removed = sanitizeSigningEnv(env);

    assert.deepStrictEqual(removed.sort(), ['CSC_INSTALLER_LINK', 'CSC_KEY_PASSWORD', 'CSC_LINK']);
    assert.deepStrictEqual(env, { PATH: '/usr/bin' });
  });

  test('whitespace-only values count as empty', () => {
    const env = { WIN_CSC_LINK: '   ', APPLE_API_KEY: '\t' };
    const removed = sanitizeSigningEnv(env);

    assert.deepStrictEqual(removed.sort(), ['APPLE_API_KEY', 'WIN_CSC_LINK']);
    assert.strictEqual('WIN_CSC_LINK' in env, false);
  });

  test('an empty line for any signing key reads as not set, and a real value stays', () => {
    // A signer takes an empty placeholder for a value: a path, an argument or a login of nothing
    const signingKeys = [
      'CSC_LINK', 'CSC_KEY_PASSWORD', 'CSC_INSTALLER_LINK', 'CSC_INSTALLER_KEY_PASSWORD',
      'APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER', 'APPLE_TEAM_ID',
      'WIN_EV_TOKEN_PATH', 'WIN_CSC_KEY_PASSWORD', 'SIGNTOOL_PATH', 'WIN_TIMESTAMP_URL',
      // The cloud signing services
      'AZURE_TENANT_ID', 'AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET', 'AZURE_TRUSTED_SIGNING_ENDPOINT',
      'SSLCOM_USERNAME', 'SSLCOM_PASSWORD', 'SSLCOM_CREDENTIAL_ID', 'DIGICERT_API_KEY', 'DIGICERT_KEYPAIR_ALIAS',
      // electron-builder's own names
      'CSC_NAME', 'WIN_CSC_LINK', 'APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD',
    ];
    const envOf = (value) => Object.fromEntries(signingKeys.map((key) => [key, value]));

    const empty = { ...envOf(''), PATH: '/usr/bin' };
    assert.deepStrictEqual(sanitizeSigningEnv(empty).sort(), [...signingKeys].sort());
    assert.deepStrictEqual(empty, { PATH: '/usr/bin' });

    const filled = envOf('a-real-value');
    assert.deepStrictEqual(sanitizeSigningEnv(filled), []);
    assert.deepStrictEqual(filled, envOf('a-real-value'));
  });

  test('unset keys stay unset (no accidental creation)', () => {
    const env = {};
    const removed = sanitizeSigningEnv(env);

    assert.deepStrictEqual(removed, []);
    assert.strictEqual(Object.keys(env).length, 0);
  });

  test('non-string values (paranoia) are left alone', () => {
    const env = { CSC_LINK: undefined };
    sanitizeSigningEnv(env);
    // The key exists with undefined: typeof undefined !== 'string', untouched.
    assert.strictEqual('CSC_LINK' in env, true);
  });
});
