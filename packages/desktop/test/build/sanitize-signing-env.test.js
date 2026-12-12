// sanitize-signing-env tests: empty-string signing placeholders read as
// unset (app-builder-lib would otherwise path.resolve('') to the project root
// and fail with "<projectRoot> not a file").

const sanitizeSigningEnv = require('../../dist/utils/sanitize-signing-env.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/desktop/test');

describe('sanitize-signing-env', () => {
  test('deletes empty-string signing keys and reports them', () => {
    const env = { CSC_LINK: '', CSC_KEY_PASSWORD: '', PATH: '/usr/bin' };
    const removed = sanitizeSigningEnv(env);

    assert.deepStrictEqual(removed.sort(), ['CSC_KEY_PASSWORD', 'CSC_LINK']);
    assert.strictEqual('CSC_LINK' in env, false);
    assert.strictEqual('CSC_KEY_PASSWORD' in env, false);
    assert.strictEqual(env.PATH, '/usr/bin');
  });

  test('whitespace-only values count as empty', () => {
    const env = { WIN_CSC_LINK: '   ', APPLE_API_KEY: '\t' };
    const removed = sanitizeSigningEnv(env);

    assert.deepStrictEqual(removed.sort(), ['APPLE_API_KEY', 'WIN_CSC_LINK']);
    assert.strictEqual('WIN_CSC_LINK' in env, false);
  });

  test('the Windows signing keys are covered; the retired runner-logon keys are not', () => {
    // The self-hosted signer reads all of these; an empty placeholder left on
    // any of them would reach signtool's arguments as an empty string.
    const env = {
      WIN_EV_TOKEN_PATH:    '',
      WIN_CSC_KEY_PASSWORD: '  ',
      WIN_TIMESTAMP_URL:    '',
      SIGNTOOL_PATH:        '',
    };
    const removed = sanitizeSigningEnv(env);

    assert.deepStrictEqual(removed.sort(), [
      'SIGNTOOL_PATH',
      'WIN_CSC_KEY_PASSWORD',
      'WIN_EV_TOKEN_PATH',
      'WIN_TIMESTAMP_URL',
    ]);
    assert.strictEqual(Object.keys(env).length, 0);

    // The runner logon keys are retired: the runner has no service
    // and no task to hand an account to, so nothing reads them.
    assert.ok(!sanitizeSigningEnv.SIGNING_ENV_KEYS.includes('WIN_RUNNER_LOGON_ACCOUNT'), `expected ${JSON.stringify(sanitizeSigningEnv.SIGNING_ENV_KEYS)} not to include ${JSON.stringify('WIN_RUNNER_LOGON_ACCOUNT')}`);
    assert.ok(!sanitizeSigningEnv.SIGNING_ENV_KEYS.includes('WIN_RUNNER_LOGON_PASSWORD'), `expected ${JSON.stringify(sanitizeSigningEnv.SIGNING_ENV_KEYS)} not to include ${JSON.stringify('WIN_RUNNER_LOGON_PASSWORD')}`);
  });

  test('real values are NEVER touched', () => {
    const env = {
      CSC_LINK: 'config/certs/developer-id-application.p12',
      CSC_KEY_PASSWORD: 'hunter2',
      APPLE_TEAM_ID: 'ABCDE12345',
    };
    const removed = sanitizeSigningEnv(env);

    assert.deepStrictEqual(removed, []);
    assert.strictEqual(env.CSC_LINK, 'config/certs/developer-id-application.p12');
    assert.strictEqual(env.CSC_KEY_PASSWORD, 'hunter2');
    assert.strictEqual(env.APPLE_TEAM_ID, 'ABCDE12345');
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
