/**
 * Test: GET/POST/DELETE /admin/firestore
 * Tests the admin Firestore read/write/delete endpoints, and what a write logs
 * Requires admin authentication
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError } = require('@omega.js/backend/test');
const { ADMIN, ownBackend, assertNoneHolds, assertOneHolds } = require('../../../lib/_request-lines.js');
const withoutTag = require('../../../lib/_without-tag.js');
const TEST_PATH = '_test/firestore-test-doc';

describe('Admin Firestore read/write operations', () => {
  // Test 1: Setup - write a test document first
  test('setup-test-document', async () => {
    const http = (await emulator()).http.as('admin');
    const testData = {
      owner: null,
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

describe('An admin who writes a document whose texts open or end with a space or a new line', () => {
  test('each-is-stored-as-it-was-sent-in-a-list-and-below-it-too', async (t) => {
    const { ask, read } = await ownBackend(t, { docs: ADMIN.docs });
    const document = { body: '# Soup\n\nBoil it.\n', signature: { text: '  -- x  ' }, steps: [' cut ', { note: 'boil\n' }] };

    const { status, text } = await ask({ path: '/omega/admin/firestore', method: 'POST', body: { path: ' recipes/soup ', document }, key: ADMIN.key });

    assert.deepStrictEqual([status, JSON.parse(text).path], [200, 'recipes/soup'], 'the path is no text of the document');
    const { metadata, ...written } = await read('recipes/soup');
    assert.deepStrictEqual(written, document);
  });
});

describe('An admin who writes a document that holds a metadata of its own', () => {
  test('what-was-typed-there-is-kept-and-the-document-is-dated', async (t) => {
    const { ask, read } = await ownBackend(t, { docs: ADMIN.docs });
    const document = { serves: 4, metadata: { note: 'typed' } };

    const { status, text } = await ask({ path: '/omega/admin/firestore', method: 'POST', body: { path: 'recipes/soup', document, metadataTag: 'admin/firebase' }, key: ADMIN.key });

    assert.strictEqual(status, 200, text);
    const { serves, metadata } = await read('recipes/soup');
    assert.deepStrictEqual([serves, metadata.note, metadata.tag], [4, 'typed', 'admin/firebase']);
    assert.ok(metadata.updated.timestampUNIX > 0, 'the write is dated');
  });

  // A field of the brand's own that has the name: there is no place in it for a date
  for (const metadata of ['spring', ['a', 'b']]) {
    test(`a-metadata-that-is-${Array.isArray(metadata) ? 'a-list' : 'a-text'}-is-saved-as-it-was-typed`, async (t) => {
      const { ask, read } = await ownBackend(t, { docs: ADMIN.docs });
      const document = { serves: 4, metadata };

      const { status, text } = await ask({ path: '/omega/admin/firestore', method: 'POST', body: { path: 'recipes/soup', document }, key: ADMIN.key });

      assert.strictEqual(status, 200, text);
      assert.deepStrictEqual(await read('recipes/soup'), document);
    });
  }
});

describe('DELETE /admin/firestore', () => {
  const PERSON = { auth: { uid: 'user-1', email: 'user-1@omegajs-test.dev' }, api: { privateKey: 'key-of-the-user' } };
  const DOCS = {
    ...ADMIN.docs,
    'users/user-1': PERSON,
    'users-signups/user-1': { status: 'completed' },
    'feedback/feedback-1': { text: 'Nice' },
    'feedback/feedback-1/replies/reply-1': { text: 'Thank you' },
    'recipes/soup': { serves: 4 },
  };

  /**
   * A backend that holds these documents, and one delete of it by an admin.
   * @param {object} t - The case
   * @returns {Promise<{ remove: function(string): Promise<Array>, changed: function(): Promise<string[]> }>} `remove(path)` answers the
   *   status and what the route said, a refusal without the tag of its request; `changed()` each document that is not as it was
   */
  async function backendOf(t) {
    const { ask, changed } = await ownBackend(t, { docs: DOCS });
    const remove = async (path) => {
      const { status, text } = await ask({ path: '/omega/admin/firestore', method: 'DELETE', body: { path }, key: ADMIN.key });

      return [status, status === 200 ? JSON.parse(text) : withoutTag(text)];
    };

    return { remove, changed };
  }

  test('the document goes and no other, and the same call again is a 404', async (t) => {
    const { remove, changed } = await backendOf(t);

    assert.deepStrictEqual(await remove('feedback/feedback-1'), [200, { success: true, deleted: 'feedback/feedback-1' }]);
    assert.deepStrictEqual(await changed(), ['feedback/feedback-1']);
    assert.deepStrictEqual(await remove('feedback/feedback-1'), [404, 'Document not found']);
  });

  test('a path that is no document is a 400 that names it, and nothing goes', async (t) => {
    const { remove, changed } = await backendOf(t);

    for (const path of ['feedback', 'feedback/feedback-1/replies']) {
      assert.deepStrictEqual(await remove(path), [400, `Not a document path: ${path}`]);
    }

    for (const path of ['', 'feedback/', 'feedback//feedback-1']) {
      assert.strictEqual((await remove(path))[0], 400, `"${path}"`);
    }

    assert.deepStrictEqual(await changed(), []);
  });

  test('an account is a 400 that names the route for it, and its record stays however the path is spelled', async (t) => {
    const { remove, changed } = await backendOf(t);

    assert.deepStrictEqual(await remove('users/user-1'), [400, 'An account is deleted with DELETE /omega/user, which ends its sign-in too']);

    // Firestore reads each of these as the same document
    for (const path of ['/users/user-1', 'users/user-1/']) {
      assert.strictEqual((await remove(path))[0], 400, path);
    }

    assert.deepStrictEqual(await changed(), []);
  });

  test('a record of a brand\'s own goes, and so does one of omega\'s whose collection only starts like the accounts\'', async (t) => {
    const { remove, changed } = await backendOf(t);

    for (const path of ['recipes/soup', 'users-signups/user-1']) {
      assert.deepStrictEqual(await remove(path), [200, { success: true, deleted: path }]);
    }

    assert.deepStrictEqual((await changed()).sort(), ['recipes/soup', 'users-signups/user-1']);
  });
});
