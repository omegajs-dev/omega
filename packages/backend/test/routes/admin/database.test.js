/**
 * Test: GET/POST /admin/database
 * Tests the admin Realtime Database read/write endpoints, and what a write logs
 * Requires admin authentication
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError } = require('@omega.js/backend/test');
const { ADMIN, ownBackend, assertNoneHolds, assertOneHolds } = require('../../lib/_request-lines.js');
const TEST_PATH = '_test/database-test';

describe('Admin Realtime Database read/write operations', () => {
  // Test 1: Setup - write test data first
  test('setup-test-data', async () => {
    const http = (await emulator()).http.as('admin');
    const testData = {
      testField: 'database-test-value',
      timestamp: new Date().toISOString(),
      nested: {
        field1: 'nested-value',
        field2: 123,
      },
    };

    const writeResponse = await http.post('omega/admin/database', {
      path: TEST_PATH,
      document: testData,
    });

    assertSuccess(writeResponse, 'Setup: Database write should succeed');
  });

  // Test 2: Admin can read data
  test('admin-read-succeeds', async () => {
    const http = (await emulator()).http.as('admin');
    const readResponse = await http.get('omega/admin/database', {
      path: TEST_PATH,
    });

    assertSuccess(readResponse, 'Database read should succeed with admin auth');
    assert.notStrictEqual(readResponse.data.testField, undefined, 'Response should contain test data');
    assert.strictEqual(readResponse.data.testField, 'database-test-value', 'Read data should match written data');
    assert.notStrictEqual(readResponse.data.nested.field1, undefined, 'Response should contain nested data');
    assert.strictEqual(readResponse.data.nested.field2, 123, 'Nested field should match written data');
  });

  // Test 3: Reading non-existent path returns empty/null
  test('read-nonexistent-returns-null', async () => {
    const http = (await emulator()).http.as('admin');
    const readResponse = await http.get('omega/admin/database', {
      path: '_test/nonexistent-path-12345',
    });

    assertSuccess(readResponse, 'Reading non-existent path should succeed');
    const data = readResponse.data;
    const isEmpty = data === null
      || data === undefined
      || (typeof data === 'object' && Object.keys(data).length === 0);
    assert.ok(isEmpty, `Non-existent path should return null, undefined, or empty object, got: ${JSON.stringify(data)}`);
  });

  // Test 4: Missing path returns 400 error
  test('missing-path-rejected', async () => {
    const http = (await emulator()).http.as('admin');
    const readResponse = await http.get('omega/admin/database', {});

    assertError(readResponse, 400, 'Missing path should return 400');
  });

  // Test 5: Unauthenticated request fails
  test('unauthenticated-rejected', async () => {
    const { http } = await emulator();
    const readResponse = await http.get('omega/admin/database', {
      path: TEST_PATH,
    });

    assertError(readResponse, 401, 'Database read should fail without authentication');
  });

  // Test 6: Non-admin user fails
  test('non-admin-rejected', async () => {
    const http = (await emulator()).http.as('basic');
    const readResponse = await http.get('omega/admin/database', {
      path: TEST_PATH,
    });

    assertError(readResponse, 403, 'Database read should fail for non-admin user');
  });
});

describe('An admin who writes a person\'s record to the Realtime Database', () => {
  test('a-line-holds-the-path-and-the-field-names-and-none-what-stands-in-them', async (t) => {
    const { admin } = await emulator();
    const { ask, omega } = await ownBackend(t, { docs: ADMIN.docs });
    // The run's own database, at a path of the case's own: ownFirestore has none
    omega.firebase.admin.database = () => admin.database();
    const ref = admin.database().ref('_test/database-lines');
    t.after(() => ref.remove());
    const document = {
      auth: { uid: 'user-1', email: 'quentin.featherstone@example.com' },
      personal: { name: { first: 'Quentin', last: 'Featherstone' } },
      attribution: { source: 'footer' },
      notes: ['a line\n', { text: '  indented' }],
      // A brand's own field: no rule knows whose words it holds
      diary: 'It rained on the quarry all day',
    };

    const { status, text, lines } = await ask({ path: '/omega/admin/database', method: 'POST', body: { path: '_test/database-lines', document }, key: ADMIN.key });

    assert.deepStrictEqual([status, JSON.parse(text)], [200, document], 'the answer is what was written');
    assert.deepStrictEqual((await ref.get()).val(), document, 'and it is written as it was sent');
    assertOneHolds(lines, ['_test/database-lines', 'auth', 'personal', 'attribution']);
    assertNoneHolds(lines, ['quentin', 'featherstone', document.diary, ...ADMIN.named]);
  });
});
