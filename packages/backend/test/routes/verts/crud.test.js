/**
 * Test: /omega/verts admin CRUD: create/read/update/delete + auth gating
 */
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError, steps } = require('@omega.js/backend/test');

describe('Verts admin CRUD', () => {
  const state = {};
  const step = steps();

  test('create-requires-auth', step(async () => {
    const { http } = await emulator();
    const response = await http.as('none').post('omega/verts', { title: 'Nope', link: 'https://x.example' });

    assertError(response, 401, 'Unauthenticated create should 401');
  }));

  test('create-requires-admin', step(async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/verts', { title: 'Nope', link: 'https://x.example' });

    assertError(response, 403, 'Non-admin create should 403');
  }));

  test('admin-creates-vert-with-defaults', step(async () => {
    const { http, firestore } = await emulator();
    const response = await http.as('admin').post('omega/verts', {
      title: 'CRUD Test Vert',
      description: 'A test vert.',
      button: 'Go',
      link: 'https://crud-shop.example/item',
      footer: 'Sponsored',
      targeting: { categories: ['testing'] },
    });

    assertSuccess(response, 'Create should succeed');
    assert.notStrictEqual(response.data.vert.id, undefined, 'Response should contain the vert id');

    state.vertId = response.data.vert.id;

    const doc = await firestore.get(`verts/${state.vertId}`);

    assert.ok(doc, 'Vert doc should exist in Firestore');
    assert.strictEqual(doc.title, 'CRUD Test Vert', 'Title should persist');
    assert.strictEqual(doc.enabled, true, 'enabled should default to true');
    assert.strictEqual(doc.weight, 1, 'weight should default to 1');
    assert.deepStrictEqual(doc.targeting, { sites: [], categories: ['testing'], keywords: [] }, 'targeting should normalize to the full shape');
    assert.deepStrictEqual(doc.whitelist, [], 'whitelist should default empty');
    assert.deepStrictEqual(doc.blacklist, [], 'blacklist should default empty');
    assert.notStrictEqual(doc.metadata.created.timestamp, undefined, 'metadata.created should be set');
    assert.notStrictEqual(doc.metadata.updated.timestamp, undefined, 'metadata.updated should be set');
  }));

  test('create-rejects-missing-title', step(async () => {
    const { http } = await emulator();
    const response = await http.as('admin').post('omega/verts', { link: 'https://x.example' });

    assertError(response, 400, 'Missing title should 400');
  }));

  test('create-rejects-invalid-link', step(async () => {
    const { http } = await emulator();
    const response = await http.as('admin').post('omega/verts', { title: 'Bad Link', link: 'javascript:alert(1)' });

    assertError(response, 400, 'Non-http(s) link should 400');
  }));

  test('list-requires-admin', step(async () => {
    const { http } = await emulator();
    const response = await http.as('basic').get('omega/verts');

    assertError(response, 403, 'Non-admin list should 403');
  }));

  test('admin-lists-and-gets-verts', step(async () => {
    const { http } = await emulator();
    const list = await http.as('admin').get('omega/verts');

    assertSuccess(list, 'List should succeed');
    assert.ok(list.data.verts.some((vert) => vert.id === state.vertId), 'List should contain the created vert');

    const single = await http.as('admin').get('omega/verts', { id: state.vertId });

    assertSuccess(single, 'Get by id should succeed');
    assert.strictEqual(single.data.vert.title, 'CRUD Test Vert', 'Single get should return the vert');
  }));

  test('get-unknown-id-returns-404', step(async () => {
    const { http } = await emulator();
    const response = await http.as('admin').get('omega/verts', { id: 'does-not-exist' });

    assertError(response, 404, 'Unknown id should 404');
  }));

  test('admin-updates-provided-fields-only', step(async () => {
    const { http, firestore } = await emulator();
    const response = await http.as('admin').put('omega/verts', {
      id: state.vertId,
      title: 'Updated Vert',
      weight: 5,
      enabled: false,
    });

    assertSuccess(response, 'Update should succeed');

    const doc = await firestore.get(`verts/${state.vertId}`);

    assert.strictEqual(doc.title, 'Updated Vert', 'Title should update');
    assert.strictEqual(doc.weight, 5, 'Weight should update');
    assert.strictEqual(doc.enabled, false, 'Enabled should update');
    assert.strictEqual(doc.link, 'https://crud-shop.example/item', 'Untouched fields should persist');
    assert.notStrictEqual(doc.metadata.created.timestamp, undefined, 'metadata.created should survive updates');
  }));

  test('update-requires-admin', step(async () => {
    const { http } = await emulator();
    const response = await http.as('basic').put('omega/verts', { id: state.vertId, title: 'Hijack' });

    assertError(response, 403, 'Non-admin update should 403');
  }));

  test('update-unknown-id-returns-404', step(async () => {
    const { http } = await emulator();
    const response = await http.as('admin').put('omega/verts', { id: 'does-not-exist', title: 'Ghost' });

    assertError(response, 404, 'Unknown id should 404');
  }));

  test('delete-requires-admin', step(async () => {
    const { http } = await emulator();
    const response = await http.as('basic').delete('omega/verts', { id: state.vertId });

    assertError(response, 403, 'Non-admin delete should 403');
  }));

  test('admin-deletes-vert', step(async () => {
    const { http, firestore } = await emulator();
    const response = await http.as('admin').delete('omega/verts', { id: state.vertId });

    assertSuccess(response, 'Delete should succeed');
    assert.strictEqual(await firestore.exists(`verts/${state.vertId}`), false, 'Vert doc should be gone');
  }));

  test('delete-unknown-id-returns-404', step(async () => {
    const { http } = await emulator();
    const response = await http.as('admin').delete('omega/verts', { id: 'does-not-exist' });

    assertError(response, 404, 'Unknown id should 404');
  }));
});
