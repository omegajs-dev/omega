/**
 * Test: GET/POST /admin/firestore
 * Tests the admin Firestore read/write endpoints, and what a write logs
 * Requires admin authentication
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError } = require('@omega.js/backend/test');
const { ADMIN, ownBackend, assertNoneHolds, assertOneHolds } = require('../../lib/_request-lines.js');
const TEST_PATH = '_test/firestore-test-doc';

describe('Admin Firestore read/write operations', () => {
  // Test 1: Setup - write a test document first
  test('setup-test-document', async () => {
    const http = (await emulator()).http.as('admin');
    const testData = {
      testField: 'read-test-value',
      timestamp: new Date().toISOString(),
      nested: {
        field1: 'nested-value',
        field2: 42,
      },
    };

    const writeResponse = await http.post('omega/admin/firestore', {
      path: TEST_PATH,
      document: testData,
    });

    assertSuccess(writeResponse, 'Setup: Firestore write should succeed');
  });

  // Test 2: Admin can read document
  test('admin-read-succeeds', async () => {
    const http = (await emulator()).http.as('admin');
    const readResponse = await http.get('omega/admin/firestore', {
      path: TEST_PATH,
    });

    assertSuccess(readResponse, 'Firestore read should succeed with admin auth');
    assert.notStrictEqual(readResponse.data.testField, undefined, 'Response should contain test data');
    assert.strictEqual(readResponse.data.testField, 'read-test-value', 'Read data should match written data');
    assert.notStrictEqual(readResponse.data.nested.field1, undefined, 'Response should contain nested data');
    assert.strictEqual(readResponse.data.nested.field2, 42, 'Nested field should match written data');
  });

  // Test 3: Reading non-existent document returns empty/undefined/null
  test('read-nonexistent-returns-empty', async () => {
    const http = (await emulator()).http.as('admin');
    const readResponse = await http.get('omega/admin/firestore', {
      path: '_test/nonexistent-document-12345',
    });

    assertSuccess(readResponse, 'Reading non-existent document should succeed');
    const isEmpty = readResponse.data === undefined
      || readResponse.data === null
      || (typeof readResponse.data === 'object' && Object.keys(readResponse.data).length === 0);
    assert.ok(isEmpty, 'Non-existent document should return undefined, null, or empty object');
  });

  // Test 4: Missing path returns 400 error
  test('missing-path-rejected', async () => {
    const http = (await emulator()).http.as('admin');
    const readResponse = await http.get('omega/admin/firestore', {});

    assertError(readResponse, 400, 'Missing path should return 400');
  });

  // Test 5: Unauthenticated request fails
  test('unauthenticated-rejected', async () => {
    const { http } = await emulator();
    const readResponse = await http.get('omega/admin/firestore', {
      path: TEST_PATH,
    });

    assertError(readResponse, 401, 'Firestore read should fail without authentication');
  });

  // Test 6: Non-admin user fails
  test('non-admin-rejected', async () => {
    const http = (await emulator()).http.as('user');
    const readResponse = await http.get('omega/admin/firestore', {
      path: TEST_PATH,
    });

    assertError(readResponse, 403, 'Firestore read should fail for non-admin user');
  });
});

describe('An admin who writes a user\'s record to Firestore', () => {
  test('a-line-holds-the-path-and-the-field-names-and-none-what-stands-in-them', async (t) => {
    const { ask, read } = await ownBackend(t, { docs: ADMIN.docs });
    const document = {
      auth: { uid: 'user-1', email: 'quentin.featherstone@example.com' },
      personal: { name: { first: 'Quentin', last: 'Featherstone' } },
      api: { privateKey: 'key-of-the-user' },
      attribution: { source: 'footer' },
    };

    const { status, text, lines } = await ask({ path: '/omega/admin/firestore', method: 'POST', body: { path: 'users/user-1', document }, key: ADMIN.key });

    assert.strictEqual(status, 200, text);
    const { metadata, ...written } = await read('users/user-1');
    assert.deepStrictEqual(written, document, 'the record is written as it was sent');
    assertOneHolds(lines, ['users/user-1', 'auth', 'personal', 'attribution']);
    assertNoneHolds(lines, ['quentin', 'featherstone', 'key-of-the-user', ...ADMIN.named]);
  });
});
