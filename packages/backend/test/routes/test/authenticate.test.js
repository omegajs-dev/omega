/**
 * Test: test/authenticate
 * Tests different authentication methods using new RESTful API
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess } = require('@omega.js/backend/test');
describe('Authentication methods (RESTful)', () => {
  // Test 1: Unauthenticated request
  test('no-auth', async () => {
    const { http } = await emulator();
    const response = await http.get('omega/test/authenticate');

    assertSuccess(response, 'Should succeed without auth');
    assert.strictEqual(response.data.authenticated, false, 'User should not be authenticated');
  });

  // Test 2: Private key authentication
  test('private-key', async () => {
    const { accounts } = await emulator();
    const http = (await emulator()).http.as('basic');
    const response = await http.get('omega/test/authenticate');

    assertSuccess(response, 'Should succeed with privateKey');
    assert.strictEqual(response.data.authenticated, true, 'User should be authenticated');
    assert.strictEqual(response.data.user.auth.uid, accounts.basic.uid, 'UID should match');
  });

  // Test 2b: a brand's own key on the stored document reaches ctx.user,
  // the stored document this route answers with
  test('brand-key-on-ctx-user', async (t) => {
    const { accounts, firestore, admin } = await emulator();
    const http = (await emulator()).http.as('basic');
    const docPath = `users/${accounts.basic.uid}`;

    await firestore.set(docPath, { notes: { created: 3 } }, { merge: true });
    t.after(() => firestore.set(docPath, { notes: admin.firestore.FieldValue.delete() }, { merge: true }));

    const response = await http.get('omega/test/authenticate');

    assertSuccess(response, 'Should succeed with privateKey');
    assert.deepStrictEqual(response.data.user.notes, { created: 3 }, 'the brand key rides through');
    assert.strictEqual(response.data.user.auth.uid, accounts.basic.uid, 'the framework keys still resolve');
  });

  // Test 3: Invalid private key
  test('invalid-private-key', async () => {
    const { http } = await emulator();
    const response = await http.withPrivateKey('invalid-key-12345').get('omega/test/authenticate');

    assertSuccess(response, 'Should succeed but not authenticate');
    assert.strictEqual(response.data.authenticated, false, 'Invalid key should not authenticate');
  });

  // Test 4: Admin (admin key) authentication
  test('admin-key-header', async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.get('omega/test/authenticate');

    assertSuccess(response, 'Should succeed with admin key');
    assert.strictEqual(response.data.authenticated, true, 'User should be authenticated');
    assert.strictEqual(response.data.user.roles?.admin, true, 'Should have admin role');
  });

  // Test 5: The RETIRED wire: the real admin key as a request parameter
  // must NOT grant admin (only the omega-admin-key header does). Query and
  // body merge into the SAME request.data object, so the query variant
  // covers both lanes (the route is GET-only).
  test('a-legacy-clients-key-field-authenticates-nothing', async () => {
    const { http, config } = await emulator();
    const viaQuery = await http.get('omega/test/authenticate', {
      backendManagerKey: config.adminKey,
    });

    assertSuccess(viaQuery, 'Request itself should succeed');
    assert.strictEqual(viaQuery.data.authenticated, false, 'Legacy backendManagerKey param must NOT authenticate');
    assert.strictEqual(viaQuery.data.user.roles?.admin ?? false, false, 'Legacy backendManagerKey param must NOT grant admin');
  });
});
