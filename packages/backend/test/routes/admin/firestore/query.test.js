/**
 * Test: POST /admin/firestore/query
 * Tests the admin Firestore query endpoint, and what a query logs
 * Requires admin authentication
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError, steps } = require('@omega.js/backend/test');
const { ADMIN, ownBackend, assertNoneHolds, assertOneHolds } = require('../../../lib/_request-lines.js');
const TEST_COLLECTION = '_test_query';

describe('An admin who looks a person up by name and address', () => {
  test('a-line-holds-the-collection-and-the-fields-and-none-the-values-looked-for', async (t) => {
    const person = { auth: { uid: 'user-1', email: 'quentin.featherstone@example.com' }, personal: { name: { first: 'Quentin', last: 'Featherstone' } } };
    const { ask } = await ownBackend(t, { docs: { ...ADMIN.docs, 'users/user-1': person } });
    const query = {
      collection: 'users',
      where: [{ field: 'personal.name.first', operator: '==', value: 'Quentin' }],
      filter: [{ field: 'auth.email', matches: '/^quentin\\.featherstone@/i' }],
    };

    const { status, text, lines } = await ask({ path: '/omega/admin/firestore/query', method: 'POST', body: { queries: [query] }, key: ADMIN.key });

    assert.strictEqual(status, 200, text);
    assert.deepStrictEqual(JSON.parse(text), [{ path: 'users/user-1', data: person }], 'the person is found');
    assertOneHolds(lines, ['users by personal.name.first, auth.email']);
    assertNoneHolds(lines, ['quentin', 'featherstone', ...ADMIN.named]);
  });
});

describe('An admin who queries documents that hold a time', () => {
  test('it-is-answered-in-the-form-the-read-of-one-document-has', async (t) => {
    const { admin, ask } = await ownBackend(t, { docs: ADMIN.docs });
    await admin.firestore().doc('recipes/soup').set({ served: new admin.firestore.Timestamp(1767225600, 0) });

    const { status, text } = await ask({ path: '/omega/admin/firestore/query', method: 'POST', body: { queries: [{ collection: 'recipes' }] }, key: ADMIN.key });

    assert.strictEqual(status, 200, text);
    assert.deepStrictEqual(JSON.parse(text), [
      { path: 'recipes/soup', data: { served: { type: 'firestore/timestamp/1.0', seconds: 1767225600, nanoseconds: 0 } } },
    ]);
  });
});

describe('Admin Firestore query operation', () => {
  const state = {};
  const step = steps();

  // Test 1: Setup - write test documents
  test('setup-test-documents', step(async () => {
    const { http } = await emulator();
    state.testDocs = [
      { owner: null, name: 'doc1', category: 'alpha', value: 10 },
      { owner: null, name: 'doc2', category: 'alpha', value: 20 },
      { owner: null, name: 'doc3', category: 'beta', value: 30 },
    ];

    for (let i = 0; i < state.testDocs.length; i++) {
      const doc = state.testDocs[i];
      const response = await http.as('admin').post('omega/admin/firestore', {
        path: `${TEST_COLLECTION}/doc${i + 1}`,
        document: doc,
      });
      assertSuccess(response, `Setup: Writing doc${i + 1} should succeed`);
    }
  }));

  // Test 2: Query all documents in collection
  test('query-all-documents', step(async () => {
    const { http } = await emulator();
    const queryResponse = await http.as('admin').post('omega/admin/firestore/query', {
      queries: [
        { collection: TEST_COLLECTION },
      ],
    });

    assertSuccess(queryResponse, 'Query should succeed');
    assert.ok(Array.isArray(queryResponse.data), 'Response should be an array');
    assert.ok(queryResponse.data.length >= 3, `Should find at least 3 documents, found ${queryResponse.data.length}`);
  }));

  // Test 3: Query with where clause
  test('query-with-where', step(async () => {
    const { http } = await emulator();
    const queryResponse = await http.as('admin').post('omega/admin/firestore/query', {
      queries: [
        {
          collection: TEST_COLLECTION,
          where: [
            { field: 'category', operator: '==', value: 'alpha' },
          ],
        },
      ],
    });

    assertSuccess(queryResponse, 'Query with where should succeed');
    assert.ok(Array.isArray(queryResponse.data), 'Response should be an array');
    assert.strictEqual(queryResponse.data.length, 2, 'Should find exactly 2 alpha documents');

    queryResponse.data.forEach(doc => {
      assert.strictEqual(doc.data.category, 'alpha', 'All results should be category alpha');
    });
  }));

  // Test 4: Query with limit
  test('query-with-limit', step(async () => {
    const { http } = await emulator();
    const queryResponse = await http.as('admin').post('omega/admin/firestore/query', {
      queries: [
        {
          collection: TEST_COLLECTION,
          limit: 2,
        },
      ],
    });

    assertSuccess(queryResponse, 'Query with limit should succeed');
    assert.ok(queryResponse.data.length <= 2, `Should return at most 2 documents, got ${queryResponse.data.length}`);
  }));

  // Test 5: Query with orderBy
  test('query-with-orderBy', step(async () => {
    const { http } = await emulator();
    const queryResponse = await http.as('admin').post('omega/admin/firestore/query', {
      queries: [
        {
          collection: TEST_COLLECTION,
          orderBy: [
            { field: 'value', order: 'desc' },
          ],
        },
      ],
    });

    assertSuccess(queryResponse, 'Query with orderBy should succeed');
    assert.ok(Array.isArray(queryResponse.data) && queryResponse.data.length >= 2, 'Should have at least 2 results to verify order');

    for (let i = 0; i < queryResponse.data.length - 1; i++) {
      assert.ok(queryResponse.data[i].data.value >= queryResponse.data[i + 1].data.value, 'Results should be in descending order by value');
    }
  }));

  // Test 6: Query with empty collection returns empty array
  test('query-empty-collection', step(async () => {
    const { http } = await emulator();
    const queryResponse = await http.as('admin').post('omega/admin/firestore/query', {
      queries: [
        { collection: '_test_nonexistent_collection_12345' },
      ],
    });

    assertSuccess(queryResponse, 'Query on empty collection should succeed');
    assert.ok(Array.isArray(queryResponse.data), 'Response should be an array');
    assert.strictEqual(queryResponse.data.length, 0, 'Empty collection should return empty array');
  }));

  // Test 7: Query with no collection specified returns empty
  test('query-no-collection', step(async () => {
    const { http } = await emulator();
    const queryResponse = await http.as('admin').post('omega/admin/firestore/query', {
      queries: [{}],
    });

    assertSuccess(queryResponse, 'Query with no collection should succeed (returns empty)');
    assert.ok(Array.isArray(queryResponse.data), 'Response should be an array');
  }));

  test('query-with-filter-matches-a-regular-expression', step(async () => {
    const { http } = await emulator();
    const queryResponse = await http.as('admin').post('omega/admin/firestore/query', {
      queries: [{ collection: TEST_COLLECTION, filter: [{ field: 'category', matches: '/^ALPHA$/i' }] }],
    });

    assertSuccess(queryResponse, 'Query with filter should succeed');
    assert.deepStrictEqual(queryResponse.data.map((doc) => doc.data.name).sort(), ['doc1', 'doc2']);
  }));

  test('query-filter-matches-the-parser-refuses-is-a-400-naming-it', step(async () => {
    const { http } = await emulator();
    const queryResponse = await http.as('admin').post('omega/admin/firestore/query', {
      queries: [{ collection: TEST_COLLECTION, filter: [{ field: 'category', matches: 'alpha' }] }],
    });

    assertError(queryResponse, 400, 'a matches that is no regular expression is the caller\'s fault');
    assert.match(String(queryResponse.error), /matches "alpha"/, 'naming the field and what was sent');
  }));

  // Test 8: Unauthenticated request fails
  test('unauthenticated-rejected', step(async () => {
    const { http } = await emulator();
    const queryResponse = await http.as('none').post('omega/admin/firestore/query', {
      queries: [{ collection: TEST_COLLECTION }],
    });

    assertError(queryResponse, 401, 'Query should fail without authentication');
  }));

  // Test 9: Non-admin user fails
  test('non-admin-rejected', step(async () => {
    const { http } = await emulator();
    const queryResponse = await http.as('basic').post('omega/admin/firestore/query', {
      queries: [{ collection: TEST_COLLECTION }],
    });

    assertError(queryResponse, 403, 'Query should fail for non-admin user');
  }));
});
