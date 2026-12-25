/**
 * Test: events/auth/on-create.js: what a new account's event stores on a user
 * document that something else wrote first. `omega manage` makes an admin's
 * account and writes its role and its plan at once, and the event for that
 * account may run after.
 *
 * Its log line is on-create-log.test.js's.
 */
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const onCreate = loadHandler(require.resolve('../../../dist/omega/events/auth/on-create.js'));
const assert = require('node:assert/strict');
const { describe, test, writeTree } = require('@omega.js/backend/test');
const { ownFirestore } = require('../../lib/_own-firestore.js');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');

const ADMIN = '_test-on-create-admin';
const PLAIN = '_test-on-create-plain';

// What `omega manage` writes on the account it just made, and nothing else
const MANAGED = { roles: { admin: true }, subscription: { product: { id: 'pro', name: 'Pro' }, status: 'active' } };

// The brand's own hook, which hands back the document it finds
const HOOK = `export default async ({ omega, user, context }) => {
  context.found = (await omega.firebase.admin.firestore().doc(\`users/\${user.uid}\`).get()).data();
};
`;

/** The UserRecord the trigger delivers for an account just made with a password. */
const newUser = (uid) => ({
  uid,
  email: `${uid}@test.invalid`,
  metadata: { creationTime: new Date().toISOString() },
  providerData: [{ providerId: 'password', uid: `${uid}@test.invalid`, email: `${uid}@test.invalid` }],
});

describe('on-create keeps what stands on the document', () => {
  test('a-role-and-a-plan-written-first-stay-and-the-rest-is-filled-in-around-them', async () => {
    const own = await ownFirestore({ docs: { 'meta/stats': { users: { total: 0 } }, [`users/${ADMIN}`]: MANAGED }, authUids: [ADMIN, PLAIN] });
    const omega = ownOmega({ admin: own.admin, cwd: writeTree({ 'hooks/auth/on-create.js': HOOK }, 'omega-on-create-') });
    const { ctx } = ownContext(omega);

    /** Run the event for one account: its document after, and the one the hook found. */
    const created = async (uid) => {
      const context = { eventType: 'providers/firebase.auth/eventTypes/user.create' };
      await onCreate({ ctx, omega, user: newUser(uid), context });
      return { doc: await own.read(`users/${uid}`), found: context.found };
    };

    const { doc, found } = await created(ADMIN);

    assert.strictEqual(doc.roles.admin, true);
    assert.deepStrictEqual(doc.subscription.product, MANAGED.subscription.product);
    assert.strictEqual(doc.subscription.status, 'active');

    // All the event writes for an account with no document yet is there too
    const { doc: plain } = await created(PLAIN);
    assert.deepStrictEqual([doc.auth.uid, doc.auth.email], [ADMIN, `${ADMIN}@test.invalid`]);
    assert.ok(doc.api.clientId && doc.api.privateKey, 'the account has its api keys');
    assert.deepStrictEqual(doc.flags, plain.flags, 'its signup is still to come');
    for (const part of [(user) => user, ({ roles }) => roles, ({ subscription }) => subscription]) {
      assert.deepStrictEqual(Object.keys(part(doc)).sort(), Object.keys(part(plain)).sort());
    }

    assert.deepStrictEqual(found, doc, 'the brand\'s hook ran, on the whole document');
  });
});
