/**
 * The test-account door: every seeded persona, the seed table, and the seed's
 * create, wipe and fixture steps, gathered from the modules beside it so every
 * caller reaches them through this one file.
 */

const { getFirstPaidProduct, getPlanPricing } = require('./persona-subscription.js');
const { buildReferralFixtures } = require('./persona-referrals.js');
const {
  STATIC_ACCOUNTS,
  JOURNEY_ACCOUNTS,
  GOOGLE_ACCOUNTS,
  TEST_ACCOUNTS,
  getAccountTable,
  getAccountDefinitions,
} = require('./account-table.js');
const {
  TEST_ACCOUNT_PASSWORD,
  SEED_CONCURRENCY,
  ON_CREATE_NEVER_COMPLETED,
  SIGNUP_NEVER_COMPLETED,
  fetchPrivateKeys,
  createAccount,
  recreateAccount,
  waitForAuthTriggers,
  createTestAccounts,
  importGoogleAccount,
} = require('./account-create.js');
const {
  AUTH_CLEAR_REFUSED,
  resolveWipeProjectId,
  flushEmulatorFirestore,
  deleteTestUsers,
} = require('./account-wipe.js');
const { buildOrderFixture, seedOrderFixture, seedOrderFixtures } = require('./order-fixtures.js');
const { SESSION_PATH, buildSessionFixtures, seedSessionFixture, seedSessionFixtures } = require('./session-fixtures.js');

/**
 * Test data constants - SSOT for test values
 */
const TEST_DATA = {
  affiliateCode: 'TESTREF',
  filterUid: 'test-user-uid-12345',
  defaultProjectId: 'demo-test',
};

module.exports = {
  STATIC_ACCOUNTS,
  JOURNEY_ACCOUNTS,
  GOOGLE_ACCOUNTS,
  TEST_ACCOUNTS,
  TEST_DATA,
  TEST_ACCOUNT_PASSWORD,
  SEED_CONCURRENCY,
  ON_CREATE_NEVER_COMPLETED,
  SIGNUP_NEVER_COMPLETED,
  AUTH_CLEAR_REFUSED,
  getFirstPaidProduct,
  getPlanPricing,
  getAccountTable,
  getAccountDefinitions,
  fetchPrivateKeys,
  resolveWipeProjectId,
  flushEmulatorFirestore,
  deleteTestUsers,
  createAccount,
  recreateAccount,
  waitForAuthTriggers,
  createTestAccounts,
  importGoogleAccount,
  buildOrderFixture,
  seedOrderFixture,
  seedOrderFixtures,
  buildReferralFixtures,
  buildSessionFixtures,
  seedSessionFixture,
  seedSessionFixtures,
  SESSION_PATH,
};
