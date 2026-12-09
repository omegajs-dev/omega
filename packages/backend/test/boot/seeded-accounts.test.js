const { TEST_ACCOUNTS } = require('../../dist/test/test-accounts.js');
const assert = require('node:assert/strict');
const { describe, test, emulator } = require('@omega.js/backend/test');

/**
 * Test: seeded accounts carry the User structure
 *
 * The run seeds every test account through auth:on-create, so each user doc must
 * hold what the User helper writes. A failure here means on-create broke, and
 * every suite that signs in as a persona would fail for that one reason.
 */
describe('Seeded accounts carry the User structure on-create writes', () => {
  test('every-seeded-account-has-its-user-doc-fields', async () => {
    const { accounts, firestore } = await emulator();

    for (const accountId of Object.keys(TEST_ACCOUNTS)) {
      const account = accounts[accountId];
      assert.ok(account, `Account '${accountId}' is in the seeded accounts`);
      assert.ok(account.uid, `Account '${accountId}' has a uid`);

      const userDoc = await firestore.get(`users/${account.uid}`);
      assert.ok(userDoc, `The user doc for '${accountId}' exists`);

      // Each path is read with ?., so a missing parent fails with the account's name, not a bare TypeError.
      assert.ok(userDoc.auth?.uid, `Account '${accountId}' has auth.uid`);
      assert.ok(userDoc.auth?.email, `Account '${accountId}' has auth.email`);
      assert.ok(userDoc.api?.clientId, `Account '${accountId}' has api.clientId`);
      assert.ok(userDoc.api?.privateKey, `Account '${accountId}' has api.privateKey`);
      assert.strictEqual(account.privateKey, userDoc.api.privateKey, `Account '${accountId}' read its privateKey from Firestore`);
      assert.ok(userDoc.affiliate?.code, `Account '${accountId}' has affiliate.code`);
      assert.ok(userDoc.metadata?.created?.timestamp, `Account '${accountId}' has metadata.created.timestamp`);
      assert.ok(userDoc.metadata?.created?.timestampUNIX, `Account '${accountId}' has metadata.created.timestampUNIX`);
      assert.ok(userDoc.subscription?.product?.id, `Account '${accountId}' has subscription.product.id`);
      assert.ok(userDoc.subscription?.status, `Account '${accountId}' has subscription.status`);
    }
  });
});
