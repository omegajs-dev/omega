/**
 * The switch every Chrome and every Electron a test run launches takes: on a
 * normal run one `--host-resolver-rules` switch that resolves no host but this
 * machine, and on an extended run none, since that mode is for real services.
 *
 * Run: npm test -- test/runner/chrome/offline-args.test.js
 */
const assert = require('node:assert/strict');
const { describe, test, ownEnv } = require('@omega.js/devkit/test');

const { OFFLINE_ARGS, chromeArgs } = require('@omega.js/devkit/test/offline-args');

describe('the switches every Chrome of a run launches with', () => {
  test('a normal run refuses every host but this machine, and an extended run refuses none', () => {
    const args = chromeArgs(ownEnv(['TEST_EXTENDED_MODE']));

    assert.deepStrictEqual(args, ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost']);
    assert.deepStrictEqual(args, OFFLINE_ARGS);
    assert.deepStrictEqual(chromeArgs(ownEnv({ TEST_EXTENDED_MODE: 'true' })), []);
  });
});
