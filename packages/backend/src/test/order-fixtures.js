/**
 * A persona's canonical purchase record: the `payments-orders/{orderId}` doc its
 * seeded subscription names, built from the same resolved subscription the
 * user doc carries, and seeded beside it.
 */

const { assertEmulator } = require('./emulator-admin.js');
const { getFirstPaidProduct, resolveSeededSubscription } = require('./persona-subscription.js');
const { getAccountTable } = require('./account-table.js');

/**
 * Build a persona's canonical purchase record. Pure: the shape only, no writes.
 * The record is the persona's own resolved subscription in `unified` (what a
 * purchase writes to the order: events/firestore/payments-webhooks/on-write.js
 * writes the same unified object to the user doc and the order), plus the order's
 * `metadata` and `requests` blocks, and the plan that was BOUGHT (held, or lapsed from).
 * @param {string} key - Account key in TEST_ACCOUNTS (e.g. 'journey-flows-cancel')
 * @param {object} [config] - @omega.js/backend config (resolves the paid product)
 * @param {object} [extraAccounts] - Project-defined accounts from test/_init.js, keyed
 *   by id: a project persona's seeded order is as real as a framework one's
 * @returns {{ orderId: string, doc: object }|null} null when the persona bought nothing
 */
function buildOrderFixture(key, config, extraAccounts) {
  const account = getAccountTable(extraAccounts)[key];

  if (!account) {
    throw new Error(`No seeded persona named ${key}: there is no order fixture to seed`);
  }

  const subscription = resolveSeededSubscription(account.properties?.subscription, config);
  const payment = subscription.payment || {};

  if (!payment.orderId) {
    return null;
  }

  // The plan the order records is the persona's own; the fallback is only for a
  // persona sitting on basic today because the paid term it bought ran out.
  const product = subscription.product?.id !== 'basic'
    ? subscription.product
    : getFirstPaidProduct(config);

  const now = new Date();
  const stamp = { timestamp: now.toISOString(), timestampUNIX: Math.floor(now.getTime() / 1000) };

  return {
    orderId: payment.orderId,
    doc: {
      id: payment.orderId,
      type: 'subscription',
      owner: account.uid,
      productId: product.id,
      provider: payment.provider,
      resourceId: payment.resourceId,
      unified: {
        ...subscription,
        product: { id: product.id, name: product.name },
      },
      // A real order carries the cancel/refund requests the routes write onto it
      // and the stamps of the event that last touched it. Nothing has requested
      // anything of a seeded order, and no webhook wrote it: the seed did.
      requests: {
        cancellation: null,
        refund: null,
      },
      metadata: {
        created: { ...stamp },
        updated: { ...stamp },
        updatedBy: {
          event: {
            name: 'seed',
            id: null,
          },
        },
      },
    },
  };
}

/**
 * Seed a persona's purchase record, which account creation never writes. Three
 * surfaces read it: the test cancel provider (the plan's product id off the LIVE
 * order), the test webhook library (rebuilds a provider subscription from its
 * `unified`) and the per-owner trial-eligibility query. Only a seed carrying
 * `subscription.payment.orderId` has one; its status mirrors the subscription's.
 * @param {object} admin - Firebase admin instance (pointed at the emulator)
 * @param {string} key - Account key in TEST_ACCOUNTS (e.g. 'journey-flows-cancel')
 * @param {object} [config] - @omega.js/backend config (resolves the paid product)
 * @param {object} [extraAccounts] - Project-defined accounts from test/_init.js
 * @returns {Promise<object|null>} `{ orderId, status }`, or null when the persona carries no order
 */
async function seedOrderFixture(admin, key, config, extraAccounts) {
  const fixture = buildOrderFixture(key, config, extraAccounts);

  if (!fixture) {
    return null;
  }

  assertEmulator(admin, { firestore: true });
  await admin.firestore().doc(`payments-orders/${fixture.orderId}`).set(fixture.doc, { merge: true });

  return { orderId: fixture.orderId, status: fixture.doc.unified.status };
}

/**
 * Seed EVERY persona's purchase record: the boot-seed counterpart of the
 * per-persona reset (routes/test/reset-account). A project's own personas
 * (`test/_init.js` accounts) are seeded on exactly the same terms, since the
 * same seeder resolves their subscriptions.
 *
 * @param {object} admin - Firebase admin instance (pointed at the emulator)
 * @param {object} [config] - @omega.js/backend config (resolves the paid product)
 * @param {object} [extraAccounts] - Project-defined accounts from test/_init.js
 * @returns {Promise<string[]>} The order ids seeded
 */
async function seedOrderFixtures(admin, config, extraAccounts) {
  const all = getAccountTable(extraAccounts);
  const seeded = await Promise.all(
    Object.keys(all).map((key) => seedOrderFixture(admin, key, config, extraAccounts)),
  );

  return seeded.filter(Boolean).map((order) => order.orderId);
}

module.exports = {
  buildOrderFixture,
  seedOrderFixture,
  seedOrderFixtures,
};
