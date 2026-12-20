/**
 * Test: UUID Route
 * Tests the new RESTful UUID endpoint using proper HTTP verbs
 */

const assert = require('node:assert/strict');
const uuid = require('uuid');
const { describe, test, emulator, assertSuccess, assertError } = require('@omega.js/backend/test');
describe('UUID route', () => {
  test('v4-random-uuid', async () => {
    const { http } = await emulator();
    // POST /omega/general/uuid
    const response = await http.post('omega/general/uuid', {
      version: '4',
    });

    assertSuccess(response, 'UUID v4 generation should succeed');
    assert.notStrictEqual(response.data.uuid, undefined, 'Response should contain uuid');
    assert.match(response.data.uuid, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i, 'UUID v4 should have correct format');

    return { success: true };
  });

  test('v5-namespaced-uuid', async () => {
    const { http } = await emulator();
    const response = await http.post('omega/general/uuid', {
      version: '5',
      name: 'test-name-for-uuid',
    });

    assertSuccess(response, 'UUID v5 generation should succeed');
    assert.notStrictEqual(response.data.uuid, undefined, 'Response should contain uuid');
    assert.match(response.data.uuid, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i, 'UUID v5 should have correct format');

    return { success: true };
  });

  test('v5-deterministic', async () => {
    const { http } = await emulator();
    const response1 = await http.post('omega/general/uuid', {
      version: '5',
      name: 'test-name-for-uuid',
    });

    const response2 = await http.post('omega/general/uuid', {
      version: '5',
      name: 'test-name-for-uuid',
    });

    assertSuccess(response1, 'First UUID v5 generation should succeed');
    assertSuccess(response2, 'Second UUID v5 generation should succeed');
    assert.strictEqual(response1.data.uuid, response2.data.uuid, 'UUID v5 should be deterministic - same input should produce same output');

    return { success: true };
  });

  test('v5-with-no-namespace-hashes-under-the-brand-namespace-read-per-request', async () => {
    const { http } = await emulator();
    const namespace = process.env.OMEGA_NAMESPACE;
    const response = await http.post('omega/general/uuid', {
      version: '5',
      name: 'test-name-for-uuid',
    });

    assert.ok(namespace, 'the run\'s .env cascade carries OMEGA_NAMESPACE, as the emulator\'s does');
    assertSuccess(response, 'UUID v5 generation should succeed');
    assert.strictEqual(response.data.uuid, uuid.v5('test-name-for-uuid', namespace));
  });

  test('v5-requires-name', async () => {
    const { http } = await emulator();
    const response = await http.post('omega/general/uuid', {
      version: '5',
    });

    assertError(response, 400, 'UUID v5 without name should return 400');

    return { success: true };
  });

  test('invalid-version-rejected', async () => {
    const { http } = await emulator();
    const response = await http.post('omega/general/uuid', {
      version: '99',
    });

    assertError(response, 400, 'Invalid version should return 400');

    return { success: true };
  });

  test('method-mismatch-is-405', async () => {
    const { http } = await emulator();
    // uuid is a method-file route (post.js only): a GET must answer an
    // honest 405, never a 500 "Unable to load route"
    const response = await http.get('omega/general/uuid');

    assertError(response, 405, 'GET on a POST-only route should return 405');

    return { success: true };
  });
});
