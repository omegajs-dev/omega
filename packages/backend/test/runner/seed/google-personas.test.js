/**
 * Test: the Google picker personas the run's seed imported, read from the real
 * Auth emulator. A second seed over a warm emulator, which Auth refuses unless
 * the wipe cleared them first, is the adopting run of
 * `test/commands/test/emulator.test.js`.
 */
const { GOOGLE_ACCOUNTS } = require('../../../dist/test/test-accounts.js');
const assert = require('node:assert/strict');
const { describe, test, emulator } = require('@omega.js/backend/test');

describe('Google picker personas', () => {
  test('each-seeded-persona-carries-its-google-provider', async () => {
    const { admin, config } = await emulator();

    for (const account of Object.values(GOOGLE_ACCOUNTS)) {
      const record = await admin.auth().getUser(account.uid);

      // The whole point of these personas: the emulator's Google sign-in
      // picker lists an account only while its record carries the provider.
      assert.strictEqual(record.email, account.email.replace('{domain}', config.domain));
      assert.ok(record.providerData.some((provider) => provider.providerId === 'google.com'), `${account.uid} has its google.com provider`);
    }
  });
});
