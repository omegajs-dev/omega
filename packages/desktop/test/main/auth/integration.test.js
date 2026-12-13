// Integration tests for lib/auth.js (`omega.auth`): actually hits Firebase.
//
// The SIGN-IN proof is the root desktop auth lane (test/e2e/desktop-auth.serial.test.js):
// a persona the backend emulator seeds, signed in through the real deep link.
//
// To run: `npx omega test --extended` (the cases below need a cloud.config in
// src/defaults/config/omega.json5 to have any Firebase to talk to).

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

// These hit REAL Firebase, so they're gated behind extended mode (the cross-framework
// `TEST_EXTENDED_MODE` opt-in). `npx omega test --extended` (or TEST_EXTENDED_MODE=true) runs
// them; default is skip so `npx omega test` stays fast + offline-safe.
const EXTENDED_OPTED_IN = process.env.TEST_EXTENDED_MODE === 'true'
                       || process.env.TEST_EXTENDED_MODE === '1';

function checkSkipReason() {
  if (!EXTENDED_OPTED_IN) return 'extended tests skipped: pass --extended or set TEST_EXTENDED_MODE=true';
  return null;
}

const skipReason = checkSkipReason();

describe('auth (main, integration)', { skip: skipReason || false }, () => {
  inApp('main', ({ test, steps, omega }) => {
    const step = steps();

    test('firebase loaded (cloud.config present in test config)', step((t) => {
      if (!omega.auth._firebaseAuth) {
        return t.skip('cloud.config not set in default config: set one in src/defaults/config/omega.json5 to run');
      }
      return Boolean(omega.auth._firebaseAuth);
    }), (loaded) => assert.ok(loaded));
  });
});
